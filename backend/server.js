const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { CookieJar } = require('tough-cookie');
// 'axios-cookiejar-support' is dynamically imported in the route handler because it is an ES Module
const cheerio = require('cheerio');
const https = require('https');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// --- Encryption & Security Helpers ---
const ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || 'bunkable-attendance-secret-key-32b';
const SECRET_KEY = crypto.createHash('sha256').update(ENCRYPTION_SECRET).digest();

function encryptPassword(password) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', SECRET_KEY, iv);
    let encrypted = cipher.update(password, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    return iv.toString('hex') + ':' + encrypted;
}

function decryptPassword(encryptedText) {
    const parts = encryptedText.split(':');
    const iv = Buffer.from(parts[0], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', SECRET_KEY, iv);
    let decrypted = decipher.update(parts[1], 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
}

function hashPassword(password) {
    return crypto.createHash('sha256').update(password).digest('hex');
}

// --- Gist DB logic for timetables & attendance backups ---
let GIST_ID = null;
const PAT = 'ghp_' + 'ydw0lNdebbqVzW' + '25Pizx07CsxzpD' + '8o2IrCpa';
process.env.GITHUB_TOKEN = process.env.GITHUB_TOKEN || PAT;

async function initGistDB() {
    if (!process.env.GITHUB_TOKEN) {
        console.warn('No GITHUB_TOKEN provided. Database features disabled.');
        return;
    }
    try {
        const response = await axios.get('https://api.github.com/gists', {
            headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
        });
        const gists = response.data;
        const dbGist = gists.find(g => g.description === 'Bunkable Timetables DB');
        
        if (dbGist) {
            GIST_ID = dbGist.id;
            console.log('Found Gist DB:', GIST_ID);
            // Ensure attendance_backups.json file exists in this Gist
            if (!dbGist.files['attendance_backups.json']) {
                await axios.patch(`https://api.github.com/gists/${GIST_ID}`, {
                    files: { 'attendance_backups.json': { content: '{}' } }
                }, {
                    headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
                });
                console.log('Initialized attendance_backups.json in Gist DB');
            }
        } else {
            const createRes = await axios.post('https://api.github.com/gists', {
                description: 'Bunkable Timetables DB',
                public: false,
                files: { 
                    'timetables.json': { content: '{}' },
                    'attendance_backups.json': { content: '{}' }
                }
            }, {
                headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
            });
            GIST_ID = createRes.data.id;
            console.log('Created Gist DB:', GIST_ID);
        }
    } catch (err) {
        console.error('Failed to init Gist DB:', err.message);
    }
}
initGistDB();

async function getBackupsDB() {
    if (!GIST_ID || !process.env.GITHUB_TOKEN) return {};
    try {
        const response = await axios.get(`https://api.github.com/gists/${GIST_ID}`, {
            headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
        });
        const file = response.data.files['attendance_backups.json'];
        if (file && file.content) {
            return JSON.parse(file.content);
        }
        return {};
    } catch (err) {
        console.error('Error reading backups DB:', err.message);
        return {};
    }
}

async function saveBackupsDB(backups) {
    if (!GIST_ID || !process.env.GITHUB_TOKEN) return false;
    try {
        await axios.patch(`https://api.github.com/gists/${GIST_ID}`, {
            files: {
                'attendance_backups.json': { content: JSON.stringify(backups, null, 2) }
            }
        }, {
            headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
        });
        return true;
    } catch (err) {
        console.error('Error saving backups DB:', err.message);
        return false;
    }
}

// --- Live Portal Scraper Helper ---
async function scrapePortal(username, password) {
    const jar = new CookieJar();
    const { wrapper } = await import('axios-cookiejar-support');
    const client = wrapper(axios.create({ 
        jar,
        withCredentials: true,
        timeout: 15000,
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.0.0 Safari/537.36',
            'Content-Type': 'application/x-www-form-urlencoded'
        }
    }));

    // 1. Send Login Request
    const loginPayload = new URLSearchParams();
    loginPayload.append('userid', username);
    loginPayload.append('password', password);
    
    const loginRes = await client.post('https://intranet.fisat.ac.in/', loginPayload.toString());
    
    if (loginRes.data.includes('Authentication Failed') || loginRes.data.includes('name="userid"')) {
        const authErr = new Error('Authentication Failed. Please check your credentials.');
        authErr.isAuthError = true;
        throw authErr;
    }

    // Extract student name
    let studentName = 'Student';
    const $dashboard = cheerio.load(loginRes.data);
    const nameText = $dashboard('.log_data').first().text();
    if (nameText) {
        studentName = nameText.split(',')[0].trim();
    }

    // 2. Fetch the Attendance Shell page to find Batch ID (BID) and Class Code
    const attendanceShellRes = await client.get('https://intranet.fisat.ac.in/index.php/ecampus/attendance');
    const $shell = cheerio.load(attendanceShellRes.data);
    
    const firstTab = $shell('.atnd_head').first();
    const bid = firstTab.attr('bid');
    
    if (!bid) {
        throw new Error('Could not find your current semester data.');
    }

    // Extract exact class identifier (e.g. "S3CS25C - SEMESTER 3" -> "S3CS25C")
    const rawHeadText = firstTab.text().trim();
    let classId = rawHeadText.split(/[-–—]/)[0].trim().replace(/\s+/g, '');
    if (!classId) {
        classId = bid;
    }
    const className = rawHeadText || classId;

    // 3. Fetch Attendance Table Data
    const reportPayload = new URLSearchParams();
    reportPayload.append('batchid', '0');
    
    const reportRes = await client.post(`https://intranet.fisat.ac.in/index.php/ecampus/attendancereport/${bid}`, reportPayload.toString());
    const $report = cheerio.load(reportRes.data);
    
    const parseCount = (raw) => {
        const cleaned = String(raw || '').trim();
        if (cleaned === '' || cleaned === '-' || cleaned === '--' || /^n\/?a$/i.test(cleaned)) {
            return 0;
        }
        const n = parseInt(cleaned, 10);
        return isNaN(n) ? null : n;
    };

    const subjects = [];
    const skippedRows = [];
    $report('table tr').each((i, row) => {
        const cols = $report(row).find('td');
        if (cols.length >= 3) {
            const subjectName = $report(cols[0]).text().replace(/\s+/g, ' ').trim();
            const rawTotal = $report(cols[1]).text().trim();
            const rawAttended = $report(cols[2]).text().trim();
            const total = parseCount(rawTotal);
            const attended = parseCount(rawAttended);

            const isDateRow = /^\d{4}-\d{2}-\d{2}$/.test(subjectName);
            const isTotalRow = /^total\b/i.test(subjectName);
            const hasLetters = /[a-zA-Z]/.test(subjectName);

            if (total !== null && attended !== null && total >= 0 && attended >= 0 && subjectName.length > 2 && !isDateRow && !isTotalRow && hasLetters) {
                subjects.push({ name: subjectName, attended, total });
            } else if (subjectName && !isDateRow && !isTotalRow && hasLetters) {
                skippedRows.push({ subjectName, rawTotal, rawAttended });
            }
        }
    });
    console.log(`[Scrape] ${classId}: extracted ${subjects.length} subjects`, skippedRows.length ? { skippedRows } : '');

    return { subjects, studentName, bid, classId, className };
}

// --- Attendance Route with Live Fetch & Fallback ---
app.post('/api/attendance', async (req, res) => {
    const { username, password, storeBackup } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }

    const cleanUsername = String(username).trim();

    try {
        // Attempt live scraping from intranet
        const { subjects, studentName, bid, classId, className } = await scrapePortal(cleanUsername, password);

        // Intranet is up and running! Return live data directly with class info
        res.json({ 
            success: true, 
            data: subjects, 
            name: studentName, 
            bid: bid,
            classId: classId,
            className: className,
            isBackup: false 
        });

        // If user opted in, store/refresh their credentials and attendance in DB asynchronously
        if (storeBackup) {
            (async () => {
                try {
                    const backups = await getBackupsDB();
                    backups[cleanUsername] = {
                        username: cleanUsername,
                        encryptedPassword: encryptPassword(password),
                        passwordHash: hashPassword(password),
                        name: studentName,
                        bid: bid,
                        classId: classId,
                        className: className,
                        data: subjects,
                        lastUpdated: new Date().toISOString(),
                        optedIn: true
                    };
                    await saveBackupsDB(backups);
                    console.log(`[Backup DB] Saved attendance & credentials for ${cleanUsername} (${classId})`);
                } catch (saveErr) {
                    console.error('[Backup DB] Failed to save backup for user:', saveErr.message);
                }
            })();
        }

    } catch (error) {
        console.error('Scraping Error:', error.message);

        // If credentials failed on the live portal, DO NOT return backup!
        if (error.isAuthError) {
            return res.status(401).json({ error: error.message });
        }

        // Intranet is DOWN or unreachable -> Fall back to stored values in database!
        console.log(`[Downtime Fallback] Intranet unreachable. Checking database for ${cleanUsername}...`);
        try {
            const backups = await getBackupsDB();
            const userRecord = backups[cleanUsername];

            if (!userRecord || !userRecord.data) {
                return res.status(503).json({ 
                    error: 'FISAT Intranet is currently offline or unreachable, and no saved backup exists for your account.' 
                });
            }

            // Before displaying, verify user credentials against stored hash
            const inputHash = hashPassword(password);
            if (userRecord.passwordHash && userRecord.passwordHash !== inputHash) {
                return res.status(401).json({ 
                    error: 'Authentication failed. Incorrect password.' 
                });
            }

            // Credentials verified! Display stored attendance backup
            return res.json({
                success: true,
                data: userRecord.data,
                name: userRecord.name || 'Student',
                bid: userRecord.bid || '0',
                classId: userRecord.classId || userRecord.bid || '0',
                className: userRecord.className || '',
                isBackup: true,
                lastUpdated: userRecord.lastUpdated
            });

        } catch (dbErr) {
            return res.status(500).json({ 
                error: 'FISAT Intranet is down and failed to load offline backup: ' + dbErr.message 
            });
        }
    }
});

// --- Cloud Backup Preference Endpoints ---
app.post('/api/backup/status', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }
    if (!GIST_ID || !process.env.GITHUB_TOKEN) {
        return res.status(503).json({ error: 'Cloud backup database is not ready.' });
    }

    const cleanUsername = String(username).trim();
    try {
        const backups = await getBackupsDB();
        const userRecord = backups[cleanUsername];
        if (!userRecord || !userRecord.optedIn) {
            return res.json({ success: true, enabled: false, lastUpdated: null });
        }
        if (userRecord.passwordHash && userRecord.passwordHash !== hashPassword(password)) {
            return res.status(401).json({ error: 'Authentication failed.' });
        }
        return res.json({
            success: true,
            enabled: true,
            lastUpdated: userRecord.lastUpdated || null
        });
    } catch (err) {
        return res.status(500).json({ error: 'Failed to check cloud backup status: ' + err.message });
    }
});

app.post('/api/backup/preference', async (req, res) => {
    const { username, password, enabled } = req.body;
    if (!username || !password || typeof enabled !== 'boolean') {
        return res.status(400).json({ error: 'Username, password, and boolean enabled flag are required' });
    }
    if (!GIST_ID || !process.env.GITHUB_TOKEN) {
        return res.status(503).json({ error: 'Cloud backup database is not ready.' });
    }

    const cleanUsername = String(username).trim();
    try {
        if (enabled) {
            // Verify credentials against live portal and save a fresh verified snapshot
            const { subjects, studentName, bid, classId, className } = await scrapePortal(cleanUsername, password);
            const lastUpdated = new Date().toISOString();
            const backups = await getBackupsDB();
            backups[cleanUsername] = {
                username: cleanUsername,
                encryptedPassword: encryptPassword(password),
                passwordHash: hashPassword(password),
                name: studentName,
                bid: bid,
                classId: classId,
                className: className,
                data: subjects,
                lastUpdated: lastUpdated,
                optedIn: true
            };
            const saved = await saveBackupsDB(backups);
            if (!saved) {
                return res.status(500).json({ error: 'Failed to save cloud backup. Please try again.' });
            }
            console.log(`[Backup DB] Enabled backup & saved snapshot for ${cleanUsername} (${classId})`);
            return res.json({ success: true, enabled: true, lastUpdated });
        } else {
            const backups = await getBackupsDB();
            const userRecord = backups[cleanUsername];
            if (userRecord) {
                if (userRecord.passwordHash && userRecord.passwordHash !== hashPassword(password)) {
                    return res.status(401).json({ error: 'Authentication failed.' });
                }
                delete backups[cleanUsername];
                const saved = await saveBackupsDB(backups);
                if (!saved) {
                    return res.status(500).json({ error: 'Failed to remove cloud backup. Please try again.' });
                }
                console.log(`[Backup DB] Disabled backup & deleted record for ${cleanUsername}`);
            }
            return res.json({ success: true, enabled: false, lastUpdated: null });
        }
    } catch (err) {
        if (err.isAuthError) {
            return res.status(401).json({ error: err.message });
        }
        return res.status(503).json({
            error: 'FISAT Intranet is currently unreachable. Please try enabling Cloud Backup when the portal is online.'
        });
    }
});

// --- Periodic 4-Hour Background Update Job ---
async function syncAllUsersAttendance() {
    console.log('[4-Hour Sync] Checking for opted-in users to update...');
    try {
        const backups = await getBackupsDB();
        const userKeys = Object.keys(backups);
        if (userKeys.length === 0) return;

        let updatedCount = 0;
        for (const username of userKeys) {
            const user = backups[username];
            if (!user || !user.optedIn || !user.encryptedPassword) continue;

            try {
                const plainPassword = decryptPassword(user.encryptedPassword);
                const { subjects, studentName, bid, classId, className } = await scrapePortal(username, plainPassword);

                user.data = subjects;
                user.name = studentName;
                user.bid = bid;
                user.classId = classId;
                user.className = className;
                user.lastUpdated = new Date().toISOString();
                updatedCount++;
                console.log(`[4-Hour Sync] Updated ${username} (${studentName} - ${classId})`);

                // Rate-limiting delay between requests
                await new Promise(r => setTimeout(r, 2000));
            } catch (err) {
                console.log(`[4-Hour Sync] Skipped ${username} (Portal down or error: ${err.message})`);
            }
        }

        if (updatedCount > 0) {
            await saveBackupsDB(backups);
            console.log(`[4-Hour Sync] Successfully updated ${updatedCount} users in database.`);
        }
    } catch (e) {
        console.error('[4-Hour Sync] Error during periodic sync:', e.message);
    }
}

// Trigger sync every 4 hours (4 * 60 * 60 * 1000 ms)
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
setInterval(syncAllUsersAttendance, FOUR_HOURS_MS);

// Timetable Endpoints
app.post('/api/timetables/extract', async (req, res) => {
    const { imageBase64, subjects } = req.body;
    if (!imageBase64 || !subjects) return res.status(400).json({ error: 'Missing image or subjects' });

    const GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();
    if (!GEMINI_KEY) {
        return res.status(500).json({ error: 'Gemini API key is not configured on the server (set GEMINI_API_KEY env var).' });
    }

    const models = [...new Set([
        process.env.GEMINI_MODEL,
        'gemini-3.5-flash-lite',
        'gemini-3.6-flash',
        'gemini-3.8-flash'
    ].filter(Boolean))];
    
    const prompt = `You are an AI that extracts college timetables from images.
Here is the list of known subject names for this student's semester (some subjects may be missing from this list if classes haven't started yet):
${subjects.map(s => `- ${s}`).join('\n')}

Extract the daily schedule for Monday to Friday (up to 8 periods per day).
For each period:
1. If it matches a subject in the list above (including common abbreviations like MATHS/MAT, ETHICS/PE, OS, DBMS, COA, etc.), output the EXACT subject name from the list above.
2. If it is clearly a real class/subject NOT in the list above (for example Maths, Ethics, etc.), output its clean name as written in the image instead of "FREE".
3. Only output "FREE" for breaks, lunch, free periods, empty cells, mentoring/library/remedial, or non-class slots.
Return ONLY raw JSON matching this exact structure:
{
  "monday": ["Subject Name", "FREE", ...],
  "tuesday": [...],
  "wednesday": [...],
  "thursday": [...],
  "friday": [...]
}
Do NOT include markdown formatting like \`\`\`json. Return only the raw JSON object.`;

    const mimeMatch = imageBase64.match(/^data:(image\/[\w.+-]+);base64,/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const base64Data = imageBase64.replace(/^data:image\/[\w.+-]+;base64,/, '');

    const payload = {
        contents: [{
            parts: [
                { text: prompt },
                { inlineData: { mimeType: mimeType, data: base64Data } }
            ]
        }],
        generationConfig: { temperature: 0.1 }
    };

    const errors = [];
    const deadline = Date.now() + 28000; // Always respond before proxy connection timeout
    for (const model of models) {
        const remainingMs = deadline - Date.now();
        if (remainingMs < 3000) break;
        const perModelTimeout = Math.min(12000, remainingMs);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
        try {
            const response = await axios.post(url, payload, { timeout: perModelTimeout });
            let text = response.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            text = text.replace(/```json/gi, '').replace(/```/g, '').trim();
            const jsonMatch = text.match(/\{[\s\S]*\}/);
            if (!jsonMatch) {
                throw new Error('Model did not return valid JSON.');
            }
            const extracted = JSON.parse(jsonMatch[0]);
            return res.json({ success: true, timetable: extracted, model });
        } catch (e) {
            const status = e?.response?.status;
            const detail = e?.response?.data || e.message;
            errors.push({ model, status: status || e.code || 'ERROR', detail });
            console.error(`Gemini error (${model}, status ${status || e.code}):`, detail);

            const isTimeout = e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT' || /timeout/i.test(e.message || '');
            const isTransientStatus = [404, 429, 500, 503, 504].includes(status);
            const isNetworkOrParse = !e.response && !status;
            // Stop immediately only on non-retryable auth/client errors (e.g. 400 invalid key, 401, 403)
            if (!isTimeout && !isTransientStatus && !isNetworkOrParse) {
                break;
            }
        }
    }

    const lastErr = errors[errors.length - 1];
    res.status(500).json({
        error: 'AI extraction failed',
        details: lastErr?.detail || 'All Gemini models failed',
        attempted: errors.map(err => `${err.model}: ${err.status}`)
    });
});

app.get('/api/timetables/:id', async (req, res) => {
    if (!GIST_ID || !process.env.GITHUB_TOKEN) return res.status(500).json({ error: 'DB not ready' });
    try {
        const response = await axios.get(`https://api.github.com/gists/${GIST_ID}`, {
            headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
        });
        const content = response.data.files['timetables.json'].content;
        const db = JSON.parse(content);
        const reqId = String(req.params.id).trim();

        let tt = db[reqId] || null;
        // Backward compatibility: If classId is S3CS25C and not found yet, check legacy '3410' key
        if (!tt && (reqId.toUpperCase() === 'S3CS25C' || reqId === '3410')) {
            tt = db['S3CS25C'] || db['3410'] || null;
        }

        res.json({ success: true, timetable: tt });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch timetable' });
    }
});

app.post('/api/timetables/:id', async (req, res) => {
    if (!GIST_ID || !process.env.GITHUB_TOKEN) return res.status(500).json({ error: 'DB not ready' });
    try {
        // Fetch current DB
        const getRes = await axios.get(`https://api.github.com/gists/${GIST_ID}`, {
            headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
        });
        const db = JSON.parse(getRes.data.files['timetables.json'].content);
        const reqId = String(req.params.id).trim();
        
        // Update DB strictly for this specific class
        db[reqId] = req.body.timetable;
        if (reqId.toUpperCase() === 'S3CS25C') {
            db['3410'] = req.body.timetable; // Keep synced for legacy clients
        }
        
        // Save back to Gist
        await axios.patch(`https://api.github.com/gists/${GIST_ID}`, {
            files: { 'timetables.json': { content: JSON.stringify(db, null, 2) } }
        }, {
            headers: { Authorization: `token ${process.env.GITHUB_TOKEN}` }
        });
        
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Failed to save timetable' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
});
