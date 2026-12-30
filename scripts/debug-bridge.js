// Twitch AdBlocker+ - Main World Debug Bridge
// Captures extension logs and structured playback diagnostics when debugEnabled is true.
// Zero-overhead when disabled; safe in sandboxed iframes.
(function () {
    'use strict';

    if (typeof window === 'undefined' || window.__twitchDebugBridgeLoaded) return;
    window.__twitchDebugBridgeLoaded = true;

    const BATCH_MAX_SIZE = 20;
    const BATCH_FLUSH_DELAY_MS = 200;
    const MAX_PENDING_ENTRIES = 200;
    const MAX_SERIALIZED_LENGTH = 1600;

    function safeGetLocalStorage(key) {
        try {
            return typeof localStorage !== 'undefined' && localStorage !== null
                ? localStorage.getItem(key)
                : null;
        } catch {
            return null;
        }
    }

    function safeSetLocalStorage(key, value) {
        try {
            if (typeof localStorage !== 'undefined' && localStorage !== null) {
                localStorage.setItem(key, value);
            }
        } catch {}
    }

    function safeGetRoute() {
        try {
            return window.location ? (window.location.pathname || '/') : '/';
        } catch {
            return '';
        }
    }

    function safeStringifyValue(value, depth = 0, seen = null) {
        if (value === null) return 'null';
        if (value === undefined) return 'undefined';
        const t = typeof value;
        if (t === 'string') return value;
        if (t === 'number' || t === 'boolean' || t === 'bigint') return String(value);
        if (t === 'symbol') return value.toString();
        if (t === 'function') return `[Function ${value.name || 'anonymous'}]`;
        if (value instanceof Error) {
            const head = `${value.name || 'Error'}: ${value.message || ''}`;
            const stackLine = typeof value.stack === 'string'
                ? value.stack.split('\n').slice(1, 2).map(s => s.trim()).join('')
                : '';
            return stackLine ? `${head} (${stackLine})` : head;
        }
        if (typeof Element !== 'undefined' && value instanceof Element) {
            const idPart = value.id ? `#${value.id}` : '';
            const clsPart = typeof value.className === 'string' && value.className.trim()
                ? '.' + value.className.trim().split(/\s+/).slice(0, 2).join('.')
                : '';
            return `<${value.tagName.toLowerCase()}${idPart}${clsPart}>`;
        }
        if (depth >= 3) {
            return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]';
        }

        const visited = seen || new WeakSet();
        if (visited.has(value)) return '[Circular]';
        visited.add(value);

        try {
            if (Array.isArray(value)) {
                const items = value.slice(0, 20).map(v => safeStringifyValue(v, depth + 1, visited));
                if (value.length > 20) items.push(`...+${value.length - 20}`);
                return `[${items.join(', ')}]`;
            }
            const keys = Object.keys(value);
            const pairs = [];
            const limit = Math.min(keys.length, 25);
            for (let i = 0; i < limit; i++) {
                const k = keys[i];
                let v;
                try {
                    v = value[k];
                } catch {
                    v = '[Unreadable]';
                }
                pairs.push(`${k}:${safeStringifyValue(v, depth + 1, visited)}`);
            }
            if (keys.length > limit) pairs.push(`...+${keys.length - limit}`);
            return `{${pairs.join(', ')}}`;
        } catch {
            return String(value);
        }
    }

    function serializeArgs(args) {
        if (!args || args.length === 0) return '';
        const parts = [];
        for (let i = 0; i < args.length; i++) {
            parts.push(safeStringifyValue(args[i]));
        }
        const joined = parts.join(' ');
        if (joined.length > MAX_SERIALIZED_LENGTH) {
            return joined.slice(0, MAX_SERIALIZED_LENGTH) + '... [truncated]';
        }
        return joined;
    }

    class MainWorldDebugBridge {
        constructor() {
            this.enabled = safeGetLocalStorage('twDebug') === 'true';
            this._pending = [];
            this._flushTimer = null;
        }

        isEnabled() {
            return this.enabled === true;
        }

        setEnabled(nextEnabled) {
            const flag = nextEnabled === true;
            if (this.enabled === flag) return;
            if (!flag && this._pending.length > 0) {
                this.flush();
            }
            this.enabled = flag;
            safeSetLocalStorage('twDebug', flag ? 'true' : 'false');
        }

        createLogger(source, options = {}) {
            const native = (typeof globalThis !== 'undefined' && globalThis.console)
                ? globalThis.console
                : (typeof console !== 'undefined' ? console : {});
            const shouldPrint = typeof options.shouldPrint === 'function' ? options.shouldPrint : () => true;
            const bridge = this;
            const makeMethod = (level) => function (...args) {
                const nativeFn = typeof native[level] === 'function' ? native[level] : native.log;
                if (typeof nativeFn === 'function' && shouldPrint(level, args)) {
                    nativeFn.apply(native, args);
                }
                if (bridge.enabled) {
                    bridge.log(source || 'main', level, ...args);
                }
            };
            return {
                log: makeMethod('log'),
                info: makeMethod('info'),
                warn: makeMethod('warn'),
                error: makeMethod('error'),
                debug: makeMethod('debug')
            };
        }

        _enqueueEntry(entry) {
            if (!entry) return;
            if (this._pending.length >= MAX_PENDING_ENTRIES) {
                this._pending.shift();
            }
            this._pending.push(entry);

            if (this._pending.length >= BATCH_MAX_SIZE) {
                this.flush();
                return;
            }
            if (this._flushTimer === null && typeof setTimeout === 'function') {
                let fired = false;
                const timerId = setTimeout(() => {
                    fired = true;
                    this._flushTimer = null;
                    this.flush();
                }, BATCH_FLUSH_DELAY_MS);
                if (!fired) {
                    this._flushTimer = timerId;
                }
            }
        }

        log(source, level, ...args) {
            if (!this.enabled) return;
            const msg = serializeArgs(args);
            if (!msg) return;
            this._enqueueEntry({
                ts: Date.now(),
                level: level || 'info',
                source: source || 'main',
                route: safeGetRoute(),
                msg
            });
        }

        logEvent(source, level, eventName, detail) {
            if (!this.enabled) return;
            const suffix = detail !== undefined ? ' ' + safeStringifyValue(detail) : '';
            const msg = `${eventName}${suffix}`;
            this._enqueueEntry({
                ts: Date.now(),
                level: level || 'info',
                source: source || 'main',
                route: safeGetRoute(),
                channel: (detail && typeof detail === 'object' && detail.channel) ? String(detail.channel) : '',
                msg: msg.length > MAX_SERIALIZED_LENGTH ? msg.slice(0, MAX_SERIALIZED_LENGTH) + '... [truncated]' : msg
            });
        }

        logFromWorker(payload) {
            if (!this.enabled || !payload) return;
            const rawMsg = typeof payload.message === 'string'
                ? payload.message
                : safeStringifyValue(payload.message);
            if (!rawMsg) return;
            this._enqueueEntry({
                ts: Number(payload.ts) > 0 ? Number(payload.ts) : Date.now(),
                level: payload.level || 'log',
                source: payload.source || 'worker',
                channel: payload.channel ? String(payload.channel) : '',
                route: safeGetRoute(),
                msg: rawMsg.length > MAX_SERIALIZED_LENGTH ? rawMsg.slice(0, MAX_SERIALIZED_LENGTH) + '... [truncated]' : rawMsg
            });
        }

        flush() {
            if (this._flushTimer !== null) {
                try { clearTimeout(this._flushTimer); } catch {}
                this._flushTimer = null;
            }
            if (this._pending.length === 0) return;
            const batch = this._pending.splice(0, this._pending.length);
            try {
                if (typeof window.postMessage === 'function') {
                    window.postMessage({
                        type: 'TWITCH_ADBLOCK_DEBUG_LOGS',
                        entries: batch
                    }, '*');
                }
            } catch {}
        }
    }

    const bridge = new MainWorldDebugBridge();

    if (typeof window.addEventListener === 'function') {
        window.addEventListener('message', (event) => {
            if (event.source !== window || !event.data) return;
            if (event.data.type === 'TWITCH_ADBLOCK_SETTINGS' && event.data.settings) {
                if (typeof event.data.settings.debugEnabled !== 'undefined') {
                    bridge.setEnabled(event.data.settings.debugEnabled === true);
                }
            }
        });
        window.addEventListener('pagehide', () => bridge.flush(), { passive: true });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                bridge.flush();
            }
        }, { passive: true });
    }

    try {
        Object.defineProperty(window, '__twitchAdBlockerDebug', {
            value: bridge,
            configurable: true
        });
    } catch {
        window.__twitchAdBlockerDebug = bridge;
    }
})();
