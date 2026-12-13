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

    // Counters
    let localAdsBlocked = 0;
    let localVodsUnlocked = 0;
    let extensionValid = true;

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
            sendMessage({ type: 'adBlocked', count: localAdsBlocked });
        }

        // VOD unlocked notification
        if (event.data.type === 'TWITCH_ADBLOCK_VOD_UNLOCKED') {
            localVodsUnlocked++;
            console.log('[TwitchAdBlocker Content] VOD unlocked! Total:', localVodsUnlocked);
            sendMessage({ type: 'vodUnlocked', count: localVodsUnlocked });
        }
    });

    // Broadcast settings to injected scripts
    function broadcastSettings(settings) {
        window.postMessage({
            type: 'TWITCH_ADBLOCK_SETTINGS',
            resources: { hlsJs: chrome.runtime.getURL('scripts/hls.min.js') },
            settings: {
                adBlockEnabled: settings.adBlockEnabled !== false,
                vodUnlockEnabled: settings.vodUnlockEnabled !== false,
                dvrEnabled: settings.dvrEnabled !== false,
                donationIconEnabled: settings.donationIconEnabled !== false
            }
        }, '*');
    }

    // Load initial settings and inject
    if (isExtensionValid()) {
        chrome.storage.local.get(['adBlockEnabled', 'vodUnlockEnabled', 'dvrEnabled', 'donationIconEnabled'], (result) => {
            // Sync to localStorage for synchronous access on next reload
            if (result.adBlockEnabled !== undefined) {
                safeSetLocalStorage('twAdBlockEnabled', result.adBlockEnabled);
            }
            if (result.dvrEnabled !== undefined) {
                safeSetLocalStorage('twDvrEnabled', result.dvrEnabled);
            }
            if (result.vodUnlockEnabled !== undefined) {
                safeSetLocalStorage('twVodUnlockEnabled', result.vodUnlockEnabled);
            }
            if (result.donationIconEnabled !== undefined) {
                safeSetLocalStorage('twDonationIconEnabled', result.donationIconEnabled);
            }
            
            // First broadcast to catch any instantly executing scripts
            broadcastSettings(result);

            // Listen for changes from the popup
            chrome.storage.onChanged.addListener((changes, namespace) => {
                if (namespace === 'local') {
                    let updated = false;
                    for (const key of Object.keys(changes)) {
                        if (['adBlockEnabled', 'vodUnlockEnabled', 'dvrEnabled', 'donationIconEnabled'].includes(key)) {
                            updated = true;
                        }
                    }
                    if (updated) {
                        if (typeof changes.adBlockEnabled !== 'undefined') {
                            safeSetLocalStorage('twAdBlockEnabled', changes.adBlockEnabled.newValue);
                        }
                        if (typeof changes.dvrEnabled !== 'undefined') {
                            safeSetLocalStorage('twDvrEnabled', changes.dvrEnabled.newValue);
                        }
                        if (typeof changes.vodUnlockEnabled !== 'undefined') {
                            safeSetLocalStorage('twVodUnlockEnabled', changes.vodUnlockEnabled.newValue);
                        }
                        if (typeof changes.donationIconEnabled !== 'undefined') {
                            safeSetLocalStorage('twDonationIconEnabled', changes.donationIconEnabled.newValue);
                        }
                        // Blend with existing unchanged settings
                        chrome.storage.local.get(['adBlockEnabled', 'vodUnlockEnabled', 'dvrEnabled', 'donationIconEnabled'], (latest) => {
                            broadcastSettings(latest);
                        });
                    }
                }
            });

            // Re-broadcast after a short delay to ensure scripts are fully attached
            setTimeout(() => broadcastSettings(result), 500);
            setTimeout(() => broadcastSettings(result), 2000);
        });
    }


    // Check for updates (only on main frame, not iframes)
    if (window === window.top && isExtensionValid()) {
        sendMessage({ type: 'checkUpdate' });
    }
})();
