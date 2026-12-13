const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const code = fs.readFileSync(path.join(__dirname, '../scripts/ad-surfaces.js'), 'utf8');

test('outstream media is paused and hidden, while the live player and original style are preserved', () => {
    let paused = 0;
    let message;
    const video = {pause: () => paused++};
    let display = 'grid', priority = 'important';
    const ad = {tagName: 'DIV', isConnected: true, parentElement: null,
        querySelector: () => null, querySelectorAll: () => [video],
        style: {getPropertyValue: () => display, getPropertyPriority: () => priority,
            setProperty: (name, value, strength) => {display=value; priority=strength;},
            removeProperty: () => {display='';priority='';}}
    };
    const control = {closest: () => null, parentElement: ad};
    const liveControl = {closest: () => ({}), get parentElement() {throw Error('live player must not be traversed');}};
    const window = {addEventListener: (name, fn) => {message=fn;}};
    const document = {documentElement: {}, body: {}, querySelectorAll: () => [control, liveControl], addEventListener() {}};
    vm.runInNewContext(code, {window, document, Map, queueMicrotask,
        MutationObserver: class {observe() {}}});
    assert.equal(paused, 1);
    assert.equal(display, 'none');
    message({source: window, data: {type:'TWITCH_ADBLOCK_SETTINGS',settings:{adBlockEnabled:false}}});
    assert.equal(display, 'grid');
    assert.equal(priority, 'important');
});
