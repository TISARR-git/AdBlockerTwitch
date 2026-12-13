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
    });
    networkRuleUpdate.catch(error => console.error('[TwitchAdBlocker] Network rules update failed:', error.message));
    return networkRuleUpdate;
}
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.adBlockEnabled) syncAdNetworkRules();
});
chrome.runtime.onInstalled.addListener(syncAdNetworkRules);
syncAdNetworkRules();
