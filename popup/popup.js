// Twitch AdBlocker Popup Script

// --- i18n Translations ---
const translations = {
    fr: {
        status_active: 'Actif',
        status_inactive: 'Inactif',
        toggle_adblock: 'Bloquer les pubs',
        toggle_vod: 'Débloquer les VODs',
        toggle_dvr: 'Bouton DVR (Retour arrière)',
        toggle_donation: 'Bouton de Don (Lecteur)',
        toggle_debug: 'Mode Debug (Logs)',
        debug_folder: 'Téléchargements/TwitchAdBlocker-Logs/',
        debug_export: '📥 Exporter',
        debug_clear: '🗑️ Vider',
        debug_logs_singular: '1 log enregistrée',
        debug_logs_plural: '{n} logs enregistrées',
        debug_recording: '🔴 Enregistrement actif',
        debug_exported: '✅ Enregistré : {file}',
        debug_empty: 'Aucune log à exporter.',
        debug_cleared: '🗑️ Logs vidées.',
        debug_export_error: '⚠️ Échec export : {err}',
        stat_ads: '🚫 Pubs bloquées',
        stat_vods: '🔓 VODs débloquées',
        donation_btn: '☕ Soutenir le projet',
        footer_msg: 'Pubs + VODs Sub-Only = Bye bye 👋',
        flag: 'FR',
        update_available: '🔥 Mise à jour disponible !',
        update_download: '📥 Télécharger',
        update_success: '✅ ZIP téléchargé ! Extrais-le pour remplacer l\'ancienne version.'
    },
    en: {
        status_active: 'Active',
        status_inactive: 'Inactive',
        toggle_adblock: 'Block ads',
        toggle_vod: 'Unlock VODs',
        toggle_dvr: 'DVR Button (Rewind)',
        toggle_donation: 'Donation Button (Player)',
        toggle_debug: 'Debug Mode (Logs)',
        debug_folder: 'Downloads/TwitchAdBlocker-Logs/',
        debug_export: '📥 Export',
        debug_clear: '🗑️ Clear',
        debug_logs_singular: '1 log recorded',
        debug_logs_plural: '{n} logs recorded',
        debug_recording: '🔴 Recording active',
        debug_exported: '✅ Saved: {file}',
        debug_empty: 'No logs to export.',
        debug_cleared: '🗑️ Logs cleared.',
        debug_export_error: '⚠️ Export failed: {err}',
        stat_ads: '🚫 Ads blocked',
        stat_vods: '🔓 VODs unlocked',
        donation_btn: '☕ Support the project',
        footer_msg: 'Ads + Sub-Only VODs = Bye bye 👋',
        flag: 'EN',
        update_available: '🔥 Update available!',
        update_download: '📥 Download',
        update_success: '✅ ZIP downloaded! Extract it to replace the old version.'
    }
};

let currentLang = 'fr';
let latestDebugState = { enabled: false, count: 0, unexported: 0 };

function formatDebugCountText(enabled, count) {
    const dict = translations[currentLang] || translations.fr;
    const n = Number(count) || 0;
    const countLabel = n === 1
        ? dict.debug_logs_singular
        : dict.debug_logs_plural.replace('{n}', String(n));
    return enabled ? `${dict.debug_recording} • ${countLabel}` : countLabel;
}

function applyLanguage(lang) {
    currentLang = lang;
    const dict = translations[lang] || translations.fr;

    // Update all data-i18n elements
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (dict[key]) {
            el.textContent = dict[key];
        }
    });

    // Update lang button flag
    const langBtn = document.getElementById('langBtn');
    if (langBtn) langBtn.textContent = dict.flag;

    // Update status text to match current state
    const statusIndicator = document.getElementById('statusIndicator');
    const statusText = document.getElementById('statusText');
    if (statusIndicator && statusText) {
        if (statusIndicator.classList.contains('inactive')) {
            statusText.textContent = dict.status_inactive;
        } else {
            statusText.textContent = dict.status_active;
        }
    }

    const debugLogCountEl = document.getElementById('debugLogCount');
    if (debugLogCountEl) {
        debugLogCountEl.textContent = formatDebugCountText(latestDebugState.enabled, latestDebugState.count);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const toggleAdBlock = document.getElementById('adblockToggle');
    const toggleVod = document.getElementById('vodToggle');
    const toggleDvr = document.getElementById('dvrToggle');
    const toggleDonation = document.getElementById('donationToggle');
    const toggleDebug = document.getElementById('debugToggle');
    const langBtn = document.getElementById('langBtn');

    const statusIndicator = document.getElementById('statusIndicator');
    const statusText = document.getElementById('statusText');
    const adsBlockedEl = document.getElementById('adsBlocked');
    const vodsUnlockedEl = document.getElementById('vodsUnlocked');

    // Debug panel elements
    const debugPanel = document.getElementById('debugPanel');
    const debugLogCountEl = document.getElementById('debugLogCount');
    const exportLogsBtn = document.getElementById('exportLogsBtn');
    const clearLogsBtn = document.getElementById('clearLogsBtn');
    const debugStatusMsg = document.getElementById('debugStatusMsg');

    // Update banner elements
    const updateBanner = document.getElementById('updateBanner');
    const updateVersionEl = document.getElementById('updateVersion');
    const updateBtn = document.getElementById('updateBtn');
    const updateSuccess = document.getElementById('updateSuccess');

    let updateDownloadUrl = null;
    let exportInFlight = false;

    function showDebugStatus(message, variant = '') {
        if (!debugStatusMsg) return;
        debugStatusMsg.textContent = message || '';
        debugStatusMsg.style.display = message ? 'block' : 'none';
        if (debugStatusMsg.classList) {
            debugStatusMsg.classList.remove('is-error', 'is-success');
            if (variant === 'error') debugStatusMsg.classList.add('is-error');
            if (variant === 'success') debugStatusMsg.classList.add('is-success');
        }
    }

    function updateDebugUI(debugEnabled, logCount, unexportedCount) {
        const enabled = debugEnabled === true;
        const count = Number(logCount) || 0;
        const unexported = Number(unexportedCount) || 0;
        latestDebugState = { enabled, count, unexported };

        if (debugPanel && debugPanel.style) {
            debugPanel.style.display = (enabled || count > 0) ? 'flex' : 'none';
        }
        if (debugLogCountEl) {
            debugLogCountEl.textContent = formatDebugCountText(enabled, count);
        }
        if (exportLogsBtn) {
            exportLogsBtn.disabled = exportInFlight || count === 0;
        }
        if (clearLogsBtn) {
            clearLogsBtn.disabled = exportInFlight || count === 0;
        }
    }

    function triggerBlobFallbackDownload(filename, text) {
        if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof document.createElement !== 'function') {
            return false;
        }
        try {
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            const basename = String(filename || 'twitch-adblocker-debug.log').split('/').pop();
            link.href = url;
            link.download = basename;
            link.click();
            setTimeout(() => {
                try { URL.revokeObjectURL(url); } catch {}
            }, 5000);
            return true;
        } catch {
            return false;
        }
    }

    function triggerDebugExport(isAuto = false) {
        if (exportInFlight) return;
        exportInFlight = true;
        updateDebugUI(latestDebugState.enabled, latestDebugState.count, latestDebugState.unexported);

        const dict = translations[currentLang] || translations.fr;
        chrome.runtime.sendMessage({ type: 'exportDebugLogs' }, (response) => {
            exportInFlight = false;
            if (chrome.runtime.lastError) {
                showDebugStatus(dict.debug_export_error.replace('{err}', chrome.runtime.lastError.message || 'runtime'), 'error');
                updateDebugUI(latestDebugState.enabled, latestDebugState.count, latestDebugState.unexported);
                return;
            }

            if (response && response.success) {
                showDebugStatus(dict.debug_exported.replace('{file}', response.filename || 'TwitchAdBlocker-Logs/'), 'success');
                updateDebugUI(latestDebugState.enabled, response.count ?? latestDebugState.count, 0);
                return;
            }

            if (response && response.fallbackText && triggerBlobFallbackDownload(response.filename, response.fallbackText)) {
                showDebugStatus(dict.debug_exported.replace('{file}', response.filename || 'debug.log'), 'success');
                updateDebugUI(latestDebugState.enabled, response.count ?? latestDebugState.count, 0);
                return;
            }

            if (response && response.empty) {
                if (!isAuto) showDebugStatus(dict.debug_empty);
            } else {
                const err = (response && response.error) ? response.error : 'unknown';
                showDebugStatus(dict.debug_export_error.replace('{err}', err), 'error');
            }
            updateDebugUI(latestDebugState.enabled, latestDebugState.count, latestDebugState.unexported);
        });
    }

    // Load current state
    function loadState() {
        chrome.runtime.sendMessage({ type: 'getState' }, (response) => {
            if (chrome.runtime.lastError) {
                console.log('Error:', chrome.runtime.lastError);
                return;
            }

            if (response) {
                if (toggleAdBlock) toggleAdBlock.checked = response.adBlockEnabled;
                if (toggleVod) toggleVod.checked = response.vodUnlockEnabled;
                if (toggleDvr) toggleDvr.checked = response.dvrEnabled;
                if (toggleDonation) toggleDonation.checked = response.donationIconEnabled;
                if (toggleDebug) toggleDebug.checked = response.debugEnabled === true;

                updateStatus(response.adBlockEnabled || response.vodUnlockEnabled || response.dvrEnabled);

                if (adsBlockedEl) {
                    adsBlockedEl.textContent = response.adsBlocked || 0;
                }
                if (vodsUnlockedEl) {
                    vodsUnlockedEl.textContent = response.vodsUnlocked || 0;
                }

                // Apply saved language
                if (response.lang && response.lang !== currentLang) {
                    applyLanguage(response.lang);
                }

                updateDebugUI(
                    response.debugEnabled === true,
                    response.debugLogCount || 0,
                    response.debugUnexportedCount || 0
                );
            }
        });
    }

    // Check for updates and show banner
    function checkAndShowUpdate() {
        chrome.runtime.sendMessage({ type: 'getUpdateInfo' }, (response) => {
            if (chrome.runtime.lastError) return;

            if (response && response.hasUpdate) {
                updateDownloadUrl = response.downloadUrl;
                if (updateVersionEl) updateVersionEl.textContent = 'v' + response.version;
                if (updateBanner) updateBanner.style.display = 'flex';
            }
        });
    }

    // Update status UI
    function updateStatus(anyEnabled) {
        const dict = translations[currentLang] || translations.fr;
        if (statusIndicator) {
            if (anyEnabled) {
                statusIndicator.classList.remove('inactive');
                statusIndicator.classList.add('active');
            } else {
                statusIndicator.classList.remove('active');
                statusIndicator.classList.add('inactive');
            }
        }
        if (statusText) {
            statusText.textContent = anyEnabled ? dict.status_active : dict.status_inactive;
        }
    }

    // Handle toggle changes
    function saveSettings(options = {}) {
        const prevDebugEnabled = latestDebugState.enabled;
        const nextDebugEnabled = toggleDebug ? toggleDebug.checked : false;
        const settings = {
            adBlockEnabled: toggleAdBlock ? toggleAdBlock.checked : true,
            vodUnlockEnabled: toggleVod ? toggleVod.checked : true,
            dvrEnabled: toggleDvr ? toggleDvr.checked : true,
            donationIconEnabled: toggleDonation ? toggleDonation.checked : true,
            debugEnabled: nextDebugEnabled
        };
        chrome.runtime.sendMessage({ type: 'setState', ...settings }, (res) => {
            updateStatus(settings.adBlockEnabled || settings.vodUnlockEnabled || settings.dvrEnabled);
            const nextCount = (res && typeof res.debugLogCount === 'number') ? res.debugLogCount : latestDebugState.count;
            const nextUnexported = (res && typeof res.debugUnexportedCount === 'number') ? res.debugUnexportedCount : latestDebugState.unexported;
            updateDebugUI(nextDebugEnabled, nextCount, nextUnexported);

            if (options.fromDebugToggle) {
                if (!prevDebugEnabled && nextDebugEnabled) {
                    showDebugStatus('');
                } else if (prevDebugEnabled && !nextDebugEnabled && nextUnexported > 0) {
                    triggerDebugExport(true);
                }
            }
        });
    }

    if (toggleAdBlock) toggleAdBlock.addEventListener('change', () => saveSettings());
    if (toggleVod) toggleVod.addEventListener('change', () => saveSettings());
    if (toggleDvr) toggleDvr.addEventListener('change', () => saveSettings());
    if (toggleDonation) toggleDonation.addEventListener('change', () => saveSettings());
    if (toggleDebug) toggleDebug.addEventListener('change', () => saveSettings({ fromDebugToggle: true }));

    if (exportLogsBtn) {
        exportLogsBtn.addEventListener('click', () => triggerDebugExport(false));
    }

    if (clearLogsBtn) {
        clearLogsBtn.addEventListener('click', () => {
            const dict = translations[currentLang] || translations.fr;
            chrome.runtime.sendMessage({ type: 'clearDebugLogs' }, (response) => {
                if (chrome.runtime.lastError || !response || !response.success) return;
                updateDebugUI(latestDebugState.enabled, 0, 0);
                showDebugStatus(dict.debug_cleared);
            });
        });
    }

    // Language toggle
    if (langBtn) {
        langBtn.addEventListener('click', () => {
            const newLang = currentLang === 'fr' ? 'en' : 'fr';
            applyLanguage(newLang);
            chrome.runtime.sendMessage({ type: 'setState', lang: newLang });
        });
    }

    // Download update button
    if (updateBtn) {
        updateBtn.addEventListener('click', () => {
            if (!updateDownloadUrl) return;
            updateBtn.disabled = true;
            updateBtn.style.opacity = '0.5';

            chrome.runtime.sendMessage({ type: 'downloadUpdate', url: updateDownloadUrl }, (response) => {
                if (response && response.success) {
                    updateBtn.style.display = 'none';
                    if (updateSuccess) updateSuccess.style.display = 'block';
                } else {
                    // Fallback: open in new tab
                    window.open(updateDownloadUrl, '_blank');
                    updateBtn.disabled = false;
                    updateBtn.style.opacity = '1';
                }
            });
        });
    }

    // Initial load
    loadState();

    // Check for updates (always check when popup opens, or when opened via ?update=true)
    checkAndShowUpdate();

    // Refresh stats periodically
    setInterval(loadState, 2000);
});
