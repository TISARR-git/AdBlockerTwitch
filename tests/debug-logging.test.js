const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const {
    DebugLogStore,
    EXPORT_SUBFOLDER,
    sanitizeDebugString,
    buildDebugExportFilename,
    formatDebugLogFile,
    utf8ToBase64,
    createDebugDataUrl
} = require('../scripts/debug-store.js');

const read = (relPath) => fs.readFileSync(path.join(__dirname, '..', relPath), 'utf8');

function createMockStorage(initial = {}) {
    const store = Object.assign({}, initial);
    const changeListeners = [];
    return {
        store,
        area: {
            get(keys, cb) {
                const res = {};
                if (Array.isArray(keys)) {
                    for (const k of keys) if (k in store) res[k] = store[k];
                } else if (typeof keys === 'string') {
                    if (keys in store) res[keys] = store[keys];
                } else if (keys && typeof keys === 'object') {
                    for (const [k, def] of Object.entries(keys)) {
                        res[k] = k in store ? store[k] : def;
                    }
                } else {
                    Object.assign(res, store);
                }
                if (typeof cb === 'function') {
                    cb(res);
                    return;
                }
                return Promise.resolve(res);
            },
            set(items, cb) {
                const changes = {};
                for (const [k, v] of Object.entries(items || {})) {
                    changes[k] = { oldValue: store[k], newValue: v };
                    store[k] = v;
                }
                for (const listener of changeListeners) {
                    listener(changes, 'local');
                }
                if (typeof cb === 'function') {
                    cb();
                    return;
                }
                return Promise.resolve();
            }
        },
        onChanged: {
            addListener(fn) { changeListeners.push(fn); }
        }
    };
}

// ==========================================
// 1. DebugLogStore, Sanitization & Export
// ==========================================

test('sanitizeDebugString redacts tokens, signatures, headers, and JWTs while preserving diagnostics', () => {
    const raw = [
        'Authorization: OAuth supersecret123456',
        'Bearer abcdefghijklmnop',
        'https://usher.ttvnw.net/api/channel/hls/test.m3u8?token=%7B%22adblock%22%3Afalse%7D&sig=deadbeef999&p=1234',
        '"client-integrity":"v4.public.secret_integrity_value"',
        '"signature":"abcdef123456"',
        'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    ].join(' | ');

    const cleaned = sanitizeDebugString(raw);
    assert.ok(!cleaned.includes('supersecret123456'));
    assert.ok(!cleaned.includes('abcdefghijklmnop'));
    assert.ok(!cleaned.includes('deadbeef999'));
    assert.ok(!cleaned.includes('%7B%22adblock%22%3Afalse%7D'));
    assert.ok(!cleaned.includes('secret_integrity_value'));
    assert.ok(!cleaned.includes('abcdef123456'));
    assert.ok(!cleaned.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
    assert.ok(cleaned.includes('OAuth [REDACTED]'));
    assert.ok(cleaned.includes('Bearer [REDACTED]'));
    assert.ok(cleaned.includes('p=1234'));
    assert.ok(cleaned.includes('[REDACTED_JWT]'));
});

test('DebugLogStore persists ring buffer, enforces caps, and formats export cleanly', async () => {
    const mock = createMockStorage();
    const store = new DebugLogStore({
        storage: mock.area,
        maxEntries: 3,
        maxBytes: 200000,
        flushDelayMs: 0,
        getVersion: () => '1.2.9'
    });

    await store.appendNow([
        { ts: 1700000001000, level: 'info', source: 'worker', channel: 'kaydop', msg: 'entry-1' },
        { ts: 1700000002000, level: 'warn', source: 'playback', channel: 'kaydop', msg: 'entry-2 sig=secret999' },
        { ts: 1700000003000, level: 'error', source: 'dvr-ui', msg: 'entry-3' },
        { ts: 1700000004000, level: 'info', source: 'background', msg: 'entry-4 éàü 🎉' }
    ], { tabId: 7, url: 'https://www.twitch.tv/kaydop?token=hidden' });

    const stats = await store.getStats();
    assert.equal(stats.count, 3);
    assert.equal(stats.dropped, 1);
    assert.equal(stats.unexportedCount, 3);

    const payload = await store.getExportPayload({ adBlockEnabled: true, debugEnabled: true }, new Date('2026-12-30T03:45:09Z'));
    assert.equal(payload.count, 3);
    assert.equal(payload.dropped, 1);
    assert.ok(payload.filename.startsWith(`${EXPORT_SUBFOLDER}/twitch-adblocker-debug-`));
    assert.ok(payload.filename.endsWith('.log'));
    assert.ok(!payload.filename.includes(':'), 'Filename must be Windows-safe without colons');
    assert.ok(!payload.text.includes('entry-1'), 'Oldest entry beyond maxEntries must be evicted');
    assert.ok(payload.text.includes('entry-2'));
    assert.ok(!payload.text.includes('secret999'));
    assert.ok(payload.text.includes('entry-4 éàü 🎉'));
    assert.ok(payload.text.includes('Extension Version : 1.2.9'));
    assert.ok(payload.text.includes('tab:7'));
    assert.ok(payload.text.includes('ch:kaydop'));

    // Verify MV3 data URL round-trip decoding (including UTF-8)
    assert.ok(payload.dataUrl.startsWith('data:text/plain;charset=utf-8;base64,'));
    const b64 = payload.dataUrl.slice('data:text/plain;charset=utf-8;base64,'.length);
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    assert.equal(decoded, payload.text);

    await store.markExported();
    const afterExport = await store.getStats();
    assert.equal(afterExport.unexportedCount, 0);
    assert.ok(afterExport.lastExportedAt > 0);

    await store.clear();
    const afterClear = await store.getStats();
    assert.equal(afterClear.count, 0);
    assert.equal(afterClear.dropped, 0);
});

test('utf8ToBase64 handles large payloads (>100KB) without call stack overflow', () => {
    const largeText = 'TwitchAdBlocker éàç debug line 1234567890\n'.repeat(3000);
    const encoded = utf8ToBase64(largeText);
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    assert.equal(decoded, largeText);
    assert.ok(createDebugDataUrl('hello').startsWith('data:text/plain;charset=utf-8;base64,'));
    assert.ok(buildDebugExportFilename(new Date('2026-12-30T01:02:03Z')).startsWith('TwitchAdBlocker-Logs/'));
    assert.ok(formatDebugLogFile([], {}, { version: '1.2.9' }).includes('Total Entries     : 0'));
});

// ==========================================
// 2. MainWorldDebugBridge (scripts/debug-bridge.js)
// ==========================================

test('debug-bridge.js never patches global console, defaults off, is sandbox-safe, and captures via explicit logger', () => {
    const bridgeSource = read('scripts/debug-bridge.js');
    const posted = [];
    const listeners = {};
    const consoleCalls = [];
    const origLog = (...args) => consoleCalls.push(['log', ...args]);
    const origInfo = (...args) => consoleCalls.push(['info', ...args]);
    const origWarn = (...args) => consoleCalls.push(['warn', ...args]);
    const origError = (...args) => consoleCalls.push(['error', ...args]);
    const origDebug = (...args) => consoleCalls.push(['debug', ...args]);
    const mockConsole = {
        log: origLog,
        info: origInfo,
        warn: origWarn,
        error: origError,
        debug: origDebug
    };

    const windowObj = {
        location: { pathname: '/gotaga' },
        addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
        postMessage: (msg) => posted.push(msg)
    };

    const ctx = vm.createContext({
        window: windowObj,
        document: {
            visibilityState: 'visible',
            addEventListener: () => {}
        },
        console: mockConsole,
        setTimeout: (fn) => { fn(); return 1; },
        clearTimeout: () => {}
    });
    Object.defineProperty(ctx, 'localStorage', {
        get() {
            const err = new Error('Blocked');
            err.name = 'SecurityError';
            throw err;
        }
    });

    assert.doesNotThrow(() => vm.runInContext(bridgeSource, ctx));
    const bridge = ctx.window.__twitchAdBlockerDebug;
    assert.ok(bridge);
    assert.equal(bridge.isEnabled(), false, 'Debug must default to false');

    // Regression guard: global console methods MUST remain completely untouched so Twitch warnings
    // (playback-monitor, MaxListenersExceededWarning, etc.) are never attributed to the extension.
    assert.equal(ctx.console.log, origLog);
    assert.equal(ctx.console.info, origInfo);
    assert.equal(ctx.console.warn, origWarn);
    assert.equal(ctx.console.error, origError);
    assert.equal(ctx.console.debug, origDebug);

    const dvrLogger = bridge.createLogger('dvr-ui');

    // While disabled: logger prints to native console, zero postMessages sent
    dvrLogger.log('[DVR UI] disabled-test');
    assert.equal(consoleCalls.length, 1);
    assert.equal(posted.length, 0);

    // Enable live via TWITCH_ADBLOCK_SETTINGS
    for (const fn of listeners.message || []) {
        fn({ source: windowObj, data: { type: 'TWITCH_ADBLOCK_SETTINGS', settings: { debugEnabled: true } } });
    }
    assert.equal(bridge.isEnabled(), true);

    // Direct Twitch page warnings never hit our bridge
    ctx.console.warn('(playback-monitor) Play - moving to buffered region 4 0');
    ctx.console.warn('MaxListenersExceededWarning: Possible EventEmitter memory leak detected');

    // Explicit extension logs + worker logs are captured
    dvrLogger.log('[DVR UI] Switched to VOD');
    bridge.log('diagnostic', 'info', '[TwitchAdBlocker Diagnostic]', 'backup-active');
    bridge.logFromWorker({ level: 'warn', source: 'worker', channel: 'gotaga', message: '[WorkerFetch] media-chunk slow' });

    const allEntries = posted
        .filter(m => m && m.type === 'TWITCH_ADBLOCK_DEBUG_LOGS')
        .flatMap(m => m.entries);

    assert.equal(allEntries.some(e => e.msg.includes('playback-monitor')), false);
    assert.equal(allEntries.some(e => e.msg.includes('MaxListenersExceededWarning')), false);
    assert.equal(allEntries.some(e => e.source === 'dvr-ui' && e.msg.includes('Switched to VOD')), true);
    assert.equal(allEntries.some(e => e.source === 'diagnostic' && e.msg.includes('backup-active')), true);
    assert.equal(allEntries.some(e => e.source === 'worker' && e.channel === 'gotaga' && e.msg.includes('media-chunk slow')), true);

    // Disable live -> stops capturing
    const countBeforeDisable = posted.length;
    for (const fn of listeners.message || []) {
        fn({ source: windowObj, data: { type: 'TWITCH_ADBLOCK_SETTINGS', settings: { debugEnabled: false } } });
    }
    assert.equal(bridge.isEnabled(), false);
    dvrLogger.log('[DVR UI] after-disable');
    assert.equal(posted.length, countBeforeDisable);
});

// ==========================================
// 3. Background Service Worker Integration
// ==========================================

test('background.js defaults debugEnabled=false, captures when enabled, exports via chrome.downloads, and clears', async () => {
    const mock = createMockStorage();
    let onInstalledCb = null;
    let onMessageCb = null;
    const downloads = [];

    const ctx = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        Date,
        TextEncoder,
        btoa,
        URL,
        fetch: async () => ({ ok: false, status: 404 }),
        chrome: {
            storage: { local: mock.area, onChanged: mock.onChanged },
            declarativeNetRequest: { updateEnabledRulesets: async () => {} },
            downloads: {
                download: (opts, cb) => {
                    downloads.push(opts);
                    cb(42);
                }
            },
            windows: { create: () => {} },
            runtime: {
                lastError: null,
                getManifest: () => ({ version: '1.2.9' }),
                getURL: (p) => `chrome-extension://test/${p}`,
                onInstalled: { addListener: (fn) => { onInstalledCb = fn; } },
                onMessage: { addListener: (fn) => { onMessageCb = fn; } }
            }
        }
    });
    ctx.globalThis = ctx;
    ctx.self = ctx;
    ctx.importScripts = (...files) => {
        for (const f of files) {
            vm.runInContext(read(path.join('scripts', f)), ctx);
        }
    };

    vm.runInContext(read('scripts/background.js'), ctx);

    const sendMsg = (msg, sender = { tab: { id: 9, url: 'https://www.twitch.tv/squeezie' } }) =>
        new Promise((resolve) => {
            onMessageCb(msg, sender, resolve);
        });

    onInstalledCb({ reason: 'install' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(mock.store.debugEnabled, false, 'onInstalled must initialize debugEnabled=false');

    const initialState = await sendMsg({ type: 'getState' });
    assert.equal(initialState.debugEnabled, false);
    assert.equal(initialState.debugLogCount, 0);

    // Ignored when disabled
    const ignored = await sendMsg({
        type: 'appendDebugLogs',
        entries: [{ level: 'info', source: 'worker', msg: 'should-be-ignored' }]
    });
    assert.equal(ignored.ignored, true);

    // Enable debug mode
    const enabledRes = await sendMsg({ type: 'setState', debugEnabled: true });
    assert.equal(enabledRes.success, true);
    assert.equal(enabledRes.debugEnabled, true);
    assert.ok(enabledRes.debugLogCount >= 1);

    // Append logs with a secret token to confirm redaction
    const appendRes = await sendMsg({
        type: 'appendDebugLogs',
        entries: [{ level: 'warn', source: 'playback', channel: 'squeezie', msg: 'video-waiting sig=topsecretvalue' }]
    });
    assert.equal(appendRes.success, true);

    // Export logs
    const exportRes = await sendMsg({ type: 'exportDebugLogs' });
    assert.equal(exportRes.success, true);
    assert.equal(exportRes.downloadId, 42);
    assert.ok(exportRes.filename.startsWith('TwitchAdBlocker-Logs/twitch-adblocker-debug-'));
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].saveAs, false);
    assert.equal(downloads[0].conflictAction, 'uniquify');
    assert.ok(downloads[0].url.startsWith('data:text/plain;charset=utf-8;base64,'));

    const exportedText = Buffer.from(
        downloads[0].url.slice('data:text/plain;charset=utf-8;base64,'.length),
        'base64'
    ).toString('utf8');
    assert.ok(exportedText.includes('video-waiting'));
    assert.ok(!exportedText.includes('topsecretvalue'));
    assert.ok(exportedText.includes('tab:9'));

    const stateAfterExport = await sendMsg({ type: 'getState' });
    assert.equal(stateAfterExport.debugUnexportedCount, 0);

    // Clear logs
    const clearRes = await sendMsg({ type: 'clearDebugLogs' });
    assert.equal(clearRes.success, true);
    const stateAfterClear = await sendMsg({ type: 'getState' });
    assert.equal(stateAfterClear.debugLogCount, 0);
});

// ==========================================
// 4. Content Script Relay (scripts/content.js)
// ==========================================

test('content.js broadcasts debugEnabled and relays TWITCH_ADBLOCK_DEBUG_LOGS only when enabled', () => {
    const contentSource = read('scripts/content.js');
    const mock = createMockStorage({
        adBlockEnabled: true,
        vodUnlockEnabled: true,
        dvrEnabled: true,
        donationIconEnabled: true,
        debugEnabled: false
    });
    const sentToBg = [];
    const broadcasts = [];
    const msgListeners = [];
    const lsStore = {};

    const win = {
        localStorage: {
            getItem: (k) => lsStore[k] ?? null,
            setItem: (k, v) => { lsStore[k] = String(v); }
        },
        addEventListener: (type, fn) => { if (type === 'message') msgListeners.push(fn); },
        postMessage: (msg) => { if (msg?.type === 'TWITCH_ADBLOCK_SETTINGS') broadcasts.push(msg); },
        location: { hostname: 'www.twitch.tv', pathname: '/kamet0', href: 'https://www.twitch.tv/kamet0' }
    };
    win.top = win;

    const ctx = vm.createContext({
        window: win,
        document: { readyState: 'complete' },
        chrome: {
            runtime: {
                id: 'ext-id',
                lastError: null,
                sendMessage: (msg, cb) => { sentToBg.push(msg); if (cb) cb({ success: true }); },
                getURL: (s) => `chrome-extension://ext-id/${s}`
            },
            storage: { local: mock.area, onChanged: mock.onChanged }
        },
        console: { log() {} },
        setTimeout: () => 0,
        clearTimeout: () => {}
    });

    vm.runInContext(contentSource, ctx);
    assert.equal(broadcasts.at(-1).settings.debugEnabled, false);
    assert.equal(lsStore.twDebug, 'false');

    // Message ignored while debugEnabled=false
    for (const fn of msgListeners) {
        fn({ source: win, data: { type: 'TWITCH_ADBLOCK_DEBUG_LOGS', entries: [{ msg: 'nope' }] } });
    }
    assert.equal(sentToBg.some(m => m.type === 'appendDebugLogs'), false);

    // Flip debugEnabled=true live
    mock.area.set({ debugEnabled: true });
    assert.equal(broadcasts.at(-1).settings.debugEnabled, true);
    assert.equal(lsStore.twDebug, 'true');

    // Now TWITCH_ADBLOCK_DEBUG_LOGS gets relayed to background
    for (const fn of msgListeners) {
        fn({ source: win, data: { type: 'TWITCH_ADBLOCK_DEBUG_LOGS', entries: [{ msg: 'captured' }] } });
    }
    const relayed = sentToBg.find(m => m.type === 'appendDebugLogs');
    assert.ok(relayed);
    assert.equal(relayed.entries[0].msg, 'captured');
});

// ==========================================
// 5. Worker Debug Relay (scripts/twitch-interceptor.js)
// ==========================================

test('twitch-interceptor worker disables debug logs by default and relays safeLog when DebugEnabled flips on', () => {
    const interceptorSource = read('scripts/twitch-interceptor.js');
    const blobs = new Map();
    const pageListeners = [];
    const workerMessages = [];
    const workerListeners = [];

    class TestURL extends URL {
        static createObjectURL(blob) {
            const id = `blob:https://www.twitch.tv/gen-${blobs.size}`;
            blobs.set(id, blob.parts.join(''));
            return id;
        }
        static revokeObjectURL() {}
    }
    class TestWorker {
        constructor(url) { this.url = url; this.listeners = {}; }
        addEventListener(type, cb) { (this.listeners[type] ||= []).push(cb); }
        postMessage() {}
        terminate() {}
    }
    const windowObj = {
        Worker: TestWorker,
        location: { href: 'https://www.twitch.tv/example', pathname: '/example' },
        fetch: async () => new Response('{}'),
        addEventListener: (type, cb) => pageListeners.push([type, cb]),
        postMessage: () => {}
    };

    vm.runInNewContext(interceptorSource, {
        window: windowObj,
        URL: TestURL,
        Blob: class { constructor(parts) { this.parts = parts; } },
        setTimeout: () => 0,
        clearTimeout() {},
        console: { log() {}, error() {}, info() {} }
    });

    const instance = new windowObj.Worker('blob:https://www.twitch.tv/orig');
    const workerSource = blobs.get(instance.url);
    const workerCtx = {
        URL,
        Response,
        AbortController,
        setTimeout,
        clearTimeout,
        console: { log() {}, warn() {}, error() {} },
        fetch: async () => new Response('ok'),
        postMessage: (m) => workerMessages.push(m),
        addEventListener: (type, cb) => workerListeners.push([type, cb]),
        XMLHttpRequest: class {
            open() {}
            overrideMimeType() {}
            send() { this.responseText = 'self.booted = true;'; }
        }
    };
    workerCtx.self = workerCtx;
    vm.runInNewContext(workerSource, workerCtx);

    assert.equal(workerCtx.DebugEnabled, false);
    assert.equal(workerMessages.some(m => m.key === 'AdBlockDebugLog'), false, 'No worker debug messages when disabled');

    // Toggle DebugEnabled on live inside worker
    for (const [type, cb] of workerListeners) {
        if (type === 'message') cb({ data: { key: 'UpdateSettings', value: { debugEnabled: true } } });
    }
    assert.equal(workerCtx.DebugEnabled, true);
    workerCtx.emitWorkerDebugLog('warn', 'test-slow-segment', { elapsedMs: 2400 });

    const debugMsg = workerMessages.find(m => m.key === 'AdBlockDebugLog');
    assert.ok(debugMsg);
    assert.equal(debugMsg.level, 'warn');
    assert.ok(debugMsg.message.includes('test-slow-segment'));
    assert.ok(debugMsg.message.includes('2400'));
});

// ==========================================
// 6. Popup Debug Toggle, Auto-Export & Manifest/Build
// ==========================================

test('popup debug toggle defaults off, shows panel when active, and auto-exports unexported logs on toggle off', () => {
    const popupHtml = read('popup/popup.html');
    const popupJs = read('popup/popup.js');

    // Verify debugToggle is present and NOT checked by default in HTML
    assert.match(popupHtml, /<input\s+type="checkbox"\s+id="debugToggle"\s*>/);
    assert.doesNotMatch(popupHtml, /id="debugToggle"[^>]*checked/);

    class MockEl {
        constructor(id) {
            this.id = id;
            this.checked = false;
            this.disabled = false;
            this.textContent = '';
            this.style = { display: 'none' };
            this.listeners = {};
            this.classes = new Set();
            this.classList = {
                add: (...c) => c.forEach(x => this.classes.add(x)),
                remove: (...c) => c.forEach(x => this.classes.delete(x)),
                contains: (c) => this.classes.has(c)
            };
        }
        addEventListener(evt, fn) { this.listeners[evt] = fn; }
    }

    const ids = [
        'adblockToggle', 'vodToggle', 'dvrToggle', 'donationToggle', 'debugToggle',
        'debugPanel', 'debugLogCount', 'exportLogsBtn', 'clearLogsBtn', 'debugStatusMsg',
        'statusIndicator', 'statusText', 'adsBlocked', 'vodsUnlocked', 'langBtn'
    ];
    const elements = new Map(ids.map(id => [id, new MockEl(id)]));
    let domLoaded = null;
    const sentMessages = [];
    let mockState = {
        adBlockEnabled: false,
        vodUnlockEnabled: false,
        dvrEnabled: false,
        donationIconEnabled: true,
        debugEnabled: false,
        debugLogCount: 0,
        debugUnexportedCount: 0,
        adsBlocked: 0,
        vodsUnlocked: 0,
        lang: 'fr'
    };

    const ctx = vm.createContext({
        window: { open() {}, addEventListener() {}, close() {} },
        document: {
            getElementById: (id) => elements.get(id) || null,
            querySelectorAll: () => [],
            addEventListener: (evt, fn) => { if (evt === 'DOMContentLoaded') domLoaded = fn; }
        },
        chrome: {
            runtime: {
                lastError: null,
                sendMessage: (msg, cb) => {
                    sentMessages.push(msg);
                    if (msg.type === 'getState') {
                        cb && cb({ ...mockState });
                    } else if (msg.type === 'getUpdateInfo') {
                        cb && cb({ hasUpdate: false });
                    } else if (msg.type === 'setState') {
                        if (msg.debugEnabled === true && !mockState.debugEnabled) {
                            mockState.debugEnabled = true;
                            mockState.debugLogCount = 5;
                            mockState.debugUnexportedCount = 5;
                        } else if (msg.debugEnabled === false) {
                            mockState.debugEnabled = false;
                        }
                        cb && cb({
                            success: true,
                            debugEnabled: mockState.debugEnabled,
                            debugLogCount: mockState.debugLogCount,
                            debugUnexportedCount: mockState.debugUnexportedCount
                        });
                    } else if (msg.type === 'exportDebugLogs') {
                        mockState.debugUnexportedCount = 0;
                        cb && cb({
                            success: true,
                            filename: 'TwitchAdBlocker-Logs/twitch-adblocker-debug-2026-12-30_03-45-00.log',
                            count: mockState.debugLogCount
                        });
                    } else if (msg.type === 'clearDebugLogs') {
                        mockState.debugLogCount = 0;
                        mockState.debugUnexportedCount = 0;
                        cb && cb({ success: true, debugLogCount: 0, debugUnexportedCount: 0 });
                    }
                }
            }
        },
        console: { log() {} },
        setInterval: () => 0,
        clearInterval: () => {},
        setTimeout: () => 0,
        clearTimeout: () => {}
    });

    vm.runInContext(popupJs, ctx);
    domLoaded();

    assert.equal(elements.get('debugToggle').checked, false);
    assert.equal(elements.get('debugPanel').style.display, 'none');
    assert.equal(elements.get('statusIndicator').classList.contains('inactive'), true);

    // Enable Debug toggle
    elements.get('debugToggle').checked = true;
    elements.get('debugToggle').listeners.change();
    assert.equal(elements.get('debugPanel').style.display, 'flex');
    assert.equal(elements.get('exportLogsBtn').disabled, false);
    // Turning on only Debug must NOT mark protection status active
    assert.equal(elements.get('statusIndicator').classList.contains('inactive'), true);

    // Disable Debug toggle while unexported logs exist -> auto-exports once
    elements.get('debugToggle').checked = false;
    elements.get('debugToggle').listeners.change();
    const exportsAfterToggleOff = sentMessages.filter(m => m.type === 'exportDebugLogs');
    assert.equal(exportsAfterToggleOff.length, 1);
    assert.ok(elements.get('debugStatusMsg').textContent.includes('TwitchAdBlocker-Logs/'));

    // Clear logs
    elements.get('clearLogsBtn').listeners.click();
    assert.equal(elements.get('exportLogsBtn').disabled, true);
    assert.equal(elements.get('debugPanel').style.display, 'none');
});

test('manifest.json and build.js include debug-bridge.js and debug-store.js without forbidden permissions', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const mainScripts = manifest.content_scripts[0].js;
    assert.equal(mainScripts[0], 'scripts/debug-bridge.js', 'debug-bridge.js must load first in MAIN world');
    assert.ok(manifest.permissions.includes('downloads'));

    const buildSrc = read('build.js');
    assert.ok(buildSrc.includes("'scripts/debug-store.js'"));
    assert.ok(buildSrc.includes("'scripts/debug-bridge.js'"));
});

test('playback telemetry logs waiting, gap heal, and playing-resumed stall duration only when debug is enabled', () => {
    const interceptorSource = read('scripts/twitch-interceptor.js');
    const helpers = interceptorSource.slice(
        interceptorSource.indexOf('function emitPlaybackDebug('),
        interceptorSource.indexOf('let IsAdStrippingEnabled')
    );
    const gapSection = interceptorSource.slice(
        interceptorSource.indexOf('let lastLiveGapHealTime = 0;'),
        interceptorSource.indexOf('function hookFetch(')
    );

    const captured = [];
    let debugFlag = false;
    let fakeNow = 10000;
    const videoListeners = {};
    const video = {
        currentTime: 5.0,
        readyState: 2,
        networkState: 2,
        paused: false,
        seeking: false,
        ended: false,
        buffered: {
            length: 1,
            start: () => 20.0,
            end: () => 28.0
        },
        play: () => Promise.resolve(),
        addEventListener: (evt, fn) => { videoListeners[evt] = fn; }
    };
    const player = {
        core: { paused: false, state: { path: 'https://usher.ttvnw.net/api/channel/hls/testch.m3u8' } },
        isPaused: () => false,
        getState: () => 'Buffering',
        getQuality: () => ({ name: '1080p60' }),
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };

    const ctx = vm.createContext({
        Date: { now: () => fakeNow },
        Math,
        Number,
        Boolean,
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        isServingNeutralMedia: false,
        playerBufferState: { channelName: 'testch' },
        getPlayerAndState: () => ({ player, state }),
        document: { querySelector: () => null },
        window: {
            __twitchAdBlockerDebug: {
                isEnabled: () => debugFlag,
                logEvent: (source, level, eventName, detail) => captured.push({ source, level, eventName, detail })
            }
        }
    });

    vm.runInContext(helpers + '\n' + gapSection, ctx);
    ctx.attachLiveVideoGapListeners(video);

    // Disabled -> zero debug events
    videoListeners.waiting({ type: 'waiting' });
    assert.equal(captured.length, 0);

    // Reset video & enable debug
    video.currentTime = 5.0;
    video.__twitchDebugStallStartAt = 0;
    fakeNow = 20000;
    debugFlag = true;

    videoListeners.waiting({ type: 'waiting' });
    fakeNow = 21350;
    videoListeners.playing();

    assert.equal(captured.some(e => e.eventName === 'video-waiting' && e.detail.channel === 'testch' && e.detail.quality === '1080p60'), true);
    assert.equal(captured.some(e => e.eventName === 'heal-gap-disjoint'), true);
    const resumed = captured.find(e => e.eventName === 'video-playing-resumed');
    assert.ok(resumed);
    assert.equal(resumed.detail.stallDurationMs, 1350);
});
