const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'dvr-ui.js'), 'utf8');

test('DVR seeks stay inside published media and remain movable after an end seek', () => {
    const ctx = vm.createContext({});
    vm.runInContext(source.slice(source.indexOf('function clampDvrSeek('), source.indexOf('// Switch to VOD playback')), ctx);
    const video = {duration:18570.015333};
    assert.equal(ctx.clampDvrSeek(18632, video), 18568.015333);
    for (const position of [100, 9000, 500, 18000, 50, 18632, 9443]) {
        assert.equal(ctx.clampDvrSeek(position, video), Math.min(position, 18568.015333));
    }
    assert.equal(ctx.clampDvrSeek(18632, {duration:NaN}, 18570), 18568);
    const ranges = {length:2, start:i=>[10, 50][i], end:i=>[30, 100][i]};
    assert.equal(ctx.clampDvrSeek(0, {seekable:ranges}), 10);
    assert.equal(ctx.clampDvrSeek(40, {seekable:ranges}), 50);
    assert.equal(ctx.clampDvrSeek(100, {seekable:ranges}), 98);
});

// Helper to create DOM element mock
class FakeElement {
    constructor(tagName = 'DIV', id = '', classList = []) {
        this.tagName = tagName.toUpperCase();
        this.nodeType = 1;
        this.id = id;
        this.style = {};
        this.attributes = {};
        this.children = [];
        this.parentElement = null;
        this.listeners = {};
        this.muted = false;
        this.volume = 1;
        this.paused = false;
        this.played = false;
        this._textContent = '';

        const classes = new Set(Array.isArray(classList) ? classList : [classList].filter(Boolean));
        this.classList = {
            has: (cls) => classes.has(cls),
            contains: (cls) => classes.has(cls),
            add: (...clss) => clss.forEach(c => classes.add(c)),
            remove: (...clss) => clss.forEach(c => classes.delete(c)),
            toggle: (cls, force) => {
                const shouldAdd = typeof force === 'boolean' ? force : !classes.has(cls);
                if (shouldAdd) classes.add(cls);
                else classes.delete(cls);
                return shouldAdd;
            }
        };
    }

    get textContent() {
        return this._textContent;
    }
    set textContent(val) {
        this._textContent = String(val ?? '');
    }

    set innerHTML(html) {
        this.children = [];
        const stack = [this];
        const tagRegex = /<\/?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
        let match;
        while ((match = tagRegex.exec(html)) !== null) {
            if (match[3] !== undefined) {
                const txt = match[3].trim();
                if (txt && stack.length > 0) {
                    stack[stack.length - 1]._textContent += txt;
                }
                continue;
            }
            const full = match[0];
            const tag = match[1].toUpperCase();
            const attrsStr = match[2] || '';
            if (full.startsWith('</')) {
                if (stack.length > 1) stack.pop();
                continue;
            }
            const el = new FakeElement(tag);
            const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
            let am;
            while ((am = attrRegex.exec(attrsStr)) !== null) {
                const [, k, v] = am;
                if (k === 'id') el.id = v;
                else if (k === 'class') el.className = v;
                else el.attributes[k] = v;
            }
            stack[stack.length - 1].appendChild(el);
            if (!full.endsWith('/>') && tag !== 'IMG') {
                stack.push(el);
            }
        }
    }

    getBoundingClientRect() {
        return { left: 0, width: 500, top: 0, height: 20 };
    }

    get className() {
        return Array.from(this.classList.has ? [] : []).join(' ');
    }
    set className(val) {
        if (typeof val === 'string') {
            val.split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
        }
    }

    getAttribute(name) { return this.attributes[name] || null; }
    setAttribute(name, val) { this.attributes[name] = val; }
    removeAttribute(name) { delete this.attributes[name]; }

    matches(selector) {
        if (!selector) return false;
        if (selector.includes(':not(')) {
            if (selector.includes('video') && this.tagName !== 'VIDEO') return false;
            if (selector.includes(':not(#dvr-vod-overlay)') && this.id === 'dvr-vod-overlay') return false;
            if (selector.includes(':not(.dvr-overlay-video)') && this.classList.has('dvr-overlay-video')) return false;
            return this.tagName === 'VIDEO';
        }
        if (selector === '#dvr-vod-overlay' && this.id === 'dvr-vod-overlay') return true;
        if (selector === '.dvr-overlay-video' && this.classList.has('dvr-overlay-video')) return true;
        if (selector === 'video' && this.tagName === 'VIDEO') return true;
        if (selector.includes('.video-player') && this.classList.has('video-player')) return true;
        if (selector.includes('[data-a-target="video-player"]') && this.attributes['data-a-target'] === 'video-player') return true;
        if (selector.includes(',')) {
            return selector.split(',').some(part => this.matches(part.trim()));
        }
        const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
            const [, attrName, expectedVal] = attrMatch;
            if (expectedVal === undefined) return Object.prototype.hasOwnProperty.call(this.attributes, attrName);
            return this.attributes[attrName] === expectedVal;
        }
        if (selector.startsWith('#') && this.id === selector.slice(1)) return true;
        if (selector.startsWith('.') && this.classList.has(selector.slice(1))) return true;
        return false;
    }

    closest(selector) {
        let cur = this;
        while (cur) {
            if (cur.matches?.(selector)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }

    querySelector(selector) {
        for (const child of this.children) {
            if (child.matches && child.matches(selector)) return child;
            const found = child.querySelector?.(selector);
            if (found) return found;
        }
        return null;
    }

    querySelectorAll(selector) {
        const results = [];
        for (const child of this.children) {
            if (child.matches && child.matches(selector)) results.push(child);
            if (child.querySelectorAll) results.push(...child.querySelectorAll(selector));
        }
        return results;
    }

    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    insertBefore(newNode, refNode) {
        newNode.parentElement = this;
        const idx = this.children.indexOf(refNode);
        if (idx !== -1) {
            this.children.splice(idx, 0, newNode);
        } else {
            this.children.push(newNode);
        }
        return newNode;
    }

    remove() {
        if (this.parentElement) {
            const idx = this.parentElement.children.indexOf(this);
            if (idx !== -1) this.parentElement.children.splice(idx, 1);
            this.parentElement = null;
        }
    }

    addEventListener(event, handler, options) {
        if (!this.listeners[event]) this.listeners[event] = [];
        this.listeners[event].push({ handler, options });
        if (options && options.signal) {
            options.signal.addEventListener('abort', () => {
                this.removeEventListener(event, handler);
            });
        }
    }

    removeEventListener(event, handler) {
        if (!this.listeners[event]) return;
        this.listeners[event] = this.listeners[event].filter(l => l.handler !== handler);
    }

    dispatchEvent(event) {
        if (!this.listeners[event.type]) return true;
        for (const { handler } of [...this.listeners[event.type]]) {
            handler(event);
            if (event._immediatePropagationStopped) break;
        }
        return !event.defaultPrevented;
    }

    play() {
        this.played = true;
        this.paused = false;
        return Promise.resolve();
    }

    pause() {
        this.paused = true;
    }
}

function createDvrContext(initialPathname = '/streamer1') {
    const domElements = new Map();
    const windowListeners = {};
    const windowListenerEntries = {};
    let currentPath = initialPathname;

    const doc = {
        readyState: 'complete',
        getElementById: (id) => domElements.get(id) || null,
        querySelector: (sel) => {
            for (const el of domElements.values()) {
                if (el.matches?.(sel)) return el;
                const f = el.querySelector?.(sel);
                if (f) return f;
            }
            return null;
        },
        querySelectorAll: (sel) => {
            const res = [];
            for (const el of domElements.values()) {
                if (el.matches?.(sel)) res.push(el);
                if (el.querySelectorAll) res.push(...el.querySelectorAll(sel));
            }
            return res;
        },
        head: new FakeElement('head'),
        body: new FakeElement('body'),
        createElement: (tag) => new FakeElement(tag),
        addEventListener: () => {},
        removeEventListener: () => {}
    };

    const win = {
        location: {
            pathname: currentPath,
            href: 'https://www.twitch.tv' + currentPath
        },
        addEventListener: (event, cb, options) => {
            if (!windowListeners[event]) windowListeners[event] = [];
            if (!windowListenerEntries[event]) windowListenerEntries[event] = [];
            windowListeners[event].push(cb);
            windowListenerEntries[event].push({ cb, options });
        },
        removeEventListener: (event, cb) => {
            if (windowListeners[event]) {
                windowListeners[event] = windowListeners[event].filter(fn => fn !== cb);
            }
            if (windowListenerEntries[event]) {
                windowListenerEntries[event] = windowListenerEntries[event].filter(e => e.cb !== cb);
            }
        },
        dispatchEvent: (event) => {
            if (windowListeners[event.type]) {
                windowListeners[event.type].forEach(fn => fn(event));
            }
        },
        localStorage: {
            getItem: () => 'true',
            setItem: () => {}
        },
        getComputedStyle: () => ({ width: '100px', height: '100px' }),
        Hls: null
    };

    const historyObj = {
        pushState: (state, title, url) => {
            if (url) {
                currentPath = url.startsWith('http') ? new URL(url).pathname : url;
                win.location.pathname = currentPath;
                win.location.href = 'https://www.twitch.tv' + currentPath;
            }
        },
        replaceState: (state, title, url) => {
            if (url) {
                currentPath = url.startsWith('http') ? new URL(url).pathname : url;
                win.location.pathname = currentPath;
                win.location.href = 'https://www.twitch.tv' + currentPath;
            }
        }
    };

    const activeIntervals = new Set();
    const context = vm.createContext({
        window: win,
        document: doc,
        history: historyObj,
        location: win.location,
        localStorage: win.localStorage,
        console,
        CustomEvent: class {
            constructor(type, init = {}) {
                this.type = type;
                this.detail = init.detail;
            }
        },
        AbortController,
        MutationObserver: class {
            constructor(cb) { this.cb = cb; }
            observe() {}
            disconnect() {}
        },
        setInterval: (fn, ms) => {
            const id = setTimeout(fn, ms);
            if (id.unref) id.unref();
            activeIntervals.add(id);
            return id;
        },
        clearInterval: (id) => {
            activeIntervals.delete(id);
            clearTimeout(id);
        },
        setTimeout: (fn, ms) => {
            if (ms >= 1000) return 0; // Prevent background retry loops in test runner
            const id = setTimeout(fn, ms);
            if (id.unref) id.unref();
            return id;
        },
        clearTimeout: (id) => clearTimeout(id),
        fetch: () => Promise.resolve({ ok: false, json: async () => ({}) }),
        Date
    });

    const instrumentedSource = source.replace(
        /\}\)\(\);?\s*$/,
        'window.__dvrTest = { dvrState, switchToLive, findVideoElement, switchToVod, setupControlsForOverlay, checkUrlChange, initDvrBar, updateDvrUI };\n})();'
    );

    vm.runInContext(instrumentedSource, context);

    return {
        context,
        domElements,
        win,
        doc,
        historyObj,
        windowListenerEntries,
        dvrTest: context.window.__dvrTest
    };
}

// BUG-01: DVR SPA transition invokes switchToLive(), restoring video visibility, volume, unmuted state
test('BUG-01: switchToLive() restores visibility, volume, and unmuted state on the native video', () => {
    const { dvrTest, domElements, doc } = createDvrContext();
    const { dvrState, switchToLive } = dvrTest;

    // Create native video element
    const nativeVideo = new FakeElement('VIDEO', 'native-twitch-video');
    nativeVideo.style.visibility = 'hidden';
    nativeVideo.muted = true;
    nativeVideo.volume = 0;
    nativeVideo.paused = true;
    domElements.set('native-video', nativeVideo);

    // Create overlay video
    const overlayVideo = new FakeElement('VIDEO', 'dvr-vod-overlay', ['dvr-overlay-video']);
    domElements.set('dvr-vod-overlay', overlayVideo);

    // Configure DVR state in VOD mode
    dvrState.isVodMode = true;
    dvrState.videoElement = nativeVideo;
    dvrState.overlayVideo = overlayVideo;
    dvrState.savedVolume = 0.85;
    dvrState.savedMuted = true;

    // Execute switchToLive
    switchToLive();

    // Verification
    assert.equal(dvrState.isVodMode, false, 'isVodMode should be reset to false');
    assert.equal(nativeVideo.style.visibility, 'visible', 'Native video visibility must be restored to visible');
    assert.equal(nativeVideo.muted, false, 'Native video must be unmuted (muted = false)');
    assert.equal(nativeVideo.volume, 0.85, 'Native video volume must be restored to savedVolume');
    assert.equal(nativeVideo.played, true, 'Native video play() must be invoked');
    assert.equal(domElements.get('dvr-vod-overlay')?.parentElement, null, 'Overlay video must be removed from DOM');
});

test('BUG-01: SPA URL transition while in VOD mode immediately invokes switchToLive()', () => {
    const { dvrTest, domElements, historyObj, win } = createDvrContext('/streamer1');
    const { dvrState } = dvrTest;

    const nativeVideo = new FakeElement('VIDEO', 'native-twitch-video');
    domElements.set('native-video', nativeVideo);

    // Put into VOD mode
    dvrState.isVodMode = true;
    dvrState.videoElement = nativeVideo;
    dvrState.savedVolume = 0.7;
    nativeVideo.style.visibility = 'hidden';
    nativeVideo.muted = true;

    // Simulate SPA navigation to another channel via pushState
    historyObj.pushState({}, '', '/streamer2');

    // checkUrlChange is hooked into pushState and should have reverted to live
    assert.equal(dvrState.isVodMode, false, 'SPA transition must immediately exit VOD mode');
    assert.equal(nativeVideo.style.visibility, 'visible', 'Native video visibility must be restored to visible on SPA navigation');
    assert.equal(nativeVideo.muted, false, 'Native video must be unmuted on SPA navigation');
});

// BUG-02: findVideoElement() discrimination excluding #dvr-vod-overlay and .dvr-overlay-video
test('BUG-02: findVideoElement() excludes #dvr-vod-overlay and .dvr-overlay-video even if placed first', () => {
    const { dvrTest, domElements } = createDvrContext();
    const { findVideoElement } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    domElements.set('player-container', playerContainer);

    // Overlay video placed first in player container
    const overlayVideo = new FakeElement('VIDEO', 'dvr-vod-overlay', ['dvr-overlay-video']);
    playerContainer.appendChild(overlayVideo);

    // Native Twitch video placed second
    const nativeVideo = new FakeElement('VIDEO', 'real-twitch-video');
    playerContainer.appendChild(nativeVideo);

    const found = findVideoElement();
    assert.ok(found, 'Should find a video element');
    assert.equal(found, nativeVideo, 'Must return the native video element, NOT the overlay video');
    assert.notEqual(found.id, 'dvr-vod-overlay', 'Must not match #dvr-vod-overlay');
    assert.equal(found.classList.has('dvr-overlay-video'), false, 'Must not match .dvr-overlay-video');
});

// BUG-03: Audio controls AbortController detachment in live mode, no stopImmediatePropagation leak
test('BUG-03: Audio controls AbortController detaches listeners upon returning to live mode', () => {
    const { dvrTest, domElements } = createDvrContext();
    const { dvrState, switchToLive, setupControlsForOverlay } = dvrTest;

    const nativeVideo = new FakeElement('VIDEO', 'native-video');
    dvrState.videoElement = nativeVideo;

    const overlay = new FakeElement('DIV', 'dvr-vod-overlay');
    const overlayVideo = new FakeElement('VIDEO', 'dvr-vod-overlay-vid', ['dvr-overlay-video']);
    const volumeSlider = new FakeElement('INPUT', 'dvr-volume-slider');
    const muteBtn = new FakeElement('BUTTON', 'dvr-mute-btn');
    const playPauseBtn = new FakeElement('BUTTON', 'dvr-play-pause-btn');

    overlay.appendChild(overlayVideo);
    overlay.appendChild(volumeSlider);
    overlay.appendChild(muteBtn);
    overlay.appendChild(playPauseBtn);
    domElements.set('dvr-vod-overlay', overlay);

    dvrState.isVodMode = true;
    dvrState.overlayVideo = overlayVideo;

    // Setup controls (instantiates AbortController and adds listeners)
    setupControlsForOverlay(overlay, overlayVideo, volumeSlider, muteBtn, playPauseBtn);
    assert.ok(dvrState.controlsAbortController, 'AbortController should be instantiated in VOD mode');
    const controller = dvrState.controlsAbortController;
    assert.equal(controller.signal.aborted, false, 'AbortController signal should be active');

    // Simulate switching back to live
    switchToLive();

    assert.equal(controller.signal.aborted, true, 'AbortController signal must be aborted in switchToLive');
    assert.equal(dvrState.controlsAbortController, null, 'controlsAbortController reference should be reset to null');
    assert.equal(dvrState.userAdjustingVolume, false, 'userAdjustingVolume flag must be reset to false');

    // Dispatch mousedown on volumeSlider: should not stop propagation or throw
    let propagationStopped = false;
    const fakeEvent = {
        type: 'mousedown',
        stopImmediatePropagation: () => { propagationStopped = true; },
        defaultPrevented: false
    };
    volumeSlider.dispatchEvent(fakeEvent);
    assert.equal(propagationStopped, false, 'No leftover stopImmediatePropagation listener in live mode');
});

// BUG-07: DVR re-initialization on toggle without getting trapped in initialized state
test('BUG-07: Toggling DVR off then on re-initializes cleanly without initialized trap', () => {
    const { dvrTest, win, domElements } = createDvrContext('/streamer1');
    const { dvrState } = dvrTest;

    // Simulate DVR already initialized on streamer1
    dvrState.initialized = true;
    dvrState.enabled = true;
    dvrState.userEnabled = true;
    dvrState.channelName = 'streamer1';

    // 1. User toggles DVR off in popup settings
    win.dispatchEvent(new contextWindowCustomEvent('message', {
        data: {
            type: 'TWITCH_ADBLOCK_SETTINGS',
            settings: { dvrEnabled: false }
        }
    }));

    assert.equal(dvrState.userEnabled, false, 'dvrState.userEnabled should be false after disable toggle');
    assert.equal(dvrState.enabled, false, 'dvrState.enabled should be false after disable toggle');
    assert.equal(dvrState.initialized, false, 'dvrState.initialized must be reset to false to avoid initialization trap');

    // 2. User toggles DVR back on
    let reInitCalledWithForce = false;
    dvrState.initializeForChannel = (force) => {
        if (force === true) reInitCalledWithForce = true;
    };

    win.dispatchEvent(new contextWindowCustomEvent('message', {
        data: {
            type: 'TWITCH_ADBLOCK_SETTINGS',
            settings: { dvrEnabled: true }
        }
    }));

    assert.equal(dvrState.userEnabled, true, 'dvrState.userEnabled should be true after re-enable toggle');
    assert.equal(reInitCalledWithForce, true, 'initializeForChannel(true) must be called with force=true on re-enable');
});

// BUG-15: Cleanup of intervals and observers on off-stream pages in dvr-ui.js
test('BUG-15: Navigating to off-stream route cleans up updateInterval, observers, and hides DVR bar', () => {
    const { dvrTest, domElements, win } = createDvrContext('/streamer1');
    const { dvrState, initDvrBar } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    const videoRef = new FakeElement('DIV', 'video-ref', ['video-ref']);
    playerContainer.appendChild(videoRef);
    const nativeVideo = new FakeElement('VIDEO', 'native-video');
    videoRef.appendChild(nativeVideo);
    domElements.set('player-container', playerContainer);

    // Initialize DVR bar so initializeForChannel is bound
    initDvrBar();

    const dvrBar = playerContainer.querySelector('#twitch-adblocker-dvr-bar');
    assert.ok(dvrBar, 'dvrBar must have been injected into playerContainer');

    let observerDisconnected = false;
    let qualityDisconnected = false;

    dvrState.updateInterval = 999;
    dvrState.domCheckInterval = 888;
    dvrState.overlayObserver = { disconnect: () => { observerDisconnected = true; } };
    dvrState.qualityObserver = { disconnect: () => { qualityDisconnected = true; } };

    // Now navigate to /directory (off-stream page)
    win.location.pathname = '/directory';
    win.location.href = 'https://www.twitch.tv/directory';

    assert.ok(typeof dvrState.initializeForChannel === 'function', 'initializeForChannel must be defined');
    dvrState.initializeForChannel();

    assert.equal(dvrBar.style.display, 'none', 'DVR bar must be hidden on off-stream route');
    assert.equal(dvrState.enabled, false, 'dvrState.enabled must be false on off-stream route');
    assert.equal(dvrState.initialized, false, 'dvrState.initialized must be false on off-stream route');
    assert.equal(dvrState.updateInterval, null, 'updateInterval must be cleared and set to null');
    assert.equal(dvrState.domCheckInterval, null, 'domCheckInterval must be cleared and set to null');
    assert.equal(dvrState.overlayObserver, null, 'overlayObserver must be disconnected and set to null');
    assert.equal(dvrState.qualityObserver, null, 'qualityObserver must be disconnected and set to null');
    assert.equal(observerDisconnected, true, 'overlayObserver.disconnect() must be called');
    assert.equal(qualityDisconnected, true, 'qualityObserver.disconnect() must be called');
});

// Helper for window message events
class contextWindowCustomEvent {
    constructor(type, init = {}) {
        this.type = type;
        this.data = init.data;
    }
}

test('createDvrBar() includes thumbnail preview elements inside tooltip', () => {
    const { dvrTest, domElements } = createDvrContext('/streamer1');
    const { initDvrBar } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    const nativeVideo = new FakeElement('VIDEO', 'native-video');
    playerContainer.appendChild(nativeVideo);
    domElements.set('player-container', playerContainer);

    initDvrBar();

    const dvrBar = playerContainer.querySelector('#twitch-adblocker-dvr-bar');
    assert.ok(dvrBar, 'DVR bar must be injected');
    assert.ok(dvrBar.querySelector('.dvr-tooltip'), 'Must include .dvr-tooltip');
    assert.ok(dvrBar.querySelector('.dvr-tooltip-preview'), 'Must include .dvr-tooltip-preview');
    assert.ok(dvrBar.querySelector('.dvr-tooltip-sprite'), 'Must include .dvr-tooltip-sprite');
    assert.ok(dvrBar.querySelector('.dvr-tooltip-img'), 'Must include .dvr-tooltip-img');
    assert.ok(dvrBar.querySelector('.dvr-tooltip-time'), 'Must include .dvr-tooltip-time');
});

test('off-stream navigation and DVR toggle-off reset thumbnailProvider and clear preview state', () => {
    const { dvrTest, domElements, win } = createDvrContext('/streamer1');
    const { dvrState, initDvrBar } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    const nativeVideo = new FakeElement('VIDEO', 'native-video');
    playerContainer.appendChild(nativeVideo);
    domElements.set('player-container', playerContainer);

    initDvrBar();
    const dvrBar = playerContainer.querySelector('#twitch-adblocker-dvr-bar');
    domElements.set('twitch-adblocker-dvr-bar', dvrBar);

    const tooltip = dvrBar.querySelector('.dvr-tooltip');
    tooltip.classList.add('has-preview');

    let resetCount = 0;
    dvrState.thumbnailProvider = { reset: () => { resetCount++; } };

    // 1. Off-stream navigation
    win.location.pathname = '/directory';
    win.location.href = 'https://www.twitch.tv/directory';
    dvrState.initializeForChannel();
    assert.ok(resetCount >= 1, 'Off-stream cleanup must call thumbnailProvider.reset()');
    assert.equal(tooltip.classList.contains('has-preview'), false, 'has-preview must be cleared on reset');

    // 2. Toggle DVR off via settings message
    const countBeforeToggleOff = resetCount;
    tooltip.classList.add('has-preview');
    win.dispatchEvent(new contextWindowCustomEvent('message', {
        data: {
            type: 'TWITCH_ADBLOCK_SETTINGS',
            settings: { dvrEnabled: false }
        }
    }));
    assert.equal(resetCount, countBeforeToggleOff + 1, 'Disabling DVR via settings must call thumbnailProvider.reset()');
    assert.equal(tooltip.classList.contains('has-preview'), false, 'has-preview must be cleared on DVR disable');
});

test('tooltip hover updates .dvr-tooltip-time without destroying .dvr-tooltip-preview and toggles .has-preview', () => {
    const { dvrTest, domElements } = createDvrContext('/streamer1');
    const { dvrState, initDvrBar } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    const nativeVideo = new FakeElement('VIDEO', 'native-video');
    playerContainer.appendChild(nativeVideo);
    domElements.set('player-container', playerContainer);

    initDvrBar();

    const dvrBar = playerContainer.querySelector('#twitch-adblocker-dvr-bar');
    dvrState.totalDuration = 1000;
    dvrState.thumbnailProvider = {
        requestPreview: (time, cb) => {
            cb({
                type: 'storyboard',
                url: 'https://cdn.example/high-0.jpg',
                bgPosX: -180,
                bgPosY: -101,
                bgWidth: 900,
                bgHeight: 1010
            });
        },
        cancelPending: () => {},
        reset: () => {}
    };

    const progress = dvrBar.querySelector('.dvr-progress-container');
    const tooltip = dvrBar.querySelector('.dvr-tooltip');
    const preview = dvrBar.querySelector('.dvr-tooltip-preview');
    const sprite = dvrBar.querySelector('.dvr-tooltip-sprite');
    const timeEl = dvrBar.querySelector('.dvr-tooltip-time');

    progress.dispatchEvent({ type: 'mousemove', clientX: 250 });

    assert.equal(timeEl.textContent, '00:08:20');
    assert.ok(dvrBar.querySelector('.dvr-tooltip-preview') === preview, '.dvr-tooltip-preview must remain intact');
    assert.equal(tooltip.classList.contains('has-preview'), true, '.has-preview must be set');
    assert.equal(sprite.style.backgroundImage, 'url("https://cdn.example/high-0.jpg")');
    assert.equal(sprite.style.backgroundPosition, '-180px -101px');
});

test('updateDvrUI() in live mode NEVER seeks video.currentTime or calls video.play() (no SourceBuffer.remove interference)', () => {
    const { dvrTest, domElements } = createDvrContext('/streamer1');
    const { dvrState, initDvrBar, updateDvrUI } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    const nativeVideo = new FakeElement('VIDEO', 'native-video');
    let seekWrites = 0;
    let currentTimeVal = 10.0;
    Object.defineProperty(nativeVideo, 'currentTime', {
        get: () => currentTimeVal,
        set: (v) => { seekWrites++; currentTimeVal = v; }
    });
    nativeVideo.readyState = 1;
    nativeVideo.paused = false;
    nativeVideo.seeking = false;
    nativeVideo.ended = false;
    nativeVideo.buffered = {
        length: 2,
        start: (i) => (i === 0 ? 0 : 25.0),
        end: (i) => (i === 0 ? 12.0 : 40.0)
    };
    playerContainer.appendChild(nativeVideo);
    domElements.set('player-container', playerContainer);

    initDvrBar();
    const dvrBar = playerContainer.querySelector('#twitch-adblocker-dvr-bar');
    domElements.set('twitch-adblocker-dvr-bar', dvrBar);

    dvrState.enabled = true;
    dvrState.isVodMode = false;
    dvrState.videoElement = nativeVideo;
    dvrState.totalDuration = 300;

    // Run 5 consecutive 1Hz UI ticks with disjoint ranges, low readyState, and frozen position
    for (let i = 0; i < 5; i++) {
        updateDvrUI();
    }
    assert.equal(seekWrites, 0, 'updateDvrUI() must NEVER mutate video.currentTime in live mode');
    assert.equal(nativeVideo.played, false, 'updateDvrUI() must NEVER call video.play() in live mode');
    assert.equal(currentTimeVal, 10.0);

    // Even when buffered.end throws IndexSizeError during MSE flush, updateDvrUI() must not crash
    nativeVideo.buffered = { length: 1, start: () => { throw new Error('IndexSizeError'); }, end: () => { throw new Error('IndexSizeError'); } };
    assert.doesNotThrow(() => updateDvrUI());
    if (typeof dvrTest.cleanupDvr === 'function') dvrTest.cleanupDvr();
});

// Reusable helpers for keyboard live-DVR unit tests
function createMockHlsClass() {
    const instances = [];
    class MockHls {
        constructor(config = {}) {
            this.config = config;
            this.handlers = {};
            this.loadedSources = [];
            this.startLoadCalls = [];
            this.attachedMedia = null;
            this.destroyed = false;
            this.currentLevel = -1;
            instances.push(this);
        }
        static isSupported() {
            return true;
        }
        on(evt, fn) {
            if (!this.handlers[evt]) this.handlers[evt] = [];
            this.handlers[evt].push(fn);
        }
        off(evt, fn) {
            if (!this.handlers[evt]) return;
            this.handlers[evt] = this.handlers[evt].filter(h => h !== fn);
        }
        emit(evt, data) {
            for (const fn of [...(this.handlers[evt] || [])]) {
                fn(evt, data);
            }
        }
        loadSource(url) {
            this.loadedSources.push(url);
        }
        attachMedia(media) {
            this.attachedMedia = media;
        }
        startLoad(pos) {
            this.startLoadCalls.push(pos);
        }
        destroy() {
            this.destroyed = true;
        }
    }
    MockHls.Events = {
        MANIFEST_PARSED: 'hlsManifestParsed',
        LEVEL_LOADED: 'hlsLevelLoaded',
        FRAG_LOADED: 'hlsFragLoaded',
        ERROR: 'hlsError'
    };
    return { MockHls, instances };
}

function createKeydownEvent(key, overrides = {}) {
    const state = {
        defaultPrevented: false,
        propagationStopped: false,
        immediatePropagationStopped: false
    };
    const evt = {
        type: 'keydown',
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: new FakeElement('BODY'),
        preventDefault() { state.defaultPrevented = true; },
        stopPropagation() { state.propagationStopped = true; },
        stopImmediatePropagation() { state.immediatePropagationStopped = true; },
        ...overrides,
        _state: state
    };
    return evt;
}

function setupLiveKeyboardHarness(pathname = '/streamer1', { attachHls = true } = {}) {
    const ctx = createDvrContext(pathname);
    const { dvrTest, domElements, win, doc } = ctx;
    const { dvrState, initDvrBar } = dvrTest;

    const playerContainer = new FakeElement('DIV', 'player-container', ['video-player']);
    const videoRef = new FakeElement('DIV', 'video-ref', ['video-ref']);
    const nativeVideo = new FakeElement('VIDEO', 'native-twitch-video');
    nativeVideo.volume = 0.6;
    nativeVideo.muted = false;
    videoRef.appendChild(nativeVideo);
    playerContainer.appendChild(videoRef);
    domElements.set('player-container', playerContainer);

    initDvrBar();
    const dvrBar = playerContainer.querySelector('#twitch-adblocker-dvr-bar');
    domElements.set('twitch-adblocker-dvr-bar', dvrBar);

    dvrState.enabled = true;
    dvrState.userEnabled = true;
    dvrState.isSubscriber = false;
    dvrState.channelName = 'streamer1';
    dvrState.vodId = '999001';
    dvrState.vodPlaylistUrl = 'data:application/vnd.apple.mpegurl;base64,I0VYVE0zVQ==';
    dvrState.totalDuration = 3630;
    dvrState.videoElement = nativeVideo;
    dvrState.isVodMode = false;

    const { MockHls, instances: hlsInstances } = createMockHlsClass();
    if (attachHls) {
        win.Hls = MockHls;
    } else {
        win.dispatchEvent(new contextWindowCustomEvent('message', {
            data: {
                type: 'TWITCH_ADBLOCK_SETTINGS',
                resources: { hlsJs: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/scripts/hls.min.js' },
                settings: { dvrEnabled: true }
            }
        }));
    }

    return {
        ...ctx,
        playerContainer,
        videoRef,
        nativeVideo,
        dvrBar,
        MockHls,
        hlsInstances,
        flushMicrotasks: () => new Promise(resolve => setImmediate(resolve))
    };
}

test('Keyboard DVR binds in capture phase on window and ArrowLeft in LIVE mode switches directly to VOD without clicking DVR bar', async () => {
    const h = setupLiveKeyboardHarness('/streamer1');
    const { dvrState } = h.dvrTest;

    // Verify capture-phase registration on window so Twitch player handlers cannot swallow arrow keys
    const keydownEntries = h.windowListenerEntries.keydown || [];
    assert.equal(keydownEntries.length, 1, 'Exactly one keydown listener should be registered on window');
    assert.equal(keydownEntries[0].options?.capture, true, 'keydown listener must use capture phase');

    // Simulate focus inside Twitch's player volume slider (<input type="range" data-a-target="player-volume-slider">)
    const volumeSlider = new FakeElement('INPUT');
    volumeSlider.setAttribute('type', 'range');
    volumeSlider.setAttribute('data-a-target', 'player-volume-slider');

    const ev = createKeydownEvent('ArrowLeft', { target: volumeSlider });
    h.win.dispatchEvent(ev);

    assert.equal(ev._state.defaultPrevented, true, 'ArrowLeft must call preventDefault()');
    assert.equal(ev._state.propagationStopped, true, 'ArrowLeft must call stopPropagation()');
    assert.equal(ev._state.immediatePropagationStopped, true, 'ArrowLeft must call stopImmediatePropagation()');
    assert.equal(dvrState.vodSwitchInProgress, true, 'Live -> VOD transition should start immediately');
    assert.equal(h.dvrBar.classList.contains('visible'), true, 'DVR bar should become visible as visual feedback');

    await h.flushMicrotasks();

    assert.equal(h.hlsInstances.length, 1, 'One HLS instance should be created');
    assert.equal(dvrState.isVodMode, true, 'Should now be in VOD mode');
    assert.ok(dvrState.overlayVideo, 'Overlay video must be created');

    // Simulate HLS playlist loading where published VOD (3590s) lags 40s behind live clock (3630s)
    const hls = h.hlsInstances[0];
    hls.emit(h.MockHls.Events.MANIFEST_PARSED, { levels: [{ height: 1080 }] });
    hls.emit(h.MockHls.Events.LEVEL_LOADED, { details: { totalduration: 3590 } });

    // Must land 10s before published VOD edge (3580), NOT clamped at 3588 (2s before EOF)!
    assert.equal(dvrState.overlayVideo.currentTime, 3580, 'Should seek to vodDuration - 10s for full 10s runway');
    assert.equal(hls.startLoadCalls[hls.startLoadCalls.length - 1], 3580, 'hls.startLoad should be called with 3580');
    assert.equal(dvrState.vodSwitchInProgress, false, 'vodSwitchInProgress clears after LEVEL_LOADED');
    assert.equal(h.dvrBar.querySelector('.dvr-live-btn').textContent, 'GO LIVE');
    assert.equal(h.dvrBar.querySelector('.dvr-current-time').textContent, '00:59:40');
});

test('Rapid ArrowLeft presses from LIVE accumulate cleanly while loading HLS.js and before metadata is ready', async () => {
    const h = setupLiveKeyboardHarness('/streamer1', { attachHls: false });
    const { dvrState } = h.dvrTest;

    // Tap 1: starts loading hls.min.js asynchronously
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    // Tap 2: still awaiting hls.min.js script onload
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    assert.equal(dvrState.pendingSeek?.mode, 'from-live');
    assert.equal(dvrState.pendingSeek?.backOffset, 20, 'Second tap during script load must accumulate to -20s');

    // Complete hls.min.js script load
    const hlsScripts = h.doc.head.children.filter(el => el.tagName === 'SCRIPT');
    assert.equal(hlsScripts.length, 1, 'Only one hls.min.js script tag should be injected');
    h.win.Hls = h.MockHls;
    hlsScripts[0].onload();
    await h.flushMicrotasks();

    assert.equal(h.hlsInstances.length, 1, 'Rapid taps must NOT spawn duplicate HLS instances');

    // Tap 3: after HLS created, before LEVEL_LOADED (overlayVideo.currentTime is still 0!)
    dvrState.overlayVideo.readyState = 0;
    dvrState.overlayVideo.currentTime = 0;
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    assert.equal(dvrState.pendingSeek?.backOffset, 30, 'Third tap before LEVEL_LOADED must accumulate to -30s');

    // LEVEL_LOADED resolves true VOD length (3590s)
    const hls = h.hlsInstances[0];
    hls.emit(h.MockHls.Events.MANIFEST_PARSED, { levels: [{ height: 1080 }] });
    hls.emit(h.MockHls.Events.LEVEL_LOADED, { details: { totalduration: 3590 } });
    assert.equal(dvrState.overlayVideo.currentTime, 3560, 'All 3 rapid taps must resolve to 3590 - 30 = 3560');

    // Tap 4: right after LEVEL_LOADED while readyState is still 0 and video.currentTime still reads 0
    dvrState.overlayVideo.readyState = 0;
    dvrState.overlayVideo.currentTime = 0;
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    assert.equal(dvrState.overlayVideo.currentTime, 3550, 'Tap before HAVE_METADATA must seek to 3550, NEVER 00:00:00');
    assert.equal(hls.startLoadCalls[hls.startLoadCalls.length - 1], 3550, 'hls.startLoad should redirect to 3550');
});

test('Cancelling live->VOD switch with ArrowRight before HLS loads preserves untouched live volume and mute state', async () => {
    const h = setupLiveKeyboardHarness('/streamer1', { attachHls: false });
    const { dvrState } = h.dvrTest;

    h.nativeVideo.volume = 0.35;
    h.nativeVideo.muted = true;

    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    assert.equal(dvrState.vodSwitchInProgress, true);

    // Immediately press ArrowRight to cancel and stay live
    h.win.dispatchEvent(createKeydownEvent('ArrowRight'));
    assert.equal(dvrState.vodSwitchInProgress, false, 'Pending switch should be cancelled');
    assert.equal(dvrState.isVodMode, false);
    assert.equal(h.nativeVideo.volume, 0.35, 'Live volume must remain untouched');
    assert.equal(h.nativeVideo.muted, true, 'Live mute state must remain untouched');

    // Even when hls.min.js finishes loading later, stale switch must abort cleanly
    const hlsScripts = h.doc.head.children.filter(el => el.tagName === 'SCRIPT');
    assert.equal(hlsScripts.length, 1, 'One hls.min.js script tag should be pending');
    h.win.Hls = h.MockHls;
    hlsScripts[0].onload();
    await h.flushMicrotasks();
    assert.equal(h.hlsInstances.length, 0, 'Cancelled switch must not create an HLS instance');
    assert.equal(dvrState.isVodMode, false);
});

test('ArrowRight in VOD seeks forward, returns smoothly to LIVE at VOD edge, and round-trips back to VOD on next ArrowLeft', async () => {
    const h = setupLiveKeyboardHarness('/streamer1');
    const { dvrState } = h.dvrTest;

    // 1. LIVE -> VOD via ArrowLeft x2 (-20s)
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    await h.flushMicrotasks();

    const hls1 = h.hlsInstances[0];
    hls1.emit(h.MockHls.Events.MANIFEST_PARSED, { levels: [{ height: 1080 }] });
    hls1.emit(h.MockHls.Events.LEVEL_LOADED, { details: { totalduration: 3590 } });
    dvrState.overlayVideo.readyState = 4;
    dvrState.overlayVideo.duration = 3590;
    assert.equal(dvrState.overlayVideo.currentTime, 3570);

    // 2. ArrowRight once -> 3580 (stays in VOD)
    h.win.dispatchEvent(createKeydownEvent('ArrowRight'));
    assert.equal(dvrState.isVodMode, true);
    assert.equal(dvrState.overlayVideo.currentTime, 3580);

    // 3. ArrowRight again -> 3590 >= 3588 -> returns to LIVE!
    h.win.dispatchEvent(createKeydownEvent('ArrowRight'));
    assert.equal(dvrState.isVodMode, false, 'Reaching VOD edge with ArrowRight must return to LIVE');
    assert.equal(hls1.destroyed, true, 'HLS instance must be destroyed when returning to LIVE');
    assert.equal(h.nativeVideo.style.visibility, 'visible');

    // 4. ArrowLeft again from LIVE -> smoothly enters VOD again
    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    await h.flushMicrotasks();
    assert.equal(h.hlsInstances.length, 2);
    const hls2 = h.hlsInstances[1];
    hls2.emit(h.MockHls.Events.LEVEL_LOADED, { details: { totalduration: 3620 } });
    assert.equal(dvrState.isVodMode, true);
    assert.equal(dvrState.overlayVideo.currentTime, 3610);
});

test('ArrowLeft in LIVE mode handles totalDuration === 0 by resolving against published VOD length instead of jumping to 00:00:00', async () => {
    const h = setupLiveKeyboardHarness('/streamer1');
    const { dvrState } = h.dvrTest;
    dvrState.totalDuration = 0;

    h.win.dispatchEvent(createKeydownEvent('ArrowLeft'));
    await h.flushMicrotasks();

    const hls = h.hlsInstances[0];
    assert.equal(hls.config.startPosition, -1, 'Should use startPosition -1 when totalDuration is unknown (0)');
    hls.emit(h.MockHls.Events.LEVEL_LOADED, { details: { totalduration: 180 } });
    assert.equal(dvrState.overlayVideo.currentTime, 170, 'Should resolve to 180 - 10 = 170s, not 00:00:00');
    assert.equal(dvrState.totalDuration, 180, 'Should sync totalDuration from published VOD');
});

test('Keyboard DVR never hijacks editable inputs, modifier shortcuts, subscribers, native seekbar, disabled DVR, or VOD/clip routes', () => {
    const h = setupLiveKeyboardHarness('/streamer1');
    const { dvrState } = h.dvrTest;

    // 1. Editable targets: text input, search input, textarea, select, contenteditable + child, shadow DOM input
    const textInput = new FakeElement('INPUT');
    textInput.setAttribute('type', 'text');
    const textarea = new FakeElement('TEXTAREA');
    const select = new FakeElement('SELECT');
    const chatBox = new FakeElement('DIV');
    chatBox.setAttribute('contenteditable', 'true');
    chatBox.isContentEditable = true;
    const chatSpan = new FakeElement('SPAN');
    chatBox.appendChild(chatSpan);
    const shadowHost = new FakeElement('DIV');
    const shadowInput = new FakeElement('INPUT');

    for (const ev of [
        createKeydownEvent('ArrowLeft', { target: textInput }),
        createKeydownEvent('ArrowLeft', { target: textarea }),
        createKeydownEvent('ArrowLeft', { target: select }),
        createKeydownEvent('ArrowLeft', { target: chatBox }),
        createKeydownEvent('ArrowLeft', { target: chatSpan }),
        createKeydownEvent('ArrowLeft', { target: shadowHost, composedPath: () => [shadowInput, shadowHost] }),
        createKeydownEvent('ArrowLeft', { altKey: true }),
        createKeydownEvent('ArrowLeft', { ctrlKey: true }),
        createKeydownEvent('ArrowLeft', { metaKey: true })
    ]) {
        h.win.dispatchEvent(ev);
        assert.equal(ev._state.defaultPrevented, false, 'Editable/modifier event must NOT be hijacked');
        assert.equal(dvrState.vodSwitchInProgress, false);
    }

    // 2. Subscriber (has Twitch native DVR)
    dvrState.isSubscriber = true;
    const subEv = createKeydownEvent('ArrowLeft');
    h.win.dispatchEvent(subEv);
    assert.equal(subEv._state.defaultPrevented, false, 'Subscribers must NOT be hijacked');
    dvrState.isSubscriber = false;

    // 3. Native Twitch seekbar present in DOM
    const nativeSeekbar = new FakeElement('DIV');
    nativeSeekbar.setAttribute('data-a-target', 'player-seekbar');
    h.domElements.set('native-seekbar', nativeSeekbar);
    const nativeEv = createKeydownEvent('ArrowLeft');
    h.win.dispatchEvent(nativeEv);
    assert.equal(nativeEv._state.defaultPrevented, false, 'Native seekbar must NOT be hijacked');
    h.domElements.delete('native-seekbar');

    // 4. DVR disabled in popup
    dvrState.userEnabled = false;
    const disabledEv = createKeydownEvent('ArrowLeft');
    h.win.dispatchEvent(disabledEv);
    assert.equal(disabledEv._state.defaultPrevented, false, 'Disabled DVR must NOT hijack arrow keys');
    dvrState.userEnabled = true;

    // 5. VOD and clip routes
    for (const nonLivePath of ['/videos/123456', '/streamer1/videos', '/streamer1/clip/FunnyClip']) {
        h.win.location.pathname = nonLivePath;
        const routeEv = createKeydownEvent('ArrowLeft');
        h.win.dispatchEvent(routeEv);
        assert.equal(routeEv._state.defaultPrevented, false, `Non-live route ${nonLivePath} must NOT be hijacked`);
    }
});
