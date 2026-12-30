// Twitch AdBlocker - Content Script
// Settings and diagnostics bridge. MAIN scripts are loaded by the manifest.

(function () {
    'use strict';

    // Check if we're on a Twitch page
    if (!window.location.hostname.includes('twitch.tv')) {
        return;
    }

    // Prevent double injection
    if (window.twitchAdBlockContentInjected) {
        return;
    }
    window.twitchAdBlockContentInjected = true;

    console.log('[TwitchAdBlocker Content] Starting...');

    // Counters & local cached state
    let localAdsBlocked = 0;
    let localVodsUnlocked = 0;
    let localDebugEnabled = false;
    let extensionValid = true;
    const SETTING_KEYS = ['adBlockEnabled', 'vodUnlockEnabled', 'dvrEnabled', 'donationIconEnabled', 'debugEnabled'];

    function relayContentDebugLog(level, message) {
        if (!localDebugEnabled) return;
        sendMessage({
            type: 'appendDebugLogs',
            entries: [{
                ts: Date.now(),
                level: level || 'info',
                source: 'content',
                route: window.location ? (window.location.pathname || '/') : '',
                msg: message
            }]
        });
    }

    // Check if extension context is valid
    function isExtensionValid() {
        try {
            return chrome.runtime && chrome.runtime.id;
        } catch (e) {
            return false;
        }
    }

    // Safe localStorage access for sandboxed iframes
    function safeSetLocalStorage(key, value) {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(key, value);
            }
        } catch (e) {
            // Silently ignore SecurityError or QuotaExceededError in restricted iframes
        }
    }

    // Safe message sending
    function sendMessage(message, callback) {
        if (!extensionValid || !isExtensionValid()) {
            extensionValid = false;
            if (callback) callback({ success: false, error: 'Extension not valid' });
            return;
        }

        try {
            chrome.runtime.sendMessage(message, (response) => {
                const lastError = chrome.runtime.lastError;
                if (lastError) {
                    if (lastError.message && lastError.message.includes('Extension context invalidated')) {
                        extensionValid = false;
                    }
                    if (callback) callback({ success: false, error: lastError.message });
                } else if (callback) {
                    callback(response);
                }
            });
        } catch (e) {
            if (e.message && e.message.includes('Extension context invalidated')) {
                extensionValid = false;
            }
            if (callback) callback({ success: false, error: e.message });
        }
    }

    // Listen for messages from the injected scripts
    window.addEventListener('message', (event) => {
        if (event.source !== window) return;
        if (!event.data) return;

        // Ad blocked notification
        if (event.data.type === 'TWITCH_ADBLOCK_AD_BLOCKED') {
            localAdsBlocked++;
            console.log('[TwitchAdBlocker Content] Ad blocked! Total:', localAdsBlocked);
            relayContentDebugLog('info', `[TwitchAdBlocker Content] Ad blocked (page total=${localAdsBlocked})`);
            sendMessage({ type: 'adBlocked', count: localAdsBlocked });
        }

        // VOD unlocked notification
        if (event.data.type === 'TWITCH_ADBLOCK_VOD_UNLOCKED') {
            localVodsUnlocked++;
            console.log('[TwitchAdBlocker Content] VOD unlocked! Total:', localVodsUnlocked);
            relayContentDebugLog('info', `[TwitchAdBlocker Content] VOD unlocked (page total=${localVodsUnlocked})`);
            sendMessage({ type: 'vodUnlocked', count: localVodsUnlocked });
        }

        // Batched debug logs from MAIN world scripts / patched worker
        if (event.data.type === 'TWITCH_ADBLOCK_DEBUG_LOGS') {
            if (localDebugEnabled && Array.isArray(event.data.entries) && event.data.entries.length > 0) {
                sendMessage({
                    type: 'appendDebugLogs',
                    entries: event.data.entries
                });
            }
        }
    });

    // Broadcast settings to injected scripts
    function broadcastSettings(settings) {
        localDebugEnabled = settings.debugEnabled === true;
        window.postMessage({
            type: 'TWITCH_ADBLOCK_SETTINGS',
            resources: { hlsJs: chrome.runtime.getURL('scripts/hls.min.js') },
            settings: {
                adBlockEnabled: settings.adBlockEnabled !== false,
                vodUnlockEnabled: settings.vodUnlockEnabled !== false,
                dvrEnabled: settings.dvrEnabled !== false,
                donationIconEnabled: settings.donationIconEnabled !== false,
                debugEnabled: localDebugEnabled
            }
        }, '*');
    }

    function syncSettingsToLocalStorage(settings) {
        if (settings.adBlockEnabled !== undefined) {
            safeSetLocalStorage('twAdBlockEnabled', settings.adBlockEnabled);
        }
        if (settings.dvrEnabled !== undefined) {
            safeSetLocalStorage('twDvrEnabled', settings.dvrEnabled);
        }
        if (settings.vodUnlockEnabled !== undefined) {
            safeSetLocalStorage('twVodUnlockEnabled', settings.vodUnlockEnabled);
        }
        if (settings.donationIconEnabled !== undefined) {
            safeSetLocalStorage('twDonationIconEnabled', settings.donationIconEnabled);
        }
        if (settings.debugEnabled !== undefined) {
            safeSetLocalStorage('twDebug', String(settings.debugEnabled === true));
        }
    }

    // Load initial settings and inject
    if (isExtensionValid()) {
        chrome.storage.local.get(SETTING_KEYS, (result) => {
            let latestSettings = Object.assign({}, result);
            // Sync to localStorage for synchronous access on next reload
            syncSettingsToLocalStorage(latestSettings);

            // First broadcast to catch any instantly executing scripts
            broadcastSettings(latestSettings);
            if (localDebugEnabled) {
                relayContentDebugLog('info', `[TwitchAdBlocker Content] Attached on ${window.location.pathname || '/'} (topFrame=${window === window.top})`);
            }

            // Listen for changes from the popup
            chrome.storage.onChanged.addListener((changes, namespace) => {
                if (namespace === 'local') {
                    let updated = false;
                    const changedValues = {};
                    for (const key of Object.keys(changes)) {
                        if (SETTING_KEYS.includes(key)) {
                            updated = true;
                            changedValues[key] = changes[key].newValue;
                        }
                    }
                    if (updated) {
                        syncSettingsToLocalStorage(changedValues);
                        // Blend with existing unchanged settings
                        chrome.storage.local.get(SETTING_KEYS, (latest) => {
                            latestSettings = Object.assign({}, latest);
                            broadcastSettings(latestSettings);
                        });
                    }
                }
            });

            // Re-broadcast after a short delay to ensure scripts are fully attached
            setTimeout(() => broadcastSettings(latestSettings), 500);
            setTimeout(() => broadcastSettings(latestSettings), 2000);
        });
    }


    // Check for updates (only on main frame, not iframes)
    if (window === window.top && isExtensionValid()) {
        sendMessage({ type: 'checkUpdate' });
    }
})();
