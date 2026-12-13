const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('ad endpoint rules follow persisted off setting and latest rapid toggle', async () => {
    let enabled = false;
    let onChange;
    const updates = [];
    const ctx = vm.createContext({console, chrome:{
        storage:{local:{get:async () => ({adBlockEnabled:enabled})},onChanged:{addListener:fn => onChange=fn}},
        runtime:{onInstalled:{addListener() {}}},
        declarativeNetRequest:{updateEnabledRulesets:async options => updates.push(options)}
    }});
    vm.runInContext(read('scripts/network-rules.js'),ctx);
    await vm.runInContext('networkRuleUpdate',ctx);
    assert.equal(updates[0].disableRulesetIds[0], 'twitch_ad_endpoints');
    enabled = true;
    onChange({adBlockEnabled:{newValue:true}},'local');
    enabled = false;
    onChange({adBlockEnabled:{newValue:false}},'local');
    await vm.runInContext('networkRuleUpdate',ctx);
    assert.equal(updates.at(-1).disableRulesetIds[0], 'twitch_ad_endpoints');
    enabled = true;
    onChange({adBlockEnabled:{newValue:true}},'local');
    await vm.runInContext('networkRuleUpdate',ctx);
    assert.equal(updates.at(-1).enableRulesetIds[0], 'twitch_ad_endpoints');
});

test('network rule targets the observed ad endpoint without blocking Twitch navigation or video CDNs', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const resource = manifest.declarative_net_request.rule_resources[0];
    const rules = JSON.parse(read(resource.path));
    assert.ok(manifest.permissions.includes('declarativeNetRequest'));
    assert.equal(resource.enabled, true);
    assert.deepEqual(rules[0].condition.requestDomains, ['edge.ads.twitch.tv']);
    assert.deepEqual(rules[0].condition.initiatorDomains, ['twitch.tv']);
    assert.ok(!rules[0].condition.resourceTypes.includes('main_frame'));
});
