// Twitch AdBlocker+ - Persistent Debug Log Store & Export Utilities
// Shared between the MV3 background Service Worker (importScripts) and Node unit tests.
(function (root) {
    'use strict';

    const DEFAULT_MAX_ENTRIES = 5000;
    const DEFAULT_MAX_BYTES = 2500000; // ~2.5 MB cap inside 10 MB chrome.storage.local quota
    const DEFAULT_FLUSH_DELAY_MS = 250;
    const DEFAULT_MAX_MESSAGE_LENGTH = 2000;
    const IMMEDIATE_FLUSH_BATCH_SIZE = 25;
    const EXPORT_SUBFOLDER = 'TwitchAdBlocker-Logs';

    const VALID_LEVELS = new Set(['debug', 'log', 'info', 'warn', 'error']);

    function sanitizeDebugString(input, maxLength = DEFAULT_MAX_MESSAGE_LENGTH) {
        if (input === null || input === undefined) return '';
        let text = typeof input === 'string' ? input : String(input);

        // Redact Bearer / OAuth credentials
        text = text.replace(/\b(OAuth|Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');
        // Redact URL query or key=value tokens / signatures
        text = text.replace(
            /(^|[?&\s,;])((?:token|sig|signature|oauth_token|auth|access_token|client_integrity)=)([^&\s"'<>|]+)/gi,
            '$1$2[REDACTED]'
        );
        // Redact JSON / header secrets (preserving already-redacted OAuth/Bearer labels)
        text = text.replace(
            /("?(?:authorization|client-integrity|client_integrity|oauth_token|access_token|signature)"?\s*[:=]\s*"?)(?!\s*(?:OAuth|Bearer)\s+\[REDACTED\])([^"\r\n,}|]+)/gi,
            '$1[REDACTED]'
        );
        // Redact JWT tokens
        text = text.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]');

        if (maxLength > 0 && text.length > maxLength) {
            return text.slice(0, maxLength) + '... [truncated]';
        }
        return text;
    }

    function sanitizeRouteOrUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return '';
        try {
            const parsed = new URL(rawUrl);
            return sanitizeDebugString(parsed.pathname || '/', 200);
        } catch {
            return sanitizeDebugString(rawUrl, 200);
        }
    }

    function normalizeLevel(level) {
        const lower = typeof level === 'string' ? level.toLowerCase() : 'log';
        return VALID_LEVELS.has(lower) ? lower : 'log';
    }

    function normalizeEntry(rawEntry, context = {}) {
        const entry = (rawEntry && typeof rawEntry === 'object') ? rawEntry : { msg: String(rawEntry ?? '') };
        const rawTs = Number(entry.ts);
        const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.now();
        let iso = '';
        try {
            iso = new Date(ts).toISOString();
        } catch {
            iso = new Date().toISOString();
        }

        const level = normalizeLevel(entry.level);
        const source = sanitizeDebugString(entry.source || context.source || 'ext', 40).replace(/[\r\n\]]+/g, '');
        const tabId = Number.isInteger(entry.tabId)
            ? entry.tabId
            : (Number.isInteger(context.tabId) ? context.tabId : null);
        const route = sanitizeRouteOrUrl(entry.route || entry.url || context.url || '');
        const channel = sanitizeDebugString(entry.channel || context.channel || '', 60).replace(/[\r\n\]]+/g, '');
        const rawMessage = entry.msg !== undefined ? entry.msg : (entry.message !== undefined ? entry.message : '');
        const msg = sanitizeDebugString(rawMessage, DEFAULT_MAX_MESSAGE_LENGTH).replace(/\r?\n/g, '\\n');

        return { ts, iso, level, source, tabId, route, channel, msg };
    }

    function estimateEntryBytes(entry) {
        if (!entry) return 0;
        return 80 +
            (entry.iso ? entry.iso.length : 24) +
            (entry.source ? entry.source.length : 0) +
            (entry.route ? entry.route.length : 0) +
            (entry.channel ? entry.channel.length : 0) +
            (entry.msg ? entry.msg.length : 0);
    }

    function buildDebugExportFilename(dateInput) {
        const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = [
            d.getFullYear(),
            pad(d.getMonth() + 1),
            pad(d.getDate())
        ].join('-') + '_' + [
            pad(d.getHours()),
            pad(d.getMinutes()),
            pad(d.getSeconds())
        ].join('-');
        return `${EXPORT_SUBFOLDER}/twitch-adblocker-debug-${stamp}.log`;
    }

    function formatDebugLogFile(entries, meta = {}, options = {}) {
        const list = Array.isArray(entries) ? entries : [];
        const version = options.version || 'unknown';
        const exportedAt = (options.exportedAt instanceof Date ? options.exportedAt : new Date(options.exportedAt || Date.now())).toISOString();
        const startedAt = meta.startedAt ? new Date(meta.startedAt).toISOString() : 'n/a';
        const dropped = Number(meta.dropped) || 0;
        const settings = options.settings || {};

        const settingsLine = Object.keys(settings).length > 0
            ? Object.entries(settings).map(([k, v]) => `${k}=${v}`).join(', ')
            : 'n/a';

        const header = [
            '============================================================',
            'Twitch AdBlocker+ Debug Log',
            `Extension Version : ${version}`,
            `Exported At       : ${exportedAt}`,
            `Debug Started At  : ${startedAt}`,
            `Total Entries     : ${list.length} (dropped: ${dropped})`,
            `Settings Snapshot : ${settingsLine}`,
            '============================================================',
            ''
        ].join('\n');

        const lines = list.map((entry) => {
            const levelTag = String(entry.level || 'log').toUpperCase().padEnd(5, ' ');
            const sourceTag = entry.source || 'ext';
            const ctxParts = [];
            if (Number.isInteger(entry.tabId)) ctxParts.push(`tab:${entry.tabId}`);
            if (entry.channel) ctxParts.push(`ch:${entry.channel}`);
            if (entry.route) ctxParts.push(entry.route);
            const ctxTag = ctxParts.length > 0 ? ` [${ctxParts.join(' ')}]` : '';
            return `[${entry.iso || new Date(entry.ts || 0).toISOString()}] [${levelTag}] [${sourceTag}]${ctxTag} ${entry.msg || ''}`;
        });

        return header + lines.join('\n') + (lines.length > 0 ? '\n' : '');
    }

    function utf8ToBase64(text) {
        const str = typeof text === 'string' ? text : String(text ?? '');
        if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
            const bytes = new TextEncoder().encode(str);
            const chunkSize = 8192;
            let binary = '';
            for (let i = 0; i < bytes.length; i += chunkSize) {
                const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
                binary += String.fromCharCode.apply(null, slice);
            }
            return btoa(binary);
        }
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(str, 'utf8').toString('base64');
        }
        return btoa(unescape(encodeURIComponent(str)));
    }

    function createDebugDataUrl(text) {
        return 'data:text/plain;charset=utf-8;base64,' + utf8ToBase64(text);
    }

    function createEmptyMeta() {
        return {
            count: 0,
            dropped: 0,
            startedAt: null,
            lastEntryAt: null,
            lastExportedAt: null,
            unexportedCount: 0
        };
    }

    function readStorage(storage, keys) {
        return new Promise((resolve, reject) => {
            try {
                const maybePromise = storage.get(keys, (result) => {
                    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
                        reject(new Error(chrome.runtime.lastError.message));
                        return;
                    }
                    resolve(result || {});
                });
                if (maybePromise && typeof maybePromise.then === 'function') {
                    maybePromise.then(resolve, reject);
                }
            } catch (err) {
                reject(err);
            }
        });
    }

    function writeStorage(storage, items) {
        return new Promise((resolve, reject) => {
            try {
                const maybePromise = storage.set(items, () => {
                    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
                        reject(new Error(chrome.runtime.lastError.message));
                        return;
                    }
                    resolve();
                });
                if (maybePromise && typeof maybePromise.then === 'function') {
                    maybePromise.then(resolve, reject);
                }
            } catch (err) {
                reject(err);
            }
        });
    }

    class DebugLogStore {
        constructor(options = {}) {
            this.storage = options.storage || (typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null);
            this.maxEntries = Number(options.maxEntries) > 0 ? Number(options.maxEntries) : DEFAULT_MAX_ENTRIES;
            this.maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULT_MAX_BYTES;
            this.flushDelayMs = Number(options.flushDelayMs) >= 0 ? Number(options.flushDelayMs) : DEFAULT_FLUSH_DELAY_MS;
            this.getVersion = typeof options.getVersion === 'function'
                ? options.getVersion
                : () => {
                    try {
                        return (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest)
                            ? chrome.runtime.getManifest().version
                            : 'unknown';
                    } catch {
                        return 'unknown';
                    }
                };
            this._pending = [];
            this._flushTimer = null;
            this._queue = Promise.resolve();
        }

        _runSerialized(task) {
            const next = this._queue.catch(() => {}).then(task);
            this._queue = next.catch(() => {});
            return next;
        }

        _cancelFlushTimer() {
            if (this._flushTimer !== null) {
                clearTimeout(this._flushTimer);
                this._flushTimer = null;
            }
        }

        enqueue(entries, context = {}) {
            const list = Array.isArray(entries) ? entries : [entries];
            for (const raw of list) {
                if (raw === null || raw === undefined) continue;
                this._pending.push(normalizeEntry(raw, context));
            }
            if (this._pending.length === 0) return;

            if (this._pending.length >= IMMEDIATE_FLUSH_BATCH_SIZE || this.flushDelayMs === 0) {
                this._cancelFlushTimer();
                this.flush().catch(() => {});
                return;
            }

            if (this._flushTimer === null) {
                let fired = false;
                const timerId = setTimeout(() => {
                    fired = true;
                    this._flushTimer = null;
                    this.flush().catch(() => {});
                }, this.flushDelayMs);
                if (!fired) {
                    this._flushTimer = timerId;
                }
            }
        }

        appendNow(entries, context = {}) {
            const list = Array.isArray(entries) ? entries : [entries];
            for (const raw of list) {
                if (raw === null || raw === undefined) continue;
                this._pending.push(normalizeEntry(raw, context));
            }
            this._cancelFlushTimer();
            return this.flush();
        }

        flush() {
            this._cancelFlushTimer();
            if (!this.storage) {
                this._pending = [];
                return Promise.resolve(createEmptyMeta());
            }

            return this._runSerialized(async () => {
                if (this._pending.length === 0) {
                    const data = await readStorage(this.storage, ['debugLogMeta']);
                    return Object.assign(createEmptyMeta(), data.debugLogMeta || {});
                }

                const batch = this._pending.splice(0, this._pending.length);
                const data = await readStorage(this.storage, ['debugLogs', 'debugLogMeta']);
                const existing = Array.isArray(data.debugLogs) ? data.debugLogs : [];
                const meta = Object.assign(createEmptyMeta(), data.debugLogMeta || {});

                let combined = existing.concat(batch);
                let droppedNow = 0;

                if (combined.length > this.maxEntries) {
                    droppedNow += combined.length - this.maxEntries;
                    combined = combined.slice(combined.length - this.maxEntries);
                }

                let totalBytes = 0;
                for (let i = 0; i < combined.length; i++) {
                    totalBytes += estimateEntryBytes(combined[i]);
                }
                if (totalBytes > this.maxBytes && combined.length > 1) {
                    let cutIndex = 0;
                    while (cutIndex < combined.length - 1 && totalBytes > this.maxBytes) {
                        totalBytes -= estimateEntryBytes(combined[cutIndex]);
                        cutIndex++;
                    }
                    if (cutIndex > 0) {
                        droppedNow += cutIndex;
                        combined = combined.slice(cutIndex);
                    }
                }

                const now = Date.now();
                meta.count = combined.length;
                meta.dropped = (Number(meta.dropped) || 0) + droppedNow;
                if (!meta.startedAt) meta.startedAt = batch[0]?.ts || now;
                meta.lastEntryAt = batch[batch.length - 1]?.ts || now;
                meta.unexportedCount = Math.min(
                    meta.count,
                    (Number(meta.unexportedCount) || 0) + batch.length
                );

                await writeStorage(this.storage, {
                    debugLogs: combined,
                    debugLogMeta: meta
                });

                return meta;
            });
        }

        async getStats() {
            if (!this.storage) return createEmptyMeta();
            if (this._pending.length > 0) {
                return this.flush();
            }
            return this._runSerialized(async () => {
                const data = await readStorage(this.storage, ['debugLogMeta']);
                return Object.assign(createEmptyMeta(), data.debugLogMeta || {});
            });
        }

        async getExportPayload(settingsSnapshot = {}, nowDate = new Date()) {
            await this.flush();
            if (!this.storage) {
                const meta = createEmptyMeta();
                const text = formatDebugLogFile([], meta, {
                    version: this.getVersion(),
                    exportedAt: nowDate,
                    settings: settingsSnapshot
                });
                return {
                    filename: buildDebugExportFilename(nowDate),
                    text,
                    dataUrl: createDebugDataUrl(text),
                    count: 0,
                    dropped: 0,
                    meta
                };
            }

            return this._runSerialized(async () => {
                const data = await readStorage(this.storage, ['debugLogs', 'debugLogMeta']);
                const entries = Array.isArray(data.debugLogs) ? data.debugLogs : [];
                const meta = Object.assign(createEmptyMeta(), data.debugLogMeta || {});
                meta.count = entries.length;

                const text = formatDebugLogFile(entries, meta, {
                    version: this.getVersion(),
                    exportedAt: nowDate,
                    settings: settingsSnapshot
                });
                return {
                    filename: buildDebugExportFilename(nowDate),
                    text,
                    dataUrl: createDebugDataUrl(text),
                    count: entries.length,
                    dropped: Number(meta.dropped) || 0,
                    meta
                };
            });
        }

        markExported() {
            if (!this.storage) return Promise.resolve(createEmptyMeta());
            return this._runSerialized(async () => {
                const data = await readStorage(this.storage, ['debugLogMeta']);
                const meta = Object.assign(createEmptyMeta(), data.debugLogMeta || {});
                meta.lastExportedAt = Date.now();
                meta.unexportedCount = 0;
                await writeStorage(this.storage, { debugLogMeta: meta });
                return meta;
            });
        }

        clear() {
            this._cancelFlushTimer();
            this._pending = [];
            if (!this.storage) return Promise.resolve(createEmptyMeta());
            return this._runSerialized(async () => {
                const emptyMeta = createEmptyMeta();
                await writeStorage(this.storage, {
                    debugLogs: [],
                    debugLogMeta: emptyMeta
                });
                return emptyMeta;
            });
        }
    }

    const exported = {
        DebugLogStore,
        DEFAULT_MAX_ENTRIES,
        DEFAULT_MAX_BYTES,
        DEFAULT_FLUSH_DELAY_MS,
        EXPORT_SUBFOLDER,
        sanitizeDebugString,
        sanitizeRouteOrUrl,
        normalizeEntry,
        buildDebugExportFilename,
        formatDebugLogFile,
        utf8ToBase64,
        createDebugDataUrl
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }
    if (root) {
        root.TwitchAdBlockerDebugStore = exported;
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
