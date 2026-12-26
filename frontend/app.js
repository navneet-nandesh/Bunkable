document.addEventListener('DOMContentLoaded', () => {

    // --- Timetable Sharing Logic (Check on load) ---
    const urlParams = new URLSearchParams(window.location.search);
    const sharedTT = urlParams.get('tt');
    if (sharedTT) {
        try {
            const parsedTT = JSON.parse(atob(sharedTT));
            if (parsedTT && parsedTT.monday && parsedTT.tuesday) {
                if (confirm('Someone shared a custom Bunkable timetable with you! Do you want to apply and save it as your personal schedule?')) {
                    localStorage.setItem('bunkable_timetable', JSON.stringify(parsedTT));
                    alert('Timetable saved successfully! Please log in to see it.');
                }
            }
            window.history.replaceState({}, document.title, window.location.pathname);
        } catch(e) {
            console.error('Invalid shared timetable');
        }
    }

    // Elements
    const loginForm = document.getElementById('login-form');
    const loginSection = document.getElementById('login-section');
    const dashboardSection = document.getElementById('dashboard-section');
    const loginBtnText = document.querySelector('.btn-text');
    const spinner = document.querySelector('.spinner');
    const targetInput = document.getElementById('target-attendance');
    const subjectsGrid = document.getElementById('subjects-grid');
    const logoutBtn = document.getElementById('logout-btn');
    const loginError = document.getElementById('login-error');
    const rememberMeCheckbox = document.getElementById('remember-me');
    const dashboardBackupToggle = document.getElementById('dashboard-backup-toggle');
    const settingsBackupBadge = document.getElementById('settings-backup-badge');
    const settingsBackupLastSynced = document.getElementById('settings-backup-last-synced');
    const settingsBackupStatus = document.getElementById('settings-backup-status');
    const offlineBackupBanner = document.getElementById('offline-backup-banner');
    const backupTimestampEl = document.getElementById('backup-timestamp');

    // Kept strictly in memory for the current logged-in session (cleared on logout)
    let currentSessionPassword = null;

    function formatBackupTime(isoString) {
        if (!isoString) return '';
        try {
            const d = new Date(isoString);
            return d.toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                hour12: true
            });
        } catch (e) {
            return isoString;
        }
    }

    function updateBackupSettingsUI(enabled, lastUpdated = null) {
        if (dashboardBackupToggle) dashboardBackupToggle.checked = Boolean(enabled);
        if (settingsBackupBadge) {
            settingsBackupBadge.textContent = enabled ? 'Auto-Sync On' : 'Off';
            settingsBackupBadge.classList.toggle('is-enabled', Boolean(enabled));
        }
        if (settingsBackupLastSynced) {
            settingsBackupLastSynced.textContent = enabled && lastUpdated
                ? `Last synced: ${formatBackupTime(lastUpdated)}`
                : (enabled ? 'Enabled — syncs every 4 hours.' : '');
        }
    }

    function showBackupStatusMsg(message, isError = false) {
        if (!settingsBackupStatus) return;
        settingsBackupStatus.textContent = message;
        settingsBackupStatus.classList.remove('hidden', 'is-error', 'is-success');
        settingsBackupStatus.classList.add(isError ? 'is-error' : 'is-success');
    }

    async function refreshBackupStatusFromServer() {
        const localEnabled = localStorage.getItem('bunkable_backup_optin') === 'true';
        updateBackupSettingsUI(localEnabled);

        if (!window.currentUsername || !currentSessionPassword) return;
        const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
            ? 'http://localhost:3000'
            : 'https://bunkable-3.onrender.com';

        try {
            const res = await fetch(`${BACKEND_URL}/api/backup/status`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username: window.currentUsername,
                    password: currentSessionPassword
                })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                localStorage.setItem('bunkable_backup_optin', data.enabled ? 'true' : 'false');
                updateBackupSettingsUI(data.enabled, data.lastUpdated);
            }
        } catch (err) {
            // Keep cached UI state if server check fails
        }
    }

    if (dashboardBackupToggle) {
        dashboardBackupToggle.addEventListener('change', async () => {
            if (!window.currentUsername || !currentSessionPassword) {
                dashboardBackupToggle.checked = !dashboardBackupToggle.checked;
                showBackupStatusMsg('Please sign in again to update cloud backup settings.', true);
                return;
            }

            const targetEnabled = dashboardBackupToggle.checked;
            dashboardBackupToggle.disabled = true;
            showBackupStatusMsg(targetEnabled ? 'Verifying & enabling cloud backup...' : 'Removing cloud backup...');

            const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
                ? 'http://localhost:3000'
                : 'https://bunkable-3.onrender.com';

            try {
                const res = await fetch(`${BACKEND_URL}/api/backup/preference`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        username: window.currentUsername,
                        password: currentSessionPassword,
                        enabled: targetEnabled
                    })
                });
                const data = await res.json();
                if (res.ok && data.success) {
                    localStorage.setItem('bunkable_backup_optin', data.enabled ? 'true' : 'false');
                    updateBackupSettingsUI(data.enabled, data.lastUpdated);
                    showBackupStatusMsg(
                        data.enabled
                            ? 'Cloud Backup enabled! Your attendance is saved and will auto-sync every 4 hours.'
                            : 'Cloud Backup disabled and your saved backup was removed.'
                    );
                } else {
                    dashboardBackupToggle.checked = !targetEnabled;
                    updateBackupSettingsUI(!targetEnabled);
                    showBackupStatusMsg(data.error || 'Could not update cloud backup preference.', true);
                }
            } catch (err) {
                dashboardBackupToggle.checked = !targetEnabled;
                updateBackupSettingsUI(!targetEnabled);
                showBackupStatusMsg('Could not reach the server. Please try again.', true);
            } finally {
                dashboardBackupToggle.disabled = false;
            }
        });
    }

    // Global state for attendance data
    const subjectsData = [];

    // Restore saved target percentage preference
    const savedTarget = localStorage.getItem('bunkable_target_pct');
    if (savedTarget && targetInput) {
        targetInput.value = savedTarget;
    }

    // Event Listeners
    loginForm.addEventListener('submit', handleLogin);
    if (targetInput) {
        targetInput.addEventListener('input', () => {
            if (targetInput.value) {
                localStorage.setItem('bunkable_target_pct', targetInput.value);
            }
            updateDashboard();
        });
    }
    logoutBtn.addEventListener('click', handleLogout);

    // --- Multi-Page Navigation Logic (Sidebar) ---
    const pageTitles = {
        attendance: 'Attendance Overview',
        timetable: 'Class Timetable',
        planner: 'Bunk Planner & Simulator',
        settings: 'Settings'
    };

    function switchPage(pageName) {
        const pages = document.querySelectorAll('.dashboard-page');
        pages.forEach(p => {
            if (p.id === `page-${pageName}`) {
                p.classList.remove('hidden');
                p.classList.add('active');
            } else {
                p.classList.remove('active');
                p.classList.add('hidden');
            }
        });

        // Sync Sidebar Nav Items
        document.querySelectorAll('.sidebar-item').forEach(item => {
            if (item.dataset.page === pageName) {
                item.classList.add('active');
            } else {
                item.classList.remove('active');
            }
        });

        // Sync Mobile Bottom Nav Items
        document.querySelectorAll('.bottom-nav-item[data-page]').forEach(item => {
            if (item.dataset.page === pageName) {
                item.classList.add('active');
            } else {
                item.classList.remove('active');
            }
        });

        // Update top header page title
        const titleEl = document.getElementById('topheader-page-title');
        if (titleEl && pageTitles[pageName]) {
            titleEl.textContent = pageTitles[pageName];
        }

        // Close mobile sidebar if open
        const sidebar = document.getElementById('dash-sidebar');
        const overlay = document.getElementById('mobile-sidebar-overlay');
        if (sidebar) sidebar.classList.remove('open');
        if (overlay) overlay.classList.add('hidden');

        // Refresh cloud backup status when opening Settings
        if (pageName === 'settings') {
            if (settingsBackupStatus) settingsBackupStatus.classList.add('hidden');
            refreshBackupStatusFromServer();
        }

        // Scroll gracefully to top of page content
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    // Attach click events for Sidebar nav items
    document.querySelectorAll('.sidebar-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const pageName = e.currentTarget.dataset.page;
            if (pageName) {
                switchPage(pageName);
            }
        });
    });

    // Attach click events for Mobile Bottom Nav items
    document.querySelectorAll('.bottom-nav-item[data-page]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const pageName = e.currentTarget.dataset.page;
            if (pageName) {
                switchPage(pageName);
            }
        });
    });

    // Mobile menu toggle & drawer
    const mobileMenuBtn = document.getElementById('mobile-menu-btn');
    const mobileSidebarOverlay = document.getElementById('mobile-sidebar-overlay');
    const dashSidebar = document.getElementById('dash-sidebar');
    const sidebarCloseBtn = document.getElementById('sidebar-close-btn');
    const bnavMoreBtn = document.getElementById('bnav-btn-more');
    const mobileUserChip = document.getElementById('mobile-user-chip');

    function toggleMobileSidebar() {
        if (!dashSidebar) return;
        const isOpen = dashSidebar.classList.contains('open');
        dashSidebar.classList.toggle('open', !isOpen);
        if (mobileSidebarOverlay) {
            mobileSidebarOverlay.classList.toggle('hidden', isOpen);
        }
    }

    function closeMobileSidebar() {
        if (dashSidebar) dashSidebar.classList.remove('open');
        if (mobileSidebarOverlay) mobileSidebarOverlay.classList.add('hidden');
    }

    if (mobileMenuBtn) mobileMenuBtn.addEventListener('click', toggleMobileSidebar);
    if (bnavMoreBtn) bnavMoreBtn.addEventListener('click', toggleMobileSidebar);
    if (mobileUserChip) mobileUserChip.addEventListener('click', toggleMobileSidebar);
    if (sidebarCloseBtn) sidebarCloseBtn.addEventListener('click', closeMobileSidebar);
    if (mobileSidebarOverlay) mobileSidebarOverlay.addEventListener('click', closeMobileSidebar);

    // Auto-login logic
    const savedUser = localStorage.getItem('bunkable_user');
    const savedPass = localStorage.getItem('bunkable_pass');
    
    if (savedUser && savedPass) {
        document.getElementById('student-id').value = savedUser;
        document.getElementById('password').value = atob(savedPass); // Decode obfuscated password
        if (rememberMeCheckbox) rememberMeCheckbox.checked = true;
        // Trigger login automatically
        setTimeout(() => loginForm.dispatchEvent(new Event('submit')), 100);
    }

    async function handleLogin(e) {
        e.preventDefault();
        
        // Clear previous error
        loginError.classList.add('hidden');
        loginError.innerText = '';
        
        // UI Loading state
        loginBtnText.classList.add('hidden');
        spinner.classList.remove('hidden');
        
        const username = document.getElementById('student-id').value;
        const password = document.getElementById('password').value;
        const storeBackup = localStorage.getItem('bunkable_backup_optin') === 'true';

        try {
            // Use local backend for development, or your live Render URL for production!
            const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' 
                ? 'http://localhost:3000' 
                : 'https://bunkable-3.onrender.com';

            const response = await fetch(`${BACKEND_URL}/api/attendance`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password, storeBackup })
            });
            
            let result;
            try {
                result = await response.json();
            } catch (jsonError) {
                // This happens if Render returns an HTML error page (like a 502 Bad Gateway during deployment)
                throw new Error(`Server is starting up or temporarily offline (Status ${response.status}). Please try again in 1 minute.`);
            }
            
            if (response.ok && result.success) {
                // Populate data
                subjectsData.length = 0;
                subjectsData.push(...result.data);
                const sidebarBadge = document.getElementById('sidebar-badge-attendance');
                if (sidebarBadge) sidebarBadge.innerText = subjectsData.length;
                const bottomBadge = document.getElementById('bottom-badge-attendance');
                if (bottomBadge) {
                    bottomBadge.innerText = subjectsData.length;
                    bottomBadge.style.display = 'inline-flex';
                }
                if (result.name) {
                    document.getElementById('user-name').innerText = result.name;
                    const mobileName = document.getElementById('mobile-user-name');
                    if (mobileName) {
                        const firstName = result.name.split(' ')[0] || result.name;
                        mobileName.innerText = firstName;
                    }
                }
                
                // Store user, batch, and class info
                window.currentUsername = username;
                currentSessionPassword = password;
                window.currentBatchId = result.bid || '0';
                window.currentClassId = result.classId || result.bid || 'default';
                window.currentClassName = result.className || result.classId || '';

                // Update UI elements showing class
                const classBadge = document.getElementById('topheader-class-badge');
                if (classBadge) {
                    classBadge.innerText = window.currentClassId ? `Class: ${window.currentClassId}` : '';
                    classBadge.style.display = window.currentClassId ? 'inline-flex' : 'none';
                }
                const userClassTag = document.getElementById('user-class-tag');
                if (userClassTag && window.currentClassId) {
                    userClassTag.innerText = window.currentClassId;
                }
                const ttClassPill = document.getElementById('timetable-class-pill');
                if (ttClassPill) {
                    ttClassPill.innerText = window.currentClassId;
                    ttClassPill.style.display = 'inline-flex';
                }
                const modalClassBadge = document.getElementById('modal-class-badge');
                if (modalClassBadge) {
                    modalClassBadge.innerText = window.currentClassName || window.currentClassId;
                }
                
                // Fetch Timetable strictly for this student's class
                fetchTimetable(window.currentClassId);

                // Save credentials if Remember Me is checked
                if (rememberMeCheckbox && rememberMeCheckbox.checked) {
                    localStorage.setItem('bunkable_user', username);
                    localStorage.setItem('bunkable_pass', btoa(password)); // Simple Base64 obfuscation
                } else {
                    localStorage.removeItem('bunkable_user');
                    localStorage.removeItem('bunkable_pass');
                }

                // Handle Downtime Backup vs Live status
                if (result.isBackup) {
                    if (offlineBackupBanner) offlineBackupBanner.classList.remove('hidden');
                    if (backupTimestampEl) {
                        if (result.lastUpdated) {
                            try {
                                const d = new Date(result.lastUpdated);
                                backupTimestampEl.innerText = d.toLocaleString(undefined, {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: 'numeric',
                                    minute: '2-digit',
                                    hour12: true
                                });
                            } catch (e) {
                                backupTimestampEl.innerText = result.lastUpdated;
                            }
                        } else {
                            backupTimestampEl.innerText = 'Recently';
                        }
                    }
                } else {
                    if (offlineBackupBanner) offlineBackupBanner.classList.add('hidden');
                }
                
                // Transition pages
                loginSection.classList.remove('active');
                loginSection.classList.add('hidden');
                
                dashboardSection.classList.remove('hidden');
                // small delay to allow display:block to apply before animation
                setTimeout(() => {
                    dashboardSection.classList.add('active');
                    switchPage('attendance');
                    updateDashboard();
                }, 50);
                
            } else {
                console.warn("Backend error:", result.error);
                loginError.innerText = result.error || "Invalid credentials or portal error.";
                loginError.classList.remove('hidden');
            }
        } catch (error) {
            console.error("Fetch error:", error);
            const msg = error.message.includes('Server is starting up') 
                ? error.message 
                : "Could not reach the backend server. It may be asleep or blocked.";
            loginError.innerText = msg;
            loginError.classList.remove('hidden');
        } finally {
            loginBtnText.classList.remove('hidden');
            spinner.classList.add('hidden');
        }
    }

    function handleLogout() {
        // Clear saved credentials when explicitly logging out
        localStorage.removeItem('bunkable_user');
        localStorage.removeItem('bunkable_pass');
        window.currentUsername = null;
        currentSessionPassword = null;
        window.currentClassId = null;
        window.currentClassName = null;
        window.currentTimetable = null;
        window.customSubjects = [];

        const classBadge = document.getElementById('topheader-class-badge');
        if (classBadge) classBadge.style.display = 'none';
        const ttClassPill = document.getElementById('timetable-class-pill');
        if (ttClassPill) ttClassPill.style.display = 'none';
        const mobileName = document.getElementById('mobile-user-name');
        if (mobileName) mobileName.innerText = '👤';
        const bottomBadge = document.getElementById('bottom-badge-attendance');
        if (bottomBadge) bottomBadge.style.display = 'none';

        if (offlineBackupBanner) offlineBackupBanner.classList.add('hidden');
        switchPage('attendance');

        dashboardSection.classList.remove('active');
        setTimeout(() => {
            dashboardSection.classList.add('hidden');
            loginSection.classList.remove('hidden');
            setTimeout(() => {
                loginSection.classList.add('active');
                loginForm.reset();
            }, 50);
        }, 500);
    }

    function calculateActionNeeded(attended, total, targetPercent) {
        if (!total || total <= 0) {
            return {
                status: 'neutral',
                text: 'No classes conducted yet'
            };
        }
        const target = targetPercent / 100;
        const currentRatio = attended / total;

        if (currentRatio >= target) {
            // Can afford to miss
            // attended / (total + missed) >= target
            // missed <= (attended / target) - total
            const canMiss = Math.floor((attended / target) - total);
            return {
                status: canMiss > 0 ? 'safe' : 'warning',
                text: canMiss > 0 
                    ? `You can afford to miss ${canMiss} class${canMiss > 1 ? 'es' : ''}` 
                    : `On the edge! Don't miss the next class.`
            };
        } else {
            // Need to attend
            // (attended + needed) / (total + needed) >= target
            // needed >= (target * total - attended) / (1 - target)
            const needed = Math.ceil((target * total - attended) / (1 - target));
            return {
                status: 'danger',
                text: `You must attend the next ${needed} class${needed > 1 ? 'es' : ''}`
            };
        }
    }

    function getPercentageColor(percentage, target) {
        if (percentage >= target + 5) return 'var(--success)';
        if (percentage >= target) return 'var(--warning)';
        return 'var(--danger)';
    }

    function updateDashboard() {
        const targetPercent = parseFloat(targetInput.value) || 75;
        
        subjectsGrid.innerHTML = ''; // Clear grid
        
        let overallAttended = 0;
        let overallTotal = 0;

        subjectsData.forEach((subject, index) => {
            overallAttended += subject.attended;
            overallTotal += subject.total;

            const hasClasses = subject.total > 0;
            const percentage = hasClasses ? ((subject.attended / subject.total) * 100).toFixed(1) : null;
            const color = hasClasses ? getPercentageColor(percentage, targetPercent) : 'var(--text-muted)';
            const action = calculateActionNeeded(subject.attended, subject.total, targetPercent);
            
            // Calculate SVG stroke offset
            const radius = 35;
            const circumference = 2 * Math.PI * radius;
            const offset = hasClasses ? circumference - (percentage / 100) * circumference : circumference;

            const card = document.createElement('div');
            card.className = 'subject-card';
            card.innerHTML = `
                <div class="subject-header">
                    <h3>${subject.name}</h3>
                </div>
                <div class="attendance-visuals">
                    <div class="progress-ring">
                        <svg viewBox="0 0 80 80">
                            <circle class="bg" cx="40" cy="40" r="35"></circle>
                            <circle class="progress" cx="40" cy="40" r="35" 
                                style="stroke: ${color}; stroke-dashoffset: ${circumference}"></circle>
                        </svg>
                        <div class="progress-text" style="color: ${color}">${hasClasses ? `${percentage}%` : '—'}</div>
                    </div>
                    <div class="attendance-numbers">
                        <p>${subject.attended} <span style="color: var(--text-muted)">/ ${subject.total}</span></p>
                        <span>Classes</span>
                    </div>
                </div>
                <div class="action-status status-${action.status}">
                    ${getStatusIcon(action.status)}
                    ${action.text}
                </div>
            `;
            
            subjectsGrid.appendChild(card);

            // Animate progress ring after a small delay
            setTimeout(() => {
                const progressCircle = card.querySelector('.progress');
                progressCircle.style.strokeDashoffset = Math.max(0, offset);
            }, 100 * index);
        });

        // Update overall stats
        const hasOverallClasses = overallTotal > 0;
        const overallPercentage = hasOverallClasses ? ((overallAttended / overallTotal) * 100).toFixed(1) : null;
        document.getElementById('overall-percentage').textContent = hasOverallClasses ? `${overallPercentage}%` : '—';
        document.getElementById('overall-percentage').style.color = hasOverallClasses ? getPercentageColor(overallPercentage, targetPercent) : 'var(--text-muted)';
        document.getElementById('overall-total').textContent = overallTotal;
        document.getElementById('overall-attended').textContent = overallAttended;

        if (window.currentTimetable) {
            renderDayTimetable(window.currentTimetable, currentDayOffset);
        }
    }

    function getStatusIcon(status) {
        if (status === 'safe') {
            return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>`;
        } else if (status === 'warning') {
            return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;
        } else if (status === 'neutral') {
            return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`;
        } else {
            return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`;
        }
    }

    // --- Timetable Logic ---
    let currentDayOffset = 0;

    async function fetchTimetable(classIdentifier) {
        const id = classIdentifier || window.currentClassId || window.currentBatchId || 'default';
        
        // Show timetable edit buttons in Timetable views
        const editBtns = [
            document.getElementById('edit-timetable-btn'),
            document.getElementById('edit-timetable-btn-week')
        ];
        editBtns.forEach(btn => {
            if (btn) btn.style.display = 'inline-flex';
        });

        const shareBtn = document.getElementById('share-timetable-btn');
        if (shareBtn) shareBtn.style.display = 'inline-flex';
        
        // 1. Check for personal local override SCOPED TO THIS CLASS
        const scopedKey = `bunkable_timetable_${id}`;
        let localTT = localStorage.getItem(scopedKey);
        
        // Backward compatibility for existing S3CS25C saved under generic key
        if (!localTT && (String(id).toUpperCase() === 'S3CS25C' || id === '3410')) {
            localTT = localStorage.getItem('bunkable_timetable');
        }

        if (localTT) {
            try {
                window.currentTimetable = JSON.parse(localTT);
                const navBar = document.getElementById('timetable-nav-bar');
                if (navBar) navBar.style.display = 'flex';
                buildWeekDaysTrack();
                renderDayTimetable(window.currentTimetable, 0);
                return;
            } catch (err) {
                console.error('Invalid local timetable data:', err);
            }
        }

        // 2. Otherwise fetch from cloud for this specific class
        const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' 
                ? 'http://localhost:3000' : 'https://bunkable-3.onrender.com';
        try {
            const res = await fetch(`${BACKEND_URL}/api/timetables/${encodeURIComponent(id)}`);
            const data = await res.json();
            if (data.success && data.timetable) {
                window.currentTimetable = data.timetable;
                const navBar = document.getElementById('timetable-nav-bar');
                if (navBar) navBar.style.display = 'flex';
                buildWeekDaysTrack();
                renderDayTimetable(data.timetable, 0);
            } else {
                showTimetableMissing();
            }
        } catch (e) {
            showTimetableMissing();
        }
    }

    function renderTodayTimetable(timetable) {
        renderDayTimetable(timetable, 0);
    }

    function buildWeekDaysTrack() {
        const track = document.getElementById('timetable-days-track');
        if (!track) return;

        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        let html = '';

        for (let offset = 0; offset <= 7; offset++) {
            const d = new Date();
            d.setDate(d.getDate() + offset);
            const dayIdx = d.getDay();
            const dayName = dayNames[dayIdx];
            const dateStr = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

            let label = '';
            if (offset === 0) {
                label = 'Today';
            } else if (offset === 1) {
                label = 'Tomorrow';
            } else if (offset === 7) {
                label = `Next ${dayName.substr(0, 3)}`;
            } else {
                label = dayName.substr(0, 3);
            }

            const isWeekend = dayIdx === 0 || dayIdx === 6;
            const weekendIcon = isWeekend ? ' 🎉' : '';

            html += `
                <button type="button" class="tt-day-pill ${offset === currentDayOffset ? 'active' : ''}" data-offset="${offset}" id="tt-pill-${offset}">
                    <span class="tt-day-title">${label}${weekendIcon}</span>
                    <span class="tt-day-date">${dateStr}</span>
                </button>
            `;
        }
        track.innerHTML = html;

        track.querySelectorAll('.tt-day-pill').forEach(btn => {
            btn.addEventListener('click', () => {
                const o = parseInt(btn.dataset.offset, 10);
                if (!isNaN(o) && window.currentTimetable) {
                    renderDayTimetable(window.currentTimetable, o);
                }
            });
        });
    }

    function renderDayTimetable(timetable, offset = 0) {
        // Enforce bounds: Today is leftmost (0), and exactly 1 week later is the end (7)
        offset = Math.max(0, Math.min(7, offset));
        currentDayOffset = offset;
        if (!timetable) return;
        if (typeof renderFullWeek === 'function') renderFullWeek(timetable);

        const navBar = document.getElementById('timetable-nav-bar');
        if (navBar) navBar.style.display = 'flex';

        const track = document.getElementById('timetable-days-track');
        if (track && track.children.length === 0) {
            buildWeekDaysTrack();
        }

        // Highlight active day pill
        document.querySelectorAll('.tt-day-pill').forEach(btn => {
            const o = parseInt(btn.dataset.offset, 10);
            btn.classList.toggle('active', o === offset);
        });

        // Update prev/next arrows state (prev disabled at 0, next disabled at 7)
        const prevBtn = document.getElementById('tt-prev-btn');
        const nextBtn = document.getElementById('tt-next-btn');
        if (prevBtn) prevBtn.disabled = (offset === 0);
        if (nextBtn) nextBtn.disabled = (offset >= 7);

        const activePill = document.getElementById(`tt-pill-${offset}`);
        if (activePill && track) {
            activePill.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }

        const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() + offset);

        const targetDayIdx = targetDate.getDay();
        const targetDayStr = days[targetDayIdx];
        const dayFormatted = targetDayStr.charAt(0).toUpperCase() + targetDayStr.slice(1);
        const dateFormatted = targetDate.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

        const titleEl = document.getElementById('timetable-title');
        const badgeEl = document.getElementById('timetable-relative-badge');
        const dayEl = document.getElementById('current-day');

        if (offset === 0) {
            if (titleEl) titleEl.innerText = "Today's Classes";
            if (badgeEl) badgeEl.innerText = "Today";
        } else if (offset === 1) {
            if (titleEl) titleEl.innerText = "Tomorrow's Classes";
            if (badgeEl) badgeEl.innerText = "Tomorrow";
        } else if (offset === 7) {
            if (titleEl) titleEl.innerText = `Next ${dayFormatted}'s Classes`;
            if (badgeEl) badgeEl.innerText = "1 week later";
        } else {
            if (titleEl) titleEl.innerText = `${dayFormatted}'s Classes`;
            if (badgeEl) badgeEl.innerText = `+${offset} days`;
        }

        if (dayEl) dayEl.innerText = `${dayFormatted}, ${dateFormatted}`;

        const dayClasses = timetable[targetDayStr] || [];
        const hasValidClasses = dayClasses.some(cls => cls && cls !== 'FREE');

        if (!hasValidClasses) {
            if (targetDayIdx === 0 || targetDayIdx === 6) {
                const weekendMsg = offset === 0 
                    ? "It's the weekend! No classes today. 🎉"
                    : offset === 1 
                        ? "Tomorrow is the weekend! No classes scheduled. 🎉"
                        : `Weekend! No classes scheduled for ${dayFormatted}. 🎉`;
                document.getElementById('timetable-content').innerHTML = `
                    <div style="text-align:center; padding: 25px 15px; color: var(--text-muted);">
                        <p style="font-size: 1.1rem; margin-bottom: 6px;">🎉 Weekend</p>
                        <p style="font-size: 0.9rem;">${weekendMsg}</p>
                    </div>
                `;
            } else {
                document.getElementById('timetable-content').innerHTML = `
                    <div style="text-align:center; padding: 25px 15px; color: var(--text-muted);">
                        <p style="font-size: 1rem;">No classes scheduled for ${dayFormatted}. Enjoy your free day! ✨</p>
                    </div>
                `;
            }
            return;
        }

        const classCounts = {};
        dayClasses.forEach(cls => {
            if (cls && cls !== 'FREE') {
                classCounts[cls] = (classCounts[cls] || 0) + 1;
            }
        });

        let html = '';
        dayClasses.forEach((cls, i) => {
            if (!cls || cls === 'FREE') return;
            const subj = subjectsData.find(s => s.name === cls);
            let color = 'var(--text-main)';
            let percText = '';
            if (subj) {
                const hasClasses = subj.total > 0;
                const perc = hasClasses ? (subj.attended / subj.total) * 100 : null;
                const target = parseFloat(document.getElementById('target-attendance').value) || 75;
                color = hasClasses ? getPercentageColor(perc, target) : 'var(--text-muted)';
                
                const newPerc = (subj.attended / (subj.total + 1)) * 100;
                const newColor = getPercentageColor(newPerc, target);
                
                let extraSkipHtml = '';
                const countToday = classCounts[cls];
                if (countToday > 1) {
                    const allSkippedPerc = (subj.attended / (subj.total + countToday)) * 100;
                    const allSkippedColor = getPercentageColor(allSkippedPerc, target);
                    extraSkipHtml = `<span style="font-size: 0.75rem; color: var(--text-muted);">If all ${countToday} skipped: <span style="color:${allSkippedColor}; font-weight:600;">${allSkippedPerc.toFixed(1)}%</span></span>`;
                }
                
                percText = `<div style="display:flex; flex-direction:column; align-items:flex-end; gap: 2px;">
                    <span style="color:${color}; font-weight:700;">${hasClasses ? `${perc.toFixed(1)}%` : 'No classes yet'}</span>
                    <span style="font-size: 0.75rem; color: var(--text-muted);">If ${countToday > 1 ? '1 ' : ''}skipped: <span style="color:${newColor}; font-weight:600;">${newPerc.toFixed(1)}%</span></span>
                    ${extraSkipHtml}
                </div>`;
            } else {
                percText = `<span style="font-size: 0.75rem; color: var(--text-dim);">Not on portal yet</span>`;
            }
            html += `<div class="period-item">
                <div style="display:flex; align-items:center; gap: 15px;">
                    <span style="color:var(--text-muted); font-size: 0.9rem;">${i+1}</span>
                    <span class="period-name">${cls}</span>
                </div>
                ${percText}
            </div>`;
        });
        document.getElementById('timetable-content').innerHTML = html || `<p style="text-align:center; color: var(--text-muted);">Free day! 🎉</p>`;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        })[m]);
    }

    function showTimetableMissing() {
        window.currentTimetable = null;
        const navBar = document.getElementById('timetable-nav-bar');
        if (navBar) navBar.style.display = 'none';
        const fullWeekSec = document.getElementById('full-week-section');
        if (fullWeekSec) fullWeekSec.classList.add('hidden');

        const classNameDisplay = window.currentClassName || window.currentClassId || 'your class';
        const classCode = window.currentClassId || 'your class';

        document.getElementById('timetable-content').innerHTML = `
            <div class="timetable-empty-state">
                <div class="empty-state-icon">📅</div>
                <h4 class="empty-state-title">No Timetable Uploaded Yet</h4>
                <p class="empty-state-desc">
                    No one in <strong style="color: var(--accent);">${escapeHtml(classNameDisplay)}</strong> has uploaded a timetable to the cloud database yet.
                </p>
                <p class="empty-state-sub">
                    Upload your class timetable photo or set it up manually so everyone in <strong>${escapeHtml(classCode)}</strong> can view today's periods and attendance predictions!
                </p>
                <div class="empty-state-actions">
                    <button id="empty-ai-upload-btn" class="btn-primary" type="button" style="margin-top:0; width:auto; padding: 10px 18px;">
                        ✨ Upload Timetable Photo (AI)
                    </button>
                    <button id="setup-timetable-btn" class="btn-secondary" type="button" style="width:auto; padding: 10px 18px;">
                        ✏️ Build Timetable Manually
                    </button>
                </div>
            </div>
        `;

        const emptyAiBtn = document.getElementById('empty-ai-upload-btn');
        if (emptyAiBtn) {
            emptyAiBtn.addEventListener('click', () => {
                const uploadInput = document.getElementById('ai-timetable-upload');
                if (uploadInput) uploadInput.click();
            });
        }
        const setupBtn = document.getElementById('setup-timetable-btn');
        if (setupBtn) {
            setupBtn.addEventListener('click', openTimetableBuilder);
        }
    }

    // Day navigation arrow button listeners (strictly bounded 0 to 7)
    const prevArrowBtn = document.getElementById('tt-prev-btn');
    const nextArrowBtn = document.getElementById('tt-next-btn');

    if (prevArrowBtn) {
        prevArrowBtn.addEventListener('click', () => {
            if (!window.currentTimetable) return;
            renderDayTimetable(window.currentTimetable, Math.max(0, currentDayOffset - 1));
        });
    }
    if (nextArrowBtn) {
        nextArrowBtn.addEventListener('click', () => {
            if (!window.currentTimetable) return;
            renderDayTimetable(window.currentTimetable, Math.min(7, currentDayOffset + 1));
        });
    }

    function normalizeSubjectText(str) {
        return String(str || '').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    function stripCourseCode(str) {
        return normalizeSubjectText(str).replace(/^[a-z]{3,}\d{2,}[a-z]?\s+/i, '').trim();
    }

    function getAllBuilderSubjects(extraTimetable = null) {
        const seen = new Set();
        const list = [];
        const add = (name) => {
            const cleaned = String(name || '').replace(/\s+/g, ' ').trim();
            if (!cleaned || cleaned.toUpperCase() === 'FREE') return;
            const key = cleaned.toLowerCase();
            if (seen.has(key)) return;
            seen.add(key);
            list.push(cleaned);
        };

        subjectsData.forEach(s => add(s.name));
        (window.customSubjects || []).forEach(add);

        const sourceTT = extraTimetable || window.currentTimetable || {};
        ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'].forEach(day => {
            if (Array.isArray(sourceTT[day])) {
                sourceTT[day].forEach(add);
            }
        });
        return list;
    }

    function findMatchingSubjectOption(rawVal, optionValues) {
        const norm = normalizeSubjectText(rawVal);
        if (!norm || norm === 'free') return 'FREE';

        // 1. Exact match (case-insensitive, normalized spaces)
        const exact = optionValues.find(v => normalizeSubjectText(v) === norm);
        if (exact) return exact;

        // 2. Match ignoring leading course code (e.g. "GAMAT401 ")
        const rawNoCode = stripCourseCode(rawVal);
        const byTitle = optionValues.find(v => v !== 'FREE' && stripCourseCode(v) === rawNoCode);
        if (byTitle) return byTitle;

        // 3. Keep the AI/custom subject name as-is instead of dropping it to FREE
        return String(rawVal).replace(/\s+/g, ' ').trim();
    }

    function addOptionIfMissing(select, val) {
        if (!val || val === 'FREE') return;
        const exists = Array.from(select.options).some(opt => opt.value === val);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = val;
            select.appendChild(opt);
        }
    }

    function openTimetableBuilder() {
        const modal = document.getElementById('timetable-modal');
        if (!modal) return;
        const builder = document.getElementById('timetable-builder');
        const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
        
        const badge = document.getElementById('modal-class-badge');
        if (badge) {
            badge.innerText = window.currentClassName || window.currentClassId || 'Class Schedule';
        }

        const tt = window.currentTimetable || {};
        const allSubjects = getAllBuilderSubjects(tt);

        let html = '';
        days.forEach(day => {
            html += `<div class="builder-day">${day.toUpperCase()}</div>`;
            for (let i = 0; i < 8; i++) {
                // Pre-fill value if it exists
                let selectedVal = (tt[day] && tt[day][i]) ? tt[day][i] : 'FREE';
                
                html += `<select class="builder-select" data-day="${day}" data-period="${i}">
                    <option value="FREE" ${selectedVal === 'FREE' ? 'selected' : ''}>-- Free Period --</option>`;
                allSubjects.forEach(name => {
                    html += `<option value="${escapeHtml(name)}" ${selectedVal === name ? 'selected' : ''}>${escapeHtml(name)}</option>`;
                });
                html += `</select>`;
            }
        });
        builder.innerHTML = html;
        modal.classList.remove('hidden');
    }

    const addCustomSubjectBtn = document.getElementById('add-custom-subject-btn');
    const customSubjectInput = document.getElementById('custom-subject-input');
    function handleAddCustomSubject() {
        if (!customSubjectInput) return;
        const name = customSubjectInput.value.replace(/\s+/g, ' ').trim();
        if (!name || name.toUpperCase() === 'FREE') return;
        window.customSubjects = window.customSubjects || [];
        if (!window.customSubjects.some(s => s.toLowerCase() === name.toLowerCase())) {
            window.customSubjects.push(name);
        }
        document.querySelectorAll('.builder-select').forEach(select => addOptionIfMissing(select, name));
        customSubjectInput.value = '';
    }
    if (addCustomSubjectBtn) {
        addCustomSubjectBtn.addEventListener('click', handleAddCustomSubject);
    }
    if (customSubjectInput) {
        customSubjectInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomSubject();
            }
        });
    }

    // Wire up "Edit Labs / Classes" triggers in timetable panels
    const editTriggerIds = [
        'edit-timetable-btn',
        'edit-timetable-btn-week'
    ];
    editTriggerIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('click', openTimetableBuilder);
        }
    });

    const aiUploadBtn = document.getElementById('ai-upload-btn');
    if (aiUploadBtn) {
        aiUploadBtn.addEventListener('click', () => {
            document.getElementById('ai-timetable-upload').click();
        });
    }

    function compressImageForAI(file, maxDimension = 1600, quality = 0.85) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('Failed to read image file.'));
            reader.onload = () => {
                const rawDataUrl = reader.result;
                const img = new Image();
                img.onerror = () => resolve(rawDataUrl); // Fallback to original if canvas decode fails
                img.onload = () => {
                    let { width, height } = img;
                    if (width <= maxDimension && height <= maxDimension && file.size <= 700 * 1024) {
                        return resolve(rawDataUrl);
                    }
                    const scale = Math.min(1, maxDimension / Math.max(width, height));
                    width = Math.round(width * scale);
                    height = Math.round(height * scale);
                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) return resolve(rawDataUrl);
                    ctx.drawImage(img, 0, 0, width, height);
                    try {
                        resolve(canvas.toDataURL('image/jpeg', quality));
                    } catch (err) {
                        resolve(rawDataUrl);
                    }
                };
                img.src = rawDataUrl;
            };
            reader.readAsDataURL(file);
        });
    }

    const aiFileInput = document.getElementById('ai-timetable-upload');
    if (aiFileInput) {
        aiFileInput.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const buttons = ['ai-upload-btn', 'empty-ai-upload-btn']
                .map(id => document.getElementById(id))
                .filter(Boolean);
            const originalLabels = buttons.map(b => b.innerText);
            const setButtonsText = (text) => buttons.forEach(b => {
                b.innerText = text;
                b.disabled = true;
            });
            setButtonsText('✨ AI is reading image...');

            const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' 
                ? 'http://localhost:3000' : 'https://bunkable-3.onrender.com';

            try {
                const imageBase64 = await compressImageForAI(file);
                const bodyStr = JSON.stringify({
                    imageBase64,
                    subjects: subjectsData.map(s => s.name)
                });

                let res = null;
                let data = null;
                let lastErrMsg = '';
                const maxAttempts = 2;

                for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                    try {
                        if (attempt > 1) {
                            setButtonsText('✨ Server waking up, retrying...');
                            await new Promise(r => setTimeout(r, 2500));
                        }
                        res = await fetch(`${BACKEND_URL}/api/timetables/extract`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: bodyStr
                        });

                        const rawText = await res.text();
                        try {
                            data = JSON.parse(rawText);
                        } catch (parseErr) {
                            data = null;
                            lastErrMsg = `Server returned non-JSON response (HTTP ${res.status})`;
                            // Retry once on Render cold-start / redeploy gateway errors
                            if ([502, 503, 504].includes(res.status) && attempt < maxAttempts) {
                                continue;
                            }
                            throw new Error(`Server is waking up or redeploying (HTTP ${res.status}). Please try again in a moment.`);
                        }
                        break;
                    } catch (attemptErr) {
                        lastErrMsg = attemptErr.message || 'Network error';
                        if (attempt < maxAttempts && !data) {
                            continue;
                        }
                        throw attemptErr;
                    }
                }

                if (data && data.success && data.timetable) {
                    openTimetableBuilder(); // Make sure builder is open
                    // Auto-fill the select boxes (keeping unmatched real subjects instead of dropping to FREE)
                    const tt = data.timetable;
                    const knownOptions = getAllBuilderSubjects(tt);
                    const allSelects = document.querySelectorAll('.builder-select');
                    allSelects.forEach(select => {
                        knownOptions.forEach(name => addOptionIfMissing(select, name));
                    });
                    allSelects.forEach(select => {
                        const day = select.dataset.day;
                        const period = select.dataset.period;
                        if (tt[day] && tt[day][period]) {
                            const matched = findMatchingSubjectOption(tt[day][period], Array.from(select.options).map(opt => opt.value));
                            if (matched !== 'FREE') {
                                addOptionIfMissing(select, matched);
                                if (!subjectsData.some(s => normalizeSubjectText(s.name) === normalizeSubjectText(matched))) {
                                    window.customSubjects = window.customSubjects || [];
                                    if (!window.customSubjects.some(s => normalizeSubjectText(s) === normalizeSubjectText(matched))) {
                                        window.customSubjects.push(matched);
                                    }
                                    allSelects.forEach(s => addOptionIfMissing(s, matched));
                                }
                            }
                            select.value = matched;
                        }
                    });
                    alert('✨ Timetable successfully imported by AI! Please verify the entries and click "Publish to Class" or "Save (Just me)".');
                } else {
                    const attemptedInfo = data && Array.isArray(data.attempted) && data.attempted.length
                        ? '\n\nAttempted: ' + data.attempted.join(', ')
                        : '';
                    alert('AI Error: ' + ((data && data.error) || lastErrMsg || 'Failed to parse image.') + '\n\nDetails: ' + JSON.stringify((data && data.details) || '') + attemptedInfo);
                }
            } catch (err) {
                alert('Connection error during AI extraction.\n\nDetails: ' + (err && err.message ? err.message : 'Unable to reach backend server.'));
            } finally {
                buttons.forEach((b, i) => {
                    b.innerText = originalLabels[i];
                    b.disabled = false;
                });
                e.target.value = ''; // reset file input
            }
        });
    }

    const cancelModalBtn = document.getElementById('cancel-timetable');
    if (cancelModalBtn) {
        cancelModalBtn.addEventListener('click', () => {
            const modal = document.getElementById('timetable-modal');
            if (modal) modal.classList.add('hidden');
        });
    }

    const closeModalBtn = document.getElementById('close-modal-btn');
    if (closeModalBtn) {
        closeModalBtn.addEventListener('click', () => {
            const modal = document.getElementById('timetable-modal');
            if (modal) modal.classList.add('hidden');
        });
    }

    const shareTimetableBtn = document.getElementById('share-timetable-btn');
    if (shareTimetableBtn) {
        shareTimetableBtn.addEventListener('click', () => {
            if (!window.currentTimetable) {
                alert('No timetable available to share.');
                return;
            }
            const encoded = btoa(JSON.stringify(window.currentTimetable));
            const shareUrl = `${window.location.origin}${window.location.pathname}?tt=${encoded}`;
            
            navigator.clipboard.writeText(shareUrl).then(() => {
                const btn = document.getElementById('share-timetable-btn');
                const originalHtml = btn.innerHTML;
                btn.innerHTML = 'Link Copied! ✅';
                setTimeout(() => { btn.innerHTML = originalHtml; }, 2000);
            }).catch(err => {
                alert('Failed to copy link. Check console for URL.');
                console.log('Share URL:', shareUrl);
            });
        });
    }

    function getBuilderTimetable() {
        const timetable = { monday:[], tuesday:[], wednesday:[], thursday:[], friday:[] };
        document.querySelectorAll('.builder-select').forEach(select => {
            const day = select.dataset.day;
            timetable[day].push(select.value);
        });
        return timetable;
    }

    const saveLocalBtn = document.getElementById('save-local-timetable');
    if (saveLocalBtn) {
        saveLocalBtn.addEventListener('click', () => {
            const timetable = getBuilderTimetable();
            const classId = window.currentClassId || window.currentBatchId || 'default';
            // Save scoped strictly to this class
            localStorage.setItem(`bunkable_timetable_${classId}`, JSON.stringify(timetable));
            window.currentTimetable = timetable;
            const modal = document.getElementById('timetable-modal');
            if (modal) modal.classList.add('hidden');
            renderTodayTimetable(timetable);
            alert(`Personal timetable overrides saved for class ${classId}! Your customized lab periods are now active on this device.`);
        });
    }

    const saveTimetableBtn = document.getElementById('save-timetable');
    if (saveTimetableBtn) {
        saveTimetableBtn.addEventListener('click', async (e) => {
            const btn = e.target;
            const originalText = btn.innerText;
            btn.innerText = 'Publishing...';
            btn.disabled = true;
            
            const timetable = getBuilderTimetable();
            window.currentTimetable = timetable;
            const classId = window.currentClassId || window.currentBatchId || 'default';

            const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' 
                    ? 'http://localhost:3000' : 'https://bunkable-3.onrender.com';
            
            try {
                const res = await fetch(`${BACKEND_URL}/api/timetables/${encodeURIComponent(classId)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ timetable })
                });
                const data = await res.json();
                if (data.success) {
                    // Also cache locally for this class
                    localStorage.setItem(`bunkable_timetable_${classId}`, JSON.stringify(timetable));
                    const modal = document.getElementById('timetable-modal');
                    if (modal) modal.classList.add('hidden');
                    renderTodayTimetable(timetable);
                    alert(`🎉 Timetable successfully published for class ${classId}! Everyone in ${classId} can now see it.`);
                } else {
                    alert('Failed to publish timetable: ' + (data.error || 'Server error'));
                }
            } catch (err) {
                alert('Failed to connect to server. Please check your network connection.');
            } finally {
                btn.innerText = originalText;
                btn.disabled = false;
            }
        });
    }

    // --- Full Week View Logic ---
    window.renderFullWeek = function(tt) {
        if (!tt) return;
        
        let html = '<thead><tr><th>Day</th>';
        for(let i=1; i<=8; i++) html += `<th>P${i}</th>`;
        html += '</tr></thead><tbody>';
        
        const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
        const dayIndices = { 'monday': 1, 'tuesday': 2, 'wednesday': 3, 'thursday': 4, 'friday': 5 };
        const currentTodayIdx = new Date().getDay();

        days.forEach(day => {
            const targetIdx = dayIndices[day];
            let offsetDiff = targetIdx - currentTodayIdx;
            if (offsetDiff < 0) offsetDiff += 7;
            html += `<tr><td class="clickable-week-day" data-offset="${offsetDiff}" style="font-weight:bold; color:var(--primary); text-transform:capitalize; cursor:pointer;" title="Click to view ${day}'s classes">${day.substr(0,3)}</td>`;
            for(let i=0; i<8; i++) {
                const subj = (tt[day] && tt[day][i]) ? tt[day][i] : 'FREE';
                const isFree = subj === 'FREE';
                
                let displaySubj = subj;
                if (!isFree && displaySubj.includes(' ')) {
                    const firstWord = displaySubj.split(' ')[0];
                    if (firstWord.includes('/') || /\d/.test(firstWord)) {
                        displaySubj = displaySubj.substring(firstWord.length).trim();
                    }
                }
                
                const shortSubj = isFree ? '-' : displaySubj;
                html += `<td style="color:${isFree ? 'var(--text-muted)' : 'var(--text-main)'}; font-size:0.75rem; padding: 6px;" title="${subj}">${shortSubj}</td>`;
            }
            html += '</tr>';
        });
        html += '</tbody>';
        
        document.getElementById('full-week-table').innerHTML = html;
        document.getElementById('full-week-section').classList.remove('hidden');
        const shareBtn = document.getElementById('share-timetable-btn');
        if (shareBtn) shareBtn.style.display = 'inline-flex';

        // Add click events to week table days
        document.querySelectorAll('.clickable-week-day').forEach(el => {
            el.addEventListener('click', (e) => {
                const offset = parseInt(e.currentTarget.dataset.offset, 10);
                if (!isNaN(offset) && window.currentTimetable) {
                    switchPage('timetable');
                    renderDayTimetable(window.currentTimetable, offset);
                    document.getElementById('timetable-section').scrollIntoView({ behavior: 'smooth' });
                }
            });
        });
    };

    // --- Bunk Planner Logic ---
    document.getElementById('calculate-bunk-btn').addEventListener('click', () => {
        if (!window.currentTimetable) {
            alert('You need to setup or load a Timetable first!');
            return;
        }
        const startStr = document.getElementById('bunk-start-date').value;
        const endStr = document.getElementById('bunk-end-date').value;
        if (!startStr || !endStr) {
            alert('Please select both start and end dates.');
            return;
        }

        const startDate = new Date(startStr);
        const endDate = new Date(endStr);
        
        if (endDate < startDate) {
            alert('End date cannot be before start date!');
            return;
        }

        const missedClasses = {};
        let currentDate = new Date(startDate);
        const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
        
        while (currentDate <= endDate) {
            const dayStr = days[currentDate.getDay()];
            const dailySchedule = window.currentTimetable[dayStr] || [];
            
            dailySchedule.forEach(subj => {
                if (subj && subj !== 'FREE') {
                    missedClasses[subj] = (missedClasses[subj] || 0) + 1;
                }
            });
            currentDate.setDate(currentDate.getDate() + 1);
        }

        if (Object.keys(missedClasses).length === 0) {
            document.getElementById('bunk-simulation-results').innerHTML = `<p style="color:var(--text-muted); text-align:center;">You won't miss any classes on these dates! 🎉</p>`;
            document.getElementById('bunk-simulation-results').style.display = 'block';
            return;
        }

        let html = '<h4 style="margin-bottom: 10px; color: var(--text-main);">Predicted Attendance:</h4>';
        html += '<div style="display: flex; flex-direction: column; gap: 8px;">';
        
        let originalTotalAttended = 0;
        let originalTotalClasses = 0;
        let newTotalAttended = 0;
        let newTotalClasses = 0;

        subjectsData.forEach(s => {
            originalTotalAttended += s.attended;
            originalTotalClasses += s.total;
            
            const missedCount = missedClasses[s.name] || 0;
            if (missedCount > 0) {
                const newAttended = s.attended;
                const newTotal = s.total + missedCount;
                const newPerc = (newAttended / newTotal) * 100;
                const target = parseFloat(document.getElementById('target-attendance').value) || 75;
                const color = getPercentageColor(newPerc, target);
                
                newTotalAttended += newAttended;
                newTotalClasses += newTotal;

                const oldLabel = s.total > 0 ? `${((s.attended / s.total) * 100).toFixed(1)}%` : 'No classes yet';
                html += `<div class="period-item" style="padding: 10px;">
                    <div style="display:flex; flex-direction:column; gap: 2px;">
                        <span style="font-weight: 600; font-size: 0.9rem;">${s.name} <span style="color:var(--danger); font-size:0.8rem;">(-${missedCount} classes)</span></span>
                        <span style="color:var(--text-muted); font-size: 0.8rem;">Drops from ${oldLabel} → <span style="color:${color}; font-weight:700;">${newPerc.toFixed(1)}%</span></span>
                    </div>
                </div>`;
            } else {
                newTotalAttended += s.attended;
                newTotalClasses += s.total;
            }
        });
        
        const newOverall = newTotalClasses > 0 ? (newTotalAttended / newTotalClasses) * 100 : 0;
        const target = parseFloat(document.getElementById('target-attendance').value) || 75;
        const overallColor = getPercentageColor(newOverall, target);

        html += `</div>`;
        html += `<div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid rgba(255,255,255,0.1); text-align: center;">
            <p style="color:var(--text-muted); font-size: 0.9rem;">Overall Attendance will drop to:</p>
            <h2 style="color: ${overallColor}; margin: 5px 0;">${newOverall.toFixed(1)}%</h2>
        </div>`;

        document.getElementById('bunk-simulation-results').innerHTML = html;
        document.getElementById('bunk-simulation-results').style.display = 'block';
    });

});
