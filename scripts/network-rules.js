// Keep the dedicated Twitch ad endpoint rules in sync with the popup setting.
// Serialize updates and read the latest setting inside each queued operation.
let networkRuleUpdate = Promise.resolve();
function syncAdNetworkRules() {
    networkRuleUpdate = networkRuleUpdate.catch(() => {}).then(async () => {
        const {adBlockEnabled} = await chrome.storage.local.get('adBlockEnabled');
        const enabled = adBlockEnabled !== false;
        await chrome.declarativeNetRequest.updateEnabledRulesets({
            enableRulesetIds: enabled ? ['twitch_ad_endpoints'] : [],
            disableRulesetIds: enabled ? [] : ['twitch_ad_endpoints']
        });
        if (typeof globalThis !== 'undefined' && typeof globalThis.__twitchBgDebugLog === 'function') {
            globalThis.__twitchBgDebugLog('info', `[NetworkRules] twitch_ad_endpoints ${enabled ? 'enabled' : 'disabled'}`, { source: 'network-rules' });
        }
    });
    networkRuleUpdate.catch(error => {
        console.error('[TwitchAdBlocker] Network rules update failed:', error.message);
        if (typeof globalThis !== 'undefined' && typeof globalThis.__twitchBgDebugLog === 'function') {
            globalThis.__twitchBgDebugLog('error', `[NetworkRules] Update failed: ${error.message}`, { source: 'network-rules' });
        }
    });
    return networkRuleUpdate;
}
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.adBlockEnabled) syncAdNetworkRules();
});
chrome.runtime.onInstalled.addListener(syncAdNetworkRules);
syncAdNetworkRules();
