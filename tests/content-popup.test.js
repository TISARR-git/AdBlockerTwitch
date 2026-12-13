const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'content.js'), 'utf8');
const popupSource = fs.readFileSync(path.join(__dirname, '..', 'popup', 'popup.js'), 'utf8');

// ==========================================
// BUG-04 & BUG-14: scripts/content.js Tests
// ==========================================

test('BUG-04: content.js safeSetLocalStorage does not throw on sandboxed SecurityError', () => {
    let broadcastReceived = null;

    // Simulate sandboxed window where accessing localStorage throws SecurityError
    const context = vm.createContext({
        window: {
            get localStorage() {
                const err = new Error('Access is denied for this document.');
                err.name = 'SecurityError';
                throw err;
            },
            addEventListener: () => {},
            postMessage: (msg) => {
                if (msg && msg.type === 'TWITCH_ADBLOCK_SETTINGS') {
                    broadcastReceived = msg;
                }
            },
            location: { hostname: 'www.twitch.tv', pathname: '/', href: 'https://www.twitch.tv/' },
            top: {}
        },
        document: {
            getElementById: () => null,
            createElement: () => ({ setAttribute: () => {} }),
            head: { appendChild: () => {} },
            documentElement: { appendChild: () => {} },
            readyState: 'complete'
        },
        chrome: {
            runtime: {
                id: 'dummy-id',
                lastError: null,
                sendMessage: (msg, cb) => cb && cb({ success: true }),
                getURL: (s) => `chrome-extension://dummy-id/${s}`
            },
            storage: {
                local: {
                    get: (keys, cb) => cb({
                        adBlockEnabled: true,
                        vodUnlockEnabled: true,
                        dvrEnabled: true,
                        donationIconEnabled: true
                    }),
                    set: (obj, cb) => cb && cb()
                },
                onChanged: {
                    addListener: (listener) => {
                        // Trigger a change to verify safeSetLocalStorage inside onChanged listener
                        listener({
                            dvrEnabled: { newValue: false }
                        }, 'local');
                    }
                }
            }
        },
        console: { log: () => {} },
        setTimeout: (fn) => fn(),
        clearTimeout: () => {}
    });
    context.window.top = context.window; // Main frame

    assert.doesNotThrow(() => {
        vm.runInContext(contentSource, context);
    }, 'content.js must not throw SecurityError in sandboxed iframe environment');

    assert.ok(broadcastReceived, 'Settings must still be broadcasted via postMessage despite localStorage denial');
    assert.equal(broadcastReceived.settings.adBlockEnabled, true);
    assert.equal(broadcastReceived.settings.dvrEnabled, true);
});

test('BUG-14: content.js sendMessage preserves extensionValid on transient Service Worker disconnection', () => {
    // Extract sendMessage or execute instrumented content.js to check extensionValid state
    let runtimeLastError = null;

    const context = vm.createContext({
        window: {
            localStorage: { getItem: () => null, setItem: () => {} },
            addEventListener: () => {},
            postMessage: () => {},
            location: { hostname: 'www.twitch.tv', pathname: '/', href: 'https://www.twitch.tv/' },
            top: {}
        },
        document: {
            getElementById: () => null,
            createElement: () => ({ setAttribute: () => {} }),
            head: { appendChild: () => {} },
            documentElement: { appendChild: () => {} },
            readyState: 'complete'
        },
        chrome: {
            runtime: {
                id: 'dummy-id',
                get lastError() { return runtimeLastError; },
                sendMessage: (msg, cb) => {
                    if (cb) cb();
                },
                getURL: (s) => `chrome-extension://dummy-id/${s}`
            },
            storage: {
                local: {
                    get: (keys, cb) => cb({}),
                    set: (obj, cb) => cb && cb()
                },
                onChanged: { addListener: () => {} }
            }
        },
        console: { log: () => {} },
        setTimeout: () => {},
        clearTimeout: () => {}
    });
    context.window.top = context.window;

    // Instrument content.js to export sendMessage and extensionValid getter
    const instrumented = contentSource.replace(
        'function sendMessage(message, callback) {',
        'window.__testSendMessage = sendMessage; window.__isExtensionValid = () => extensionValid; function sendMessage(message, callback) {'
    );

    vm.runInContext(instrumented, context);
    const sendMessage = context.window.__testSendMessage;
    const isExtensionValid = context.window.__isExtensionValid;

    assert.equal(isExtensionValid(), true, 'Initial state: extensionValid should be true');

    // 1. Simulate transient Service Worker wake-up / connection error
    runtimeLastError = { message: 'Could not establish connection. Receiving end does not exist.' };
    let callbackResult = null;
    sendMessage({ type: 'adBlocked' }, (res) => { callbackResult = res; });

    assert.equal(callbackResult.success, false);
    assert.equal(callbackResult.error, 'Could not establish connection. Receiving end does not exist.');
    assert.equal(isExtensionValid(), true, 'extensionValid MUST remain true on transient SW disconnect');

    // 2. Simulate permanent extension context invalidation
    runtimeLastError = { message: 'Extension context invalidated.' };
    sendMessage({ type: 'adBlocked' }, (res) => { callbackResult = res; });

    assert.equal(isExtensionValid(), false, 'extensionValid MUST become false ONLY when context is invalidated');

    // 3. Subsequent message attempts fail fast without sending
    let sentToChrome = false;
    context.chrome.runtime.sendMessage = () => { sentToChrome = true; };
    sendMessage({ type: 'adBlocked' }, (res) => { callbackResult = res; });

    assert.equal(sentToChrome, false, 'Should not call chrome.runtime.sendMessage when invalid');
    assert.equal(callbackResult.error, 'Extension not valid');
});

// ==========================================
// BUG-13: popup/popup.js Tests
// ==========================================

test('BUG-13: popup.js defensively handles null/missing DOM elements without throwing TypeError', () => {
    // Missing adsBlockedEl, statusIndicator, and other optional elements
    class MockElement {
        constructor(id) {
            this.id = id;
            this.textContent = '';
            this.checked = false;
            this.style = {};
            this.classList = {
                add: () => {},
                remove: () => {},
                contains: () => false
            };
            this.listeners = {};
        }
        addEventListener(event, fn) {
            this.listeners[event] = fn;
        }
    }

    const elements = new Map();
    // Only register toggles, deliberately omitting adsBlockedEl, vodsUnlockedEl, statusIndicator, statusText
    elements.set('toggle-adblock', new MockElement('toggle-adblock'));
    elements.set('toggle-vod', new MockElement('toggle-vod'));
    elements.set('toggle-dvr', new MockElement('toggle-dvr'));
    elements.set('toggle-donation', new MockElement('toggle-donation'));

    let domLoadedCb = null;
    const context = vm.createContext({
        window: {
            open: () => {},
            addEventListener: () => {},
            close: () => {}
        },
        document: {
            getElementById: (id) => elements.get(id) || null,
            querySelectorAll: () => [],
            addEventListener: (event, cb) => {
                if (event === 'DOMContentLoaded') domLoadedCb = cb;
            }
        },
        chrome: {
            runtime: {
                sendMessage: (msg, cb) => {
                    if (msg.type === 'getState') {
                        cb({
                            adBlockEnabled: true,
                            vodUnlockEnabled: true,
                            dvrEnabled: false,
                            donationIconEnabled: true,
                            adsBlocked: 42,
                            vodsUnlocked: 3,
                            lang: 'en'
                        });
                    } else if (msg.type === 'getUpdateInfo') {
                        cb({ hasUpdate: false });
                    }
                },
                lastError: null
            },
            storage: {
                local: {
                    get: (keys, cb) => cb({}),
                    set: (obj, cb) => cb && cb()
                }
            }
        },
        console: { log: () => {} },
        setInterval: () => 0,
        clearInterval: () => {},
        setTimeout: () => 0,
        clearTimeout: () => {}
    });

    // Instrument to expose loadState and updateStatus
    const instrumentedPopup = popupSource.replace(
        'loadState();',
        'window.__testPopup = { loadState, updateStatus, checkAndShowUpdate }; loadState();'
    );

    assert.doesNotThrow(() => {
        vm.runInContext(instrumentedPopup, context);
        if (domLoadedCb) domLoadedCb();
    }, 'Initial popup script load must not throw with missing DOM elements');

    const { loadState, updateStatus, checkAndShowUpdate } = context.window.__testPopup;

    assert.doesNotThrow(() => {
        loadState();
    }, 'loadState() must safely execute when adsBlockedEl / vodsUnlockedEl are null');

    assert.doesNotThrow(() => {
        updateStatus(true);
        updateStatus(false);
    }, 'updateStatus() must safely execute when statusIndicator / statusText are null');

    assert.doesNotThrow(() => {
        checkAndShowUpdate();
    }, 'checkAndShowUpdate() must safely execute when updateBanner / updateVersionEl are null');
});
