// ==UserScript==
// @name         Twitch AdBlocker Modern Interceptor
// @namespace    https://github.com/TISARR-git/AdBlockerTwitch
// @version      34.0.0
// @description  Clean, lightweight Twitch ad interceptor preserving Source quality (1440p / 1080p60)
// @match        *://*.twitch.tv/*
// @run-at       document-start
// ==/UserScript==
(function () {
    'use strict';
    const ourTwitchAdSolutionsVersion = 9999;
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log("skipping vaft as there's another script active. ourVersion:" + ourTwitchAdSolutionsVersion + " activeVersion:" + window.twitchAdSolutionsVersion);
        window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    window.__twitchAdBlockBuild = '1.2.4-20261102.18';

    function injectAdHidingStyles() {
        if (typeof document === 'undefined') return;
        const styleId = 'twitch-adblock-hide-ad-ui';
        if (document.getElementById(styleId)) return;

        const css = `
            [data-a-target="video-ad-label"],
            [data-a-target="video-ad-countdown"],
            [data-a-target="video-ad-text"],
            [data-a-target="video-ad-player-bar"],
            [data-a-target="ad-feedback-container"],
            [data-a-target="ad-banner-container"],
            [data-a-target="player-overlay-ad"],
            [data-a-target="whisper-ad"],
            [data-test-selector="ad-banner-default-text"],
            [data-test-selector="ad-banner"],
            [data-test-selector="ad-overlay"],
            [data-test-selector="video-ad-label"],
            [data-test-selector="video-ad-countdown"],
            [data-test-selector="video-ad-text"],
            [data-test-selector="video-ad-player-bar"],
            [data-test-selector="ad-feedback-container"],
            [data-a-target^="video-ad-"],
            [data-test-selector^="video-ad-"],
            [data-test-selector^="ad-banner"],
            .video-ad__container,
            .video-ad__overlay,
            .video-ad__label,
            .video-ad,
            .ad-banner,
            .ad-banner__container,
            .ad-banner__text,
            .ad-interrupting-overlay,
            .ad-feedback-container,
            .channel-ad-banner,
            .ad-badge,
            .tw-ad-badge,
            .stream-ad-badge {
                display: none !important;
                visibility: hidden !important;
                pointer-events: none !important;
                opacity: 0 !important;
                width: 0 !important;
                height: 0 !important;
                overflow: hidden !important;
            }

            #twitch-adblocker-dvr-bar,
            #twitch-dvr-bar,
            .dvr-bar-wrapper,
            [class*="dvr-"],
            .player-controls,
            [data-a-target="player-controls"],
            [data-a-target^="player-"],
            .video-player,
            .video-player__container,
            .video-player__default-player {
                pointer-events: auto !important;
            }
        `;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = css;

        const target = document.head || document.documentElement;
        if (target && target.appendChild) {
            target.appendChild(style);
        } else if (document.addEventListener) {
            document.addEventListener('DOMContentLoaded', () => {
                const t = document.head || document.documentElement;
                if (t && t.appendChild && !document.getElementById(styleId)) {
                    t.appendChild(style);
                }
            }, { once: true });
        }
    }

    function initAdDomObserver() {
        if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
        if (typeof window !== 'undefined' && window.__twitchAdDomObserverInitialized) return;
        if (typeof window !== 'undefined') window.__twitchAdDomObserverInitialized = true;

        const adSelectorQuery = [
            '[data-a-target="video-ad-label"]',
            '[data-a-target="video-ad-countdown"]',
            '[data-a-target="video-ad-text"]',
            '[data-a-target="video-ad-player-bar"]',
            '[data-a-target="ad-feedback-container"]',
            '[data-a-target="ad-banner-container"]',
            '[data-a-target="player-overlay-ad"]',
            '[data-a-target="whisper-ad"]',
            '[data-test-selector="ad-banner-default-text"]',
            '[data-test-selector="ad-banner"]',
            '[data-test-selector="ad-overlay"]',
            '[data-test-selector="video-ad-label"]',
            '[data-test-selector="video-ad-countdown"]',
            '[data-test-selector="video-ad-text"]',
            '[data-test-selector="video-ad-player-bar"]',
            '[data-test-selector="ad-feedback-container"]',
            '[data-a-target^="video-ad-"]',
            '[data-test-selector^="video-ad-"]',
            '[data-test-selector^="ad-banner"]',
            '.video-ad__container',
            '.video-ad__overlay',
            '.video-ad__label',
            '.video-ad',
            '.ad-banner',
            '.ad-banner__container',
            '.ad-banner__text',
            '.ad-interrupting-overlay',
            '.ad-feedback-container',
            '.channel-ad-banner',
            '.ad-badge',
            '.tw-ad-badge',
            '.stream-ad-badge'
        ].join(', ');

        function isProtectedElement(el) {
            if (!el) return true;
            if (el.id === 'twitch-dvr-bar' || el.id === 'twitch-adblocker-dvr-bar') return true;
            if (el.closest && (
                el.closest('#twitch-dvr-bar') ||
                el.closest('#twitch-adblocker-dvr-bar') ||
                el.closest('.dvr-bar-wrapper') ||
                el.closest('[class*="dvr-"]')
            )) {
                return true;
            }
            if (el.closest && (
                el.closest('.chat-room') ||
                el.closest('[data-a-target="chat-room"]') ||
                el.closest('.stream-chat') ||
                el.closest('.chat-scrollable-area__message-container') ||
                el.closest('#channel-panels-container') ||
                el.closest('[data-a-target="stream-title"]') ||
                el.closest('.channel-info-content')
            )) {
                return true;
            }
            if (el.matches && (
                el.matches('.player-controls') ||
                el.matches('[data-a-target="player-controls"]') ||
                el.matches('.player-controls__left-control-group') ||
                el.matches('.player-controls__right-control-group') ||
                el.matches('[data-a-target^="player-"]') ||
                el.matches('[data-test-selector^="player-"]') ||
                el.matches('[data-a-target*="settings"]') ||
                el.matches('[data-a-target*="quality"]') ||
                el.matches('.video-player__default-player') ||
                el.matches('.video-player') ||
                el.matches('video')
            )) {
                return true;
            }
            const insideControls = el.closest && (
                el.closest('.player-controls') ||
                el.closest('[data-a-target="player-controls"]') ||
                el.closest('.player-controls__left-control-group') ||
                el.closest('.player-controls__right-control-group')
            );
            if (insideControls) {
                if (el.matches && el.matches(adSelectorQuery)) {
                    return false;
                }
                return true;
            }
            return false;
        }

        function neutralizeAdElement(el) {
            if (!el || isProtectedElement(el)) return;
            try {
                if (el.style && el.style.setProperty) {
                    el.style.setProperty('display', 'none', 'important');
                    el.style.setProperty('visibility', 'hidden', 'important');
                    el.style.setProperty('pointer-events', 'none', 'important');
                } else if (el.style) {
                    el.style.display = 'none';
                }
                if (el.remove) {
                    el.remove();
                } else if (el.parentNode && el.parentNode.removeChild) {
                    el.parentNode.removeChild(el);
                }
            } catch (e) {}
        }

        function checkAndPurge(root) {
            if (!root) return;
            if (root.closest && (
                root.closest('#twitch-dvr-bar') ||
                root.closest('#twitch-adblocker-dvr-bar') ||
                root.closest('.dvr-bar-wrapper') ||
                root.closest('[class*="dvr-"]') ||
                root.closest('.chat-room') ||
                root.closest('[data-a-target="chat-room"]') ||
                root.closest('.stream-chat') ||
                root.closest('.chat-scrollable-area__message-container') ||
                root.closest('#channel-panels-container') ||
                root.closest('[data-a-target="stream-title"]') ||
                root.closest('.channel-info-content')
            )) {
                return;
            }
            if (root.matches && root.matches(adSelectorQuery)) {
                neutralizeAdElement(root);
            }
            if (root.querySelectorAll) {
                try {
                    const ads = root.querySelectorAll(adSelectorQuery);
                    for (let idx = 0; idx < ads.length; idx++) {
                        neutralizeAdElement(ads[idx]);
                    }
                } catch (e) {}

                // Shadow DOM traversal & novel/obfuscated ad banner detection
                try {
                    const allElements = root.querySelectorAll('*');
                    for (let idx = 0; idx < allElements.length; idx++) {
                        const el = allElements[idx];
                        if (el && el.shadowRoot) {
                            if (!el.shadowRoot.__adObserverAttached && typeof observer !== 'undefined' && observer && observer.observe) {
                                try {
                                    observer.observe(el.shadowRoot, { childList: true, subtree: true });
                                    el.shadowRoot.__adObserverAttached = true;
                                } catch (e) {}
                            }
                            checkAndPurge(el.shadowRoot);
                        }
                        if (el && !isProtectedElement(el) && (!el.children || el.children.length <= 3)) {
                            const txt = el.textContent ? el.textContent.trim() : '';
                            if (txt && txt.length < 150) {
                                if (/right after this ad break/i.test(txt) ||
                                    /^Ad\s*\(?\d+:\d+/i.test(txt) ||
                                    /^Ad\s+\d+\s+of\s+\d+/i.test(txt) ||
                                    /Commercial break in progress/i.test(txt)) {
                                    neutralizeAdElement(el);
                                }
                            }
                        }
                    }
                } catch (e) {}
            }
            if (root.shadowRoot) {
                if (!root.shadowRoot.__adObserverAttached && typeof observer !== 'undefined' && observer && observer.observe) {
                    try {
                        observer.observe(root.shadowRoot, { childList: true, subtree: true });
                        root.shadowRoot.__adObserverAttached = true;
                    } catch (e) {}
                }
                checkAndPurge(root.shadowRoot);
            }
        }

        const observer = new MutationObserver(mutations => {
            for (let idx = 0; idx < mutations.length; idx++) {
                const m = mutations[idx];
                for (let k = 0; k < m.addedNodes.length; k++) {
                    const node = m.addedNodes[k];
                    if (node && node.nodeType === 1) {
                        checkAndPurge(node);
                    }
                }
            }
        });

        const start = () => {
            const root = document.body || document.documentElement;
            if (root && root.nodeType === 1) {
                checkAndPurge(root);
                if (observer.observe) {
                    observer.observe(root, { childList: true, subtree: true });
                }
            }
        };

        if (document.body) {
            start();
        } else if (document.addEventListener) {
            document.addEventListener('DOMContentLoaded', start, { once: true });
        }
    }

    if (typeof window !== 'undefined') {
        window.injectAdHidingStyles = injectAdHidingStyles;
        window.initAdDomObserver = initAdDomObserver;
    }

    function markInterceptorLoaded() {
        if (typeof document !== 'undefined' && document.documentElement) {
            document.documentElement.dataset.vaftLoaded = 'true';
            document.documentElement.dataset.twitchInterceptorLoaded = 'true';
            return true;
        }
        return false;
    }
    if (typeof document !== 'undefined') {
        injectAdHidingStyles();
        initAdDomObserver();
        if (!markInterceptorLoaded()) {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', () => {
                    markInterceptorLoaded();
                    injectAdHidingStyles();
                    initAdDomObserver();
                }, { once: true });
                document.addEventListener('readystatechange', markInterceptorLoaded);
            }
        }
    }

    if (typeof URL !== 'undefined' && URL.revokeObjectURL && !URL.__twitchRevokeHooked) {
        URL.__twitchRevokeHooked = true;
        const origRevoke = URL.revokeObjectURL;
        Object.defineProperty(URL, '__twitchOriginalRevokeObjectURL', {
            value: origRevoke,
            configurable: true
        });
        URL.revokeObjectURL = function(url) {
            setTimeout(() => {
                try { origRevoke.call(URL, url); } catch (e) {}
            }, 10000);
        };
    }

    function declareOptions(scope) {
        scope.AdSignifier = 'stitched';
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.BackupPlayerTypes = [
            'embed',
            'popout',
            'frontpage',
            'thunderdome'
        ];
        scope.HasTriggeredPlayerReload = false;
        scope.StreamInfos = [];
        scope.StreamInfosByUrl = [];
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingFix = true;
        scope.PlayerBufferingDelay = 600;
        scope.PlayerBufferingSameStateCount = 6;
        scope.PlayerBufferingDangerZone = 0.1;
        scope.PlayerBufferingDoPlayerReload = false;
        scope.PlayerBufferingMinRepeatDelay = 8000;
        scope.PlayerBufferingPrerollCheckEnabled = false;
        scope.PlayerBufferingPrerollCheckOffset = 5;
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdBlockEnabled = true;
        scope.VodUnlockEnabled = true;
        try {
            if (typeof localStorage !== 'undefined') {
                const lsAdBlock = localStorage.getItem('twAdBlockEnabled');
                if (lsAdBlock !== null) scope.AdBlockEnabled = lsAdBlock !== 'false';
                const lsVod = localStorage.getItem('twVodUnlockEnabled');
                if (lsVod !== null) scope.VodUnlockEnabled = lsVod !== 'false';
            }
        } catch (e) {}
        scope.NativeAccountTokens = {};
        scope.AdSegmentCache = new Map();
        scope.AdInitMapCache = new Set();
        scope.LiveInitMapCache = new Set();
        scope.SegmentCodecByUrl = new Map();
        scope.SegmentChannelByUrl = new Map();
        scope.ActiveWorkerChannel = '';
        scope.AllSegmentsAreAdSegments = false;
        scope.BackupSearchDurationMs = 3600;
    }

    let GQLDeviceID = null;
    let ClientVersion = null;
    let ClientSession = null;
    let ClientIntegrityHeader = null;
    let AuthorizationHeader = undefined;
    let NativeAccountTokens = {};
    if (typeof window !== 'undefined') {
        window.NativeAccountTokens = NativeAccountTokens;
    }
    let AdBlockEnabled = true;
    let VodUnlockEnabled = true;
    try {
        if (typeof localStorage !== 'undefined') {
            const lsAdBlock = localStorage.getItem('twAdBlockEnabled');
            if (lsAdBlock !== null) AdBlockEnabled = lsAdBlock !== 'false';
            const lsVod = localStorage.getItem('twVodUnlockEnabled');
            if (lsVod !== null) VodUnlockEnabled = lsVod !== 'false';
        }
    } catch (e) {}
    let IsAdStrippingEnabled = true;
    let AdSignifier = 'stitched';
    let SimulatedAdsDepth = 0;
    let HasTriggeredPlayerReload = false;
    let PlayerBufferingFix = true;
    let PlayerBufferingDelay = 600;
    let PlayerBufferingSameStateCount = 6;
    let PlayerBufferingDangerZone = 0.1;
    let PlayerBufferingDoPlayerReload = false;
    let PlayerBufferingMinRepeatDelay = 8000;
    let PlayerBufferingPrerollCheckEnabled = false;
    let PlayerBufferingPrerollCheckOffset = 5;
    let V2API = false;
    let ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
    let BackupPlayerTypes = [
        'popout',
        { playerType: 'site', platform: 'ps4' },
        'frontpage',
        'channel_home_live',
        'channel_home_carousel',
        { playerType: 'site', platform: 'android' },
        { playerType: 'site', platform: 'ios' },
        { playerType: 'site', platform: 'tv' },
        'embed',
        'thunderdome'
    ];
    let StreamInfos = [];
    let StreamInfosByUrl = [];
    let AdSegmentCache = new Map();
    let AdInitMapCache = new Set();
    let LiveInitMapCache = new Set();
    let SegmentCodecByUrl = new Map();
    let SegmentChannelByUrl = new Map();
    let ActiveWorkerChannel = '';
    let AllSegmentsAreAdSegments = false;
    let BackupSearchDurationMs = 3600;

    function getHeaderValue(headers, key) {
        if (!headers) return null;
        if (typeof headers.get === 'function') {
            return headers.get(key) || headers.get(key.toLowerCase());
        }
        if (Array.isArray(headers)) {
            const lowerKey = key.toLowerCase();
            const found = headers.find(([k]) => typeof k === 'string' && k.toLowerCase() === lowerKey);
            return found ? found[1] : null;
        }
        if (typeof headers === 'object') {
            if (headers[key] !== undefined) return headers[key];
            const lowerKey = key.toLowerCase();
            for (const [k, v] of Object.entries(headers)) {
                if (typeof k === 'string' && k.toLowerCase() === lowerKey) return v;
            }
        }
        return null;
    }

    function cleanResponseHeaders(origHeaders, defaultContentType = 'application/vnd.apple.mpegurl') {
        const cleanHeaders = {};
        if (origHeaders) {
            try {
                if (typeof origHeaders.forEach === 'function') {
                    origHeaders.forEach((value, key) => {
                        const lKey = key.toLowerCase();
                        if (lKey !== 'content-encoding' && lKey !== 'content-length' && lKey !== 'transfer-encoding') {
                            cleanHeaders[key] = value;
                        }
                    });
                } else if (typeof origHeaders === 'object') {
                    for (const key of Object.keys(origHeaders)) {
                        const lKey = key.toLowerCase();
                        if (lKey !== 'content-encoding' && lKey !== 'content-length' && lKey !== 'transfer-encoding') {
                            cleanHeaders[key] = origHeaders[key];
                        }
                    }
                }
            } catch (e) {}
        }
        if (!cleanHeaders['content-type'] && !cleanHeaders['Content-Type']) {
            cleanHeaders['Content-Type'] = defaultContentType;
        }
        if (!cleanHeaders['access-control-allow-origin'] && !cleanHeaders['Access-Control-Allow-Origin']) {
            cleanHeaders['Access-Control-Allow-Origin'] = '*';
        }
        return cleanHeaders;
    }

    function createFallbackMasterPlaylist(channel) {
        const ch = channel ? String(channel).trim().toLowerCase() : 'live';
        return [
            '#EXTM3U',
            '#EXT-X-SESSION-DATA:DATA-ID="CHANNEL-METADATA",VALUE="multitrack_video,multigroup_video"',
            '#EXT-X-STREAM-INF:BANDWIDTH=8302257,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",FRAME-RATE=60.000,SCORE=12.00,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60",IVS-VARIANT-SOURCE="source"',
            `https://usher.ttvnw.net/api/v2/channel/hls/${ch}.m3u8?shield_variant=1080p60`,
            '#EXT-X-STREAM-INF:BANDWIDTH=3322199,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,SCORE=10.00,STABLE-VARIANT-ID="720p60",IVS-NAME="720p60",IVS-VARIANT-SOURCE="source"',
            `https://usher.ttvnw.net/api/v2/channel/hls/${ch}.m3u8?shield_variant=720p60`,
            '#EXT-X-STREAM-INF:BANDWIDTH=1327200,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=30.000,SCORE=8.00,STABLE-VARIANT-ID="480p30",IVS-NAME="480p30",IVS-VARIANT-SOURCE="source"',
            `https://usher.ttvnw.net/api/v2/channel/hls/${ch}.m3u8?shield_variant=480p30`
        ].join('\n');
    }

    let isActivelyStrippingAds = false;
    let adStrippingChannel = '';
    let lastAdStrippingEndedTime = 0;
    let isServingNeutralMedia = false;
    let lastNeutralMediaEndedTime = 0;
    let neutralMediaChannel = '';
    const twitchWorkers = new Set();
    let playerForMonitoringBuffering = null;
    const playerBufferState = {
        position: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        lastFixTime: 0,
        channelName: null,
        hasStreamStarted: false,
        isLive: true
    };

    function hookWindowWorker() {
        const baseWorker = window.Worker;
        if (typeof baseWorker !== 'function' || !baseWorker.prototype) {
            return;
        }
        const newWorker = class Worker extends baseWorker {
            constructor(twitchBlobUrl, options) {
                const blobUrlStr = String(twitchBlobUrl);
                let isTwitchWorker = false;
                try {
                    const parsedUrl = new URL(blobUrlStr, (typeof window !== 'undefined' && window.location) ? window.location.href : 'https://www.twitch.tv');
                    isTwitchWorker = parsedUrl.hostname.includes('twitch') || parsedUrl.hostname.includes('ttvnw') || parsedUrl.protocol === 'blob:';
                } catch { }
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    return;
                }
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    const defaultResolutions = {
                        "chunked": { name: "1080p60", resolution: "1920x1080", frameRate: 60 },
                        "1080p60": { name: "1080p60", resolution: "1920x1080", frameRate: 60 },
                        "1080p30": { name: "1080p30", resolution: "1920x1080", frameRate: 30 },
                        "720p60": { name: "720p60", resolution: "1280x720", frameRate: 60 },
                        "720p30": { name: "720p30", resolution: "1280x720", frameRate: 30 },
                        "480p30": { name: "480p30", resolution: "854x480", frameRate: 30 },
                        "360p30": { name: "360p30", resolution: "640x360", frameRate: 30 },
                        "160p30": { name: "160p", resolution: "284x160", frameRate: 30 }
                    };
                    function createServingID() {
                        const chars = "0123456789abcdefghijklmnopqrstuvwxyz";
                        let id = "";
                        for (let i = 0; i < 32; i++) id += chars[Math.floor(Math.random() * chars.length)];
                        return id;
                    }
                    async function fetchVodGQL(vodID) {
                        const headers = {
                            'Client-Id': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
                            'Accept': 'application/json',
                            'Content-Type': 'application/json'
                        };
                        if (ClientIntegrityHeader) {
                            headers['Client-Integrity'] = ClientIntegrityHeader;
                        }
                        const resp = await fetch("https://gql.twitch.tv/gql", {
                            method: 'POST',
                            body: JSON.stringify({ query: 'query { video(id: "' + vodID + '") { broadcastType, createdAt, seekPreviewsURL, owner { login } }}' }),
                            headers
                        });
                        return resp.json();
                    }
                    async function isValidQuality(url) {
                        try {
                            const response = await fetch(url, { cache: "force-cache" });
                            if (response.ok) {
                                const data = await response.text();
                                if (data.includes(".ts")) {
                                    return { codec: "avc1.4D001E" };
                                }
                                if (data.includes(".mp4")) {
                                    try {
                                        const mp4Req = await fetch(url.replace("index-dvr.m3u8", "init-0.mp4"), { cache: "force-cache" });
                                        if (mp4Req.ok) {
                                            const buffer = await mp4Req.arrayBuffer();
                                            const bytes = new Uint8Array(buffer);
                                            const isHevc = findInBytes(bytes, [0x68, 0x65, 0x76, 0x31]) || findInBytes(bytes, [0x68, 0x76, 0x63, 0x31]);
                                            const codec = isHevc ? "hev1.1.6.L93.B0" : "avc1.4D001E";
                                            const detectedRes = parseTkhdResolution(bytes);
                                            return { codec: codec, detectedResolution: detectedRes };
                                        }
                                    } catch(e) {}
                                    return { codec: "hev1.1.6.L93.B0" };
                                }
                            }
                        } catch(e) {}
                        return null;
                    }
                    function findInBytes(bytes, pattern) {
                        for (let i = 0; i <= bytes.length - pattern.length; i++) {
                            let found = true;
                            for (let j = 0; j < pattern.length; j++) {
                                if (bytes[i + j] !== pattern[j]) { found = false; break; }
                            }
                            if (found) return true;
                        }
                        return false;
                    }
                    function parseTkhdResolution(bytes) {
                        for (let i = 0; i < bytes.length - 8; i++) {
                            if (bytes[i] === 0x74 && bytes[i+1] === 0x6B && bytes[i+2] === 0x68 && bytes[i+3] === 0x64) {
                                const version = bytes[i + 4];
                                const widthOffset = version === 1 ? i + 88 : i + 80;
                                const heightOffset = version === 1 ? i + 92 : i + 84;
                                if (heightOffset + 4 <= bytes.length) {
                                    const width = (bytes[widthOffset] << 8) | bytes[widthOffset + 1];
                                    const height = (bytes[heightOffset] << 8) | bytes[heightOffset + 1];
                                    if (width > 0 && height > 0) {
                                        return { width: width, height: height };
                                    }
                                }
                            }
                        }
                        return null;
                    }
                    async function buildVodM3U8(vodId, isUsherV2) {
                        const data = await fetchVodGQL(vodId);
                        if (!data || !data.data || !data.data.video) {
                            return null;
                        }
                        const vodData = data.data.video;
                        if (!vodData.seekPreviewsURL) {
                            return null;
                        }
                        const currentURL = new URL(vodData.seekPreviewsURL);
                        const domain = currentURL.host;
                        const paths = currentURL.pathname.split("/");
                        const sbIdx = paths.findIndex(function(p) { return p.includes("storyboards"); });
                        if (sbIdx < 1) {
                            return null;
                        }
                        const vodSpecialID = paths[sbIdx - 1];
                        const broadcastType = vodData.broadcastType.toLowerCase();
                        let fakePlaylist = "#EXTM3U\\n#EXT-X-TWITCH-INFO:ORIGIN=\\"s3\\",B=\\"false\\",REGION=\\"EU\\",USER-IP=\\"127.0.0.1\\",SERVING-ID=\\"" + createServingID() + "\\",CLUSTER=\\"cloudfront_vod\\",MANIFEST-CLUSTER=\\"cloudfront_vod\\"";
                        let startQuality = 8534030;
                        let found = 0;
                        const resKeys = Object.keys(defaultResolutions);
                        for (let i = 0; i < resKeys.length; i++) {
                            const resKey = resKeys[i];
                            const resValue = defaultResolutions[resKey];
                            let playlistUrl;
                            if (broadcastType === "highlight") {
                                playlistUrl = "https://" + domain + "/" + vodSpecialID + "/" + resKey + "/highlight-" + vodId + ".m3u8";
                            } else {
                                playlistUrl = "https://" + domain + "/" + vodSpecialID + "/" + resKey + "/index-dvr.m3u8";
                            }
                            const result = await isValidQuality(playlistUrl);
                            if (result) {
                                let actualResolution = resValue.resolution;
                                let actualName = resValue.name;
                                let actualFrameRate = resValue.frameRate;
                                if (resKey === "chunked" && result.detectedResolution) {
                                    const w = result.detectedResolution.width;
                                    const h = result.detectedResolution.height;
                                    actualResolution = w + "x" + h;
                                    if (h >= 2160) { actualName = "2160p60"; }
                                    else if (h >= 1440) { actualName = "1440p60"; }
                                    else if (h >= 1080) { actualName = "1080p60"; }
                                    else { actualName = h + "p" + actualFrameRate; }
                                }
                                found++;
                                const variantSource = resKey === "chunked" ? "source" : "transcode";
                                if (isUsherV2) {
                                    fakePlaylist += "\\n#EXT-X-STREAM-INF:BANDWIDTH=" + startQuality + ",CODECS=\\"" + result.codec + ",mp4a.40.2\\",RESOLUTION=" + actualResolution + ",FRAME-RATE=" + actualFrameRate + ",STABLE-VARIANT-ID=\\"" + resKey + "\\",IVS-NAME=\\"" + actualName + "\\",IVS-VARIANT-SOURCE=\\"" + variantSource + "\\"\\n" + playlistUrl;
                                } else {
                                    fakePlaylist += "\\n#EXT-X-STREAM-INF:BANDWIDTH=" + startQuality + ",CODECS=\\"" + result.codec + ",mp4a.40.2\\",RESOLUTION=" + actualResolution + ",VIDEO=\\"" + actualName + "\\",FRAME-RATE=" + actualFrameRate + "\\n" + playlistUrl;
                                }
                                startQuality -= 100;
                            }
                        }
                        if (found === 0) return null;
                        return fakePlaylist;
                    }
                    ${(typeof cleanResponseHeaders === 'function' ? cleanResponseHeaders.toString() : '')}
                    ${(typeof createFallbackMasterPlaylist === 'function' ? createFallbackMasterPlaylist.toString() : '')}
                    ${stripAdSegments.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${processM3U8.toString()}
                    ${fetchBackupPlaylist.toString()}
                    ${markAdGaps.toString()}
                    ${stabilizeSourceBoundary.toString()}
                    ${summarizePlaylistTimeline.toString()}
                    ${recordPlaylistTransition.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    const workerString = getWasmWorkerJs('${blobUrlStr.replaceAll("'", "%27")}');
                    declareOptions(self);
                    ClientID = ${JSON.stringify(typeof ClientID !== 'undefined' ? ClientID : 'kimne78kx3ncx6brgo4mv6wki5h1ko')};
                    BackupPlayerTypes = ${JSON.stringify(typeof BackupPlayerTypes !== 'undefined' ? BackupPlayerTypes : ['embed', 'popout', 'frontpage', 'thunderdome'])};
                    BackupSearchDurationMs = ${JSON.stringify(typeof BackupSearchDurationMs !== 'undefined' ? BackupSearchDurationMs : 3600)};
                    AdBlockEnabled = ${JSON.stringify(typeof AdBlockEnabled !== 'undefined' ? AdBlockEnabled : true)};
                    VodUnlockEnabled = ${JSON.stringify(typeof VodUnlockEnabled !== 'undefined' ? VodUnlockEnabled : true)};
                    GQLDeviceID = ${JSON.stringify(typeof GQLDeviceID !== 'undefined' ? GQLDeviceID : null)};
                    AuthorizationHeader = ${JSON.stringify(typeof AuthorizationHeader !== 'undefined' ? AuthorizationHeader : null)};
                    ClientIntegrityHeader = ${JSON.stringify(typeof ClientIntegrityHeader !== 'undefined' ? ClientIntegrityHeader : null)};
                    ClientVersion = ${JSON.stringify(typeof ClientVersion !== 'undefined' ? ClientVersion : null)};
                    ClientSession = ${JSON.stringify(typeof ClientSession !== 'undefined' ? ClientSession : null)};
                    NativeAccountTokens = ${JSON.stringify(typeof NativeAccountTokens !== 'undefined' ? NativeAccountTokens : {})};
                    self.addEventListener('message', function(e) {
                        if (!e.data || typeof e.data !== 'object') return;
                        if (e.data.key == 'UpdateClientVersion') {
                            ClientVersion = e.data.value;
                        } else if (e.data.key == 'UpdateClientSession') {
                            ClientSession = e.data.value;
                        } else if (e.data.key == 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = e.data.value;
                        } else if (e.data.key == 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = e.data.value;
                        } else if (e.data.key == 'UpdateDeviceId') {
                            GQLDeviceID = e.data.value;
                        } else if (e.data.key == 'UpdateNativeToken') {
                            if (e.data.channel && e.data.value && e.data.signature) {
                                if (typeof NativeAccountTokens === 'undefined') NativeAccountTokens = {};
                                NativeAccountTokens[e.data.channel.toLowerCase()] = {
                                    value: e.data.value,
                                    signature: e.data.signature
                                };
                            }
                        } else if (e.data.key == 'UpdateSettings') {
                            if (e.data.value) {
                                if (typeof e.data.value.adBlockEnabled !== 'undefined') AdBlockEnabled = e.data.value.adBlockEnabled !== false;
                                if (typeof e.data.value.vodUnlockEnabled !== 'undefined') VodUnlockEnabled = e.data.value.vodUnlockEnabled !== false;
                            }
                        } else if (e.data.key == 'TriggeredPlayerReload') {
                            const isNewPlayerInstance = Boolean(e.data.value && e.data.value.isNewMediaPlayerInstance === true);
                            if (isNewPlayerInstance) {
                                HasTriggeredPlayerReload = true;
                                if (typeof self._resetChannelMediaCaches === 'function') {
                                    self._resetChannelMediaCaches(typeof ActiveWorkerChannel !== 'undefined' ? ActiveWorkerChannel : '');
                                }
                            } else {
                                const ch = typeof ActiveWorkerChannel !== 'undefined' ? ActiveWorkerChannel : '';
                                const si = ch && typeof StreamInfos !== 'undefined' ? StreamInfos[ch] : null;
                                if (si) {
                                    si.allBackupsAdvertisingUntil = 0;
                                    si.backupRetryAfter = 0;
                                    if (si.backupRetryAfterByRendition) si.backupRetryAfterByRendition.clear();
                                }
                            }
                        } else if (e.data.key == 'WorkerFetchResponse') {
                            const resolver = pendingFetchRequests.get(e.data.id);
                            if (resolver) {
                                pendingFetchRequests.delete(e.data.id);
                                resolver(e.data);
                            }
                        }
                    });
                    hookWorkerFetch();
                    if (workerString) {
                        try {
                            eval(workerString);
                            self.postMessage({ key: 'AdBlockDiagnostic', event: 'worker-ready' });
                        } catch (e) {
                            self.postMessage({ key: 'AdBlockDiagnostic', event: 'worker-failed', error: e.name });
                            console.error('[TwitchAdBlocker] Worker eval error:', e);
                        }
                    } else {
                        self.postMessage({ key: 'AdBlockDiagnostic', event: 'worker-source-unavailable' });
                    }
                `;
                const patchedWorkerUrl = URL.createObjectURL(new Blob([newBlobStr], { type: 'application/javascript' }));
                super(patchedWorkerUrl, options);
                twitchWorkers.add(this);
                this.addEventListener('message', async (e) => {
                    if (!e.data) return;
                    if (e.data.key == 'AdBlockDiagnostic') {
                        console.info('[TwitchAdBlocker Diagnostic]', e.data.event, e.data.error || '', e.data.timeline ? JSON.stringify(e.data.timeline) : '', e.data.rendition ? JSON.stringify(e.data.rendition) : '');
                        if (e.data.event === 'ad-gap' && e.data.channel) adRecovery.noteGap(e.data.channel);
                    } else if (e.data.key == 'RequestNativeToken') {
                        if (e.data.channel) {
                            const ch = e.data.channel.toLowerCase();
                            if (typeof NativeAccountTokens !== 'undefined' && NativeAccountTokens[ch]) {
                                try {
                                    this.postMessage({
                                        key: 'UpdateNativeToken',
                                        channel: ch,
                                        value: NativeAccountTokens[ch].value,
                                        signature: NativeAccountTokens[ch].signature
                                    });
                                } catch (err) {}
                            } else if (typeof getAccessToken === 'function') {
                                getAccessToken(ch, 'site').then(async (resp) => {
                                    if (resp && resp.ok) {
                                        const data = await resp.json();
                                        const q = Array.isArray(data) ? data[0] : data;
                                        const st = q?.data?.streamPlaybackAccessToken;
                                        if (st?.value && st?.signature) {
                                            if (typeof NativeAccountTokens === 'undefined') NativeAccountTokens = {};
                                            NativeAccountTokens[ch] = { value: st.value, signature: st.signature };
                                            postTwitchWorkerMessage('UpdateNativeToken', {
                                                channel: ch,
                                                value: st.value,
                                                signature: st.signature
                                            });
                                        }
                                    }
                                }).catch(() => {});
                            }
                        }
                    } else if (e.data.key == 'VodUnlocked') {
                        if (typeof window !== 'undefined' && window.postMessage) {
                            window.postMessage({ type: 'TWITCH_ADBLOCK_VOD_UNLOCKED' }, '*');
                        }
                    } else if (e.data.key == 'AdBlocked') {
                        if (typeof window !== 'undefined' && window.postMessage) {
                            window.postMessage({ type: 'TWITCH_ADBLOCK_AD_BLOCKED' }, '*');
                        }
                    } else if (e.data.key == 'UpdateAdBlockBanner') {
                        if (typeof e.data.isStrippingAdSegments !== 'undefined') {
                            const nextStripping = Boolean(e.data.isStrippingAdSegments);
                            const bannerChannel = e.data.channel ? String(e.data.channel).toLowerCase() : '';
                            const prevAdChannel = (typeof adStrippingChannel !== 'undefined') ? adStrippingChannel : '';
                            const sameChannel = !bannerChannel || !prevAdChannel || bannerChannel === prevAdChannel;
                            const startedStripping = nextStripping && (!isActivelyStrippingAds || (bannerChannel && prevAdChannel !== bannerChannel));
                            const endedStripping = isActivelyStrippingAds && !nextStripping && sameChannel;
                            if (startedStripping && typeof resetPostAdContiguousHealState === 'function') {
                                resetPostAdContiguousHealState();
                            }
                            if (endedStripping && typeof lastAdStrippingEndedTime !== 'undefined') {
                                lastAdStrippingEndedTime = Date.now();
                            }
                            isActivelyStrippingAds = nextStripping;
                            if (typeof adStrippingChannel !== 'undefined') {
                                if (bannerChannel) {
                                    adStrippingChannel = bannerChannel;
                                } else if (!nextStripping) {
                                    adStrippingChannel = '';
                                }
                            }
                            if (endedStripping && typeof healLivePlaybackGap === 'function' &&
                                typeof playerForMonitoringBuffering !== 'undefined' &&
                                playerForMonitoringBuffering?.player?.core && playerForMonitoringBuffering?.state) {
                                try { healLivePlaybackGap(playerForMonitoringBuffering.player, playerForMonitoringBuffering.state, false); } catch {}
                            }
                        }
                    } else if (e.data.key == 'NeutralMediaState') {
                        const nextActive = Boolean(e.data.active);
                        const nextChannel = e.data.channel ? String(e.data.channel).toLowerCase() : '';
                        const prevNeutralChannel = (typeof neutralMediaChannel !== 'undefined') ? neutralMediaChannel : '';
                        const prevServingNeutral = (typeof isServingNeutralMedia !== 'undefined') && Boolean(isServingNeutralMedia);
                        const sameChannel = !nextChannel || !prevNeutralChannel || nextChannel === prevNeutralChannel;
                        const startedNeutral = nextActive && Boolean(nextChannel) && (!prevServingNeutral || prevNeutralChannel !== nextChannel);
                        const endedNeutral = prevServingNeutral && !nextActive && sameChannel;
                        if (startedNeutral && typeof resetPostAdContiguousHealState === 'function') {
                            resetPostAdContiguousHealState();
                        }
                        if (endedNeutral && typeof lastNeutralMediaEndedTime !== 'undefined') {
                            lastNeutralMediaEndedTime = Date.now();
                        }
                        if (typeof isServingNeutralMedia !== 'undefined') isServingNeutralMedia = nextActive;
                        if (typeof neutralMediaChannel !== 'undefined') neutralMediaChannel = nextChannel;
                        if (startedNeutral && typeof adRecovery !== 'undefined' && typeof adRecovery.noteGap === 'function') {
                            adRecovery.noteGap(nextChannel);
                        }
                        if (endedNeutral && typeof healLivePlaybackGap === 'function' &&
                            typeof playerForMonitoringBuffering !== 'undefined' &&
                            playerForMonitoringBuffering?.player?.core && playerForMonitoringBuffering?.state) {
                            try { healLivePlaybackGap(playerForMonitoringBuffering.player, playerForMonitoringBuffering.state, false); } catch {}
                        }
                    } else if (e.data.key == 'PauseResumePlayer') {
                        // Option B: completely suppress destructive pause/resume reloading on live transition to eliminate 0.5s freeze
                    } else if (e.data.key == 'WorkerFetch') {
                        const fetchRequest = e.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest);
                        try {
                            this.postMessage({
                                key: 'WorkerFetchResponse',
                                ...responseData
                            });
                        } catch {}
                    }
                });
            }
            terminate() {
                twitchWorkers.delete(this);
                if (twitchWorkers.size === 0) {
                    if (typeof isActivelyStrippingAds !== 'undefined') isActivelyStrippingAds = false;
                    if (typeof adStrippingChannel !== 'undefined') adStrippingChannel = '';
                    if (typeof lastAdStrippingEndedTime !== 'undefined') lastAdStrippingEndedTime = 0;
                    if (typeof isServingNeutralMedia !== 'undefined') isServingNeutralMedia = false;
                    if (typeof lastNeutralMediaEndedTime !== 'undefined') lastNeutralMediaEndedTime = 0;
                    if (typeof neutralMediaChannel !== 'undefined') neutralMediaChannel = '';
                    if (typeof resetPostAdContiguousHealState === 'function') resetPostAdContiguousHealState();
                }
                return super.terminate();
            }
        };
        window.Worker = newWorker;
    }

    function getWasmWorkerJs(twitchBlobUrl) {
        try {
            const req = new XMLHttpRequest();
            req.open('GET', twitchBlobUrl, false);
            req.overrideMimeType("text/javascript");
            req.send();
            return req.responseText;
        } catch (e) {
            console.error('[TwitchAdBlocker] Failed to read wasm worker script:', e);
            return '';
        }
    }

    function hookWorkerFetch() {
        const safeLog = (typeof console !== 'undefined' && typeof console.log === 'function') ? console.log.bind(console) : () => {};
        const safeWarn = (typeof console !== 'undefined' && typeof console.warn === 'function') ? console.warn.bind(console) : safeLog;
        const safeError = (typeof console !== 'undefined' && typeof console.error === 'function') ? console.error.bind(console) : safeLog;

        safeLog('hookWorkerFetch (interceptor)');
        const realFetch = fetch;

        function cleanResponseHeaders(origHeaders, defaultContentType = 'application/vnd.apple.mpegurl') {
            const cleanHeaders = {};
            if (origHeaders) {
                try {
                    if (typeof origHeaders.forEach === 'function') {
                        origHeaders.forEach((value, key) => {
                            const lKey = key.toLowerCase();
                            if (lKey !== 'content-encoding' && lKey !== 'content-length' && lKey !== 'transfer-encoding') {
                                cleanHeaders[key] = value;
                            }
                        });
                    } else if (typeof origHeaders === 'object') {
                        for (const key of Object.keys(origHeaders)) {
                            const lKey = key.toLowerCase();
                            if (lKey !== 'content-encoding' && lKey !== 'content-length' && lKey !== 'transfer-encoding') {
                                cleanHeaders[key] = origHeaders[key];
                            }
                        }
                    }
                } catch (e) {}
            }
            if (!cleanHeaders['content-type'] && !cleanHeaders['Content-Type']) {
                cleanHeaders['Content-Type'] = defaultContentType;
            }
            if (!cleanHeaders['access-control-allow-origin'] && !cleanHeaders['Access-Control-Allow-Origin']) {
                cleanHeaders['Access-Control-Allow-Origin'] = '*';
            }
            return cleanHeaders;
        }

        function createFallbackMasterPlaylist(channel) {
            const ch = channel ? String(channel).trim().toLowerCase() : 'live';
            return [
                '#EXTM3U',
                '#EXT-X-SESSION-DATA:DATA-ID="CHANNEL-METADATA",VALUE="multitrack_video,multigroup_video"',
                '#EXT-X-STREAM-INF:BANDWIDTH=8302257,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",FRAME-RATE=60.000,SCORE=12.00,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60",IVS-VARIANT-SOURCE="source"',
                `https://usher.ttvnw.net/api/v2/channel/hls/${ch}.m3u8?shield_variant=1080p60`,
                '#EXT-X-STREAM-INF:BANDWIDTH=3322199,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,SCORE=10.00,STABLE-VARIANT-ID="720p60",IVS-NAME="720p60",IVS-VARIANT-SOURCE="source"',
                `https://usher.ttvnw.net/api/v2/channel/hls/${ch}.m3u8?shield_variant=720p60`,
                '#EXT-X-STREAM-INF:BANDWIDTH=1327200,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=30.000,SCORE=8.00,STABLE-VARIANT-ID="480p30",IVS-NAME="480p30",IVS-VARIANT-SOURCE="source"',
                `https://usher.ttvnw.net/api/v2/channel/hls/${ch}.m3u8?shield_variant=480p30`
            ].join('\n');
        }

        // Neutral MPEG-TS segment (2444 bytes: 13 packets of 188 bytes with valid PAT, PMT, 1920x1080 AVC video 0.5s, and 48kHz AAC audio)
        const neutralTsBase64 = 'R0AREABC8CUAAcEAAP8B/wAB/IAUSBIBBkZGbXBlZwlTZXJ2aWNlMDF3fEPK//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQAAQAACwDQABwQAAAAHwACqxBLL//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dQABAAArAXAAHBAADhAfAAD+EA8AAb4QHwAEAEMyv/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EBMAdQAAB+zH4AAAAB4AAAgIAFIQAH52EAAAABCfAAAAABZ01AKNoB4AiflwEQAAADABAAAAMAgPGDKgAAAAFo7wGUsgAAAWWIhD/we+IDzBp+/o2NAAADAAADAAADAAADAAFXSIWKAyq2AAADAAADAAMYAAADAyQAAAMDiAAAAwP4AAAEyAAACGgAABAQAAAYoAAAOwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwBHAQERAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAEcBATJNAP////////////////////////////////////////////////////////////////////////////////////////////////////8DAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAEBR0AAEQAAsA0AAcEAAAAB8AAqsQSy//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HUAARAAKwFwABwQAA4QHwAA/hAPAAG+EB8ABABDMr/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dBATNiEAAAqr5+AP////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgAACAgAUhAAmXKQAAAAEJ8AAAAAFBmiY/AAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAKCR0EAMAFAAAABwAD2gIAFIQAH2GH/8UyAA9/83gIATGF2YzYxLjIyLjEwMABCIAjBGDj/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CFHAQAxcQD/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////EARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHEdBADJBQP////////////////////////////////////////////////////////////////////////////////////8AAAHAAHCAgAUhAAnXYf/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwcRx//EP////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8=';
        // Neutral CMAF fMP4 Initialization segment (ftyp + moov boxes, 1252 bytes: Track 1 = AAC mp4a.40.2 48000Hz, Track 2 = H.264 1920x1080 avc1.64002A 90000Hz)
        const neutralMp4InitBase64 = 'AAAAHGZ0eXBpc281AAACAGlzbzVpc282bXA0MQAABMhtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAABv3RyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAVttZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAAEGbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADKc3RibAAAAH5zdHNkAAAAAAAAAAEAAABubXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAA2ZXNkcwAAAAADgICAJQABAASAgIAXQBUAAAAAAPoAAAD6AAWAgIAFEZBW5QAGgICAAQIAAAAUYnRydAAAAAAAAPoAAAD6AAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAB7HRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAHgAAABDgAAAAAAYhtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAV+QAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAEzbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAA83N0YmwAAACnc3RzZAAAAAAAAAABAAAAl2F2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAHgAQ4AEgAAABIAAAAAAAAAAEVTGF2YzYxLjIyLjEwMCBsaWJ4MjY0AAAAAAAAAAAAAAAY//8AAAAxYXZjQwFkACr/4QAZZ01AKNoB4AiflwEQAAADABAAAAMBQPGDKgEABWjvDyyAAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAAAAACB0cmV4AAAAAAAAAAIAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS45LjEwMA==';
        // Neutral CMAF fMP4 Media Fragment (moof + mdat boxes, 1304 bytes: Track 1 = 25 AAC samples 0.533s, Track 2 = 5 H.264 1920x1080 frames 0.500s)
        const neutralMp4MediaBase64 = 'AAABpG1vb2YAAAAQbWZoZAAAAAAAAAABAAABFHRyYWYAAAAcdGZoZAACADgAAAABAAAEAAAAABcCAAAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAADcdHJ1bgAAAwEAAAAZAAABrAAABAAAAAAXAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAAAcAAAAAGAAAAeHRyYWYAAAAcdGZoZAACADgAAAACAAAqqAAAAa0BAQAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAABAdHJ1bgAAAwUAAAAFAAACUwIAAAAAACqoAAABrQAAIygAAABGAAAjKAAAAEYAACMoAAAARgAAIygAAABGAAADdG1kYXTeAgBMYXZjNjEuMjIuMTAwAEIgCMEYOCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHAAAAalliIQP//73aJ8Cm15hqoDklcUl20+B/6tncHyP6QMAAAMAAAMAAAMAAAMAABD3oXw9uA8M6OigAAADAAADABGAAAADA0YAAAMBRgAAAwC3gAAAfQAAAwBkgAAAcQAAAwB/AAADAJkAAAMBDQAAAwICAAADAxQAAAdgAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAAgIQAAAEJBmiYh//6plgAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAADQgAAABCQZpGIf/+qZYAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAA0JAAAAQkGaZiHf/qmWAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAANCAAAAEJBmoYhv/6nhAAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAGfE=';
        function base64ToUint8(b64) {
            if (typeof atob === 'function') {
                const bin = atob(b64);
                const u8 = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
                return u8;
            }
            if (typeof Buffer !== 'undefined') {
                return new Uint8Array(Buffer.from(b64, 'base64'));
            }
            const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
            const lookup = new Uint8Array(256);
            for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
            const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
            const bytesLen = Math.floor((clean.length * 3) / 4);
            const bytes = new Uint8Array(bytesLen);
            let p = 0;
            for (let i = 0; i < clean.length; i += 4) {
                const enc1 = lookup[clean.charCodeAt(i)] || 0;
                const enc2 = lookup[clean.charCodeAt(i + 1)] || 0;
                const enc3 = lookup[clean.charCodeAt(i + 2)] || 0;
                const enc4 = lookup[clean.charCodeAt(i + 3)] || 0;
                if (p < bytes.length) bytes[p++] = (enc1 << 2) | (enc2 >> 4);
                if (p < bytes.length) bytes[p++] = ((enc2 & 15) << 4) | (enc3 >> 2);
                if (p < bytes.length) bytes[p++] = ((enc3 & 3) << 6) | enc4;
            }
            return bytes;
        }

        const neutralTsBytes = base64ToUint8(neutralTsBase64);
        const neutralMp4InitBytes = base64ToUint8(neutralMp4InitBase64);
        const neutralMp4MediaBytes = base64ToUint8(neutralMp4MediaBase64);

        // Codec-matched 2.000s neutral CMAF profiles (ffmpeg-encoded & Chromium MSE verified)
        // Prevents Error #4000 (MEDIA_ERR_SRC_NOT_SUPPORTED) on HEVC 1440p60, AV1, audio-only, and video-only SourceBuffers
        // and prevents 0.5s buffer starvation stalls & ABR quality downgrades during preroll/midroll breaks.
        const NEUTRAL_CMAF_BASE64 = {
            avc_aac: { initB64: 'AAAAGGZ0eXBpc282AAACAGlzbzZtcDQxAAAEyG1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAG/dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAABW21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAu4AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAQZtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAMpzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAACABAAAAAAu4AAAAAAADZlc2RzAAAAAAOAgIAlAAEABICAgBdAFQAAAAAA+gAAAPoABYCAgAURkFblAAaAgIABAgAAABRidHJ0AAAAAAAA+gAAAPoAAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAHsdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAeAAAAEOAAAAAABiG1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAABX5AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAATNtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADzc3RibAAAAKdzdHNkAAAAAAAAAAEAAACXYXZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAeABDgASAAAAEgAAAAAAAAAARVMYXZjNjEuMjIuMTAwIGxpYngyNjQAAAAAAAAAAAAAABj//wAAADFhdmNDAULAKv/hABlnQsAq2gHgCJ+XARAAAAMAEAAAAwFA8YMqAQAFaM4BlyAAAAAQcGFzcAAAAAEAAAABAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAABIbXZleAAAACB0cmV4AAAAAAAAAAEAAAABAAAAAAAAAAAAAAAAAAAAIHRyZXgAAAAAAAAAAgAAAAEAAAAAAAAAAAAAAAAAAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYxLjkuMTAw', mediaB64: 'AAAD/G1vb2YAAAAQbWZoZAAAAAAAAAABAAADRHRyYWYAAAAcdGZoZAACADgAAAABAAAEAAAAABcCAAAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAAMMdHJ1bgEAAwEAAABfAAAEBAAABAAAAAAXAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAADAAAAAAYAAACgdHJhZgAAABx0ZmhkAAIAOAAAAAIAACMoAAAaXAEBAAAAAAAUdGZkdAEAAAAAAAAAAAAAAAAAAGh0cnVuAQACBQAAABQAAAZPAgAAAAAAGlwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAdk21kYXTeAgBMYXZjNjEuMjIuMTAwAEIgCMEYOCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHAAAAkYGBf//QtxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI0IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MSBkZWJsb2NrPTA6MDowIGFuYWx5c2U9MDowIG1lPWRpYSBzdWJtZT0wIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0yNCBsb29rYWhlYWRfdGhyZWFkcz00IHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yMCBrZXlpbnRfbWluPTExIHNjZW5lY3V0PTAgaW50cmFfcmVmcmVzaD0wIHJjPWNyZiBtYnRyZWU9MCBjcmY9NTEuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0wAIAAABgOZYiEOiYoABWTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk6666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666666668AAAAAIQZogNoAD/DAAAAAIQZpANoAD/DAAAAAIQZpgNoAD/DAAAAAIQZqAOoAD/DAAAAAIQZqgOoAD/DAAAAAIQZrAOoAD/DAAAAAIQZrgOoAD/DAAAAAIQZsAOoAD/DAAAAAIQZsgOoAD/DAAAAAIQZtAOoAD/DAAAAAIQZtgOoAD/DAAAAAIQZuAOoAD/DAAAAAIQZugOoAD/DAAAAAIQZvAOoAD/DAAAAAIQZvgOoAD/DAAAAAIQZoAOoAD/DAAAAAIQZogOoAD/DAAAAAIQZpAOoAD/DAAAAAIQZpgOoAD/DAAAABubWZyYQAAACt0ZnJhAQAAAAAAAAEAAAAAAAAAAQAAAAAAAAAAAAAAAAAABOABAQEAAAArdGZyYQEAAAAAAAACAAAAAAAAAAEAAAAAAAAAAAAAAAAAAATgAQEBAAAAEG1mcm8AAAAAAAAAbg==' },
            hevc_aac: { initB64: 'AAAAGGZ0eXBpc282AAACAGlzbzZtcDQxAAAN/21vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAG/dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAABW21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAu4AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAQZtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAMpzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAACABAAAAAAu4AAAAAAADZlc2RzAAAAAAOAgIAlAAEABICAgBdAFQAAAAAA+gAAAPoABYCAgAURkFblAAaAgIABAgAAABRidHJ0AAAAAAAA+gAAAPoAAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAsjdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAoAAAAFoAAAAAAKv21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAABX5AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAACmptaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAoqc3RibAAACd5zdHNkAAAAAAAAAAEAAAnOaGV2MQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAoABaAASAAAAEgAAAAAAAAAARVMYXZjNjEuMjIuMTAwIGxpYngyNjUAAAAAAAAAAAAAABj//wAACV5odmNDAQFgAAAAkAAAAAAAlvAA/P34+AAADwQgAAEAGEABDAH//wFgAAADAJAAAAMAAAMAlroCQCEAAQArQgEBAWAAAAMAkAAAAwAAAwCWoAFAIAWhZbpKTC8BaAgAAAMACAAAAwBQQCIAAQAGRAHAcYMSJwABCOJOAQX//////////90sot4JtRdH27tVpP5/wvxOeDI2NSAoYnVpbGQgMjEzKSAtIDQuMCsxOS0yNmQyYmFiMDpbV2luZG93c11bR0NDIDE0LjIuMF1bNjQgYml0XSA4Yml0KzEwYml0KzEyYml0IC0gSC4yNjUvSEVWQyBjb2RlYyAtIENvcHlyaWdodCAyMDEzLTIwMTggKGMpIE11bHRpY29yZXdhcmUsIEluYyAtIGh0dHA6Ly94MjY1Lm9yZyAtIG9wdGlvbnM6IGNwdWlkPTExMTEwMzkgZnJhbWUtdGhyZWFkcz00IG51bWEtcG9vbHM9MTYgd3BwIG5vLXBtb2RlIG5vLXBtZSBuby1wc25yIG5vLXNzaW0gbG9nLWxldmVsPS0xIGJpdGRlcHRoPTggaW5wdXQtY3NwPTEgZnBzPTEwLzEgaW5wdXQtcmVzPTI1NjB4MTQ0MCBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MSBuby1hbGxvdy1ub24tY29uZm9ybWFuY2Ugbm8tcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1lb2Igbm8tZW9zIG5vLWhyZCBpbmZvIGhhc2g9MCB0ZW1wb3JhbC1sYXllcnM9MCBvcGVuLWdvcCBtaW4ta2V5aW50PTIwIGtleWludD0yMCBnb3AtbG9va2FoZWFkPTAgYmZyYW1lcz0wIGItYWRhcHQ9MCBuby1iLXB5cmFtaWQgYmZyYW1lLWJpYXM9MCByYy1sb29rYWhlYWQ9NSBsb29rYWhlYWQtc2xpY2VzPTggc2NlbmVjdXQ9MCBuby1oaXN0LXNjZW5lY3V0IHJhZGw9MCBuby1zcGxpY2Ugbm8taW50cmEtcmVmcmVzaCBjdHU9MzIgbWluLWN1LXNpemU9MTYgbm8tcmVjdCBuby1hbXAgbWF4LXR1LXNpemU9MzIgdHUtaW50ZXItZGVwdGg9MSB0dS1pbnRyYS1kZXB0aD0xIGxpbWl0LXR1PTAgcmRvcS1sZXZlbD0wIGR5bmFtaWMtcmQ9MC4wMCBuby1zc2ltLXJkIG5vLXNpZ25oaWRlIG5vLXRza2lwIG5yLWludHJhPTAgbnItaW50ZXI9MCBuby1jb25zdHJhaW5lZC1pbnRyYSBzdHJvbmctaW50cmEtc21vb3RoaW5nIG1heC1tZXJnZT0yIGxpbWl0LXJlZnM9MCBuby1saW1pdC1tb2RlcyBtZT0wIHN1Ym1lPTAgbWVyYW5nZT01NyB0ZW1wb3JhbC1tdnAgbm8tZnJhbWUtZHVwIG5vLWhtZSBuby13ZWlnaHRwIG5vLXdlaWdodGIgbm8tYW5hbHl6ZS1zcmMtcGljcyBkZWJsb2NrPTA6MCBuby1zYW8gbm8tc2FvLW5vbi1kZWJsb2NrIHJkPTIgc2VsZWN0aXZlLXNhbz0wIGVhcmx5LXNraXAgcnNraXAgZmFzdC1pbnRyYSBuby10c2tpcC1mYXN0IG5vLWN1LWxvc3NsZXNzIG5vLWItaW50cmEgbm8tc3BsaXRyZC1za2lwIHJkcGVuYWx0eT0wIHBzeS1yZD0yLjAwIHBzeS1yZG9xPTAuMDAgbm8tcmQtcmVmaW5lIG5vLWxvc3NsZXNzIGNicXBvZmZzPTAgY3JxcG9mZnM9MCByYz1jcXAgcXA9NTEgaXByYXRpbz0xLjQwIGFxLW1vZGU9MCBhcS1zdHJlbmd0aD0wLjAwIG5vLWN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT0yIHRyYW5zZmVyPTIgY29sb3JtYXRyaXg9MiBjaHJvbWFsb2M9MCBkaXNwbGF5LXdpbmRvdz0wIGNsbD0wLDAgbWluLWx1bWE9MCBtYXgtbHVtYT0yNTUgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IG5vLW9wdC1jdS1kZWx0YS1xcCBuby1hcS1tb3Rpb24gbm8taGRyMTAgbm8taGRyMTAtb3B0IG5vLWRoZHIxMC1vcHQgbm8taWRyLXJlY292ZXJ5LXNlaSBhbmFseXNpcy1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLXNhdmUtcmV1c2UtbGV2ZWw9MCBhbmFseXNpcy1sb2FkLXJldXNlLWxldmVsPTAgc2NhbGUtZmFjdG9yPTAgcmVmaW5lLWludHJhPTAgcmVmaW5lLWludGVyPTAgcmVmaW5lLW12PTEgcmVmaW5lLWN0dS1kaXN0b3J0aW9uPTAgbm8tbGltaXQtc2FvIGN0dS1pbmZvPTAgbm8tbG93cGFzcy1kY3QgcmVmaW5lLWFuYWx5c2lzLXR5cGU9MCBjb3B5LXBpYz0xIG1heC1hdXNpemUtZmFjdG9yPTEuMCBuby1keW5hbWljLXJlZmluZSBuby1zaW5nbGUtc2VpIG5vLWhldmMtYXEgbm8tc3Z0IG5vLWZpZWxkIHFwLWFkYXB0YXRpb24tcmFuZ2U9MS4wMCBzY2VuZWN1dC1hd2FyZS1xcD0wIGNvbmZvcm1hbmNlLXdpbmRvdy1vZmZzZXRzIHJpZ2h0PTAgYm90dG9tPTAgZGVjb2Rlci1tYXgtcmF0ZT0wIG5vLXZidi1saXZlLW11bHRpLXBhc3Mgbm8tbWNzdGYgbm8tc2JyY4AAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAAAAACB0cmV4AAAAAAAAAAIAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS45LjEwMA==', mediaB64: 'AAAD/G1vb2YAAAAQbWZoZAAAAAAAAAABAAADRHRyYWYAAAAcdGZoZAACADgAAAABAAAEAAAAABcCAAAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAAMMdHJ1bgEAAwEAAABfAAAEBAAABAAAAAAXAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAADAAAAAAYAAACgdHJhZgAAABx0ZmhkAAIAOAAAAAIAACMoAAADiAEBAAAAAAAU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' },
            hvc1_aac: { initB64: 'AAAAGGZ0eXBpc282AAACAGlzbzZtcDQxAAAN/21vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAG/dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAABW21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAu4AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAQZtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAMpzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAACABAAAAAAu4AAAAAAADZlc2RzAAAAAAOAgIAlAAEABICAgBdAFQAAAAAA+gAAAPoABYCAgAURkFblAAaAgIABAgAAABRidHJ0AAAAAAAA+gAAAPoAAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAsjdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAoAAAAFoAAAAAAKv21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAABX5AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAACmptaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAoqc3RibAAACd5zdHNkAAAAAAAAAAEAAAnOaHZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAoABaAASAAAAEgAAAAAAAAAARVMYXZjNjEuMjIuMTAwIGxpYngyNjUAAAAAAAAAAAAAABj//wAACV5odmNDAQFgAAAAkAAAAAAAlvAA/P34+AAADwSgAAEAGEABDAH//wFgAAADAJAAAAMAAAMAlroCQKEAAQArQgEBAWAAAAMAkAAAAwAAAwCWoAFAIAWhZbpKTC8BaAgAAAMACAAAAwBQQKIAAQAGRAHAcYMSJwABCOJOAQX//////////90sot4JtRdH27tVpP5/wvxOeDI2NSAoYnVpbGQgMjEzKSAtIDQuMCsxOS0yNmQyYmFiMDpbV2luZG93c11bR0NDIDE0LjIuMF1bNjQgYml0XSA4Yml0KzEwYml0KzEyYml0IC0gSC4yNjUvSEVWQyBjb2RlYyAtIENvcHlyaWdodCAyMDEzLTIwMTggKGMpIE11bHRpY29yZXdhcmUsIEluYyAtIGh0dHA6Ly94MjY1Lm9yZyAtIG9wdGlvbnM6IGNwdWlkPTExMTEwMzkgZnJhbWUtdGhyZWFkcz00IG51bWEtcG9vbHM9MTYgd3BwIG5vLXBtb2RlIG5vLXBtZSBuby1wc25yIG5vLXNzaW0gbG9nLWxldmVsPS0xIGJpdGRlcHRoPTggaW5wdXQtY3NwPTEgZnBzPTEwLzEgaW5wdXQtcmVzPTI1NjB4MTQ0MCBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MSBuby1hbGxvdy1ub24tY29uZm9ybWFuY2Ugbm8tcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1lb2Igbm8tZW9zIG5vLWhyZCBpbmZvIGhhc2g9MCB0ZW1wb3JhbC1sYXllcnM9MCBvcGVuLWdvcCBtaW4ta2V5aW50PTIwIGtleWludD0yMCBnb3AtbG9va2FoZWFkPTAgYmZyYW1lcz0wIGItYWRhcHQ9MCBuby1iLXB5cmFtaWQgYmZyYW1lLWJpYXM9MCByYy1sb29rYWhlYWQ9NSBsb29rYWhlYWQtc2xpY2VzPTggc2NlbmVjdXQ9MCBuby1oaXN0LXNjZW5lY3V0IHJhZGw9MCBuby1zcGxpY2Ugbm8taW50cmEtcmVmcmVzaCBjdHU9MzIgbWluLWN1LXNpemU9MTYgbm8tcmVjdCBuby1hbXAgbWF4LXR1LXNpemU9MzIgdHUtaW50ZXItZGVwdGg9MSB0dS1pbnRyYS1kZXB0aD0xIGxpbWl0LXR1PTAgcmRvcS1sZXZlbD0wIGR5bmFtaWMtcmQ9MC4wMCBuby1zc2ltLXJkIG5vLXNpZ25oaWRlIG5vLXRza2lwIG5yLWludHJhPTAgbnItaW50ZXI9MCBuby1jb25zdHJhaW5lZC1pbnRyYSBzdHJvbmctaW50cmEtc21vb3RoaW5nIG1heC1tZXJnZT0yIGxpbWl0LXJlZnM9MCBuby1saW1pdC1tb2RlcyBtZT0wIHN1Ym1lPTAgbWVyYW5nZT01NyB0ZW1wb3JhbC1tdnAgbm8tZnJhbWUtZHVwIG5vLWhtZSBuby13ZWlnaHRwIG5vLXdlaWdodGIgbm8tYW5hbHl6ZS1zcmMtcGljcyBkZWJsb2NrPTA6MCBuby1zYW8gbm8tc2FvLW5vbi1kZWJsb2NrIHJkPTIgc2VsZWN0aXZlLXNhbz0wIGVhcmx5LXNraXAgcnNraXAgZmFzdC1pbnRyYSBuby10c2tpcC1mYXN0IG5vLWN1LWxvc3NsZXNzIG5vLWItaW50cmEgbm8tc3BsaXRyZC1za2lwIHJkcGVuYWx0eT0wIHBzeS1yZD0yLjAwIHBzeS1yZG9xPTAuMDAgbm8tcmQtcmVmaW5lIG5vLWxvc3NsZXNzIGNicXBvZmZzPTAgY3JxcG9mZnM9MCByYz1jcXAgcXA9NTEgaXByYXRpbz0xLjQwIGFxLW1vZGU9MCBhcS1zdHJlbmd0aD0wLjAwIG5vLWN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT0yIHRyYW5zZmVyPTIgY29sb3JtYXRyaXg9MiBjaHJvbWFsb2M9MCBkaXNwbGF5LXdpbmRvdz0wIGNsbD0wLDAgbWluLWx1bWE9MCBtYXgtbHVtYT0yNTUgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IG5vLW9wdC1jdS1kZWx0YS1xcCBuby1hcS1tb3Rpb24gbm8taGRyMTAgbm8taGRyMTAtb3B0IG5vLWRoZHIxMC1vcHQgbm8taWRyLXJlY292ZXJ5LXNlaSBhbmFseXNpcy1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLXNhdmUtcmV1c2UtbGV2ZWw9MCBhbmFseXNpcy1sb2FkLXJldXNlLWxldmVsPTAgc2NhbGUtZmFjdG9yPTAgcmVmaW5lLWludHJhPTAgcmVmaW5lLWludGVyPTAgcmVmaW5lLW12PTEgcmVmaW5lLWN0dS1kaXN0b3J0aW9uPTAgbm8tbGltaXQtc2FvIGN0dS1pbmZvPTAgbm8tbG93cGFzcy1kY3QgcmVmaW5lLWFuYWx5c2lzLXR5cGU9MCBjb3B5LXBpYz0xIG1heC1hdXNpemUtZmFjdG9yPTEuMCBuby1keW5hbWljLXJlZmluZSBuby1zaW5nbGUtc2VpIG5vLWhldmMtYXEgbm8tc3Z0IG5vLWZpZWxkIHFwLWFkYXB0YXRpb24tcmFuZ2U9MS4wMCBzY2VuZWN1dC1hd2FyZS1xcD0wIGNvbmZvcm1hbmNlLXdpbmRvdy1vZmZzZXRzIHJpZ2h0PTAgYm90dG9tPTAgZGVjb2Rlci1tYXgtcmF0ZT0wIG5vLXZidi1saXZlLW11bHRpLXBhc3Mgbm8tbWNzdGYgbm8tc2JyY4AAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAAAAACB0cmV4AAAAAAAAAAIAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS45LjEwMA==', mediaB64: 'AAAD/G1vb2YAAAAQbWZoZAAAAAAAAAABAAADRHRyYWYAAAAcdGZoZAACADgAAAABAAAEAAAAABcCAAAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAAMMdHJ1bgEAAwEAAABfAAAEBAAABAAAAAAXAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAADAAAAAAYAAACgdHJhZgAAABx0ZmhkAAIAOAAAAAIAACMoAAADiAEBAAAAAAAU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' },
            av1_aac: { initB64: 'AAAAHGZ0eXBpc282AAACAGlzbzZhdjAxbXA0MQAABLptb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAABv3RyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAVttZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAAEGbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADKc3RibAAAAH5zdHNkAAAAAAAAAAEAAABubXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAA2ZXNkcwAAAAADgICAJQABAASAgIAXQBUAAAAAAPoAAAD6AAWAgIAFEZBW5QAGgICAAQIAAAAUYnRydAAAAAAAAPoAAAD6AAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAB3nRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAHgAAABDgAAAAAAXptZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAV+QAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAElbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAA5XN0YmwAAACZc3RzZAAAAAAAAAABAAAAiWF2MDEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAHgAQ4AEgAAABIAAAAAAAAAAEXTGF2YzYxLjIyLjEwMCBsaWJzdnRhdjEAAAAAAAAAAAAY//8AAAAZYXYxQ4EIDAAKCwAAAEKrv8NwC+ABAAAACmZpZWwBAAAAABBwYXNwAAAAAQAAAAEAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAEhtdmV4AAAAIHRyZXgAAAAAAAAAAQAAAAEAAAAAAAAAAAAAAAAAAAAgdHJleAAAAAAAAAACAAAAAQAAAAAAAAAAAAAAAAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuOS4xMDA=', mediaB64: 'AAAD/G1vb2YAAAAQbWZoZAAAAAAAAAABAAADRHRyYWYAAAAcdGZoZAACADgAAAABAAAEAAAAABcCAAAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAAMMdHJ1bgEAAwEAAABfAAAEBAAABAAAAAAXAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAADAAAAAAYAAACgdHJhZgAAABx0ZmhkAAIAOAAAAAIAACMoAAAAPgEBAAAAAAAUdGZkdAEAAAAAAAAAAAAAAAAAAGh0cnVuAQACBQAAABQAAAZPAgAAAAAAAD4AAAB9AAAAAwAAABUAAAADAAAAKgAAAAMAAAAVAAAAAwAAAEIAAAADAAAAFQAAAAMAAAAqAAAAAwAAABgAAAADAAAALAAAAAMAAAAUAAAEVm1kYXTeAgBMYXZjNjEuMjIuMTAwAEIgCMEYOCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHAoLAAAAQqu/w3Er5AEyLxAAnACP/4YQwACAl9AOFHo0SQJ8mS4hCYM/BoRxYSfO+m5NOSun5Ohi6MBL1FoGMhooEAAkkkkZPAEAABgADADe7YueaaOnTIegcDIdKAgBBJIAETwBAAAIAAwAAL5jXWGqTz3hfJl1NjoyFigEhASSbZE+QAAAQABgAAQcG5bDhaAyEygCiASStpE/QAAAQABgAAe1fQMyEzADAAkltiJ/gAAAgADAAAni82AaAegyEzAGABttbSJ/gAAAgADAAAni82AaAdgyEygGCAttbZE/QAAAQABgAAe1fQMyEzALABbbtiJ/gAAAgADAAAni82AaAegyEzAOABts2yJ/gAAAgADAAAni82AaAbgyFigMBAbbABE+QAAAQABgAAQcG5bDhaAyEygKiAbbtpE/QAAAQABgAAe1fQMyEzATAA23tiJ/gAAAgADAAAni82AaAegyEzAWABttbSJ/gAAAgADAAAni82AaAdgyEygOCAttABE/QAAAQABgAAe1fQMyEzAbABbbtiJ/gAAAgADAAAni82AaAegyFjAeABtsACJ/gAAAgADAAP+3/lPlLIAaAYgyEygSAEAAABE/AQAAGAAIANTV0sAyFTAiAgAASSJ/gAAAgADAAP82wKKBkBoBmDISMCYEBJJJIn+AAACAAAAA0GZOAAAAbm1mcmEAAAArdGZyYQEAAAAAAAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAATWAQEBAAAAK3RmcmEBAAAAAAAAAgAAAAAAAAABAAAAAAAAAAAAAAAAAAAE1gEBAQAAABBtZnJvAAAAAAAAAG4=' },
            aac_only: { initB64: 'AAAAGGZ0eXBpc282AAACAGlzbzZtcDQxAAACvG1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAG/dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAABW21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAu4AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAQZtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAMpzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAACABAAAAAAu4AAAAAAADZlc2RzAAAAAAOAgIAlAAEABICAgBdAFQAAAAAA+gAAAPoABYCAgAURkFblAAaAgIABAgAAABRidHJ0AAAAAAAA+gAAAPoAAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAAobXZleAAAACB0cmV4AAAAAAAAAAEAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS45LjEwMA==', mediaB64: 'AAADXG1vb2YAAAAQbWZoZAAAAAAAAAABAAADRHRyYWYAAAAcdGZoZAACADgAAAABAAAEAAAAABcCAAAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAAMMdHJ1bgEAAwEAAABfAAADZAAABAAAAAAXAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAAEAAAAAAYAAAQAAAAABgAABAAAAAAGAAADAAAAAAYAAAJTbWRhdN4CAExhdmM2MS4yMi4xMDAAQiAIwRg4IRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcIRAEYIwcAAAAQ21mcmEAAAArdGZyYQEAAAAAAAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAALUAQEBAAAAEG1mcm8AAAAAAAAAQw==' },
            avc_only: { initB64: 'AAAAGGZ0eXBpc282AAACAGlzbzZtcDQxAAAC6W1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAHsdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAeAAAAEOAAAAAABiG1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAABX5AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAATNtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADzc3RibAAAAKdzdHNkAAAAAAAAAAEAAACXYXZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAeABDgASAAAAEgAAAAAAAAAARVMYXZjNjEuMjIuMTAwIGxpYngyNjQAAAAAAAAAAAAAABj//wAAADFhdmNDAULAKv/hABlnQsAq2gHgCJ+XARAAAAMAEAAAAwFA8YMqAQAFaM4BlyAAAAAQcGFzcAAAAAEAAAABAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAAobXZleAAAACB0cmV4AAAAAAAAAAEAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS45LjEwMA==', mediaB64: 'AAAAuG1vb2YAAAAQbWZoZAAAAAAAAAABAAAAoHRyYWYAAAAcdGZoZAACADgAAAABAAAjKAAAGlwBAQAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAABodHJ1bgEAAgUAAAAUAAAAwAIAAAAAABpcAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAG0htZGF0AAACRgYF//9C3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjQgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0xIGRlYmxvY2s9MDowOjAgYW5hbHlzZT0wOjAgbWU9ZGlhIHN1Ym1lPTAgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MCBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTAgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9MCB0aHJlYWRzPTI0IGxvb2thaGVhZF90aHJlYWRzPTQgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTIwIGtleWludF9taW49MTEgc2NlbmVjdXQ9MCBpbnRyYV9yZWZyZXNoPTAgcmM9Y3JmIG1idHJlZT0wIGNyZj01MS4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTAAgAAAGA5liIQ6JigAFZOTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrwAAAAAhBmiA2gAP8MAAAAAhBmkA2gAP8MAAAAAhBmmA2gAP8MAAAAAhBmoA6gAP8MAAAAAhBmqA6gAP8MAAAAAhBmsA6gAP8MAAAAAhBmuA6gAP8MAAAAAhBmwA6gAP8MAAAAAhBmyA6gAP8MAAAAAhBm0A6gAP8MAAAAAhBm2A6gAP8MAAAAAhBm4A6gAP8MAAAAAhBm6A6gAP8MAAAAAhBm8A6gAP8MAAAAAhBm+A6gAP8MAAAAAhBmgA6gAP8MAAAAAhBmiA6gAP8MAAAAAhBmkA6gAP8MAAAAAhBmmA6gAP8MAAAAENtZnJhAAAAK3RmcmEBAAAAAAAAAQAAAAAAAAABAAAAAAAAAAAAAAAAAAADAQEBAQAAABBtZnJvAAAAAAAAAEM=' },
            hevc_only: { initB64: 'AAAAGGZ0eXBpc282AAACAGlzbzZtcDQxAAAMIG1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAAAAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAsjdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAoAAAAFoAAAAAAKv21kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAABX5AAAAAAVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAACmptaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAoqc3RibAAACd5zdHNkAAAAAAAAAAEAAAnOaGV2MQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAoABaAASAAAAEgAAAAAAAAAARVMYXZjNjEuMjIuMTAwIGxpYngyNjUAAAAAAAAAAAAAABj//wAACV5odmNDAQFgAAAAkAAAAAAAlvAA/P34+AAADwQgAAEAGEABDAH//wFgAAADAJAAAAMAAAMAlroCQCEAAQArQgEBAWAAAAMAkAAAAwAAAwCWoAFAIAWhZbpKTC8BaAgAAAMACAAAAwBQQCIAAQAGRAHAcYMSJwABCOJOAQX//////////90sot4JtRdH27tVpP5/wvxOeDI2NSAoYnVpbGQgMjEzKSAtIDQuMCsxOS0yNmQyYmFiMDpbV2luZG93c11bR0NDIDE0LjIuMF1bNjQgYml0XSA4Yml0KzEwYml0KzEyYml0IC0gSC4yNjUvSEVWQyBjb2RlYyAtIENvcHlyaWdodCAyMDEzLTIwMTggKGMpIE11bHRpY29yZXdhcmUsIEluYyAtIGh0dHA6Ly94MjY1Lm9yZyAtIG9wdGlvbnM6IGNwdWlkPTExMTEwMzkgZnJhbWUtdGhyZWFkcz00IG51bWEtcG9vbHM9MTYgd3BwIG5vLXBtb2RlIG5vLXBtZSBuby1wc25yIG5vLXNzaW0gbG9nLWxldmVsPS0xIGJpdGRlcHRoPTggaW5wdXQtY3NwPTEgZnBzPTEwLzEgaW5wdXQtcmVzPTI1NjB4MTQ0MCBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MSBuby1hbGxvdy1ub24tY29uZm9ybWFuY2Ugbm8tcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1lb2Igbm8tZW9zIG5vLWhyZCBpbmZvIGhhc2g9MCB0ZW1wb3JhbC1sYXllcnM9MCBvcGVuLWdvcCBtaW4ta2V5aW50PTIwIGtleWludD0yMCBnb3AtbG9va2FoZWFkPTAgYmZyYW1lcz0wIGItYWRhcHQ9MCBuby1iLXB5cmFtaWQgYmZyYW1lLWJpYXM9MCByYy1sb29rYWhlYWQ9NSBsb29rYWhlYWQtc2xpY2VzPTggc2NlbmVjdXQ9MCBuby1oaXN0LXNjZW5lY3V0IHJhZGw9MCBuby1zcGxpY2Ugbm8taW50cmEtcmVmcmVzaCBjdHU9MzIgbWluLWN1LXNpemU9MTYgbm8tcmVjdCBuby1hbXAgbWF4LXR1LXNpemU9MzIgdHUtaW50ZXItZGVwdGg9MSB0dS1pbnRyYS1kZXB0aD0xIGxpbWl0LXR1PTAgcmRvcS1sZXZlbD0wIGR5bmFtaWMtcmQ9MC4wMCBuby1zc2ltLXJkIG5vLXNpZ25oaWRlIG5vLXRza2lwIG5yLWludHJhPTAgbnItaW50ZXI9MCBuby1jb25zdHJhaW5lZC1pbnRyYSBzdHJvbmctaW50cmEtc21vb3RoaW5nIG1heC1tZXJnZT0yIGxpbWl0LXJlZnM9MCBuby1saW1pdC1tb2RlcyBtZT0wIHN1Ym1lPTAgbWVyYW5nZT01NyB0ZW1wb3JhbC1tdnAgbm8tZnJhbWUtZHVwIG5vLWhtZSBuby13ZWlnaHRwIG5vLXdlaWdodGIgbm8tYW5hbHl6ZS1zcmMtcGljcyBkZWJsb2NrPTA6MCBuby1zYW8gbm8tc2FvLW5vbi1kZWJsb2NrIHJkPTIgc2VsZWN0aXZlLXNhbz0wIGVhcmx5LXNraXAgcnNraXAgZmFzdC1pbnRyYSBuby10c2tpcC1mYXN0IG5vLWN1LWxvc3NsZXNzIG5vLWItaW50cmEgbm8tc3BsaXRyZC1za2lwIHJkcGVuYWx0eT0wIHBzeS1yZD0yLjAwIHBzeS1yZG9xPTAuMDAgbm8tcmQtcmVmaW5lIG5vLWxvc3NsZXNzIGNicXBvZmZzPTAgY3JxcG9mZnM9MCByYz1jcXAgcXA9NTEgaXByYXRpbz0xLjQwIGFxLW1vZGU9MCBhcS1zdHJlbmd0aD0wLjAwIG5vLWN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT0yIHRyYW5zZmVyPTIgY29sb3JtYXRyaXg9MiBjaHJvbWFsb2M9MCBkaXNwbGF5LXdpbmRvdz0wIGNsbD0wLDAgbWluLWx1bWE9MCBtYXgtbHVtYT0yNTUgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IG5vLW9wdC1jdS1kZWx0YS1xcCBuby1hcS1tb3Rpb24gbm8taGRyMTAgbm8taGRyMTAtb3B0IG5vLWRoZHIxMC1vcHQgbm8taWRyLXJlY292ZXJ5LXNlaSBhbmFseXNpcy1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLXNhdmUtcmV1c2UtbGV2ZWw9MCBhbmFseXNpcy1sb2FkLXJldXNlLWxldmVsPTAgc2NhbGUtZmFjdG9yPTAgcmVmaW5lLWludHJhPTAgcmVmaW5lLWludGVyPTAgcmVmaW5lLW12PTEgcmVmaW5lLWN0dS1kaXN0b3J0aW9uPTAgbm8tbGltaXQtc2FvIGN0dS1pbmZvPTAgbm8tbG93cGFzcy1kY3QgcmVmaW5lLWFuYWx5c2lzLXR5cGU9MCBjb3B5LXBpYz0xIG1heC1hdXNpemUtZmFjdG9yPTEuMCBuby1keW5hbWljLXJlZmluZSBuby1zaW5nbGUtc2VpIG5vLWhldmMtYXEgbm8tc3Z0IG5vLWZpZWxkIHFwLWFkYXB0YXRpb24tcmFuZ2U9MS4wMCBzY2VuZWN1dC1hd2FyZS1xcD0wIGNvbmZvcm1hbmNlLXdpbmRvdy1vZmZzZXRzIHJpZ2h0PTAgYm90dG9tPTAgZGVjb2Rlci1tYXgtcmF0ZT0wIG5vLXZidi1saXZlLW11bHRpLXBhc3Mgbm8tbWNzdGYgbm8tc2JyY4AAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAAKG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuOS4xMDA=', mediaB64: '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' },
            hvc1_only: { initB64: 'AAAAHGZ0eXBpc281AAACAGlzbzVpc282bXA0MQAADB9tb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAALInRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAKAAAABaAAAAAACr5tZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAV+QAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAppbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAKKXN0YmwAAAndc3RzZAAAAAAAAAABAAAJzWh2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAKAAWgAEgAAABIAAAAAAAAAAEVTGF2YzYxLjIyLjEwMCBsaWJ4MjY1AAAAAAAAAAAAAAAY//8AAAldaHZjQwEBYAAAAJAAAAAAAJbwAPz9+PgAAA8EoAABABhAAQwB//8BYAAAAwCQAAADAAADAJa6AkChAAEAK0IBAQFgAAADAJAAAAMAAAMAlqABQCAFoWW6SkwvAWgIAAADAAgAAAMAUECiAAEABkQBwHGDEicAAQjhTgEF///////////cLKLeCbUXR9u7VaT+f8L8TngyNjUgKGJ1aWxkIDIxMykgLSA0LjArMTktMjZkMmJhYjA6W1dpbmRvd3NdW0dDQyAxNC4yLjBdWzY0IGJpdF0gOGJpdCsxMGJpdCsxMmJpdCAtIEguMjY1L0hFVkMgY29kZWMgLSBDb3B5cmlnaHQgMjAxMy0yMDE4IChjKSBNdWx0aWNvcmV3YXJlLCBJbmMgLSBodHRwOi8veDI2NS5vcmcgLSBvcHRpb25zOiBjcHVpZD0xMTExMDM5IGZyYW1lLXRocmVhZHM9NCBudW1hLXBvb2xzPTE2IHdwcCBuby1wbW9kZSBuby1wbWUgbm8tcHNuciBuby1zc2ltIGxvZy1sZXZlbD0wIGJpdGRlcHRoPTggaW5wdXQtY3NwPTEgZnBzPTEwLzEgaW5wdXQtcmVzPTI1NjB4MTQ0MCBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MSBuby1hbGxvdy1ub24tY29uZm9ybWFuY2Ugbm8tcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1lb2Igbm8tZW9zIG5vLWhyZCBpbmZvIGhhc2g9MCB0ZW1wb3JhbC1sYXllcnM9MCBvcGVuLWdvcCBtaW4ta2V5aW50PTIwIGtleWludD0yMCBnb3AtbG9va2FoZWFkPTAgYmZyYW1lcz0wIGItYWRhcHQ9MCBuby1iLXB5cmFtaWQgYmZyYW1lLWJpYXM9MCByYy1sb29rYWhlYWQ9NSBsb29rYWhlYWQtc2xpY2VzPTggc2NlbmVjdXQ9MCBuby1oaXN0LXNjZW5lY3V0IHJhZGw9MCBuby1zcGxpY2Ugbm8taW50cmEtcmVmcmVzaCBjdHU9MzIgbWluLWN1LXNpemU9MTYgbm8tcmVjdCBuby1hbXAgbWF4LXR1LXNpemU9MzIgdHUtaW50ZXItZGVwdGg9MSB0dS1pbnRyYS1kZXB0aD0xIGxpbWl0LXR1PTAgcmRvcS1sZXZlbD0wIGR5bmFtaWMtcmQ9MC4wMCBuby1zc2ltLXJkIG5vLXNpZ25oaWRlIG5vLXRza2lwIG5yLWludHJhPTAgbnItaW50ZXI9MCBuby1jb25zdHJhaW5lZC1pbnRyYSBzdHJvbmctaW50cmEtc21vb3RoaW5nIG1heC1tZXJnZT0yIGxpbWl0LXJlZnM9MCBuby1saW1pdC1tb2RlcyBtZT0wIHN1Ym1lPTAgbWVyYW5nZT01NyB0ZW1wb3JhbC1tdnAgbm8tZnJhbWUtZHVwIG5vLWhtZSBuby13ZWlnaHRwIG5vLXdlaWdodGIgbm8tYW5hbHl6ZS1zcmMtcGljcyBkZWJsb2NrPTA6MCBuby1zYW8gbm8tc2FvLW5vbi1kZWJsb2NrIHJkPTIgc2VsZWN0aXZlLXNhbz0wIGVhcmx5LXNraXAgcnNraXAgZmFzdC1pbnRyYSBuby10c2tpcC1mYXN0IG5vLWN1LWxvc3NsZXNzIG5vLWItaW50cmEgbm8tc3BsaXRyZC1za2lwIHJkcGVuYWx0eT0wIHBzeS1yZD0yLjAwIHBzeS1yZG9xPTAuMDAgbm8tcmQtcmVmaW5lIG5vLWxvc3NsZXNzIGNicXBvZmZzPTAgY3JxcG9mZnM9MCByYz1jcXAgcXA9NTEgaXByYXRpbz0xLjQwIGFxLW1vZGU9MCBhcS1zdHJlbmd0aD0wLjAwIG5vLWN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT0yIHRyYW5zZmVyPTIgY29sb3JtYXRyaXg9MiBjaHJvbWFsb2M9MCBkaXNwbGF5LXdpbmRvdz0wIGNsbD0wLDAgbWluLWx1bWE9MCBtYXgtbHVtYT0yNTUgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IG5vLW9wdC1jdS1kZWx0YS1xcCBuby1hcS1tb3Rpb24gbm8taGRyMTAgbm8taGRyMTAtb3B0IG5vLWRoZHIxMC1vcHQgbm8taWRyLXJlY292ZXJ5LXNlaSBhbmFseXNpcy1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLXNhdmUtcmV1c2UtbGV2ZWw9MCBhbmFseXNpcy1sb2FkLXJldXNlLWxldmVsPTAgc2NhbGUtZmFjdG9yPTAgcmVmaW5lLWludHJhPTAgcmVmaW5lLWludGVyPTAgcmVmaW5lLW12PTEgcmVmaW5lLWN0dS1kaXN0b3J0aW9uPTAgbm8tbGltaXQtc2FvIGN0dS1pbmZvPTAgbm8tbG93cGFzcy1kY3QgcmVmaW5lLWFuYWx5c2lzLXR5cGU9MCBjb3B5LXBpYz0xIG1heC1hdXNpemUtZmFjdG9yPTEuMCBuby1keW5hbWljLXJlZmluZSBuby1zaW5nbGUtc2VpIG5vLWhldmMtYXEgbm8tc3Z0IG5vLWZpZWxkIHFwLWFkYXB0YXRpb24tcmFuZ2U9MS4wMCBzY2VuZWN1dC1hd2FyZS1xcD0wIGNvbmZvcm1hbmNlLXdpbmRvdy1vZmZzZXRzIHJpZ2h0PTAgYm90dG9tPTAgZGVjb2Rlci1tYXgtcmF0ZT0wIG5vLXZidi1saXZlLW11bHRpLXBhc3Mgbm8tbWNzdGYgbm8tc2JyY4AAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAAKG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuOS4xMDA=', mediaB64: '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' },
            av1_only: { initB64: 'AAAAIGZ0eXBpc281AAACAGlzbzVpc282YXYwMW1wNDEAAALbbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAAAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAd50cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAB4AAAAQ4AAAAAAF6bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAFfkAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABJW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOVzdGJsAAAAmXN0c2QAAAAAAAAAAQAAAIlhdjAxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAB4AEOABIAAAASAAAAAAAAAABF0xhdmM2MS4yMi4xMDAgbGlic3Z0YXYxAAAAAAAAAAAAGP//AAAAGWF2MUOBCAwACgsAAABCq7/DcAvgAQAAAApmaWVsAQAAAAAQcGFzcAAAAAEAAAABAAAAEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAAobXZleAAAACB0cmV4AAAAAAAAAAEAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS45LjEwMA==', mediaB64: 'AAAAuG1vb2YAAAAQbWZoZAAAAAAAAAABAAAAoHRyYWYAAAAcdGZoZAACADgAAAABAAAjKAAAAD4BAQAAAAAAFHRmZHQBAAAAAAAAAAAAAAAAAABodHJ1bgAAAgUAAAAUAAAAwAIAAAAAAAA+AAAAfQAAAAMAAAAVAAAAAwAAACoAAAADAAAAFQAAAAMAAABCAAAAAwAAABUAAAADAAAAKgAAAAMAAAAYAAAAAwAAACwAAAADAAAAFAAAAgttZGF0CgsAAABCq7/DcSvkATIvEACcAI//hhDAAICX0A4UejRJAnyZLiEJgz8GhHFhJ876bk05K6fk6GLowEvUWgYyGigQACSSSRk8AQAAGAAMAN7ti55po6dMh6BwMh0oCAEEkgARPAEAAAgADAAAvmNdYapPPeF8mXU2OjIWKASEBJJtkT5AAABAAGAABBwblsOFoDITKAKIBJK2kT9AAABAAGAAB7V9AzITMAMACSW2In+AAACAAMAACeLzYBoB6DITMAYAG21tIn+AAACAAMAACeLzYBoB2DITKAYIC21tkT9AAABAAGAAB7V9AzITMAsAFtu2In+AAACAAMAACeLzYBoB6DITMA4AG2zbIn+AAACAAMAACeLzYBoBuDIWKAwEBtsAET5AAABAAGAABBwblsOFoDITKAqIBtu2kT9AAABAAGAAB7V9AzITMBMADbe2In+AAACAAMAACeLzYBoB6DITMBYAG21tIn+AAACAAMAACeLzYBoB2DITKA4IC20AET9AAABAAGAAB7V9AzITMBsAFtu2In+AAACAAMAACeLzYBoB6DIWMB4AG2wAIn+AAACAAMAA/7f+U+UsgBoBiDITKBIAQAAAET8BAAAYAAgA1NXSwDIVMCICAABJIn+AAACAAMAA/zbAooGQGgGYMhIwJgQEkkkif4AAAIAAAADQZk4AAABDbWZyYQAAACt0ZnJhAQAAAAAAAAEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAvsBAQEAAAAQbWZybwAAAAAAAABD' }
        };
        const neutralCmafDecodedCache = Object.create(null);

        function selectNeutralMp4Profile(codecsStr) {
            if (!codecsStr || typeof codecsStr !== 'string') return 'default';
            const lower = codecsStr.toLowerCase();
            const hasAudio = lower.includes('mp4a') || lower.includes('opus') || lower.includes('ac-3') || lower.includes('ec-3');
            const hasHev1 = lower.includes('hev1');
            const hasHvc1 = lower.includes('hvc1');
            const hasAv1 = lower.includes('av01');
            const hasAvc = lower.includes('avc1') || lower.includes('avc3');
            if (hasHev1) return hasAudio ? 'hevc_aac' : 'hevc_only';
            if (hasHvc1) return hasAudio ? 'hvc1_aac' : 'hvc1_only';
            if (hasAv1) return hasAudio ? 'av1_aac' : 'av1_only';
            if (hasAvc) return hasAudio ? 'avc_aac' : 'avc_only';
            if (hasAudio) return 'aac_only';
            return 'default';
        }

        function getNeutralCmafProfile(profileKey) {
            const key = (profileKey && NEUTRAL_CMAF_BASE64[profileKey]) ? profileKey : 'default';
            if (key === 'default') {
                return { key: 'default', initBytes: neutralMp4InitBytes, mediaBytes: neutralMp4MediaBytes, isLegacyHalfSec: true };
            }
            if (!neutralCmafDecodedCache[key]) {
                const entry = NEUTRAL_CMAF_BASE64[key];
                neutralCmafDecodedCache[key] = {
                    key,
                    initBytes: base64ToUint8(entry.initB64),
                    mediaBytes: base64ToUint8(entry.mediaB64),
                    isLegacyHalfSec: false
                };
            }
            return neutralCmafDecodedCache[key];
        }

        function detectInitBoxCodecProfile(u8) {
            if (!u8 || u8.length < 16) return 'default';
            const limit = Math.min(u8.length - 4, 8192);
            let hasHev1 = false, hasHvc1 = false, hasAv01 = false, hasAvc1 = false, hasMp4a = false;
            for (let i = 0; i <= limit; i++) {
                const a = u8[i], b = u8[i + 1], c = u8[i + 2], d = u8[i + 3];
                if (a === 0x68 && b === 0x65 && c === 0x76 && d === 0x31) hasHev1 = true; // hev1
                else if (a === 0x68 && b === 0x76 && c === 0x63 && d === 0x31) hasHvc1 = true; // hvc1
                else if (a === 0x61 && b === 0x76 && c === 0x30 && d === 0x31) hasAv01 = true; // av01
                else if (a === 0x61 && b === 0x76 && c === 0x63 && (d === 0x31 || d === 0x33)) hasAvc1 = true; // avc1/avc3
                else if (a === 0x6d && b === 0x70 && c === 0x34 && d === 0x61) hasMp4a = true; // mp4a
            }
            if (hasHev1) return hasMp4a ? 'hevc_aac' : 'hevc_only';
            if (hasHvc1) return hasMp4a ? 'hvc1_aac' : 'hvc1_only';
            if (hasAv01) return hasMp4a ? 'av1_aac' : 'av1_only';
            if (hasAvc1) return hasMp4a ? 'avc_aac' : 'avc_only';
            if (hasMp4a) return 'aac_only';
            return 'default';
        }

        function isInitMapUrl(urlNoQuery) {
            if (!urlNoQuery || typeof urlNoQuery !== 'string') return false;
            return /(?:^|\/|[_-])init(?:[_.-]|$)|index-dvr(?:\.mp4)?$|stitched.*init/i.test(urlNoQuery);
        }

        function resolveSegmentCodecs(urlStr, urlWithoutQuery, chName) {
            if (typeof SegmentCodecByUrl !== 'undefined' && SegmentCodecByUrl) {
                const mapped = SegmentCodecByUrl.get(urlStr) || SegmentCodecByUrl.get(urlWithoutQuery);
                if (mapped) return mapped;
            }
            if (typeof StreamInfosByUrl !== 'undefined' && StreamInfosByUrl) {
                const si = StreamInfosByUrl[urlStr] || StreamInfosByUrl[urlWithoutQuery];
                if (si && si.ActiveCodecs) return si.ActiveCodecs;
            }
            if (chName && typeof StreamInfos !== 'undefined' && StreamInfos && StreamInfos[chName] && StreamInfos[chName].ActiveCodecs) {
                return StreamInfos[chName].ActiveCodecs;
            }
            return '';
        }

        function isProfileCompatible(cachedSeg, requestedProfile) {
            if (!cachedSeg || !cachedSeg.buffer) return false;
            if (!requestedProfile || requestedProfile === 'default') return true;
            if (!cachedSeg.codecProfile || cachedSeg.codecProfile === 'default') return requestedProfile === 'avc_aac' || requestedProfile === 'default';
            return cachedSeg.codecProfile === requestedProfile;
        }

        let lastValidMediaSegment = null;
        let lastValidInitSegment = null;
        const lastValidInitSegmentByChannel = Object.create(null);
        const lastValidMediaSegmentByChannel = Object.create(null);
        const lastValidInitSegmentByKey = Object.create(null);
        const lastValidMediaSegmentByKey = Object.create(null);
        const lastValidPlaylistByUrl = Object.create(null);
        let fmp4RepeatCounter = 0;
        let neutralFmp4RepeatCounter = 0;
        const fmp4RepeatCounterByKey = Object.create(null);
        const neutralFmp4RepeatCounterByKey = Object.create(null);
        const sourceBufferUsesNeutralInitByKey = Object.create(null);
        const hasServedRealInitByKey = Object.create(null);
        const neutralInitSeqByChannel = Object.create(null);
        let lastNotifiedNeutralMediaState = null;
        let lastNotifiedNeutralMediaChannel = '';
        let neutralTsRepeatCounter = 0;
        let activeWorkerChannel = '';

        function concatUint8Arrays(first, second) {
            const out = new Uint8Array(first.byteLength + second.byteLength);
            out.set(first, 0);
            out.set(second, first.byteLength);
            return out;
        }

        function getProfileAliasKeys(chName, profileKey) {
            const prefix = `${chName || ''}|`;
            const normProfile = profileKey || 'default';
            const primary = `${prefix}${normProfile}`;
            if (normProfile === 'avc_aac') return [primary, `${prefix}default`];
            if (normProfile === 'default') return [primary, `${prefix}avc_aac`];
            return [primary];
        }

        function resolveEffectiveProfile(chName, segCodecs) {
            const direct = selectNeutralMp4Profile(segCodecs);
            if (direct !== 'default') return direct;
            if (chName) {
                const chanInit = lastValidInitSegmentByChannel[chName];
                if (chanInit && chanInit.codecProfile && chanInit.codecProfile !== 'default') {
                    return chanInit.codecProfile;
                }
                const chanMedia = lastValidMediaSegmentByChannel[chName];
                if (chanMedia && !chanMedia.isTs && chanMedia.codecProfile && chanMedia.codecProfile !== 'default') {
                    return chanMedia.codecProfile;
                }
            }
            const prefix = `${chName || ''}|`;
            for (const key of Object.keys(sourceBufferUsesNeutralInitByKey)) {
                if (key.startsWith(prefix) && sourceBufferUsesNeutralInitByKey[key]) {
                    const prof = key.slice(prefix.length);
                    if (prof && prof !== 'default') return prof;
                }
            }
            return 'default';
        }

        function getChannelNeutralInitSeq(chName) {
            return neutralInitSeqByChannel[chName || ''] || 0;
        }

        function markNeutralInitServed(chName, profileKey) {
            const key = `${chName || ''}|${profileKey || 'default'}`;
            sourceBufferUsesNeutralInitByKey[key] = true;
            const chKey = chName || '';
            neutralInitSeqByChannel[chKey] = (neutralInitSeqByChannel[chKey] || 0) + 1;
        }

        function isNeutralInitActive(chName, profileKey) {
            const keys = getProfileAliasKeys(chName, profileKey);
            for (let i = 0; i < keys.length; i++) {
                if (sourceBufferUsesNeutralInitByKey[keys[i]]) return true;
            }
            return false;
        }

        function hasRealInitForProfile(chName, profileKey) {
            const keys = getProfileAliasKeys(chName, profileKey);
            for (let i = 0; i < keys.length; i++) {
                if (hasServedRealInitByKey[keys[i]]) return true;
            }
            if (profileKey && profileKey !== 'default' && hasServedRealInitByKey[`${chName || ''}|default`]) {
                return true;
            }
            return false;
        }

        function markRealInitServed(chName, profileKey, expectedSeq) {
            const keys = getProfileAliasKeys(chName, profileKey);
            hasServedRealInitByKey[keys[0]] = true;
            if (typeof expectedSeq !== 'number' || getChannelNeutralInitSeq(chName) === expectedSeq) {
                for (let i = 0; i < keys.length; i++) {
                    delete sourceBufferUsesNeutralInitByKey[keys[i]];
                }
                if (profileKey && profileKey !== 'default') {
                    delete sourceBufferUsesNeutralInitByKey[`${chName || ''}|default`];
                }
            }
        }

        function getCachedInitForProfile(chName, profileKey) {
            const keys = getProfileAliasKeys(chName, profileKey);
            for (let i = 0; i < keys.length; i++) {
                if (lastValidInitSegmentByKey[keys[i]]) return lastValidInitSegmentByKey[keys[i]];
            }
            const chanInit = chName ? lastValidInitSegmentByChannel[chName] : null;
            if (chanInit && isProfileCompatible(chanInit, profileKey)) {
                return chanInit;
            }
            return (isProfileCompatible(lastValidInitSegment, profileKey) && isSameChannel(lastValidInitSegment, chName))
                ? lastValidInitSegment
                : null;
        }

        function notifyNeutralMediaState(active, chName) {
            const nextActive = Boolean(active);
            const nextChannel = chName ? String(chName).toLowerCase() : '';
            if (lastNotifiedNeutralMediaState === nextActive && lastNotifiedNeutralMediaChannel === nextChannel) return;
            lastNotifiedNeutralMediaState = nextActive;
            lastNotifiedNeutralMediaChannel = nextChannel;
            if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
                try {
                    self.postMessage({ key: 'NeutralMediaState', active: nextActive, channel: nextChannel });
                } catch (e) {}
            }
        }

        function cacheLiveInitEntry(buf, contentType, urlStr, urlWithoutQuery, chName, expectedProfile, expectedSeq) {
            const u8 = new Uint8Array(buf);
            const detectedProfile = detectInitBoxCodecProfile(u8);
            const effProfile = detectedProfile !== 'default' ? detectedProfile : expectedProfile;
            const entry = { buffer: buf, contentType, url: urlStr, urlWithoutQuery, channelName: chName, codecProfile: effProfile };
            lastValidInitSegment = entry;
            if (chName) lastValidInitSegmentByChannel[chName] = entry;
            lastValidInitSegmentByKey[`${chName || ''}|${effProfile}`] = entry;
            markRealInitServed(chName, effProfile, expectedSeq);
            if (effProfile !== expectedProfile) {
                markRealInitServed(chName, expectedProfile, expectedSeq);
            }
            return entry;
        }

        function cacheLiveMediaEntry(buf, contentType, urlStr, chName, profileKey) {
            const cacheKey = `${chName || ''}|${profileKey || 'default'}`;
            const entry = { buffer: buf, contentType, isTs: false, url: urlStr, channelName: chName, codecProfile: profileKey || 'default' };
            lastValidMediaSegment = entry;
            if (chName) lastValidMediaSegmentByChannel[chName] = entry;
            lastValidMediaSegmentByKey[cacheKey] = entry;
            fmp4RepeatCounter = 0;
            neutralFmp4RepeatCounter = 0;
            fmp4RepeatCounterByKey[cacheKey] = 0;
            neutralFmp4RepeatCounterByKey[cacheKey] = 0;
            notifyNeutralMediaState(false, chName);
            return entry;
        }

        function isSameChannel(seg, ch) {
            return Boolean(seg && (!seg.channelName || !ch || seg.channelName === ch));
        }

        function resetChannelMediaCaches(chName) {
            const prefix = `${chName || ''}|`;
            for (const key of Object.keys(lastValidInitSegmentByKey)) {
                if (key.startsWith(prefix)) delete lastValidInitSegmentByKey[key];
            }
            for (const key of Object.keys(lastValidMediaSegmentByKey)) {
                if (key.startsWith(prefix)) delete lastValidMediaSegmentByKey[key];
            }
            for (const key of Object.keys(fmp4RepeatCounterByKey)) {
                if (key.startsWith(prefix)) delete fmp4RepeatCounterByKey[key];
            }
            for (const key of Object.keys(neutralFmp4RepeatCounterByKey)) {
                if (key.startsWith(prefix)) delete neutralFmp4RepeatCounterByKey[key];
            }
            for (const key of Object.keys(sourceBufferUsesNeutralInitByKey)) {
                if (key.startsWith(prefix)) delete sourceBufferUsesNeutralInitByKey[key];
            }
            for (const key of Object.keys(hasServedRealInitByKey)) {
                if (key.startsWith(prefix)) delete hasServedRealInitByKey[key];
            }
            delete neutralInitSeqByChannel[chName || ''];
            if (chName) {
                delete lastValidInitSegmentByChannel[chName];
                delete lastValidMediaSegmentByChannel[chName];
            }
            lastValidInitSegment = null;
            lastValidMediaSegment = null;
            fmp4RepeatCounter = 0;
            neutralFmp4RepeatCounter = 0;
            neutralTsRepeatCounter = 0;
            notifyNeutralMediaState(false, chName);
        }
        if (typeof self !== 'undefined') {
            self._resetChannelMediaCaches = resetChannelMediaCaches;
        }

        function cloneAndAdvanceTs(baseU8, repeatIndex) {
            if (!baseU8 || baseU8.byteLength < 188) return baseU8;
            const subCount = 8; // 8 * 0.25s = 2.00s per segment
            const pktLen = baseU8.byteLength;
            const numPkts = Math.floor(pktLen / 188);
            const out = new Uint8Array(pktLen * subCount);
            const ccByPid = Object.create(null);
            const writePts33 = (arr, pos, ptsVal, prefixBits) => {
                const v = Math.floor(ptsVal);
                const b32_30 = Math.floor(v / 0x40000000) & 0x07;
                const b29_15 = (v >>> 15) & 0x7fff;
                const b14_0 = v & 0x7fff;
                arr[pos] = ((prefixBits & 0xf0) | (b32_30 << 1) | 1) & 0xff;
                arr[pos + 1] = (b29_15 >>> 7) & 0xff;
                arr[pos + 2] = (((b29_15 & 0x7f) << 1) | 1) & 0xff;
                arr[pos + 3] = (b14_0 >>> 7) & 0xff;
                arr[pos + 4] = (((b14_0 & 0x7f) << 1) | 1) & 0xff;
            };
            const readPts33 = (arr, pos) => {
                const b32_30 = (arr[pos] >>> 1) & 0x07;
                const b29_15 = (arr[pos + 1] << 7) | (arr[pos + 2] >>> 1);
                const b14_0 = (arr[pos + 3] << 7) | (arr[pos + 4] >>> 1);
                return b32_30 * 0x40000000 + (b29_15 << 15) + b14_0;
            };
            for (let s = 0; s < subCount; s++) {
                const subOffset = s * pktLen;
                out.set(baseU8, subOffset);
                const tickOffset = (Math.max(0, repeatIndex) * subCount + s) * 22500;
                for (let p = 0; p < numPkts; p++) {
                    const o = subOffset + p * 188;
                    if (out[o] !== 0x47) continue;
                    const pusi = !!(out[o + 1] & 0x40);
                    const pid = ((out[o + 1] & 0x1f) << 8) | out[o + 2];
                    const afc = (out[o + 3] >>> 4) & 0x03;
                    if ((afc & 0x01) && pid !== 0 && pid !== 0x1fff) {
                        const nextCc = (ccByPid[pid] === undefined) ? (out[o + 3] & 0x0f) : ((ccByPid[pid] + 1) & 0x0f);
                        ccByPid[pid] = nextCc;
                        out[o + 3] = (out[o + 3] & 0xf0) | nextCc;
                    }
                    if (!pusi) continue;
                    let pay = o + 4;
                    if (afc === 3) pay += 1 + out[o + 4];
                    if (pay + 14 <= o + 188 && out[pay] === 0 && out[pay + 1] === 0 && out[pay + 2] === 1) {
                        const sid = out[pay + 3];
                        if (sid >= 0xc0 && sid <= 0xef) {
                            const ptsDtsFlags = (out[pay + 7] >>> 6) & 0x03;
                            if (ptsDtsFlags === 2 || ptsDtsFlags === 3) {
                                const oldPts = readPts33(out, pay + 9);
                                const prefix = (ptsDtsFlags === 3) ? 0x30 : 0x20;
                                writePts33(out, pay + 9, oldPts + tickOffset, prefix);
                                if (ptsDtsFlags === 3 && pay + 19 <= o + 188) {
                                    const oldDts = readPts33(out, pay + 14);
                                    writePts33(out, pay + 14, oldDts + tickOffset, 0x10);
                                }
                            }
                        }
                    }
                }
            }
            return out;
        }

        function readUint32BE(arr, pos) {
            return (((arr[pos] << 24) | (arr[pos + 1] << 16) | (arr[pos + 2] << 8) | arr[pos + 3]) >>> 0);
        }

        function cloneAndAdvanceFmp4(lastValidSegment, customRepeatCount) {
            if (!lastValidSegment || !lastValidSegment.buffer) {
                return null;
            }
            try {
                const srcU8 = new Uint8Array(lastValidSegment.buffer);
                const repeatCount = (typeof customRepeatCount === 'number')
                    ? customRepeatCount
                    : (lastValidSegment.isNeutral ? (++neutralFmp4RepeatCounter) : (++fmp4RepeatCounter));

                const readU32 = readUint32BE;
                const writeU32 = (arr, pos, val) => {
                    arr[pos] = (val >>> 24) & 0xff;
                    arr[pos + 1] = (val >>> 16) & 0xff;
                    arr[pos + 2] = (val >>> 8) & 0xff;
                    arr[pos + 3] = val & 0xff;
                };

                function advanceBufferByStep(baseU8, step) {
                    const u8 = new Uint8Array(baseU8.length);
                    u8.set(baseU8);
                    if (step <= 0) return u8;

                    const durationByTrack = Object.create(null);
                    const trafEntries = [];
                    const mfhdPositions = [];
                    let moofCount = 0;

                    // Pass 1: accumulate total duration per track_ID across ALL moof boxes in the segment
                    // (Real Twitch CMAF segments contain ~60 chunked moof+mdat pairs totaling 2.0s.)
                    let offset = 0;
                    while (offset + 8 <= u8.length) {
                        const boxSize = readU32(u8, offset);
                        const boxType = String.fromCharCode(u8[offset + 4], u8[offset + 5], u8[offset + 6], u8[offset + 7]);
                        if (boxSize < 8 || offset + boxSize > u8.length) break;

                        if (boxType === 'moof') {
                            moofCount++;
                            const moofEnd = offset + boxSize;
                            let inner = offset + 8;
                            while (inner + 8 <= moofEnd) {
                                const subSize = readU32(u8, inner);
                                const subType = String.fromCharCode(u8[inner + 4], u8[inner + 5], u8[inner + 6], u8[inner + 7]);
                                if (subSize < 8 || inner + subSize > moofEnd) break;

                                if (subType === 'mfhd' && inner + 16 <= moofEnd) {
                                    mfhdPositions.push(inner + 12);
                                } else if (subType === 'traf') {
                                    const trafEnd = inner + subSize;
                                    let trackId = 0;
                                    let trackDuration = 0;
                                    let defaultSampleDuration = 0;
                                    let trunSampleCount = 0;
                                    let tfdtOffset = -1;
                                    let tfdtVersion = 0;

                                    let scanPos = inner + 8;
                                    while (scanPos + 8 <= trafEnd) {
                                        const leafSize = readU32(u8, scanPos);
                                        const leafType = String.fromCharCode(u8[scanPos + 4], u8[scanPos + 5], u8[scanPos + 6], u8[scanPos + 7]);
                                        if (leafSize < 8 || scanPos + leafSize > trafEnd) break;

                                        if (leafType === 'tfdt') {
                                            tfdtOffset = scanPos;
                                            tfdtVersion = u8[scanPos + 8];
                                        } else if (leafType === 'trun' && scanPos + 16 <= trafEnd) {
                                            const trunFlags = ((u8[scanPos + 9] << 16) | (u8[scanPos + 10] << 8) | u8[scanPos + 11]) >>> 0;
                                            const sampleCount = readU32(u8, scanPos + 12);
                                            trunSampleCount += sampleCount;
                                            let entryOffset = scanPos + 16;
                                            if (trunFlags & 0x000001) entryOffset += 4;
                                            if (trunFlags & 0x000004) entryOffset += 4;

                                            const hasDuration = Boolean(trunFlags & 0x000100);
                                            const hasSize = Boolean(trunFlags & 0x000200);
                                            const hasFlags = Boolean(trunFlags & 0x000400);
                                            const hasCts = Boolean(trunFlags & 0x000800);
                                            const sampleEntrySize = (hasDuration ? 4 : 0) + (hasSize ? 4 : 0) + (hasFlags ? 4 : 0) + (hasCts ? 4 : 0);

                                            if (hasDuration && sampleEntrySize > 0) {
                                                for (let s = 0; s < sampleCount; s++) {
                                                    const sPos = entryOffset + (s * sampleEntrySize);
                                                    if (sPos + 4 <= scanPos + leafSize) {
                                                        trackDuration += readU32(u8, sPos);
                                                    }
                                                }
                                            }
                                        } else if (leafType === 'tfhd' && scanPos + 16 <= trafEnd) {
                                            const tfhdFlags = ((u8[scanPos + 9] << 16) | (u8[scanPos + 10] << 8) | u8[scanPos + 11]) >>> 0;
                                            trackId = readU32(u8, scanPos + 12);
                                            let optPos = scanPos + 16;
                                            if (tfhdFlags & 0x000001) optPos += 8;
                                            if (tfhdFlags & 0x000002) optPos += 4;
                                            if ((tfhdFlags & 0x000008) && optPos + 4 <= scanPos + leafSize) {
                                                const defaultDur = readU32(u8, optPos);
                                                if (defaultDur > 0) {
                                                    defaultSampleDuration = defaultDur;
                                                }
                                            }
                                        }
                                        scanPos += leafSize;
                                    }

                                    if (trackDuration === 0 && defaultSampleDuration > 0) {
                                        trackDuration = defaultSampleDuration * (trunSampleCount > 0 ? trunSampleCount : 60);
                                    }
                                    durationByTrack[trackId] = (durationByTrack[trackId] || 0) + trackDuration;
                                    trafEntries.push({ trackId, tfdtOffset, tfdtVersion, trafEnd });
                                }
                                inner += subSize;
                            }
                        }
                        offset += boxSize;
                    }

                    // Pass 2: advance mfhd sequence_number and each traf's tfdt by total track segment duration
                    for (let i = 0; i < mfhdPositions.length; i++) {
                        const pos = mfhdPositions[i];
                        writeU32(u8, pos, (readU32(u8, pos) + moofCount * step) >>> 0);
                    }
                    for (let i = 0; i < trafEntries.length; i++) {
                        const entry = trafEntries[i];
                        if (entry.tfdtOffset === -1) continue;
                        const totalDur = durationByTrack[entry.trackId] || 0;
                        const advanceDelta = (totalDur > 0 ? totalDur : 20000000) * step;
                        if (entry.tfdtVersion === 0 && entry.tfdtOffset + 16 <= entry.trafEnd) {
                            const origTime = readU32(u8, entry.tfdtOffset + 12);
                            writeU32(u8, entry.tfdtOffset + 12, (origTime + advanceDelta) >>> 0);
                        } else if (entry.tfdtVersion === 1 && entry.tfdtOffset + 20 <= entry.trafEnd) {
                            const hi = readU32(u8, entry.tfdtOffset + 12);
                            const lo = readU32(u8, entry.tfdtOffset + 16);
                            const newTimeBig = ((BigInt(hi) << 32n) | BigInt(lo)) + BigInt(advanceDelta);
                            writeU32(u8, entry.tfdtOffset + 12, Number((newTimeBig >> 32n) & 0xffffffffn));
                            writeU32(u8, entry.tfdtOffset + 16, Number(newTimeBig & 0xffffffffn));
                        }
                    }
                    return u8;
                }

                // Legacy 0.5s neutral AVC fallback: concatenate 4 sub-fragments to fill a full 2.0s HLS segment
                if (lastValidSegment.isLegacyHalfSec) {
                    const subCount = 4;
                    const out = new Uint8Array(srcU8.length * subCount);
                    for (let s = 0; s < subCount; s++) {
                        const sub = advanceBufferByStep(srcU8, repeatCount * subCount + s);
                        out.set(sub, s * srcU8.length);
                    }
                    return out;
                }

                return advanceBufferByStep(srcU8, repeatCount);
            } catch (err) {
                return (lastValidSegment.buffer ? new Uint8Array(lastValidSegment.buffer) : null);
            }
        }

        function inspectMp4Boxes(u8) {
            let hasFtyp = (u8.length >= 8 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70);
            let hasMoov = false;
            let hasMoof = false;
            let offset = 0;
            while (offset + 8 <= u8.length) {
                const size = readUint32BE(u8, offset);
                if (offset + 7 < u8.length) {
                    const b0 = u8[offset + 4], b1 = u8[offset + 5], b2 = u8[offset + 6], b3 = u8[offset + 7];
                    if (b0 === 0x66 && b1 === 0x74 && b2 === 0x79 && b3 === 0x70) hasFtyp = true;
                    else if (b0 === 0x6d && b1 === 0x6f && b2 === 0x6f && b3 === 0x76) hasMoov = true;
                    else if (b0 === 0x6d && b1 === 0x6f && b2 === 0x6f && b3 === 0x66) hasMoof = true;
                }
                if (size === 0) break; // ISO BMFF: box extends to end of buffer
                if (size === 1) {
                    // ISO BMFF: 64-bit extended largesize follows 8-byte header
                    if (offset + 16 > u8.length) break;
                    const hi = readUint32BE(u8, offset + 8);
                    const lo = readUint32BE(u8, offset + 12);
                    const largeSize = hi * 4294967296 + lo;
                    if (largeSize < 16 || largeSize > u8.length - offset) break;
                    offset += largeSize;
                    continue;
                }
                if (size < 8 || size > u8.length - offset) break;
                offset += size;
            }
            if (!hasMoov && !hasMoof) {
                const limit = Math.min(u8.length - 4, 65536);
                for (let i = 0; i <= limit; i++) {
                    if (u8[i] === 0x6d && u8[i+1] === 0x6f && u8[i+2] === 0x6f) {
                        if (u8[i+3] === 0x66) hasMoof = true;
                        if (u8[i+3] === 0x76) hasMoov = true;
                    }
                }
            }
            return { hasFtyp, hasMoov, hasMoof };
        }

        function parseMasterPlaylistVariants(masterText, baseUrl, targetStreamInfo) {
            if (!masterText || !targetStreamInfo) return;
            if (!targetStreamInfo.Urls) targetStreamInfo.Urls = {};
            if (!targetStreamInfo.ResolutionList) targetStreamInfo.ResolutionList = [];
            const registerVariant = (rawUrl, info, addToResolutionList) => {
                const variantUrl = rawUrl.trim();
                let fullVariantUrl = variantUrl;
                try { fullVariantUrl = new URL(variantUrl, baseUrl).href; } catch (e) {}
                const entry = { ...info, Url: variantUrl, FullUrl: fullVariantUrl };
                targetStreamInfo.Urls[variantUrl] = entry;
                targetStreamInfo.Urls[fullVariantUrl] = entry;
                targetStreamInfo.Urls[variantUrl.split('?')[0]] = entry;
                targetStreamInfo.Urls[fullVariantUrl.split('?')[0]] = entry;
                if (addToResolutionList) targetStreamInfo.ResolutionList.push(entry);
                StreamInfosByUrl[variantUrl] = targetStreamInfo;
                StreamInfosByUrl[fullVariantUrl] = targetStreamInfo;
                StreamInfosByUrl[variantUrl.split('?')[0]] = targetStreamInfo;
                StreamInfosByUrl[fullVariantUrl.split('?')[0]] = targetStreamInfo;
            };
            const lines = masterText.replaceAll('\r', '').split('\n');
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('#EXT-X-STREAM-INF') && i + 1 < lines.length && lines[i + 1].includes('.m3u8')) {
                    const attrStr = lines[i].includes(':') ? lines[i].slice(lines[i].indexOf(':') + 1) : lines[i];
                    const attributes = parseAttributes(attrStr);
                    const codecs = attributes['CODECS'];
                    const isAudioOnlyStream = !attributes['RESOLUTION'] && (
                        attributes['VIDEO'] === 'audio_only' ||
                        (typeof codecs === 'string' && /mp4a/i.test(codecs) && !/avc|hev|hvc|av01|vp09|vp9/i.test(codecs))
                    );
                    registerVariant(lines[i + 1], {
                        Resolution: isAudioOnlyStream ? 'audio_only' : attributes['RESOLUTION'],
                        FrameRate: isAudioOnlyStream ? 0 : attributes['FRAME-RATE'],
                        Codecs: codecs
                    }, true);
                } else if (lines[i].startsWith('#EXT-X-MEDIA:') && lines[i].includes('TYPE=AUDIO') && lines[i].includes('URI="')) {
                    const uriMatch = lines[i].match(/URI="([^"]+)"/);
                    if (uriMatch && uriMatch[1]) {
                        registerVariant(uriMatch[1], {
                            Resolution: 'audio_only',
                            FrameRate: 0,
                            Codecs: 'mp4a.40.2'
                        }, false);
                    }
                }
            }
        }

        function buildNeutralSegmentResponse({ urlStr, urlWithoutQuery, channelName, isTs, isInitSegment, advanceTs, allowInitPassthrough, rawUrl, fetchOptions }) {
            const segCodecs = resolveSegmentCodecs(urlStr, urlWithoutQuery, channelName);
            const profileKey = resolveEffectiveProfile(channelName, segCodecs);
            const contentType = isTs ? 'video/mp2t' : (profileKey === 'aac_only' ? 'audio/mp4' : 'video/mp4');
            const cacheKey = `${channelName || ''}|${profileKey}`;
            const cachedInit = getCachedInitForProfile(channelName, profileKey);
            const cachedMedia = lastValidMediaSegmentByKey[cacheKey] || (isProfileCompatible(lastValidMediaSegment, profileKey) && !lastValidMediaSegment.isTs && isSameChannel(lastValidMediaSegment, channelName) ? lastValidMediaSegment : null);
            const hasValidInitForProfile = Boolean(cachedInit && cachedInit.buffer && isSameChannel(cachedInit, channelName));
            const hasValidMediaForProfile = Boolean(cachedMedia && cachedMedia.buffer && !cachedMedia.isTs && isSameChannel(cachedMedia, channelName));
            const hasQueuedAdMediaSegments = (typeof AdSegmentCache !== 'undefined' && AdSegmentCache.size > 0);
            const neutralProfile = getNeutralCmafProfile(profileKey);

            const makeResp = (bytes) => {
                const bufferSlice = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
                if (typeof Response === 'function') {
                    return new Response(bufferSlice, {
                        status: 200,
                        statusText: 'OK',
                        headers: {
                            'Content-Type': contentType,
                            'Access-Control-Allow-Origin': '*',
                            'Access-Control-Expose-Headers': '*'
                        }
                    });
                }
                return {
                    status: 200,
                    ok: true,
                    statusText: 'OK',
                    headers: { 'Content-Type': contentType },
                    arrayBuffer: async () => bufferSlice,
                    text: async () => ''
                };
            };

            if (isTs) {
                notifyNeutralMediaState(true, channelName);
                const bytes = advanceTs ? cloneAndAdvanceTs(neutralTsBytes, neutralTsRepeatCounter++) : neutralTsBytes;
                return Promise.resolve(makeResp(bytes));
            }
            if (isInitSegment) {
                if (hasValidInitForProfile && (hasValidMediaForProfile || !hasQueuedAdMediaSegments)) {
                    markRealInitServed(channelName, profileKey);
                    return Promise.resolve(makeResp(new Uint8Array(cachedInit.buffer)));
                }
                if (allowInitPassthrough && !hasValidInitForProfile && !hasQueuedAdMediaSegments) {
                    const seqBeforePassthrough = getChannelNeutralInitSeq(channelName);
                    return realFetch(rawUrl, fetchOptions).then(async (initFetchResp) => {
                        if (initFetchResp && initFetchResp.status === 200 && typeof initFetchResp.clone === 'function') {
                            const buf = await initFetchResp.clone().arrayBuffer();
                            if (buf && buf.byteLength > 0) {
                                const u8 = new Uint8Array(buf);
                                const { hasFtyp, hasMoov, hasMoof } = inspectMp4Boxes(u8);
                                if (hasFtyp && hasMoov && !hasMoof) {
                                    cacheLiveInitEntry(buf, contentType, urlStr, urlWithoutQuery, channelName, profileKey, seqBeforePassthrough);
                                    return initFetchResp;
                                }
                            }
                        }
                        markNeutralInitServed(channelName, profileKey);
                        return makeResp(neutralProfile.initBytes);
                    }).catch(() => {
                        markNeutralInitServed(channelName, profileKey);
                        return makeResp(neutralProfile.initBytes);
                    });
                }
                markNeutralInitServed(channelName, profileKey);
                return Promise.resolve(makeResp(neutralProfile.initBytes));
            }
            const neutralInitActive = isNeutralInitActive(channelName, profileKey);
            if (hasValidMediaForProfile && (!neutralInitActive || hasValidInitForProfile)) {
                notifyNeutralMediaState(true, channelName);
                const nextLiveRepeat = (fmp4RepeatCounterByKey[cacheKey] || 0) + 1;
                fmp4RepeatCounterByKey[cacheKey] = nextLiveRepeat;
                fmp4RepeatCounter = nextLiveRepeat;
                const advancedLive = cloneAndAdvanceFmp4(cachedMedia, nextLiveRepeat);
                if (neutralInitActive && hasValidInitForProfile && advancedLive) {
                    markRealInitServed(channelName, profileKey);
                    return Promise.resolve(makeResp(concatUint8Arrays(new Uint8Array(cachedInit.buffer), advancedLive)));
                }
                return Promise.resolve(makeResp(advancedLive));
            }
            notifyNeutralMediaState(true, channelName);
            const nextNeutralRepeat = neutralFmp4RepeatCounterByKey[cacheKey] || 0;
            neutralFmp4RepeatCounterByKey[cacheKey] = nextNeutralRepeat + 1;
            neutralFmp4RepeatCounter = nextNeutralRepeat + 1;
            const advancedNeutral = cloneAndAdvanceFmp4({
                buffer: neutralProfile.mediaBytes.buffer.slice(neutralProfile.mediaBytes.byteOffset, neutralProfile.mediaBytes.byteOffset + neutralProfile.mediaBytes.byteLength),
                isNeutral: true,
                isLegacyHalfSec: neutralProfile.isLegacyHalfSec
            }, nextNeutralRepeat);
            const needsNeutralInitPrefix = Boolean(hasValidInitForProfile || hasRealInitForProfile(channelName, profileKey));
            if (needsNeutralInitPrefix && advancedNeutral && neutralProfile.initBytes) {
                markNeutralInitServed(channelName, profileKey);
                return Promise.resolve(makeResp(concatUint8Arrays(neutralProfile.initBytes, advancedNeutral)));
            }
            return Promise.resolve(makeResp(advancedNeutral));
        }

        function parseUsherTokenInfo(usherUrlStr) {
            try {
                const parsed = new URL(usherUrlStr, (typeof window !== 'undefined' && window.location) ? window.location.href : 'https://usher.ttvnw.net');
                const tokStr = parsed.searchParams.get('token');
                if (!tokStr) return null;
                const parsedTok = JSON.parse(tokStr);
                return (parsedTok && typeof parsedTok === 'object' && !Array.isArray(parsedTok)) ? parsedTok : null;
            } catch (e) {
                return null;
            }
        }

        function buildCleanUsherUrl(baseUsherUrl, tokenObj, platform, playerType) {
            const u = new URL(baseUsherUrl, (typeof window !== 'undefined' && window.location) ? window.location.href : 'https://usher.ttvnw.net');
            u.searchParams.set('token', tokenObj.value);
            u.searchParams.set('sig', tokenObj.signature);
            u.searchParams.set('p', String(Math.floor(Math.random() * 9999999)));
            const stripParams = [
                'play_session_id', 'acmb', 'player_type', 'platform',
                'browser_family', 'browser_version', 'os_name', 'os_version',
                'enable_score', 'include_unavailable'
            ];
            for (const key of stripParams) u.searchParams.delete(key);
            if (platform !== 'web') {
                u.searchParams.delete('cdm');
                u.searchParams.delete('player_version');
            }
            if (playerType === 'embed') {
                u.searchParams.set('parent_domains', 'twitch.tv');
            } else {
                u.searchParams.delete('parent_domains');
            }
            return u.href;
        }

        function parseMasterVariantBlocks(masterText) {
            const lines = String(masterText || '').replaceAll('\r', '').split('\n');
            const headerLines = [];
            const variants = [];
            const trailingLines = [];
            const mediaByVideoGroup = new Map();
            let maxHeight = 0;
            let seenStreamOrMedia = false;

            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                if (!line) continue;
                if (line.startsWith('#EXT-X-MEDIA:')) {
                    seenStreamOrMedia = true;
                    const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
                    if (attrs.TYPE === 'VIDEO' && attrs['GROUP-ID']) {
                        mediaByVideoGroup.set(attrs['GROUP-ID'], line);
                    } else {
                        trailingLines.push(line);
                    }
                    continue;
                }
                if (line.startsWith('#EXT-X-STREAM-INF:')) {
                    seenStreamOrMedia = true;
                    const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
                    let nextIdx = i + 1;
                    while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx++;
                    const urlLine = (nextIdx < lines.length && !lines[nextIdx].startsWith('#')) ? lines[nextIdx].trim() : '';
                    if (!urlLine) continue;
                    i = nextIdx;

                    const blockLines = [];
                    const videoGroup = attrs['VIDEO'];
                    if (videoGroup && mediaByVideoGroup.has(videoGroup)) {
                        blockLines.push(mediaByVideoGroup.get(videoGroup));
                        mediaByVideoGroup.delete(videoGroup);
                    }
                    blockLines.push(line, urlLine);

                    const resolution = attrs['RESOLUTION'] || '';
                    const height = Number(resolution.split('x')[1]) || 0;
                    if (height > maxHeight) maxHeight = height;
                    const codecs = attrs['CODECS'] || '';
                    const stableId = attrs['STABLE-VARIANT-ID'] || attrs['IVS-NAME'] || videoGroup || '';
                    variants.push({ lines: blockLines, height, resolution, codecs, stableId, url: urlLine });
                    continue;
                }
                if (!seenStreamOrMedia) {
                    headerLines.push(line);
                } else {
                    trailingLines.push(line);
                }
            }
            for (const unusedMedia of mediaByVideoGroup.values()) {
                trailingLines.push(unusedMedia);
            }
            return { headerLines, variants, trailingLines, maxHeight };
        }

        function shouldFetchHighResMaster(anonMasterText, origUsherUrl, origTok) {
            if (!anonMasterText) return false;
            const hasAuth = typeof AuthorizationHeader !== 'undefined' && Boolean(AuthorizationHeader);
            const isLoggedIn = hasAuth || Boolean(origTok?.user_id);
            if (!isLoggedIn) return false;
            if (origTok?.maximum_resolution && /^(?:FULL_HD|HD|SD)$/i.test(origTok.maximum_resolution)) {
                return false;
            }
            try {
                const parsed = new URL(origUsherUrl, (typeof window !== 'undefined' && window.location) ? window.location.href : 'https://usher.ttvnw.net');
                const supportedCodecs = parsed.searchParams.get('supported_codecs') || '';
                if (!/h265|hevc|av1/i.test(supportedCodecs)) return false;
            } catch {
                return false;
            }
            if (parseMasterVariantBlocks(anonMasterText).maxHeight > 1080) {
                return false;
            }
            return /DATA-ID="TRANSCODESTACK",VALUE="[^"]*(?:1440|2160|4K)/i.test(anonMasterText) ||
                   /DATA-ID="CHANNEL-METADATA",VALUE="[^"]*multitrack_video/i.test(anonMasterText);
        }

        function mergeHighResVariantsIntoMaster(baseMasterText, highResMasterText) {
            const base = parseMasterVariantBlocks(baseMasterText);
            const high = parseMasterVariantBlocks(highResMasterText);
            const existingIds = new Set(base.variants.map(v => v.stableId).filter(Boolean));
            const selected = high.variants.filter(v => v.height > base.maxHeight && (!v.stableId || !existingIds.has(v.stableId)));
            if (selected.length === 0) {
                return { merged: false, playlist: baseMasterText, addedCount: 0 };
            }
            const playlist = [
                ...base.headerLines,
                ...selected.flatMap(v => v.lines),
                ...base.variants.flatMap(v => v.lines),
                ...base.trailingLines
            ].join('\n');
            return { merged: true, playlist, addedCount: selected.length };
        }

        async function fetchHighResAuthMaster(origUsherUrl, origTok, cleanCh, fetchOpts, parseAccessToken) {
            if (fetchOpts?.signal?.aborted) {
                throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
            }
            const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
            let parentAbortHandler = null;
            if (ctrl && fetchOpts?.signal) {
                parentAbortHandler = () => ctrl.abort();
                fetchOpts.signal.addEventListener('abort', parentAbortHandler, { once: true });
            }
            const timeout = ctrl ? setTimeout(() => ctrl.abort(), 1800) : null;
            const reqSignal = ctrl ? ctrl.signal : fetchOpts?.signal;

            const probeAuthProfile = async (profile) => {
                try {
                    let tokResp = await getAccessToken(cleanCh, profile.playerType, reqSignal, false, profile.platform, false);
                    let tok = await parseAccessToken(tokResp);
                    if (!tok && typeof ClientIntegrityHeader !== 'undefined' && ClientIntegrityHeader && !reqSignal?.aborted) {
                        tokResp = await getAccessToken(cleanCh, profile.playerType, reqSignal, false, profile.platform, true);
                        tok = await parseAccessToken(tokResp);
                    }
                    if (!tok) return null;
                    try {
                        const parsedVal = JSON.parse(tok.value);
                        if (parsedVal?.maximum_resolution && /^(?:FULL_HD|HD|SD)$/i.test(parsedVal.maximum_resolution)) {
                            return null;
                        }
                    } catch {}
                    const authUrl = buildCleanUsherUrl(origUsherUrl, tok, profile.platform, profile.playerType);
                    const resp = await realFetch(authUrl, { ...(fetchOpts || {}), ...(reqSignal ? { signal: reqSignal } : {}) });
                    if (resp && resp.status === 200) {
                        const text = await resp.text();
                        if (text && parseMasterVariantBlocks(text).maxHeight > 1080) {
                            const profileLabel = profile.platform === 'web' ? profile.playerType : `${profile.playerType}-${profile.platform}`;
                            return { text, url: authUrl, profile: profileLabel };
                        }
                    }
                } catch (err) {
                    if (fetchOpts?.signal?.aborted) throw err;
                }
                return null;
            };

            try {
                if (typeof AuthorizationHeader !== 'undefined' && AuthorizationHeader) {
                    const results = await Promise.allSettled([
                        probeAuthProfile({ playerType: 'site', platform: 'ps4' }),
                        probeAuthProfile({ playerType: 'popout', platform: 'web' })
                    ]);
                    if (fetchOpts?.signal?.aborted) {
                        throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
                    }
                    if (results[0].status === 'fulfilled' && results[0].value) return results[0].value;
                    if (results[1].status === 'fulfilled' && results[1].value) return results[1].value;
                }
                if (origTok?.user_id && !reqSignal?.aborted) {
                    try {
                        const nativeResp = await realFetch(origUsherUrl, { ...(fetchOpts || {}), ...(reqSignal ? { signal: reqSignal } : {}) });
                        if (nativeResp && nativeResp.status === 200) {
                            const nativeText = await nativeResp.text();
                            if (nativeText && parseMasterVariantBlocks(nativeText).maxHeight > 1080) {
                                return { text: nativeText, url: origUsherUrl, profile: 'site-native' };
                            }
                        }
                    } catch (err) {
                        if (fetchOpts?.signal?.aborted) throw err;
                    }
                }
                return null;
            } finally {
                if (timeout !== null) clearTimeout(timeout);
                if (fetchOpts?.signal && parentAbortHandler) {
                    try { fetchOpts.signal.removeEventListener('abort', parentAbortHandler); } catch {}
                }
            }
        }

        async function fetchProactiveCleanUsher(origUsherUrl, cleanCh, fetchOpts) {
            if (typeof AdBlockEnabled !== 'undefined' && !AdBlockEnabled) return null;
            if (typeof getAccessToken !== 'function' || !cleanCh) return null;
            const origTok = parseUsherTokenInfo(origUsherUrl);
            if (!origTok) return null;
            if (origTok.player_type !== 'site') return null;
            if (origTok.platform && origTok.platform !== 'web') return null;
            if (origTok.subscriber || origTok.hide_ads) return null;
            if (Array.isArray(origTok.chansub?.restricted_bitrates) && origTok.chansub.restricted_bitrates.length > 0) return null;
            if (origTok.authorization?.isForbidden) return null;

            const proactiveProfiles = [
                { playerType: 'site', platform: 'ps4' },
                { playerType: 'popout', platform: 'web' }
            ];

            const parseAccessToken = async (resp) => {
                if (!resp || !resp.ok) return null;
                try {
                    const txt = await resp.text();
                    if (!txt || !txt.trim()) return null;
                    const json = JSON.parse(txt);
                    const tok = json?.data?.streamPlaybackAccessToken;
                    return (tok?.value && tok?.signature) ? tok : null;
                } catch (e) {
                    return null;
                }
            };

            for (const profile of proactiveProfiles) {
                if (fetchOpts?.signal?.aborted) {
                    throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
                }
                const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
                let parentAbortHandler = null;
                if (ctrl && fetchOpts?.signal) {
                    parentAbortHandler = () => ctrl.abort();
                    fetchOpts.signal.addEventListener('abort', parentAbortHandler, { once: true });
                }
                const timeout = ctrl ? setTimeout(() => ctrl.abort(), 1800) : null;
                const reqSignal = ctrl ? ctrl.signal : fetchOpts?.signal;
                try {
                    let tokResp = await getAccessToken(cleanCh, profile.playerType, reqSignal, true, profile.platform, true);
                    let tok = await parseAccessToken(tokResp);
                    if (!tok && typeof ClientIntegrityHeader !== 'undefined' && ClientIntegrityHeader && !reqSignal?.aborted) {
                        tokResp = await getAccessToken(cleanCh, profile.playerType, reqSignal, true, profile.platform, false);
                        tok = await parseAccessToken(tokResp);
                    }
                    if (!tok) continue;

                    const cleanUrl = buildCleanUsherUrl(origUsherUrl, tok, profile.platform, profile.playerType);
                    const resp = await realFetch(cleanUrl, { ...(fetchOpts || {}), ...(reqSignal ? { signal: reqSignal } : {}) });
                    if (resp && resp.status === 200) {
                        let text = await resp.text();
                        if (text && text.includes('#EXT-X-STREAM-INF')) {
                            const profileLabel = (profile.platform === 'web' ? profile.playerType : `${profile.playerType}-${profile.platform}`) + '-anonymous';
                            let finalRecoveredUrl = cleanUrl;
                            let highResProfile = null;
                            if (shouldFetchHighResMaster(text, origUsherUrl, origTok)) {
                                const highRes = await fetchHighResAuthMaster(origUsherUrl, origTok, cleanCh, fetchOpts, parseAccessToken);
                                if (highRes?.text) {
                                    const merged = mergeHighResVariantsIntoMaster(text, highRes.text);
                                    if (merged.merged) {
                                        text = merged.playlist;
                                        finalRecoveredUrl = highRes.url || cleanUrl;
                                        highResProfile = highRes.profile || null;
                                        if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
                                            self.postMessage({ key: 'AdBlockDiagnostic', event: 'proactive-highres-merged', channel: cleanCh, profile: highResProfile });
                                        }
                                    }
                                }
                            }
                            if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
                                self.postMessage({ key: 'AdBlockDiagnostic', event: 'proactive-clean-usher', channel: cleanCh });
                            }
                            return {
                                response: new Response(text, {
                                    status: 200,
                                    statusText: 'OK',
                                    headers: cleanResponseHeaders(resp.headers, 'application/vnd.apple.mpegurl')
                                }),
                                isRecovered: false,
                                recoveredUrl: finalRecoveredUrl,
                                proactiveProfile: profileLabel,
                                proactiveHighResProfile: highResProfile
                            };
                        }
                    }
                } catch (err) {
                    if (fetchOpts?.signal?.aborted) {
                        throw err;
                    }
                } finally {
                    if (timeout !== null) clearTimeout(timeout);
                    if (fetchOpts?.signal && parentAbortHandler) {
                        try { fetchOpts.signal.removeEventListener('abort', parentAbortHandler); } catch {}
                    }
                }
            }
            return null;
        }

        fetch = async function (url, options) {
            let urlStr = typeof url === 'string' ? url : (url && typeof url.url === 'string' ? url.url : (url && typeof url.href === 'string' ? url.href : String(url || '')));
            urlStr = urlStr.trimEnd();
            const urlWithoutQuery = urlStr.split('?')[0];
            const reqMethod = (options && options.method
                ? String(options.method)
                : (url && typeof url === 'object' && url.method ? String(url.method) : 'GET')
            ).toUpperCase();
            const fetchSignal = (options && options.signal) || (url && typeof url === 'object' && url.signal) || null;
            const isFetchAborted = (err) => Boolean(err?.name === 'AbortError' || fetchSignal?.aborted);

            let channelName = '';
            try {
                const streamInfoForUrl = (typeof StreamInfosByUrl !== 'undefined' && StreamInfosByUrl) ? (StreamInfosByUrl[urlStr] || StreamInfosByUrl[urlWithoutQuery]) : null;
                if (streamInfoForUrl && streamInfoForUrl.ChannelName) {
                    channelName = streamInfoForUrl.ChannelName;
                } else if (typeof SegmentChannelByUrl !== 'undefined' && SegmentChannelByUrl && (SegmentChannelByUrl.has(urlStr) || SegmentChannelByUrl.has(urlWithoutQuery))) {
                    channelName = SegmentChannelByUrl.get(urlStr) || SegmentChannelByUrl.get(urlWithoutQuery) || '';
                } else if (activeWorkerChannel) {
                    channelName = activeWorkerChannel;
                } else if (typeof StreamInfos !== 'undefined' && StreamInfos) {
                    const keys = Object.keys(StreamInfos);
                    if (keys.length > 0) {
                        const lastKey = keys[keys.length - 1];
                        if (StreamInfos[lastKey] && StreamInfos[lastKey].ChannelName) {
                            channelName = StreamInfos[lastKey].ChannelName;
                        }
                    }
                }
            } catch (e) {}

            if (channelName) {
                if (activeWorkerChannel && activeWorkerChannel !== channelName) {
                    lastValidInitSegment = (channelName && lastValidInitSegmentByChannel[channelName]) ? lastValidInitSegmentByChannel[channelName] : null;
                    lastValidMediaSegment = (channelName && lastValidMediaSegmentByChannel[channelName]) ? lastValidMediaSegmentByChannel[channelName] : null;
                    fmp4RepeatCounter = 0;
                    neutralFmp4RepeatCounter = 0;
                    neutralTsRepeatCounter = 0;
                }
                activeWorkerChannel = channelName;
                if (typeof ActiveWorkerChannel !== 'undefined') ActiveWorkerChannel = channelName;
            }

            // Direct neutral segment replacement for ad segments - 200 OK prevents player Error #2000, #3000 & #4000
            // Protect live stream initialization map from being intercepted as an ad
            const isLiveInitMap = (
                urlWithoutQuery.includes('index-dvr') ||
                (typeof LiveInitMapCache !== 'undefined' && (LiveInitMapCache.has(urlStr) || LiveInitMapCache.has(urlWithoutQuery))) ||
                (lastValidInitSegment && isSameChannel(lastValidInitSegment, channelName) && (lastValidInitSegment.url === urlStr || lastValidInitSegment.urlWithoutQuery === urlWithoutQuery))
            ) && !/stitched|commercial|amazon|ad-break/i.test(urlWithoutQuery);
            const isAdInCache = !isLiveInitMap && (
                AdSegmentCache.has(urlStr) ||
                AdSegmentCache.has(urlWithoutQuery) ||
                (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(urlStr) || AdInitMapCache.has(urlWithoutQuery)))
            );
            const isKnownAdPattern = !isLiveInitMap && /stitched-ad|twitch-stitched-ad/i.test(urlWithoutQuery);
            if (AdBlockEnabled && reqMethod === 'GET' && (isAdInCache || isKnownAdPattern)) {
                const cleanUrl = urlWithoutQuery.toLowerCase();
                const isTs = cleanUrl.endsWith('.ts') || (cleanUrl.includes('.ts') && !cleanUrl.endsWith('.mp4') && !cleanUrl.endsWith('.m4s'));
                const isFmp4Channel = !isTs && (Boolean(channelName && StreamInfos[channelName]?.isFmp4) || cleanUrl.includes('.mp4') || cleanUrl.includes('.m4s') || isInitMapUrl(cleanUrl));
                const isInitSegment = !isTs && isFmp4Channel && (
                    (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(urlStr) || AdInitMapCache.has(urlWithoutQuery))) ||
                    isInitMapUrl(urlWithoutQuery)
                );
                return await buildNeutralSegmentResponse({
                    urlStr,
                    urlWithoutQuery,
                    channelName,
                    isTs,
                    isInitSegment,
                    advanceTs: true,
                    allowInitPassthrough: !(isKnownAdPattern || /stitched|commercial|amazon|twitch-ad|ad-break/i.test(urlWithoutQuery)),
                    rawUrl: url,
                    fetchOptions: options
                });
            }

            // Strip sig and token from VOD requests to prevent restricted tokens
            if (VodUnlockEnabled && urlStr.includes('cloudfront.net') && (urlStr.includes('.m3u8') || urlStr.includes('.ts') || urlStr.includes('.mp4'))) {
                if (urlStr.includes('sig=') || urlStr.includes('token=')) {
                    try {
                        const tempUrl = new URL(urlStr);
                        tempUrl.searchParams.delete('sig');
                        tempUrl.searchParams.delete('token');
                        urlStr = tempUrl.toString();
                        if (typeof url === 'string') {
                            url = urlStr;
                        }
                    } catch (e) {}
                }
            }

            // VOD Sub-Only Unlock
            if (VodUnlockEnabled && urlStr.includes('usher.ttvnw.net/vod/')) {
                return new Promise(function (resolve, reject) {
                    realFetch(url, options).then(async function (response) {
                        if (response.status !== 200) {
                            const isUsherV2 = urlStr.includes('/vod/v2');
                            console.log('[VOD Unlock] Blocked (status ' + response.status + '), unlocking...', isUsherV2 ? '(usher v2)' : '(usher v1)');
                            let vodId = '';
                            try {
                                const parsedVodUrl = new URL(urlStr);
                                const cleanPath = parsedVodUrl.pathname.replace(/\.m3u8$/, '').replace(/\/+$/, '');
                                const pathParts = cleanPath.split('/');
                                vodId = pathParts[pathParts.length - 1];
                            } catch (e) {
                                const parts = urlStr.split('?')[0].split('.m3u8')[0].split('/');
                                vodId = parts[parts.length - 1];
                            }
                            const playlist = await buildVodM3U8(vodId, isUsherV2);
                            if (playlist) {
                                console.log('[VOD Unlock] SUCCESS');
                                self.postMessage({ key: 'VodUnlocked' });
                                resolve(new Response(playlist, {
                                    status: 200,
                                    headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
                                }));
                                return;
                            }
                        }
                        resolve(response);
                    }).catch(function (err) {
                        console.log('[VOD Unlock] Error:', err);
                        reject(err);
                    });
                });
            }

            // Master Playlist processing (Usher)
            if (urlStr.includes('/channel/hls/') && !urlStr.includes('picture-by-picture')) {
                V2API = urlStr.includes('/api/v2/');
                let channelName = '';
                let parsedUrl = null;
                try {
                    parsedUrl = new URL(url, (typeof window !== 'undefined' && window.location) ? window.location.href : 'https://usher.ttvnw.net');
                    const match = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/);
                    if (match && match[0]) {
                        channelName = match[0];
                    } else {
                        const parts = parsedUrl.pathname.split('/channel/hls/');
                        if (parts.length > 1) {
                            channelName = parts[1].split('/')[0].replace(/\.\w+$/, '');
                        }
                    }
                } catch (e) {
                    safeWarn('[TwitchAdBlocker] Failed to parse Usher channel name from URL:', url, e);
                }
                const prevActiveChannel = activeWorkerChannel;
                activeWorkerChannel = channelName || '';
                if (typeof ActiveWorkerChannel !== 'undefined') ActiveWorkerChannel = activeWorkerChannel;
                const fetchUsherWithFallback = async (usherUrl, fetchOpts) => {
                    const cleanCh = channelName ? channelName.trim().toLowerCase() : '';
                    const proactiveRes = await fetchProactiveCleanUsher(usherUrl, cleanCh, fetchOpts);
                    if (proactiveRes && proactiveRes.response) {
                        return proactiveRes;
                    }
                    let resp = null;
                    try {
                        resp = await realFetch(usherUrl, fetchOpts);
                    } catch (fetchErr) {
                        if (isFetchAborted(fetchErr) || fetchOpts?.signal?.aborted) {
                            throw fetchErr;
                        }
                        safeWarn('[TwitchAdBlocker] Usher network fetch error:', fetchErr);
                        resp = null;
                    }

                    if (resp && resp.status === 200) {
                        return { response: resp, isRecovered: false };
                    }

                    safeWarn(`[TwitchAdBlocker] Usher master playlist rejected (status ${resp ? resp.status : 'NetworkError'} for ${cleanCh}). Attempting instant recovery with authentic account token...`);

                    // Request native token if needed
                    if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && cleanCh) {
                        self.postMessage({ key: 'RequestNativeToken', channel: cleanCh });
                    }

                    // Step 1: Check cached native token from main window (wait up to 800ms if in-flight from main thread)
                    let nativeToken = (typeof NativeAccountTokens !== 'undefined' && cleanCh && NativeAccountTokens[cleanCh])
                        ? NativeAccountTokens[cleanCh]
                        : null;

                    if (!nativeToken && cleanCh) {
                        try {
                            const timeoutFn = (typeof setTimeout === 'function') ? setTimeout : (typeof self !== 'undefined' && typeof self.setTimeout === 'function' ? self.setTimeout : null);
                            if (timeoutFn) {
                                const waitStart = Date.now();
                                while (!nativeToken && (Date.now() - waitStart < 800)) {
                                    await new Promise(resolve => timeoutFn(resolve, 40));
                                    if (typeof NativeAccountTokens !== 'undefined' && NativeAccountTokens[cleanCh]) {
                                        nativeToken = NativeAccountTokens[cleanCh];
                                        break;
                                    }
                                }
                            }
                        } catch (e) {}
                    }

                    // Step 2: If not in cache, query dynamically via getAccessToken with candidate player types and both anon/auth
                    if (!nativeToken && cleanCh && typeof getAccessToken === 'function') {
                        const candidatePlayerTypes = ['site', 'popout', 'embed'];
                        for (const pType of candidatePlayerTypes) {
                            for (const isAnon of [false, true]) {
                                try {
                                    const gResp = await getAccessToken(cleanCh, pType, undefined, isAnon);
                                    if (gResp && gResp.ok) {
                                        let gData = null;
                                        try {
                                            const gText = await gResp.text();
                                            if (gText && gText.trim()) gData = JSON.parse(gText);
                                        } catch (parseErr) {}
                                        const q = Array.isArray(gData) ? gData[0] : gData;
                                        const st = q?.data?.streamPlaybackAccessToken;
                                        if (st?.value && st?.signature) {
                                            nativeToken = { value: st.value, signature: st.signature, playerType: pType };
                                            if (typeof NativeAccountTokens !== 'undefined') {
                                                NativeAccountTokens[cleanCh] = nativeToken;
                                            }
                                            break;
                                        }
                                    }
                                } catch (e) {}
                            }
                            if (nativeToken) break;
                        }
                    }

                    // Step 3: If native token found, retry Usher request with it
                    if (nativeToken && nativeToken.value && nativeToken.signature) {
                        try {
                            const fallbackUrl = new URL(usherUrl, (typeof window !== 'undefined' && window.location) ? window.location.href : 'https://usher.ttvnw.net');
                            fallbackUrl.searchParams.set('token', nativeToken.value);
                            fallbackUrl.searchParams.set('sig', nativeToken.signature);
                            if (nativeToken.playerType === 'embed' || (!nativeToken.playerType && !fallbackUrl.searchParams.has('parent_domains'))) {
                                fallbackUrl.searchParams.set('parent_domains', 'twitch.tv');
                            }
                            let retryResp = null;
                            try {
                                retryResp = await realFetch(fallbackUrl.toString(), fetchOpts);
                            } catch (e) {}

                            if (retryResp && retryResp.status === 200) {
                                safeLog(`[TwitchAdBlocker] Successfully recovered Usher master playlist with account token for ${cleanCh}!`);
                                return { response: retryResp, isRecovered: true, recoveredUrl: fallbackUrl.toString() };
                            }

                            if (nativeToken.playerType !== 'embed' && fallbackUrl.searchParams.has('parent_domains')) {
                                fallbackUrl.searchParams.delete('parent_domains');
                                try {
                                    retryResp = await realFetch(fallbackUrl.toString(), fetchOpts);
                                    if (retryResp && retryResp.status === 200) {
                                        safeLog(`[TwitchAdBlocker] Successfully recovered Usher master playlist (clean params) for ${cleanCh}!`);
                                        return { response: retryResp, isRecovered: true, recoveredUrl: fallbackUrl.toString() };
                                    }
                                } catch (e) {}
                            }
                        } catch (retryErr) {
                            safeWarn('[TwitchAdBlocker] Usher retry with account token failed:', retryErr);
                        }
                    }

                    // Step 4: Shield with cached master playlist if available
                    if (cleanCh && StreamInfos[cleanCh] && StreamInfos[cleanCh].EncodingsM3U8) {
                        safeLog(`[TwitchAdBlocker] Serving cached master playlist for ${cleanCh} to shield from network error`);
                        return {
                            response: new Response(StreamInfos[cleanCh].EncodingsM3U8, {
                                status: 200,
                                statusText: 'OK',
                                headers: cleanResponseHeaders(resp ? resp.headers : null, 'application/vnd.apple.mpegurl')
                            }),
                            isRecovered: true,
                            isCachedMaster: true,
                            recoveredUrl: StreamInfos[cleanCh].UsherUrl || usherUrl
                        };
                    }

                    // Step 5: Master fallback: generate valid 200 OK multivariant master playlist to shield player from Error #2000
                    const fallbackMaster = (cleanCh && StreamInfos[cleanCh] && StreamInfos[cleanCh].EncodingsM3U8)
                        ? StreamInfos[cleanCh].EncodingsM3U8
                        : createFallbackMasterPlaylist(cleanCh);
                    return {
                        response: new Response(fallbackMaster, {
                            status: 200,
                            statusText: 'OK',
                            headers: cleanResponseHeaders(resp ? resp.headers : null, 'application/vnd.apple.mpegurl')
                        }),
                        isRecovered: false,
                        isCachedMaster: true
                    };
                };

                return fetchUsherWithFallback(url, options).then(async function ({ response, isRecovered, isCachedMaster, recoveredUrl, proactiveProfile, proactiveHighResProfile }) {
                    if (response && response.status == 200) {
                        const encodingsM3u8 = await response.text();
                        const existingStreamInfo = channelName ? StreamInfos[channelName] : null;
                        const prevVariantUrl = existingStreamInfo?.EncodingsM3U8?.match(/^https:.*\.m3u8.*$/m)?.[0];
                        const nextVariantUrl = encodingsM3u8.match(/^https:.*\.m3u8.*$/m)?.[0];
                        const isVariantSessionChanged = Boolean(existingStreamInfo && prevVariantUrl && nextVariantUrl && prevVariantUrl.split('?')[0] !== nextVariantUrl.split('?')[0]);
                        const isChannelSwitched = Boolean(prevActiveChannel && channelName && prevActiveChannel.toLowerCase() !== channelName.toLowerCase());
                        const isNewStreamSession = !existingStreamInfo || !existingStreamInfo.EncodingsM3U8 || isVariantSessionChanged || isChannelSwitched;
                        const shouldResetMediaCaches = !existingStreamInfo || !existingStreamInfo.EncodingsM3U8 || isChannelSwitched;
                        const preservedCodecs = (!isChannelSwitched && existingStreamInfo && existingStreamInfo.ActiveCodecs) ? existingStreamInfo.ActiveCodecs : '';
                        const preservedIsFmp4 = Boolean(!isChannelSwitched && existingStreamInfo && existingStreamInfo.isFmp4);
                        if (!isCachedMaster && shouldResetMediaCaches) {
                            resetChannelMediaCaches(channelName);
                        }
                        if (!isCachedMaster && isNewStreamSession && existingStreamInfo) {
                            existingStreamInfo.lastRemovedLeadingCount = 0;
                            existingStreamInfo.IsShowingAd = false;
                            existingStreamInfo.IsMidroll = false;
                            existingStreamInfo.IsStrippingAdSegments = false;
                            existingStreamInfo.allBackupsAdvertisingUntil = 0;
                            existingStreamInfo.proactiveProfile = null;
                            existingStreamInfo.proactiveHighResProfile = null;
                            if (existingStreamInfo.variantStates) existingStreamInfo.variantStates.clear();
                            delete existingStreamInfo._lastMapVariantKey;
                            delete existingStreamInfo._lastNativeMapVariantKey;
                        }
                        try {
                            const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                            let streamInfo = StreamInfos[channelName];
                            const cachedVariantUrl = streamInfo?.EncodingsM3U8?.match(/^https:.*\.m3u8.*$/m)?.[0];
                            const currentVariantUrl = encodingsM3u8.match(/^https:.*\.m3u8.*$/m)?.[0];
                            if (streamInfo && cachedVariantUrl && currentVariantUrl && cachedVariantUrl.split('?')[0] !== currentVariantUrl.split('?')[0]) {
                                for (const streamUrl of Object.keys(StreamInfosByUrl)) {
                                    if (StreamInfosByUrl[streamUrl] === streamInfo) delete StreamInfosByUrl[streamUrl];
                                }
                                streamInfo = null;
                            }
                            if (streamInfo == null || streamInfo.EncodingsM3U8 == null) {
                                let isBaseToken = isRecovered;
                                if (!isBaseToken) {
                                    try {
                                        const usherTokenStr = new URL(urlStr).searchParams.get('token');
                                        if (usherTokenStr) {
                                            const usherToken = JSON.parse(usherTokenStr);
                                            if (usherToken && !usherToken.hide_ads && !usherToken.subscriber) {
                                                isBaseToken = true;
                                            }
                                        }
                                    } catch (e) {}
                                }
                                StreamInfos[channelName] = streamInfo = {
                                    ChannelName: channelName,
                                    UsherUrl: recoveredUrl || urlStr,
                                    EncodingsM3U8: encodingsM3u8,
                                    BackupEncodingsM3U8Cache: {},
                                    Urls: {},
                                    ResolutionList: [],
                                    IsShowingAd: false,
                                    IsMidroll: false,
                                    RequestedAds: new Set(),
                                    LastPlayerReload: 0,
                                    ActiveBackupPlayerType: null,
                                    ModifiedM3U8: false,
                                    IsUsingModifiedM3U8: false,
                                    NumStrippedAdSegments: 0,
                                    IsStrippingAdSegments: false,
                                    hasStartedLive: false,
                                    prerollOnlyPollCount: 0,
                                    isBaseToken: isBaseToken,
                                    ActiveCodecs: preservedCodecs || undefined,
                                    isFmp4: preservedIsFmp4,
                                    proactiveProfile: proactiveProfile || null,
                                    proactiveHighResProfile: proactiveHighResProfile || null
                                };
                                parseMasterPlaylistVariants(encodingsM3u8, recoveredUrl || urlStr, streamInfo);
                            } else {
                                streamInfo.UsherUrl = recoveredUrl || urlStr;
                                streamInfo.EncodingsM3U8 = encodingsM3u8;
                                streamInfo.ResolutionList = [];
                                if (proactiveProfile) {
                                    streamInfo.proactiveProfile = proactiveProfile;
                                    streamInfo.proactiveHighResProfile = proactiveHighResProfile || null;
                                } else if (isNewStreamSession) {
                                    streamInfo.proactiveProfile = null;
                                    streamInfo.proactiveHighResProfile = null;
                                }
                                parseMasterPlaylistVariants(encodingsM3u8, recoveredUrl || urlStr, streamInfo);
                            }
                        } catch (err) {
                            console.error('Master playlist processing failed: ' + err);
                        }
                        return new Response(encodingsM3u8, {
                            status: 200,
                            statusText: 'OK',
                            headers: cleanResponseHeaders(response.headers, 'application/vnd.apple.mpegurl')
                        });
                    }
                    const fallbackMaster = (channelName && StreamInfos[channelName] && StreamInfos[channelName].EncodingsM3U8)
                        ? StreamInfos[channelName].EncodingsM3U8
                        : createFallbackMasterPlaylist(channelName);
                    return new Response(fallbackMaster, {
                        status: 200,
                        statusText: 'OK',
                        headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                    });
                }).catch(function (err) {
                    if (isFetchAborted(err)) {
                        throw err;
                    }
                    safeError('[TwitchAdBlocker] Master playlist fetch completely failed, shielding 200 OK:', err);
                    const fallbackMaster = (channelName && StreamInfos[channelName] && StreamInfos[channelName].EncodingsM3U8)
                        ? StreamInfos[channelName].EncodingsM3U8
                        : (lastValidPlaylistByUrl[urlStr] || (channelName && lastValidPlaylistByUrl[channelName]) || createFallbackMasterPlaylist(channelName));
                    return new Response(fallbackMaster, {
                        status: 200,
                        statusText: 'OK',
                        headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                    });
                });
            } else if (urlWithoutQuery.endsWith('m3u8')) {
                // Shield variant endpoints created by createFallbackMasterPlaylist
                if (urlStr.includes('shield_variant=')) {
                    const cached = lastValidPlaylistByUrl[urlStr] ||
                                   lastValidPlaylistByUrl[urlWithoutQuery] ||
                                   (channelName && lastValidPlaylistByUrl[channelName]) ||
                                   lastValidPlaylistByUrl['__global_last_media_playlist__'];
                    if (cached && cached.includes('#EXTINF:')) {
                        return new Response(cached, {
                            status: 200,
                            statusText: 'OK',
                            headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                        });
                    }
                    try {
                        const cleanVariantUrl = urlStr.replace(/[\?&]shield_variant=[^&]*/, '');
                        const retryResp = await realFetch(cleanVariantUrl, options);
                        if (retryResp && retryResp.status === 200) {
                            return retryResp;
                        }
                    } catch(e) {}
                    const fallback = [
                        '#EXTM3U',
                        '#EXT-X-VERSION:3',
                        '#EXT-X-TARGETDURATION:2',
                        '#EXT-X-MEDIA-SEQUENCE:0'
                    ].join('\n');
                    return new Response(fallback, {
                        status: 200,
                        statusText: 'OK',
                        headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                    });
                }
                // Media & Variant M3U8 processing
                return realFetch(url, options).then(async function (response) {
                    if (response.status !== 200) {
                        try {
                            const retryResp = await realFetch(url, options);
                            if (retryResp && retryResp.status === 200) {
                                response = retryResp;
                            } else {
                                const cached = lastValidPlaylistByUrl[urlStr] || lastValidPlaylistByUrl[urlWithoutQuery];
                                if (cached && cached.includes('#EXTINF:')) {
                                    return new Response(cached, {
                                        status: 200,
                                        statusText: 'OK',
                                        headers: cleanResponseHeaders(response ? response.headers : null, 'application/vnd.apple.mpegurl')
                                    });
                                }
                                return response;
                            }
                        } catch (e) {
                            if (isFetchAborted(e)) {
                                throw e;
                            }
                            const cached = lastValidPlaylistByUrl[urlStr] || lastValidPlaylistByUrl[urlWithoutQuery];
                            if (cached && cached.includes('#EXTINF:')) {
                                return new Response(cached, {
                                    status: 200,
                                    statusText: 'OK',
                                    headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                                });
                            }
                            return response;
                        }
                    }
                    let originalPlaylist = '';
                    try {
                        originalPlaylist = await response.text();
                        if (originalPlaylist && originalPlaylist.includes('#EXTINF:')) {
                            lastValidPlaylistByUrl[urlStr] = originalPlaylist;
                            lastValidPlaylistByUrl[urlWithoutQuery] = originalPlaylist;
                            lastValidPlaylistByUrl['__global_last_media_playlist__'] = originalPlaylist;
                            if (channelName) lastValidPlaylistByUrl[channelName] = originalPlaylist;
                        }
                        if (originalPlaylist.includes('#EXT-X-STREAM-INF')) {
                            const fallbackStreamInfo = {
                                Urls: {},
                                ResolutionList: [],
                                NumStrippedAdSegments: 0,
                                IsStrippingAdSegments: false,
                                IsShowingAd: false,
                                RequestedAds: new Set(),
                                ActiveBackupPlayerType: null,
                                hasStartedLive: false,
                                prerollOnlyPollCount: 0,
                                isBaseToken: (typeof AuthorizationHeader === 'undefined' || !AuthorizationHeader)
                            };
                            parseMasterPlaylistVariants(originalPlaylist, urlStr, fallbackStreamInfo);
                            return new Response(originalPlaylist, {
                                status: 200,
                                statusText: 'OK',
                                headers: cleanResponseHeaders(response.headers, 'application/vnd.apple.mpegurl')
                            });
                        }
                        const processedPlaylist = await processM3U8(urlStr, originalPlaylist, realFetch);
                        if (processedPlaylist && processedPlaylist.includes('#EXTINF:')) {
                            lastValidPlaylistByUrl[urlStr] = processedPlaylist;
                            lastValidPlaylistByUrl[urlWithoutQuery] = processedPlaylist;
                            lastValidPlaylistByUrl['__global_last_media_playlist__'] = processedPlaylist;
                            if (channelName) lastValidPlaylistByUrl[channelName] = processedPlaylist;
                        }
                        return new Response(processedPlaylist, {
                            status: 200,
                            statusText: 'OK',
                            headers: cleanResponseHeaders(response.headers, 'application/vnd.apple.mpegurl')
                        });
                    } catch (err) {
                        safeError('[TwitchAdBlocker] Playlist processing failed (recovering safely):', err);
                        let fallbackPlaylist = originalPlaylist || lastValidPlaylistByUrl[urlStr] || lastValidPlaylistByUrl[urlWithoutQuery];
                        try {
                            if (fallbackPlaylist && typeof stripAdSegments === 'function' && AdBlockEnabled) {
                                fallbackPlaylist = stripAdSegments(fallbackPlaylist, false, null, urlStr);
                            }
                        } catch (stripErr) {}
                        if (fallbackPlaylist && fallbackPlaylist.includes('#EXTINF:')) {
                            return new Response(fallbackPlaylist, {
                                status: 200,
                                statusText: 'OK',
                                headers: cleanResponseHeaders(response ? response.headers : null, 'application/vnd.apple.mpegurl')
                            });
                        }
                        return response;
                    }
                }).catch(async function (err) {
                    if (isFetchAborted(err)) {
                        throw err;
                    }
                    safeWarn('[TwitchAdBlocker] Fetch failed for m3u8 playlist, retrying safely:', err);
                    try {
                        const retryResp = await realFetch(url, options);
                        if (retryResp && retryResp.status === 200) {
                            return retryResp;
                        }
                    } catch (retryErr) {
                        if (isFetchAborted(retryErr)) {
                            throw retryErr;
                        }
                        safeError('[TwitchAdBlocker] Retry failed for m3u8 playlist, recovering safely:', retryErr);
                    }
                    const cached = lastValidPlaylistByUrl[urlStr] ||
                                   lastValidPlaylistByUrl[urlWithoutQuery] ||
                                   (channelName && lastValidPlaylistByUrl[channelName]) ||
                                   lastValidPlaylistByUrl['__global_last_media_playlist__'];
                    if (cached && cached.includes('#EXTINF:')) {
                        return new Response(cached, {
                            status: 200,
                            statusText: 'OK',
                            headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                        });
                    }
                    const fallbackText = [
                        '#EXTM3U',
                        '#EXT-X-VERSION:3',
                        '#EXT-X-TARGETDURATION:2',
                        '#EXT-X-MEDIA-SEQUENCE:0'
                    ].join('\n');
                    return new Response(fallbackText, {
                        status: 200,
                        statusText: 'OK',
                        headers: cleanResponseHeaders(null, 'application/vnd.apple.mpegurl')
                    });
                });
            }
            const isMediaChunkReq = reqMethod === 'GET' && !urlWithoutQuery.endsWith('.m3u8') &&
                (urlWithoutQuery.endsWith('.mp4') || urlWithoutQuery.endsWith('.m4s') || urlWithoutQuery.endsWith('.ts'));
            const isTsChunkReq = isMediaChunkReq && urlWithoutQuery.endsWith('.ts');
            const isLikelyLiveInitReq = isMediaChunkReq && !isTsChunkReq && !isAdInCache && !isKnownAdPattern && (
                isInitMapUrl(urlWithoutQuery) ||
                (typeof LiveInitMapCache !== 'undefined' && (LiveInitMapCache.has(urlStr) || LiveInitMapCache.has(urlWithoutQuery)))
            );
            const preFetchCodecs = isMediaChunkReq ? resolveSegmentCodecs(urlStr, urlWithoutQuery, channelName) : '';
            const preFetchProfile = isMediaChunkReq ? resolveEffectiveProfile(channelName, preFetchCodecs) : 'default';
            const preFetchNeutralSeq = (isMediaChunkReq && !isTsChunkReq) ? getChannelNeutralInitSeq(channelName) : 0;
            if (isLikelyLiveInitReq) {
                hasServedRealInitByKey[`${channelName || ''}|${preFetchProfile}`] = true;
            }
            return realFetch(url, options).then(async function (response) {
                if (response && response.status === 206) {
                    return response;
                }
                if (response && response.status === 200) {
                    const isMediaChunk = isMediaChunkReq;
                    if (isMediaChunk && !isAdInCache && !isKnownAdPattern) {
                        let bodyConsumed = false;
                        try {
                            const isTsChunk = isTsChunkReq;
                            const isInitChunk = isLikelyLiveInitReq;
                            const cType = (response.headers && typeof response.headers.get === 'function' && response.headers.get('content-type')) || (isTsChunk ? 'video/mp2t' : 'video/mp4');
                            const segCodecs = preFetchCodecs || resolveSegmentCodecs(urlStr, urlWithoutQuery, channelName);
                            const expectedProfile = resolveEffectiveProfile(channelName, segCodecs);

                            if (!isTsChunk && !isInitChunk && isNeutralInitActive(channelName, expectedProfile) && typeof response.arrayBuffer === 'function') {
                                bodyConsumed = true;
                                const buf = await response.arrayBuffer();
                                if (buf && buf.byteLength > 0) {
                                    const u8 = new Uint8Array(buf);
                                    const { hasFtyp, hasMoov, hasMoof } = inspectMp4Boxes(u8);
                                    if (hasFtyp && hasMoov && !hasMoof) {
                                        cacheLiveInitEntry(buf, cType, urlStr, urlWithoutQuery, channelName, expectedProfile, preFetchNeutralSeq);
                                        return new Response(buf, {
                                            status: 200,
                                            statusText: response.statusText || 'OK',
                                            headers: cleanResponseHeaders(response.headers, cType)
                                        });
                                    }
                                    cacheLiveMediaEntry(buf, cType, urlStr, channelName, expectedProfile);

                                    const cachedInit = getCachedInitForProfile(channelName, expectedProfile);
                                    if (hasFtyp && hasMoov) {
                                        markRealInitServed(channelName, expectedProfile);
                                    } else if (cachedInit && cachedInit.buffer) {
                                        const combined = concatUint8Arrays(new Uint8Array(cachedInit.buffer), u8);
                                        markRealInitServed(channelName, expectedProfile);
                                        return new Response(combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength), {
                                            status: 200,
                                            statusText: response.statusText || 'OK',
                                            headers: cleanResponseHeaders(response.headers, cType)
                                        });
                                    }
                                }
                                return new Response(buf, {
                                    status: 200,
                                    statusText: response.statusText || 'OK',
                                    headers: cleanResponseHeaders(response.headers, cType)
                                });
                            }

                            if (isInitChunk) {
                                markRealInitServed(channelName, expectedProfile, preFetchNeutralSeq);
                            } else if (isTsChunk) {
                                notifyNeutralMediaState(false, channelName);
                            }
                            if (typeof response.clone === 'function') {
                                const cloned = response.clone();
                                cloned.arrayBuffer().then(function (buf) {
                                    if (buf && buf.byteLength > 0) {
                                        if (isInitChunk) {
                                            cacheLiveInitEntry(buf, cType, urlStr, urlWithoutQuery, channelName, expectedProfile, preFetchNeutralSeq);
                                        } else if (!isTsChunk) {
                                            const u8 = new Uint8Array(buf);
                                            const { hasFtyp, hasMoov, hasMoof } = inspectMp4Boxes(u8);
                                            if (hasFtyp && hasMoov && !hasMoof) {
                                                cacheLiveInitEntry(buf, cType, urlStr, urlWithoutQuery, channelName, expectedProfile, preFetchNeutralSeq);
                                            } else {
                                                cacheLiveMediaEntry(buf, cType, urlStr, channelName, expectedProfile);
                                            }
                                        } else {
                                            lastValidMediaSegment = { buffer: buf, contentType: cType, isTs: isTsChunk, url: urlStr, channelName: channelName };
                                            if (channelName) lastValidMediaSegmentByChannel[channelName] = lastValidMediaSegment;
                                            fmp4RepeatCounter = 0;
                                            neutralFmp4RepeatCounter = 0;
                                            notifyNeutralMediaState(false, channelName);
                                        }
                                    }
                                }).catch(function () {});
                            }
                        } catch (e) {
                            if (isFetchAborted(e) || bodyConsumed || response.bodyUsed) {
                                throw e;
                            }
                        }
                    }
                    return response;
                }
                const isMediaChunk = reqMethod === 'GET' && (urlWithoutQuery.endsWith('.mp4') || urlWithoutQuery.endsWith('.m4s') || urlWithoutQuery.endsWith('.ts'));
                if (isMediaChunk && !urlWithoutQuery.endsWith('.m3u8')) {
                    const isTs = urlWithoutQuery.endsWith('.ts');
                    const isInit = !isTs && (
                        (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(urlStr) || AdInitMapCache.has(urlWithoutQuery))) ||
                        (typeof LiveInitMapCache !== 'undefined' && (LiveInitMapCache.has(urlStr) || LiveInitMapCache.has(urlWithoutQuery))) ||
                        (lastValidInitSegment && isSameChannel(lastValidInitSegment, channelName) && (lastValidInitSegment.url === urlStr || lastValidInitSegment.urlWithoutQuery === urlWithoutQuery)) ||
                        isInitMapUrl(urlWithoutQuery)
                    );
                    return buildNeutralSegmentResponse({
                        urlStr,
                        urlWithoutQuery,
                        channelName,
                        isTs,
                        isInitSegment: isInit,
                        advanceTs: false,
                        allowInitPassthrough: false,
                        rawUrl: url,
                        fetchOptions: options
                    });
                }
                return response;
            }).catch(async function (err) {
                if (isFetchAborted(err)) {
                    throw err;
                }
                const isMediaChunk = reqMethod === 'GET' && (urlWithoutQuery.endsWith('.mp4') || urlWithoutQuery.endsWith('.m4s') || urlWithoutQuery.endsWith('.ts'));
                if (isMediaChunk && !urlWithoutQuery.endsWith('.m3u8')) {
                    const isTs = urlWithoutQuery.endsWith('.ts');
                    const isInit = !isTs && (
                        (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(urlStr) || AdInitMapCache.has(urlWithoutQuery))) ||
                        (typeof LiveInitMapCache !== 'undefined' && (LiveInitMapCache.has(urlStr) || LiveInitMapCache.has(urlWithoutQuery))) ||
                        (lastValidInitSegment && isSameChannel(lastValidInitSegment, channelName) && (lastValidInitSegment.url === urlStr || lastValidInitSegment.urlWithoutQuery === urlWithoutQuery)) ||
                        isInitMapUrl(urlWithoutQuery)
                    );
                    return await buildNeutralSegmentResponse({
                        urlStr,
                        urlWithoutQuery,
                        channelName,
                        isTs,
                        isInitSegment: isInit,
                        advanceTs: false,
                        allowInitPassthrough: false,
                        rawUrl: url,
                        fetchOptions: options
                    });
                }
                if (urlWithoutQuery.endsWith('.m3u8')) {
                    const cached = lastValidPlaylistByUrl[urlStr] ||
                                   lastValidPlaylistByUrl[urlWithoutQuery] ||
                                   (channelName && lastValidPlaylistByUrl[channelName]) ||
                                   lastValidPlaylistByUrl['__global_last_media_playlist__'];
                    if (cached && cached.includes('#EXTINF:')) {
                        return new Response(cached, {
                            status: 200,
                            statusText: 'OK',
                            headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' }
                        });
                    }
                    const fallbackText = [
                        '#EXTM3U',
                        '#EXT-X-VERSION:3',
                        '#EXT-X-TARGETDURATION:2',
                        '#EXT-X-MEDIA-SEQUENCE:0'
                    ].join('\n');
                    return new Response(fallbackText, {
                        status: 200,
                        statusText: 'OK',
                        headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' }
                    });
                }
                throw err;
            });
        };
    }

    function stripAdSegments(textStr, stripAllSegments, streamInfo, playlistUrl) {
        if (!textStr || typeof textStr !== 'string') return textStr || '';
        if (typeof AdBlockEnabled !== 'undefined' && !AdBlockEnabled) return textStr;
        if (!streamInfo) streamInfo = {};
        if (!streamInfo.discontinuitySegments) streamInfo.discontinuitySegments = new Set();
        if (typeof streamInfo.NumStrippedAdSegments !== 'number') streamInfo.NumStrippedAdSegments = 0;

        const variantKey = playlistUrl ? playlistUrl.split('?')[0] : '__default__';
        if (!streamInfo.variantStates) streamInfo.variantStates = new Map();
        let variantState = streamInfo.variantStates.get(variantKey);
        if (!variantState) {
            const canInheritFlatMap = !streamInfo._lastMapVariantKey || streamInfo._lastMapVariantKey === variantKey;
            const canInheritFlatNativeMap = !streamInfo._lastNativeMapVariantKey || streamInfo._lastNativeMapVariantKey === variantKey;
            const canInheritFlatFlow = streamInfo.variantStates.size === 0;
            variantState = {
                lastLiveMapTag: canInheritFlatMap ? (streamInfo.lastLiveMapTag || null) : null,
                nativeSourceMapTag: canInheritFlatNativeMap ? (streamInfo.nativeSourceMapTag || null) : null,
                lastLiveKeyTag: canInheritFlatFlow ? (streamInfo.lastLiveKeyTag || null) : null,
                activeBackupPlayerType: canInheritFlatFlow ? (streamInfo.ActiveBackupPlayerType || null) : null,
                hasStartedLive: canInheritFlatFlow ? Boolean(streamInfo.hasStartedLive) : false,
                isMidroll: canInheritFlatFlow ? Boolean(streamInfo.IsMidroll) : false,
                prerollOnlyPollCount: canInheritFlatFlow ? (streamInfo.prerollOnlyPollCount || 0) : 0,
                lastRemovedLeadingCount: canInheritFlatFlow ? (streamInfo.lastRemovedLeadingCount || 0) : 0,
                lastSegmentType: canInheritFlatFlow ? (streamInfo.lastSegmentType || null) : null,
                syntheticDiscSeqs: new Set(),
                slidOutSyntheticDiscOffset: 0,
                lastOutMediaSeq: -1,
                lastOutDiscSeq: -1,
                lastOutMaxDsn: -1,
                hasObservedNativeDiscontinuity: false
            };
            streamInfo.variantStates.set(variantKey, variantState);
            while (streamInfo.variantStates.size > 20) {
                streamInfo.variantStates.delete(streamInfo.variantStates.keys().next().value);
            }
        }
        if (!variantState.syntheticDiscSeqs) variantState.syntheticDiscSeqs = new Set();
        if (typeof variantState.slidOutSyntheticDiscOffset !== 'number') variantState.slidOutSyntheticDiscOffset = 0;
        if (typeof variantState.lastOutMediaSeq !== 'number') variantState.lastOutMediaSeq = -1;
        if (typeof variantState.lastOutDiscSeq !== 'number') variantState.lastOutDiscSeq = -1;
        if (typeof variantState.lastOutMaxDsn !== 'number') variantState.lastOutMaxDsn = -1;
        if (typeof variantState.isMidroll !== 'boolean') variantState.isMidroll = false;

        function detectAdRollType(playlistText) {
            if (!playlistText || typeof playlistText !== 'string') return null;
            let lastRollType = null;
            const rollRegex = /X-TV-TWITCH-AD-ROLL-TYPE=(?:"([^"]+)"|([^,\s]+))/gi;
            let rollMatch;
            while ((rollMatch = rollRegex.exec(playlistText)) !== null) {
                const rawVal = (rollMatch[1] || rollMatch[2] || '').toUpperCase();
                if (rawVal.includes('PREROLL')) lastRollType = 'PREROLL';
                else if (rawVal.includes('MIDROLL')) lastRollType = 'MIDROLL';
            }
            if (lastRollType) return lastRollType;
            if (
                playlistText.includes('"MIDROLL"') ||
                playlistText.includes('"midroll"') ||
                /ID="[^"]*midroll[^"]*"/i.test(playlistText) ||
                /CLASS="[^"]*midroll[^"]*"/i.test(playlistText)
            ) {
                return 'MIDROLL';
            }
            if (
                playlistText.includes('"PREROLL"') ||
                playlistText.includes('"preroll"') ||
                /ID="[^"]*preroll[^"]*"/i.test(playlistText) ||
                /CLASS="[^"]*preroll[^"]*"/i.test(playlistText)
            ) {
                return 'PREROLL';
            }
            return null;
        }

        function updateDiscontinuitySequence(headers, delta) {
            if (delta <= 0) return;
            let found = false;
            for (let idx = 0; idx < headers.length; idx++) {
                if (headers[idx].startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
                    const val = parseInt(headers[idx].split(':')[1], 10);
                    if (!isNaN(val)) {
                        headers[idx] = `#EXT-X-DISCONTINUITY-SEQUENCE:${val + delta}`;
                    }
                    found = true;
                    break;
                }
            }
            if (!found) {
                const mediaSeqIdx = headers.findIndex(h => h.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
                if (mediaSeqIdx !== -1) {
                    headers.splice(mediaSeqIdx + 1, 0, `#EXT-X-DISCONTINUITY-SEQUENCE:${delta}`);
                } else {
                    const m3uIdx = headers.findIndex(h => h.startsWith('#EXTM3U'));
                    if (m3uIdx !== -1) {
                        headers.splice(m3uIdx + 1, 0, `#EXT-X-DISCONTINUITY-SEQUENCE:${delta}`);
                    } else {
                        headers.unshift(`#EXT-X-DISCONTINUITY-SEQUENCE:${delta}`);
                    }
                }
            }
        }
        const saveLiveMapTag = (tag) => {
            variantState.lastLiveMapTag = tag;
            streamInfo.lastLiveMapTag = tag;
            streamInfo._lastMapVariantKey = variantKey;
            const isUsingBackup = playlistUrl
                ? Boolean(variantState.activeBackupPlayerType)
                : Boolean(variantState.activeBackupPlayerType || streamInfo.ActiveBackupPlayerType);
            if (!isUsingBackup) {
                variantState.nativeSourceMapTag = tag;
                streamInfo.nativeSourceMapTag = tag;
                streamInfo._lastNativeMapVariantKey = variantKey;
            }
        };

        function isAdDaterange(tagLine) {
            if (!tagLine.startsWith('#')) return false;
            // Complete removal of ad cues (SCTE-35, CUE-OUT, CUE-IN, etc.)
            if (tagLine.startsWith('#EXT-X-CUE-') ||
                tagLine.startsWith('#EXT-OATCLS-SCTE35') ||
                tagLine.startsWith('#EXT-X-SCTE35') ||
                tagLine.startsWith('#EXT-X-ASSET') ||
                tagLine.startsWith('#EXT-X-SPLICEPOINT')) {
                return true;
            }
            if (!tagLine.startsWith('#EXT-X-DATERANGE')) return false;
            const patterns = [
                'twitch-stitched-ad',
                'stitched-ad',
                'stitched',
                'x-tv-twitch-ad',
                'amazon-ad',
                'commercial',
                'preroll',
                'midroll',
                'postroll',
                'scte35',
                'ad-break',
                'adbreak',
                'twitch-ad-quartile',
                'x-tv-twitch-trigger-url'
            ];
            const lower = tagLine.toLowerCase();
            for (let idx = 0; idx < patterns.length; idx++) {
                if (lower.includes(patterns[idx])) return true;
            }
            if (lower.includes('twitch-stream-source') && lower.includes('amazon|')) return true;
            if (lower.includes('twitch-trigger') && lower.includes('trigger-url')) return true;
            if (/(?:CLASS|ID)="[^"]*\b(?:ad|ads|commercial|stitched|preroll|midroll|postroll|adbreak)\b[^"]*"/i.test(tagLine)) return true;
            if (/SCTE35-(?:OUT|IN|CMD)/i.test(tagLine)) return true;
            return false;
        }

        function updateMediaSequence(headers, count) {
            if (count <= 0) return;
            let found = false;
            for (let idx = 0; idx < headers.length; idx++) {
                if (headers[idx].startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                    const val = parseInt(headers[idx].split(':')[1], 10);
                    if (!isNaN(val)) {
                        headers[idx] = `#EXT-X-MEDIA-SEQUENCE:${val + count}`;
                    }
                    found = true;
                    break;
                }
            }
            if (!found) {
                const m3uIdx = headers.findIndex(h => h.startsWith('#EXTM3U'));
                if (m3uIdx !== -1) {
                    headers.splice(m3uIdx + 1, 0, `#EXT-X-MEDIA-SEQUENCE:${count}`);
                } else {
                    headers.unshift(`#EXT-X-MEDIA-SEQUENCE:${count}`);
                }
            }
        }

        const rawLines = textStr.replaceAll('\r', '').split('\n');
        const newAdUrl = 'https://twitch.tv';
        let hasStrippedAdSegments = false;

        const headerLines = [];
        const segments = [];
        let currentTags = [];
        let firstSegmentReached = false;
        let headerMapTag = null;
        let headerKeyTag = null;
        let inAdRange = false;

        for (let i = 0; i < rawLines.length; i++) {
            let line = rawLines[i].trim();
            if (!line) continue;

            // R2: Remove HLS ad announcement tags (#EXT-X-DATERANGE) completely
            if (isAdDaterange(line)) {
                if (line.startsWith('#EXT-X-CUE-IN') || (/SCTE35-IN/i.test(line) && !/SCTE35-OUT/i.test(line))) inAdRange = false;
                else if (line.startsWith('#EXT-X-DATERANGE') || line.startsWith('#EXT-X-CUE-OUT')) inAdRange = true;
                continue;
            }

            line = line
                .replaceAll(/(X-TV-TWITCH-AD-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`)
                .replaceAll(/(X-TV-TWITCH-AD-CLICK-TRACKING-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`);

            if (line.startsWith('#')) {
                if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    continue;
                }
                if (!firstSegmentReached && !line.startsWith('#EXTINF')) {
                    if (line.startsWith('#EXT-X-MAP')) {
                        headerMapTag = line;
                    }
                    if (line.startsWith('#EXT-X-KEY')) {
                        headerKeyTag = line;
                    }
                    headerLines.push(line);
                } else {
                    firstSegmentReached = true;
                    currentTags.push(line);
                }
            } else {
                firstSegmentReached = true;
                const segmentUrl = line;
                let fullSegmentUrl = segmentUrl;
                try {
                    fullSegmentUrl = new URL(segmentUrl, playlistUrl || 'https://www.twitch.tv').href;
                } catch (e) {}

                const extinfTag = currentTags.find(t => t.startsWith('#EXTINF'));
                let isAd = false;
                if (extinfTag) {
                    const isLive = /,live\b/.test(extinfTag);
                    if (isLive) inAdRange = false;
                    const explicitAd = /,(?:stitched[^,]*|commercial|amazon[^,]*|ad)(?:\b|$)/i.test(extinfTag);
                    if (explicitAd || (!isLive && inAdRange) || stripAllSegments || (typeof AllSegmentsAreAdSegments !== 'undefined' && AllSegmentsAreAdSegments)) {
                        isAd = true;
                    }
                }
                if (currentTags.some(t => t.includes(typeof AdSignifier !== 'undefined' ? AdSignifier : 'stitched'))) {
                    isAd = true;
                }

                segments.push({
                    tags: currentTags,
                    url: segmentUrl,
                    fullUrl: fullSegmentUrl,
                    isAd: isAd,
                    nativeDiscontinuityCount: currentTags.filter(t => t === '#EXT-X-DISCONTINUITY').length,
                    addedSyntheticDiscontinuity: false
                });
                currentTags = [];
            }
        }

        const footerTags = currentTags;
        const liveSegWithMap = segments.find(s => !s.isAd && s.tags.some(t => t.startsWith('#EXT-X-MAP')));

        function isMapTagKnownAd(tagLine) {
            if (!tagLine || !tagLine.startsWith('#EXT-X-MAP')) return false;
            if (/commercial|stitched|amazon|twitch-ad|ad-break/i.test(tagLine)) return true;
            const m = tagLine.match(/URI="([^"]+)"/);
            if (!m || !m[1]) return false;
            const uri = m[1];
            const uriNoQuery = uri.split('?')[0];
            let fullUri = uri;
            try { fullUri = new URL(uri, playlistUrl || 'https://www.twitch.tv').href; } catch (e) {}
            const fullUriNoQuery = fullUri.split('?')[0];
            if (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(uri) || AdInitMapCache.has(uriNoQuery) || AdInitMapCache.has(fullUri) || AdInitMapCache.has(fullUriNoQuery))) {
                return true;
            }
            if (typeof AdSegmentCache !== 'undefined' && (AdSegmentCache.has(uri) || AdSegmentCache.has(uriNoQuery) || AdSegmentCache.has(fullUri) || AdSegmentCache.has(fullUriNoQuery))) {
                return true;
            }
            return false;
        }

        function registerLiveMapTag(tagLine) {
            if (!tagLine || typeof LiveInitMapCache === 'undefined') return;
            const m = tagLine.match(/URI="([^"]+)"/);
            if (!m || !m[1]) return;
            const mapUri = m[1];
            let fullMapUri = mapUri;
            try { fullMapUri = new URL(mapUri, playlistUrl || 'https://www.twitch.tv').href; } catch (e) {}
            LiveInitMapCache.add(mapUri);
            LiveInitMapCache.add(fullMapUri);
            LiveInitMapCache.add(mapUri.split('?')[0]);
            LiveInitMapCache.add(fullMapUri.split('?')[0]);
        }

        let headerMapIsAd = false;
        if (headerMapTag) {
            const mapMatch = headerMapTag.match(/URI="([^"]+)"/);
            const mapUri = mapMatch ? mapMatch[1] : '';
            const mapUriLower = mapUri.toLowerCase();
            const hasAdPattern = /commercial|stitched|amazon|twitch-ad|ad-break/i.test(mapUriLower);
            const isLiveIndexDvr = mapUriLower.split('?')[0].endsWith('index-dvr.mp4') && !hasAdPattern;
            const hasLiveSegments = segments.some(s => !s.isAd);
            const liveMapTag = liveSegWithMap ? liveSegWithMap.tags.find(t => t.startsWith('#EXT-X-MAP')) : null;
            const liveMapUri = liveMapTag ? liveMapTag.match(/URI="([^"]+)"/)?.[1] : null;
            const hasDistinctLiveMap = liveSegWithMap && liveMapUri && liveMapUri !== mapUri;

            if (!isLiveIndexDvr && (hasAdPattern || isMapTagKnownAd(headerMapTag) || (segments.length > 0 && segments[0].isAd && (!hasLiveSegments || hasDistinctLiveMap)))) {
                headerMapIsAd = true;
            }
        }

        if (segments.length > 0) {
            if (headerMapIsAd && headerMapTag && typeof AdSegmentCache !== 'undefined') {
                const mapMatch = headerMapTag.match(/URI="([^"]+)"/);
                if (mapMatch && mapMatch[1]) {
                    const mapUri = mapMatch[1];
                    const mapUriLower = mapUri.toLowerCase();
                    const hasAdPattern = /commercial|stitched|amazon|twitch-ad|ad-break/i.test(mapUriLower);
                    const isLiveIndexDvr = mapUriLower.split('?')[0].endsWith('index-dvr.mp4') && !hasAdPattern;
                    if (!isLiveIndexDvr) {
                        let fullMapUri = mapUri;
                        try { fullMapUri = new URL(mapUri, playlistUrl || 'https://www.twitch.tv').href; } catch (e) {}
                        const now = Date.now();
                        AdSegmentCache.set(mapUri, now);
                        AdSegmentCache.set(fullMapUri, now);
                        AdSegmentCache.set(mapUri.split('?')[0], now);
                        AdSegmentCache.set(fullMapUri.split('?')[0], now);
                        if (typeof AdInitMapCache !== 'undefined') {
                            AdInitMapCache.add(mapUri);
                            AdInitMapCache.add(fullMapUri);
                            AdInitMapCache.add(mapUri.split('?')[0]);
                            AdInitMapCache.add(fullMapUri.split('?')[0]);
                        }
                    }
                }
            }
            if (!segments[0].isAd || !headerMapIsAd) {
                if (headerMapTag && !isMapTagKnownAd(headerMapTag)) {
                    saveLiveMapTag(headerMapTag);
                    registerLiveMapTag(headerMapTag);
                }
                if (headerKeyTag) {
                    variantState.lastLiveKeyTag = headerKeyTag;
                    streamInfo.lastLiveKeyTag = headerKeyTag;
                }
            }
            if (liveSegWithMap) {
                const liveMapTag = liveSegWithMap.tags.find(t => t.startsWith('#EXT-X-MAP'));
                if (liveMapTag && !isMapTagKnownAd(liveMapTag)) {
                    saveLiveMapTag(liveMapTag);
                    registerLiveMapTag(liveMapTag);
                }
            }
        }

        let prevType = variantState.lastSegmentType === 'ad' ? 'ad' : 'live';

        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            const currType = seg.isAd ? 'ad' : 'live';

            if (seg.isAd) {
                hasStrippedAdSegments = true;
                if (typeof AdSegmentCache !== 'undefined') {
                    const segUrlNoQuery = seg.url.split('?')[0];
                    const fullUrlNoQuery = seg.fullUrl.split('?')[0];
                    if (!AdSegmentCache.has(seg.url) && !AdSegmentCache.has(seg.fullUrl) && !AdSegmentCache.has(segUrlNoQuery) && !AdSegmentCache.has(fullUrlNoQuery)) {
                        const isFirstInBreak = streamInfo.NumStrippedAdSegments === 0;
                        streamInfo.NumStrippedAdSegments++;
                        if (isFirstInBreak) {
                            if (typeof window !== 'undefined' && window.postMessage) {
                                window.postMessage({ type: 'TWITCH_ADBLOCK_AD_BLOCKED' }, '*');
                            } else if (typeof postMessage === 'function') {
                                postMessage({ key: 'AdBlocked' });
                            }
                        }
                    }
                    const now = Date.now();
                    AdSegmentCache.set(seg.url, now);
                    AdSegmentCache.set(seg.fullUrl, now);
                    AdSegmentCache.set(segUrlNoQuery, now);
                    AdSegmentCache.set(fullUrlNoQuery, now);

                    // Cache any ad initialization map URI
                    for (const t of seg.tags) {
                        if (t.startsWith('#EXT-X-MAP')) {
                            const mapMatch = t.match(/URI="([^"]+)"/);
                            if (mapMatch && mapMatch[1]) {
                                const mapUri = mapMatch[1];
                                const mapUriLower = mapUri.toLowerCase();
                                const hasAdPattern = /commercial|stitched|amazon|twitch-ad|ad-break/i.test(mapUriLower);
                                const isLiveIndexDvr = mapUriLower.split('?')[0].endsWith('index-dvr.mp4') && !hasAdPattern;
                                if (!isLiveIndexDvr) {
                                    let fullMapUri = mapUri;
                                    try { fullMapUri = new URL(mapUri, playlistUrl || 'https://www.twitch.tv').href; } catch (e) {}
                                    AdSegmentCache.set(mapUri, now);
                                    AdSegmentCache.set(fullMapUri, now);
                                    AdSegmentCache.set(mapUri.split('?')[0], now);
                                    AdSegmentCache.set(fullMapUri.split('?')[0], now);
                                    if (typeof AdInitMapCache !== 'undefined') {
                                        AdInitMapCache.add(mapUri);
                                        AdInitMapCache.add(fullMapUri);
                                        AdInitMapCache.add(mapUri.split('?')[0]);
                                        AdInitMapCache.add(fullMapUri.split('?')[0]);
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                for (const t of seg.tags) {
                    if (t.startsWith('#EXT-X-MAP') && !isMapTagKnownAd(t)) {
                        saveLiveMapTag(t);
                        registerLiveMapTag(t);
                    }
                    if (t.startsWith('#EXT-X-KEY')) {
                        variantState.lastLiveKeyTag = t;
                        streamInfo.lastLiveKeyTag = t;
                    }
                }
            }

            const isTransition = (currType !== prevType);
            const shouldHaveDiscontinuity = isTransition || streamInfo.discontinuitySegments.has(seg.fullUrl) || streamInfo.discontinuitySegments.has(seg.url);
            const hasHeaderNativeDisc = i === 0 && headerLines.includes('#EXT-X-DISCONTINUITY');
            const hasExistingDisc = hasHeaderNativeDisc || seg.tags.some(t => t === '#EXT-X-DISCONTINUITY');

            if (shouldHaveDiscontinuity) {
                if (!hasExistingDisc) {
                    seg.tags.unshift('#EXT-X-DISCONTINUITY');
                    seg.addedSyntheticDiscontinuity = true;
                }
                streamInfo.discontinuitySegments.add(seg.fullUrl);
                streamInfo.discontinuitySegments.add(seg.url);

                // Restore live initialization map tag when transitioning across discontinuity into a live segment
                if (currType === 'live' && variantState.lastLiveMapTag) {
                    const hasMapTag = seg.tags.some(t => t.startsWith('#EXT-X-MAP'));
                    if (!hasMapTag) {
                        const discIdx = seg.tags.indexOf('#EXT-X-DISCONTINUITY');
                        if (discIdx !== -1) {
                            seg.tags.splice(discIdx + 1, 0, variantState.lastLiveMapTag);
                        } else {
                            seg.tags.unshift(variantState.lastLiveMapTag);
                        }
                    }
                }
            }

            prevType = currType;
        }

        let leadingAdCount = 0;
        while (leadingAdCount < segments.length && segments[leadingAdCount].isAd) {
            leadingAdCount++;
        }

        const adRollType = detectAdRollType(textStr);
        const isExplicitPreroll = adRollType === 'PREROLL';
        const isExplicitMidroll = !isExplicitPreroll && Boolean(
            variantState.isMidroll ||
            adRollType === 'MIDROLL'
        );
        const isContinuousPlayback = !isExplicitPreroll && (variantState.hasStartedLive === true);
        const hasLeadingLiveBeforeAd = !isExplicitPreroll && leadingAdCount === 0 && hasStrippedAdSegments;
        const isMidroll = isExplicitMidroll || isContinuousPlayback || hasLeadingLiveBeforeAd;

        let segmentsToOutput = segments;
        let removedLeadingCount = 0;

        if (isMidroll) {
            // Midroll during continuous playback:
            // For MPEG-TS (.ts), preserve all segments, natural durations, and sequence numbers.
            // For fMP4 (.mp4 / .m4s), remove ad segments only at playlist boundaries (leading or trailing)
            // so HLS #EXT-X-MEDIA-SEQUENCE always matches the exact true segment sequence.
            variantState.isMidroll = true;
            streamInfo.IsMidroll = true;
            variantState.prerollOnlyPollCount = 0;
            streamInfo.prerollOnlyPollCount = 0;
            const isFmp4Stream = Boolean(headerMapTag) || segments.some(s => {
                const cleanSegUrl = s.url.split('?')[0].toLowerCase();
                return cleanSegUrl.endsWith('.mp4') || cleanSegUrl.endsWith('.m4s') || s.tags.some(t => t.startsWith('#EXT-X-MAP'));
            });
            const liveSegments = segments.filter(s => !s.isAd);

            if ((isFmp4Stream || variantState.lastRemovedLeadingCount > 0) && liveSegments.length > 0) {
                let firstAdIdx = -1;
                let lastAdIdx = -1;
                for (let idx = 0; idx < segments.length; idx++) {
                    if (segments[idx].isAd) {
                        if (firstAdIdx === -1) firstAdIdx = idx;
                        lastAdIdx = idx;
                    }
                }
                if (lastAdIdx === -1) {
                    segmentsToOutput = segments;
                    removedLeadingCount = 0;
                } else if (lastAdIdx < segments.length - 1) {
                    // Post-ad live segments are available at the tail: advance cleanly past all ads
                    removedLeadingCount = lastAdIdx + 1;
                    segmentsToOutput = segments.slice(lastAdIdx + 1);
                } else {
                    segmentsToOutput = segments;
                    removedLeadingCount = 0;
                }
            } else {
                segmentsToOutput = segments;
                removedLeadingCount = 0;
            }

            if (segments.some(s => !s.isAd)) {
                variantState.hasStartedLive = true;
                streamInfo.hasStartedLive = true;
            }
            if (leadingAdCount === 0 && !hasStrippedAdSegments) {
                variantState.isMidroll = false;
                streamInfo.IsMidroll = false;
                streamInfo.NumStrippedAdSegments = 0;
            }
        } else {
            // Preroll at stream startup (variant hasStartedLive is false or explicit PREROLL):
            variantState.isMidroll = false;
            streamInfo.IsMidroll = false;
            if (leadingAdCount > 0) {
                const hasLiveSegments = leadingAdCount < segments.length;
                if (hasLiveSegments) {
                    // R1.1: If live segments are available, eliminate leading ad segments
                    // and increment #EXT-X-MEDIA-SEQUENCE by the number of segments removed.
                    variantState.hasStartedLive = true;
                    streamInfo.hasStartedLive = true;
                    variantState.prerollOnlyPollCount = 0;
                    streamInfo.prerollOnlyPollCount = 0;
                    removedLeadingCount = leadingAdCount;
                    segmentsToOutput = segments.slice(leadingAdCount);
                } else {
                    // R1.2: If the playlist contains only preroll segments, force immediate transition
                    // to live edge using non-blocking processing (keep only the last segment with minimal duration
                    // on initial poll, and smoothly advance on consecutive polls).
                    if (isExplicitPreroll) {
                        variantState.hasStartedLive = false;
                    }
                    const keepCount = segments.length > 5 ? 2 : 1;
                    if (segments.length > keepCount) {
                        removedLeadingCount = segments.length - keepCount;
                        segmentsToOutput = segments.slice(-keepCount);
                    } else {
                        segmentsToOutput = segments;
                    }

                    if (typeof variantState.prerollOnlyPollCount !== 'number') {
                        variantState.prerollOnlyPollCount = 0;
                    }
                    variantState.prerollOnlyPollCount++;
                    streamInfo.prerollOnlyPollCount = variantState.prerollOnlyPollCount;

                }
            } else {
                // Stream started cleanly with live segments
                variantState.hasStartedLive = true;
                streamInfo.hasStartedLive = true;
                variantState.prerollOnlyPollCount = 0;
                streamInfo.prerollOnlyPollCount = 0;
            }
        }

        let hasExplicitMediaSeq = false;
        let rawMediaSeq = 0;
        let rawDiscSeq = 0;
        for (let idx = 0; idx < headerLines.length; idx++) {
            if (headerLines[idx].startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                const val = parseInt(headerLines[idx].split(':')[1], 10);
                if (!isNaN(val) && val >= 0) {
                    rawMediaSeq = val;
                    hasExplicitMediaSeq = true;
                }
            } else if (headerLines[idx].startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
                const val = parseInt(headerLines[idx].split(':')[1], 10);
                if (!isNaN(val) && val >= 0) rawDiscSeq = val;
            }
        }
        const outMediaSeq = rawMediaSeq + removedLeadingCount;
        if (hasExplicitMediaSeq && variantState.lastOutMediaSeq >= 0 && outMediaSeq < variantState.lastOutMediaSeq) {
            const prevDiscFloor = Math.max(
                variantState.lastOutDiscSeq >= 0 ? variantState.lastOutDiscSeq : 0,
                variantState.lastOutMaxDsn >= 0 ? variantState.lastOutMaxDsn : 0
            );
            variantState.syntheticDiscSeqs.clear();
            variantState.slidOutSyntheticDiscOffset = Math.max(0, prevDiscFloor - rawDiscSeq);
            variantState.hasObservedNativeDiscontinuity = false;
        }

        let removedNativeDiscCount = 0;
        let removedHeaderDiscCount = 0;
        if (segmentsToOutput.length > 0 && removedLeadingCount > 0) {
            const firstOutputSeg = segmentsToOutput[0];

            // Remove #EXT-X-DISCONTINUITY tags in headerLines that belonged to removed leading segment 0
            for (let hIdx = headerLines.length - 1; hIdx >= 0; hIdx--) {
                if (headerLines[hIdx] === '#EXT-X-DISCONTINUITY') {
                    headerLines.splice(hIdx, 1);
                    removedNativeDiscCount++;
                    removedHeaderDiscCount++;
                }
            }
            for (let rIdx = 0; rIdx < removedLeadingCount; rIdx++) {
                const segNativeDiscs = segments[rIdx].nativeDiscontinuityCount || 0;
                removedNativeDiscCount += segNativeDiscs;
                if (hasExplicitMediaSeq && (segNativeDiscs > 0 || (rIdx === 0 && removedHeaderDiscCount > 0))) {
                    variantState.syntheticDiscSeqs.delete(rawMediaSeq + rIdx);
                }
            }

            // Remove headerMapTag from headerLines when leading ad segments are stripped and firstOutputSeg is live
            if (headerMapTag && !firstOutputSeg.isAd) {
                const mapIdx = headerLines.indexOf(headerMapTag);
                if (mapIdx !== -1) {
                    headerLines.splice(mapIdx, 1);
                }
            }
            while (headerLines.length > 0 && headerLines[headerLines.length - 1].startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                headerLines.pop();
            }

            if (rawDiscSeq > 0 || removedNativeDiscCount > 0 || firstOutputSeg.nativeDiscontinuityCount > 0) {
                variantState.hasObservedNativeDiscontinuity = true;
            }
            const hasNativeDiscontinuityContext = Boolean(
                rawDiscSeq > 0 ||
                removedNativeDiscCount > 0 ||
                firstOutputSeg.nativeDiscontinuityCount > 0 ||
                variantState.hasObservedNativeDiscontinuity
            );

            if (!firstOutputSeg.isAd) {
                if (!firstOutputSeg.tags.some(t => t === '#EXT-X-DISCONTINUITY')) {
                    firstOutputSeg.tags.unshift('#EXT-X-DISCONTINUITY');
                    firstOutputSeg.addedSyntheticDiscontinuity = true;
                }
                streamInfo.discontinuitySegments.add(firstOutputSeg.fullUrl);
                streamInfo.discontinuitySegments.add(firstOutputSeg.url);
            } else {
                const needsInitialSyntheticDisc = !hasNativeDiscontinuityContext && (
                    (variantState.syntheticDiscSeqs.size === 0 && variantState.slidOutSyntheticDiscOffset === 0) ||
                    (hasExplicitMediaSeq && variantState.syntheticDiscSeqs.has(outMediaSeq))
                );
                if (needsInitialSyntheticDisc && !firstOutputSeg.tags.some(t => t === '#EXT-X-DISCONTINUITY')) {
                    firstOutputSeg.tags.unshift('#EXT-X-DISCONTINUITY');
                    firstOutputSeg.addedSyntheticDiscontinuity = true;
                }
            }

            const candidateHeaderMap = (!headerMapIsAd && headerMapTag && !isMapTagKnownAd(headerMapTag)) ? headerMapTag : null;
            const effectiveLiveMap = variantState.lastLiveMapTag || candidateHeaderMap;
            if (effectiveLiveMap && !firstOutputSeg.isAd && !variantState.lastLiveMapTag && effectiveLiveMap !== '#EXT-X-MAP:URI="index-dvr.mp4"') {
                saveLiveMapTag(effectiveLiveMap);
            }

            if (!firstOutputSeg.isAd && effectiveLiveMap && effectiveLiveMap !== '#EXT-X-MAP:URI="index-dvr.mp4"' && !firstOutputSeg.tags.some(t => t.startsWith('#EXT-X-MAP'))) {
                const discIdx = firstOutputSeg.tags.indexOf('#EXT-X-DISCONTINUITY');
                if (discIdx !== -1) {
                    firstOutputSeg.tags.splice(discIdx + 1, 0, effectiveLiveMap);
                } else {
                    firstOutputSeg.tags.unshift(effectiveLiveMap);
                }
            }
        }

        if (segmentsToOutput.length > 0) {
            if (hasExplicitMediaSeq) {
                for (let idx = 0; idx < segmentsToOutput.length; idx++) {
                    const seg = segmentsToOutput[idx];
                    const segSeq = outMediaSeq + idx;
                    if (seg.addedSyntheticDiscontinuity) {
                        variantState.syntheticDiscSeqs.add(segSeq);
                    } else if (variantState.syntheticDiscSeqs.has(segSeq)) {
                        const hasNativeDisc = seg.nativeDiscontinuityCount > 0 || (idx === 0 && headerLines.includes('#EXT-X-DISCONTINUITY'));
                        if (hasNativeDisc) {
                            variantState.syntheticDiscSeqs.delete(segSeq);
                        } else if (!seg.tags.some(t => t === '#EXT-X-DISCONTINUITY')) {
                            seg.tags.unshift('#EXT-X-DISCONTINUITY');
                        }
                    }
                }
                for (const trackedSeq of Array.from(variantState.syntheticDiscSeqs)) {
                    if (trackedSeq < outMediaSeq) {
                        variantState.syntheticDiscSeqs.delete(trackedSeq);
                        variantState.slidOutSyntheticDiscOffset++;
                    }
                }
                variantState.lastOutMediaSeq = outMediaSeq;
            }
            let totalDiscSeqDelta = removedNativeDiscCount + (hasExplicitMediaSeq ? variantState.slidOutSyntheticDiscOffset : 0);
            if (hasExplicitMediaSeq && variantState.lastOutDiscSeq >= 0 && (rawDiscSeq + totalDiscSeqDelta) < variantState.lastOutDiscSeq) {
                const deficit = variantState.lastOutDiscSeq - (rawDiscSeq + totalDiscSeqDelta);
                variantState.slidOutSyntheticDiscOffset += deficit;
                totalDiscSeqDelta += deficit;
            }
            if (totalDiscSeqDelta > 0) {
                updateDiscontinuitySequence(headerLines, totalDiscSeqDelta);
            }
        }

        if (segmentsToOutput.length > 0) {
            const firstSeg = segmentsToOutput[0];
            const candidateHeaderMap = (!headerMapIsAd && headerMapTag && !isMapTagKnownAd(headerMapTag)) ? headerMapTag : null;
            const effectiveLiveMap = variantState.lastLiveMapTag || candidateHeaderMap;
            if (effectiveLiveMap && !firstSeg.isAd && !variantState.lastLiveMapTag && effectiveLiveMap !== '#EXT-X-MAP:URI="index-dvr.mp4"') {
                saveLiveMapTag(effectiveLiveMap);
            }
            if (!firstSeg.isAd && effectiveLiveMap && effectiveLiveMap !== '#EXT-X-MAP:URI="index-dvr.mp4"' && !firstSeg.tags.some(t => t.startsWith('#EXT-X-MAP'))) {
                const headerHasLiveMap = headerLines.some(h => h.startsWith('#EXT-X-MAP') && !isMapTagKnownAd(h));
                if (!headerHasLiveMap) {
                    const discIdx = firstSeg.tags.indexOf('#EXT-X-DISCONTINUITY');
                    if (discIdx !== -1) {
                        firstSeg.tags.splice(discIdx + 1, 0, effectiveLiveMap);
                    } else {
                        firstSeg.tags.unshift(effectiveLiveMap);
                    }
                }
            }
        }

        if (removedLeadingCount > 0) {
            updateMediaSequence(headerLines, removedLeadingCount);
        }
        variantState.lastRemovedLeadingCount = removedLeadingCount;
        streamInfo.lastRemovedLeadingCount = removedLeadingCount;

        if (segmentsToOutput.length > 0) {
            const lastType = segmentsToOutput[segmentsToOutput.length - 1].isAd ? 'ad' : 'live';
            variantState.lastSegmentType = lastType;
            streamInfo.lastSegmentType = lastType;
        }

        if (!hasStrippedAdSegments) {
            streamInfo.NumStrippedAdSegments = 0;
        }

        const activePlaylistUrls = new Set();
        for (let i = 0; i < segmentsToOutput.length; i++) {
            activePlaylistUrls.add(segmentsToOutput[i].url);
            activePlaylistUrls.add(segmentsToOutput[i].fullUrl);
        }
        for (const discUrl of streamInfo.discontinuitySegments) {
            if (!activePlaylistUrls.has(discUrl)) {
                streamInfo.discontinuitySegments.delete(discUrl);
            }
        }
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;

        if (typeof AdSegmentCache !== 'undefined' && typeof AdSegmentCache.forEach === 'function') {
            AdSegmentCache.forEach((value, key, map) => {
                if (value < Date.now() - 120000) {
                    map.delete(key);
                    if (typeof AdInitMapCache !== 'undefined' && AdInitMapCache.has(key)) {
                        AdInitMapCache.delete(key);
                    }
                }
            });
        }

        const outputLines = [...headerLines];
        for (const seg of segmentsToOutput) {
            for (const t of seg.tags) {
                outputLines.push(t);
            }
            outputLines.push(seg.url);
        }
        for (const t of footerTags) {
            outputLines.push(t);
        }

        const sanitizedLines = [];
        let hasMediaSinceDisc = true;
        for (const line of outputLines) {
            if (line === '#EXT-X-DISCONTINUITY') {
                if (!hasMediaSinceDisc) continue;
                hasMediaSinceDisc = false;
            } else if (line.startsWith('#EXTINF:')) {
                hasMediaSinceDisc = true;
            }
            sanitizedLines.push(line);
        }

        let emittedDiscSeq = 0;
        let emittedInlineDiscs = 0;
        for (let idx = 0; idx < sanitizedLines.length; idx++) {
            const ln = sanitizedLines[idx];
            if (ln.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
                const parsed = parseInt(ln.split(':')[1], 10);
                if (!isNaN(parsed) && parsed >= 0) emittedDiscSeq = parsed;
            } else if (ln === '#EXT-X-DISCONTINUITY') {
                emittedInlineDiscs++;
            }
        }
        variantState.lastOutDiscSeq = emittedDiscSeq;
        variantState.lastOutMaxDsn = emittedDiscSeq + emittedInlineDiscs;

        return sanitizedLines.join('\n');
    }

    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        const encodingsLines = encodingsM3u8.replaceAll('\r', '').split('\n');
        const isAudioTarget = !resolutionInfo?.Resolution || resolutionInfo.Resolution === 'audio_only' || !resolutionInfo.Resolution.includes('x');
        const [targetWidth, targetHeight] = isAudioTarget ? [0, 0] : resolutionInfo.Resolution.split('x').map(Number);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        for (let i = 0; i < encodingsLines.length; i++) {
            if (isAudioTarget && encodingsLines[i].startsWith('#EXT-X-MEDIA:') && encodingsLines[i].includes('TYPE=AUDIO') && encodingsLines[i].includes('URI="')) {
                const m = encodingsLines[i].match(/URI="([^"]+)"/);
                if (m && m[1]) return m[1];
            }
            if (i + 1 < encodingsLines.length && encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && encodingsLines[i + 1].includes('.m3u8')) {
                const attributes = parseAttributes(encodingsLines[i]);
                if (isAudioTarget && !attributes['RESOLUTION'] && (attributes['VIDEO'] === 'audio_only' || /mp4a/i.test(attributes['CODECS'] || ''))) {
                    return encodingsLines[i + 1];
                }
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                if (resolution && !isAudioTarget) {
                    if (resolution == resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate == resolutionInfo.FrameRate))) {
                        matchedResolutionUrl = encodingsLines[i + 1];
                        matchedFrameRate = frameRate == resolutionInfo.FrameRate;
                        if (matchedFrameRate) {
                            return matchedResolutionUrl;
                        }
                    }
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (difference < closestResolutionDifference) {
                        closestResolutionUrl = encodingsLines[i + 1];
                        closestResolutionDifference = difference;
                    }
                }
            }
        }
        return closestResolutionUrl;
    }

    async function processM3U8(url, textStr, realFetch) {
        if (!AdBlockEnabled) {
            return textStr;
        }

        let streamInfo = null;
        try {
            // Never strip finished VODs or clips
        const isVod = textStr.includes('#EXT-X-PLAYLIST-TYPE:VOD') || (textStr.includes('#EXT-X-ENDLIST') && !url.includes('/channel/'));
        if (isVod) {
            return textStr;
        }

        streamInfo = StreamInfosByUrl[url] || StreamInfosByUrl[url.split('?')[0]];
        if (!streamInfo) {
            const urlBase = url.split('?')[0];
            for (const key of Object.keys(StreamInfosByUrl)) {
                if (key.split('?')[0] === urlBase || url.startsWith(key) || key.startsWith(url)) {
                    streamInfo = StreamInfosByUrl[key];
                    break;
                }
            }
        }
        if (!streamInfo) {
            streamInfo = {
                NumStrippedAdSegments: 0,
                IsStrippingAdSegments: false,
                IsShowingAd: false,
                RequestedAds: new Set(),
                ActiveBackupPlayerType: null,
                hasStartedLive: false,
                prerollOnlyPollCount: 0,
                isBaseToken: (typeof AuthorizationHeader === 'undefined' || !AuthorizationHeader)
            };
            StreamInfosByUrl[url] = streamInfo;
            StreamInfosByUrl[url.split('?')[0]] = streamInfo;
        }
        // Track exact variant codecs and container format so neutral fMP4 segments always match SourceBuffer codecs (prevents Error #4000)
        const variantBaseUrl = url.split('?')[0];
        const variantInfo = streamInfo.Urls?.[url] || streamInfo.Urls?.[variantBaseUrl] ||
            Object.entries(streamInfo.Urls || {}).find(([k]) => k.split('?')[0] === variantBaseUrl)?.[1];
        const activeCodecs = variantInfo?.Codecs || streamInfo.ActiveCodecs || '';
        if (activeCodecs) {
            streamInfo.ActiveCodecs = activeCodecs;
        }
        if (textStr.includes('#EXT-X-MAP') || /\.(?:mp4|m4s)(?:\?|$)/im.test(textStr)) {
            streamInfo.isFmp4 = true;
        }
        const registerPlaylistSegmentCodecs = (playlistBody, codecsValue, registerCleanLiveMaps = false) => {
            if (typeof playlistBody !== 'string') return;
            const hasCodecMap = Boolean(codecsValue && typeof SegmentCodecByUrl !== 'undefined' && SegmentCodecByUrl);
            const hasChannelMap = Boolean(streamInfo.ChannelName && typeof SegmentChannelByUrl !== 'undefined' && SegmentChannelByUrl);
            const canRegisterLiveMaps = Boolean(registerCleanLiveMaps && typeof LiveInitMapCache !== 'undefined' && LiveInitMapCache);
            if (!hasCodecMap && !hasChannelMap && !canRegisterLiveMaps) return;
            const pLines = playlistBody.replaceAll('\r', '').split('\n');
            for (let idx = 0; idx < pLines.length; idx++) {
                const l = pLines[idx].trim();
                if (!l) continue;
                let targetUri = null;
                let isMapLine = false;
                if (!l.startsWith('#')) {
                    targetUri = l;
                } else if (l.startsWith('#EXT-X-MAP:')) {
                    const m = l.match(/URI="([^"]+)"/);
                    if (m && m[1]) {
                        targetUri = m[1];
                        isMapLine = true;
                    }
                }
                if (!targetUri) continue;
                let fullUri = targetUri;
                try { fullUri = new URL(targetUri, url).href; } catch (e) {}
                const isAbsoluteTarget = /^https?:\/\//i.test(targetUri);
                const targetNoQ = targetUri.split('?')[0];
                const fullNoQ = fullUri.split('?')[0];
                if (hasCodecMap) {
                    if (isAbsoluteTarget) {
                        SegmentCodecByUrl.set(targetUri, codecsValue);
                        SegmentCodecByUrl.set(targetNoQ, codecsValue);
                    }
                    SegmentCodecByUrl.set(fullUri, codecsValue);
                    SegmentCodecByUrl.set(fullNoQ, codecsValue);
                }
                if (hasChannelMap) {
                    if (isAbsoluteTarget) {
                        SegmentChannelByUrl.set(targetUri, streamInfo.ChannelName);
                        SegmentChannelByUrl.set(targetNoQ, streamInfo.ChannelName);
                    }
                    SegmentChannelByUrl.set(fullUri, streamInfo.ChannelName);
                    SegmentChannelByUrl.set(fullNoQ, streamInfo.ChannelName);
                }
                if (canRegisterLiveMaps && isMapLine && !/commercial|stitched|amazon|twitch-ad|ad-break/i.test(targetUri) && !/commercial|stitched|amazon|twitch-ad|ad-break/i.test(fullUri)) {
                    const isKnownAdMap = (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(targetUri) || AdInitMapCache.has(targetNoQ) || AdInitMapCache.has(fullUri) || AdInitMapCache.has(fullNoQ))) ||
                        (typeof AdSegmentCache !== 'undefined' && (AdSegmentCache.has(targetUri) || AdSegmentCache.has(targetNoQ) || AdSegmentCache.has(fullUri) || AdSegmentCache.has(fullNoQ)));
                    if (!isKnownAdMap) {
                        if (isAbsoluteTarget) {
                            LiveInitMapCache.add(targetUri);
                            LiveInitMapCache.add(targetNoQ);
                        }
                        LiveInitMapCache.add(fullUri);
                        LiveInitMapCache.add(fullNoQ);
                    }
                }
            }
            if (hasCodecMap) {
                while (SegmentCodecByUrl.size > 600) {
                    SegmentCodecByUrl.delete(SegmentCodecByUrl.keys().next().value);
                }
            }
            if (hasChannelMap) {
                while (SegmentChannelByUrl.size > 600) {
                    SegmentChannelByUrl.delete(SegmentChannelByUrl.keys().next().value);
                }
            }
            if (canRegisterLiveMaps) {
                while (LiveInitMapCache.size > 400) {
                    LiveInitMapCache.delete(LiveInitMapCache.values().next().value);
                }
            }
        };
        registerPlaylistSegmentCodecs(textStr, activeCodecs);

        if (HasTriggeredPlayerReload) {
            HasTriggeredPlayerReload = false;
            streamInfo.LastPlayerReload = Date.now();
            streamInfo.hasStartedLive = false;
            streamInfo.prerollOnlyPollCount = 0;
            delete streamInfo.lastLiveMapTag;
            delete streamInfo.nativeSourceMapTag;
            delete streamInfo.lastLiveKeyTag;
            delete streamInfo._lastMapVariantKey;
            delete streamInfo._lastNativeMapVariantKey;
            if (streamInfo.variantStates) streamInfo.variantStates.clear();
            if (streamInfo.sourceBoundaries) streamInfo.sourceBoundaries.clear();
        }
        if (!streamInfo.variantStates) streamInfo.variantStates = new Map();
        let variantState = streamInfo.variantStates.get(variantBaseUrl);
        if (!variantState) {
            const canInheritFlat = streamInfo.variantStates.size === 0;
            variantState = {
                lastLiveMapTag: (!streamInfo._lastMapVariantKey || streamInfo._lastMapVariantKey === variantBaseUrl) ? (streamInfo.lastLiveMapTag || null) : null,
                nativeSourceMapTag: (!streamInfo._lastNativeMapVariantKey || streamInfo._lastNativeMapVariantKey === variantBaseUrl) ? (streamInfo.nativeSourceMapTag || null) : null,
                lastLiveKeyTag: canInheritFlat ? (streamInfo.lastLiveKeyTag || null) : null,
                activeBackupPlayerType: canInheritFlat ? (streamInfo.ActiveBackupPlayerType || null) : null,
                hasStartedLive: canInheritFlat ? Boolean(streamInfo.hasStartedLive) : false,
                isMidroll: canInheritFlat ? Boolean(streamInfo.IsMidroll) : false,
                prerollOnlyPollCount: canInheritFlat ? (streamInfo.prerollOnlyPollCount || 0) : 0,
                lastRemovedLeadingCount: canInheritFlat ? (streamInfo.lastRemovedLeadingCount || 0) : 0,
                lastSegmentType: canInheritFlat ? (streamInfo.lastSegmentType || null) : null,
                syntheticDiscSeqs: new Set(),
                slidOutSyntheticDiscOffset: 0,
                lastOutMediaSeq: -1,
                lastOutDiscSeq: -1,
                lastOutMaxDsn: -1,
                hasObservedNativeDiscontinuity: false
            };
            streamInfo.variantStates.set(variantBaseUrl, variantState);
            while (streamInfo.variantStates.size > 20) {
                streamInfo.variantStates.delete(streamInfo.variantStates.keys().next().value);
            }
        }
        const detectPlaylistRollType = (playlistBody) => {
            if (!playlistBody || typeof playlistBody !== 'string') return null;
            let lastRollType = null;
            const rollRegex = /X-TV-TWITCH-AD-ROLL-TYPE=(?:"([^"]+)"|([^,\s]+))/gi;
            let rollMatch;
            while ((rollMatch = rollRegex.exec(playlistBody)) !== null) {
                const rawVal = (rollMatch[1] || rollMatch[2] || '').toUpperCase();
                if (rawVal.includes('PREROLL')) lastRollType = 'PREROLL';
                else if (rawVal.includes('MIDROLL')) lastRollType = 'MIDROLL';
            }
            if (lastRollType) return lastRollType;
            if (
                playlistBody.includes('"MIDROLL"') ||
                playlistBody.includes('"midroll"') ||
                /ID="[^"]*midroll[^"]*"/i.test(playlistBody) ||
                /CLASS="[^"]*midroll[^"]*"/i.test(playlistBody)
            ) {
                return 'MIDROLL';
            }
            if (
                playlistBody.includes('"PREROLL"') ||
                playlistBody.includes('"preroll"') ||
                /ID="[^"]*preroll[^"]*"/i.test(playlistBody) ||
                /CLASS="[^"]*preroll[^"]*"/i.test(playlistBody)
            ) {
                return 'PREROLL';
            }
            return null;
        };
        const applyPersistentSyntheticDiscontinuity = (playlistBody, vState, transitionedFromAd = false) => {
            if (!playlistBody || !vState) return playlistBody;
            const hasTrackedSeqs = Boolean(vState.syntheticDiscSeqs && vState.syntheticDiscSeqs.size > 0);
            const hasOffset = typeof vState.slidOutSyntheticDiscOffset === 'number' && vState.slidOutSyntheticDiscOffset > 0;
            const hasDiscFloor = (typeof vState.lastOutDiscSeq === 'number' && vState.lastOutDiscSeq > 0) ||
                (typeof vState.lastOutMaxDsn === 'number' && vState.lastOutMaxDsn > 0);
            if (!hasTrackedSeqs && !hasOffset && !hasDiscFloor && !transitionedFromAd) return playlistBody;

            const lines = playlistBody.replaceAll('\r', '').split('\n');
            const mediaSeqIdx = lines.findIndex(l => l.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
            let rawMediaSeq = 0;
            if (mediaSeqIdx !== -1) {
                const parsedMediaSeq = parseInt(lines[mediaSeqIdx].split(':')[1], 10);
                if (isNaN(parsedMediaSeq) || parsedMediaSeq < 0) return playlistBody;
                rawMediaSeq = parsedMediaSeq;
            }

            const initialDiscSeqIdx = lines.findIndex(l => l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:'));
            let rawDiscSeq = 0;
            if (initialDiscSeqIdx !== -1) {
                const parsedDisc = parseInt(lines[initialDiscSeqIdx].split(':')[1], 10);
                if (!isNaN(parsedDisc) && parsedDisc >= 0) rawDiscSeq = parsedDisc;
            }

            const prevMaxDsn = Math.max(
                typeof vState.lastOutDiscSeq === 'number' && vState.lastOutDiscSeq >= 0 ? vState.lastOutDiscSeq : 0,
                typeof vState.lastOutMaxDsn === 'number' && vState.lastOutMaxDsn >= 0 ? vState.lastOutMaxDsn : 0
            );
            if (typeof vState.lastOutMediaSeq === 'number' && vState.lastOutMediaSeq >= 0 && rawMediaSeq < vState.lastOutMediaSeq) {
                if (vState.syntheticDiscSeqs) vState.syntheticDiscSeqs.clear();
                vState.slidOutSyntheticDiscOffset = Math.max(0, prevMaxDsn - rawDiscSeq);
                vState.hasObservedNativeDiscontinuity = false;
            }
            if (transitionedFromAd && (rawDiscSeq + (vState.slidOutSyntheticDiscOffset || 0)) <= prevMaxDsn) {
                if (!vState.syntheticDiscSeqs) vState.syntheticDiscSeqs = new Set();
                vState.syntheticDiscSeqs.add(rawMediaSeq);
            }

            if (vState.syntheticDiscSeqs && vState.syntheticDiscSeqs.size > 0) {
                const segInsertIndices = [];
                let prevSegEnd = -1;
                for (let idx = 0; idx < lines.length; idx++) {
                    const trimmed = lines[idx].trim();
                    if (!trimmed) continue;
                    if (!trimmed.startsWith('#')) {
                        prevSegEnd = idx;
                        continue;
                    }
                    if (!trimmed.startsWith('#EXTINF:')) continue;
                    let start = idx;
                    while (start > prevSegEnd + 1 && /^#EXT-X-(?:MAP:|KEY:|PROGRAM-DATE-TIME:|BYTERANGE:|DATERANGE:|BITRATE:|PART:|GAP$|DISCONTINUITY$)/.test(lines[start - 1].trim())) start--;
                    let end = idx + 1;
                    while (end < lines.length && (!lines[end].trim() || lines[end].trim().startsWith('#'))) end++;
                    if (end < lines.length) {
                        segInsertIndices.push({ start, scanStart: prevSegEnd + 1, extinfIdx: idx, end });
                    }
                }
                for (let segIdx = segInsertIndices.length - 1; segIdx >= 0; segIdx--) {
                    const segSeq = rawMediaSeq + segIdx;
                    if (vState.syntheticDiscSeqs.has(segSeq)) {
                        const info = segInsertIndices[segIdx];
                        const hasDisc = lines.slice(info.scanStart, info.end).some(l => l.trim() === '#EXT-X-DISCONTINUITY');
                        if (!hasDisc) {
                            lines.splice(info.start, 0, '#EXT-X-DISCONTINUITY');
                        } else {
                            vState.syntheticDiscSeqs.delete(segSeq);
                        }
                    }
                }
                for (const trackedSeq of Array.from(vState.syntheticDiscSeqs)) {
                    if (trackedSeq < rawMediaSeq) {
                        vState.syntheticDiscSeqs.delete(trackedSeq);
                        vState.slidOutSyntheticDiscOffset = (vState.slidOutSyntheticDiscOffset || 0) + 1;
                    }
                }
            }
            vState.lastOutMediaSeq = rawMediaSeq;

            let delta = vState.slidOutSyntheticDiscOffset || 0;
            if (typeof vState.lastOutDiscSeq === 'number' && vState.lastOutDiscSeq >= 0 && (rawDiscSeq + delta) < vState.lastOutDiscSeq) {
                const deficit = vState.lastOutDiscSeq - (rawDiscSeq + delta);
                delta += deficit;
                vState.slidOutSyntheticDiscOffset = delta;
            }
            if (delta > 0) {
                const discSeqIdx = lines.findIndex(l => l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:'));
                if (discSeqIdx !== -1) {
                    lines[discSeqIdx] = `#EXT-X-DISCONTINUITY-SEQUENCE:${rawDiscSeq + delta}`;
                } else {
                    const newMediaSeqIdx = lines.findIndex(l => l.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
                    if (newMediaSeqIdx !== -1) {
                        lines.splice(newMediaSeqIdx + 1, 0, `#EXT-X-DISCONTINUITY-SEQUENCE:${rawDiscSeq + delta}`);
                    } else {
                        const extm3uIdx = lines.findIndex(l => l.startsWith('#EXTM3U'));
                        lines.splice(extm3uIdx !== -1 ? extm3uIdx + 1 : 0, 0, `#EXT-X-DISCONTINUITY-SEQUENCE:${rawDiscSeq + delta}`);
                    }
                }
            }
            let inlineDiscCount = 0;
            for (let idx = 0; idx < lines.length; idx++) {
                if (lines[idx].trim() === '#EXT-X-DISCONTINUITY') inlineDiscCount++;
            }
            vState.lastOutDiscSeq = rawDiscSeq + delta;
            vState.lastOutMaxDsn = rawDiscSeq + delta + inlineDiscCount;
            return lines.join('\n');
        };
        const previousBackupPlayerType = variantState.activeBackupPlayerType;
        const setVariantBackupPlayerType = (val) => {
            if (variantState.activeBackupPlayerType !== val) {
                if (variantState.syntheticDiscSeqs) variantState.syntheticDiscSeqs.clear();
                variantState.slidOutSyntheticDiscOffset = 0;
                variantState.lastOutMediaSeq = -1;
                variantState.lastOutDiscSeq = -1;
                variantState.lastOutMaxDsn = -1;
                variantState.lastSegmentType = null;
                variantState.hasObservedNativeDiscontinuity = false;
            }
            variantState.activeBackupPlayerType = val;
            streamInfo.ActiveBackupPlayerType = val;
        };
        const renditionKey = variantInfo
            ? [variantInfo.Resolution || '1920x1080', variantInfo.FrameRate, variantInfo.Codecs].join('|')
            : null;
        const originalPlaylist = textStr;

        const hasNonLiveSegment = /#EXTINF:[0-9.]+,(?:stitched[^,]*|commercial|ad\b|amazon(?:\||$|\b))/i.test(textStr);
        const haveAdTags = textStr.includes(AdSignifier) ||
            textStr.includes('#EXT-X-CUE-OUT') ||
            /#EXT-X-DATERANGE:[^\r\n]*(?:(?:CLASS|ID)="[^"]*\b(?:ad|ads|commercial|preroll|midroll|postroll|adbreak)\b|SCTE35-)/i.test(textStr) ||
            textStr.includes('X-TV-TWITCH-AD') ||
            hasNonLiveSegment ||
            SimulatedAdsDepth > 0;

        const hasPendingDiscontinuities = streamInfo.discontinuitySegments && streamInfo.discontinuitySegments.size > 0;

        // Keep the exact, revalidated rendition instead of switching timelines as
        // soon as the original playlist stops advertising. Never search a new
        // profile just to extend this hold, and never reuse stale media text.
        const retainedBackup = !haveAdTags && previousBackupPlayerType
            ? await fetchBackupPlaylist(streamInfo, url, realFetch, true) : null;
        if (!AdBlockEnabled) return originalPlaylist;
        if (retainedBackup) {
            streamInfo.IsShowingAd = false;
            streamInfo.IsStrippingAdSegments = false;
            variantState.isMidroll = false;
            streamInfo.IsMidroll = false;
            streamInfo.NumStrippedAdSegments = 0;
            variantState.lastSegmentType = 'live';
            streamInfo.lastSegmentType = 'live';
            streamInfo.RequestedAds?.clear();
        }

        const wasShowingAd = Boolean(streamInfo.IsShowingAd);
        if (haveAdTags || hasPendingDiscontinuities || retainedBackup) {
            if (haveAdTags) {
                const playlistRollType = detectPlaylistRollType(textStr);
                const isExplicitPreroll = playlistRollType === 'PREROLL';
                const isExplicitMidroll = playlistRollType === 'MIDROLL';
                const variantIsMidroll = !isExplicitPreroll && Boolean(
                    variantState.isMidroll ||
                    variantState.hasStartedLive ||
                    isExplicitMidroll
                );
                variantState.isMidroll = variantIsMidroll;
                streamInfo.IsMidroll = variantIsMidroll;
                if (!streamInfo.IsShowingAd) {
                    streamInfo.IsShowingAd = true;
                    postMessage({
                        key: 'UpdateAdBlockBanner',
                        channel: streamInfo.ChannelName || '',
                        isMidroll: streamInfo.IsMidroll,
                        hasAds: streamInfo.IsShowingAd,
                        isStrippingAdSegments: false
                    });
                }
            } else if (streamInfo.IsShowingAd) {
                console.log('Finished blocking ads');
                streamInfo.IsShowingAd = false;
                streamInfo.IsStrippingAdSegments = false;
                streamInfo.NumStrippedAdSegments = 0;
                variantState.isMidroll = false;
                streamInfo.IsMidroll = false;
                streamInfo.allBackupsAdvertisingUntil = 0;
                if (streamInfo.RequestedAds && typeof streamInfo.RequestedAds.clear === 'function') {
                    streamInfo.RequestedAds.clear();
                }
                setVariantBackupPlayerType(null);
                // Option B: Suppressed PauseResumePlayer on live transition to eliminate destructive 0.5s pause/play reload
            }
            const resolveBackupForPoll = async () => {
                if (retainedBackup) return retainedBackup;
                if (!haveAdTags) return null;
                const hasCachedBackup = Boolean(streamInfo.backupVariants && (renditionKey ? streamInfo.backupVariants.has(renditionKey) : streamInfo.backupVariants.size > 0));
                const pendingForRendition = (renditionKey && streamInfo.backupPendingByRendition)
                    ? streamInfo.backupPendingByRendition.get(renditionKey)
                    : streamInfo.backupPending;
                if (wasShowingAd && !hasCachedBackup && pendingForRendition) {
                    return null;
                }
                const retryAfterForRendition = (renditionKey && streamInfo.backupRetryAfterByRendition)
                    ? (streamInfo.backupRetryAfterByRendition.get(renditionKey) || 0)
                    : (streamInfo.backupRetryAfter || 0);
                const effectiveRetryAfter = Math.max(retryAfterForRendition, streamInfo.allBackupsAdvertisingUntil || 0);
                const isOngoingAdRetry = wasShowingAd && !hasCachedBackup &&
                    effectiveRetryAfter > 0 && Date.now() >= effectiveRetryAfter;
                if (isOngoingAdRetry) {
                    // Refresh backup non-blocking during an active ad break so the 30s retry
                    // never stalls the 2.0s HLS playlist cadence and starves the MSE buffer.
                    Promise.resolve().then(() => fetchBackupPlaylist(streamInfo, url, realFetch)).catch(() => null);
                    return null;
                }
                const backupPromise = Promise.resolve().then(() => fetchBackupPlaylist(streamInfo, url, realFetch)).catch(() => null);
                const syncCapMs = ((variantState.hasStartedLive || wasShowingAd) && !hasCachedBackup &&
                    typeof BackupSearchDurationMs !== 'undefined' && BackupSearchDurationMs > 1500)
                    ? 1500 : 0;
                if (!syncCapMs) {
                    return await backupPromise;
                }
                let capTimer = null;
                try {
                    return await Promise.race([
                        backupPromise,
                        new Promise(resolve => { capTimer = setTimeout(() => resolve(null), syncCapMs); })
                    ]);
                } finally {
                    if (capTimer !== null) clearTimeout(capTimer);
                }
            };
            const backup = await resolveBackupForPoll();
            if (!AdBlockEnabled) return textStr;
            let backupPlayerType = backup?.playerType || null;
            let backupM3u8 = backup?.playlist || null;
            if (backupM3u8) {
                textStr = backupM3u8;
                if (variantState.activeBackupPlayerType != backupPlayerType) {
                    setVariantBackupPlayerType(backupPlayerType);
                    console.log(`Blocking${(streamInfo.IsMidroll ? ' midroll ' : ' ')}ads (${backupPlayerType})`);
                } else {
                    setVariantBackupPlayerType(backupPlayerType);
                }
            }
            if (!backupM3u8) {
                // The response now comes from the original source, even if it still
                // contains ads that will be stripped. Declare the decoder transition.
                setVariantBackupPlayerType(null);
            }
            const stripHevc = false;
            if (IsAdStrippingEnabled || stripHevc) {
                textStr = stripAdSegments(textStr, stripHevc, streamInfo, url);
            }
        } else if (streamInfo.IsShowingAd) {
            console.log('Finished blocking ads');
            streamInfo.IsShowingAd = false;
            streamInfo.IsStrippingAdSegments = false;
            streamInfo.NumStrippedAdSegments = 0;
            variantState.isMidroll = false;
            streamInfo.IsMidroll = false;
            if (streamInfo.RequestedAds && typeof streamInfo.RequestedAds.clear === 'function') {
                streamInfo.RequestedAds.clear();
            }
            setVariantBackupPlayerType(null);
            // Option B: Suppressed PauseResumePlayer on live transition to eliminate destructive 0.5s pause/play reload
        }
        if (!haveAdTags && !retainedBackup) {
            setVariantBackupPlayerType(null);
            if (!isVod && textStr.includes('#EXTINF:')) {
                const transitionedFromAdOnSameSource = (previousBackupPlayerType === variantState.activeBackupPlayerType) &&
                    variantState.lastSegmentType === 'ad';
                if (!hasPendingDiscontinuities) {
                    textStr = applyPersistentSyntheticDiscontinuity(textStr, variantState, transitionedFromAdOnSameSource);
                }
                variantState.lastSegmentType = 'live';
                streamInfo.lastSegmentType = 'live';
                variantState.hasStartedLive = true;
                streamInfo.hasStartedLive = true;
                variantState.prerollOnlyPollCount = 0;
                streamInfo.prerollOnlyPollCount = 0;
            }
        }
        postMessage({
            key: 'UpdateAdBlockBanner',
            channel: streamInfo.ChannelName || '',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments
        });
        textStr = stabilizeSourceBoundary(textStr, url, streamInfo,
            previousBackupPlayerType !== variantState.activeBackupPlayerType);
        const result = markAdGaps(textStr, url);
        registerPlaylistSegmentCodecs(
            result,
            activeCodecs,
            (!haveAdTags && !streamInfo.IsShowingAd) || Boolean(variantState.activeBackupPlayerType && !streamInfo.IsStrippingAdSegments)
        );
        recordPlaylistTransition(streamInfo, url, originalPlaylist, result);
        const diagnosticEvent = variantState.activeBackupPlayerType ? 'backup-active' : (haveAdTags || streamInfo.IsShowingAd ? 'ad-gap' : 'playlist-clean');
        if (streamInfo.lastDiagnosticEvent !== diagnosticEvent) {
            streamInfo.lastDiagnosticEvent = diagnosticEvent;
            postMessage({key: 'AdBlockDiagnostic', event: diagnosticEvent, channel: streamInfo.ChannelName});
        }
            return result;
        } catch (err) {
            console.error('[TwitchAdBlocker] processM3U8 encountered an unexpected error, falling back safely:', err);
            try {
                if (typeof stripAdSegments === 'function' && AdBlockEnabled) {
                    return stripAdSegments(textStr, false, streamInfo, url);
                }
            } catch (stripErr) {
                console.error('[TwitchAdBlocker] stripAdSegments fallback failed:', stripErr);
            }
            return textStr;
        }
    }

    function markAdGaps(playlist, playlistUrl) {
        return playlist;
    }

    function stabilizeSourceBoundary(playlist, playlistUrl, streamInfo, sourceChanged) {
        const lines = playlist.replaceAll('\r', '').split('\n');
        const sequenceLine = lines.find(line => line.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
        const sequence = sequenceLine ? Number(sequenceLine.split(':')[1]) : 0;
        if (!Number.isSafeInteger(sequence) || sequence < 0) return playlist;
        const segments = [];
        let prevSegEnd = -1;
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed.startsWith('#EXTINF:')) continue;
            let start = i;
            while (start > prevSegEnd + 1 && /^#EXT-X-(?:MAP:|KEY:|PROGRAM-DATE-TIME:|BYTERANGE:|DATERANGE:|BITRATE:|PART:|GAP$|DISCONTINUITY$)/.test(lines[start - 1].trim())) start--;
            let end = i + 1;
            while (end < lines.length && (!lines[end].trim() || lines[end].trim().startsWith('#'))) end++;
            if (end < lines.length) {
                segments.push({start, scanStart: prevSegEnd + 1, end, sequence:sequence + segments.length});
                prevSegEnd = end;
            }
        }
        if (!segments.length) return playlist;
        const key = playlistUrl.split('?')[0];
        const variantState = streamInfo.variantStates ? streamInfo.variantStates.get(key) : null;
        const source = (variantState ? variantState.activeBackupPlayerType : streamInfo.ActiveBackupPlayerType) || 'original';
        const discSeqIdxInitial = lines.findIndex(line => line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:'));
        const parsedNativeDisc = discSeqIdxInitial < 0 ? 0 : Number(lines[discSeqIdxInitial].split(':')[1]);
        const nativeDiscSeq = (Number.isSafeInteger(parsedNativeDisc) && parsedNativeDisc >= 0) ? parsedNativeDisc : 0;
        const applyDiscSeqHeader = (targetLines, value) => {
            const tag = '#EXT-X-DISCONTINUITY-SEQUENCE:' + value;
            const idx = targetLines.findIndex(line => line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:'));
            if (idx >= 0) {
                targetLines[idx] = tag;
            } else {
                const mediaIdx = targetLines.findIndex(line => line.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
                targetLines.splice(mediaIdx >= 0 ? mediaIdx + 1 : 1, 0, tag);
            }
        };
        if (!streamInfo.sourceBoundaries) streamInfo.sourceBoundaries = new Map();
        const prevState = streamInfo.sourceBoundaries.get(key);
        let state = prevState;
        const switched = state ? state.source !== source : sourceChanged;
        if (!state || switched) {
            const first = segments[0];
            const hasBoundary = lines.slice(first.scanStart, first.end).some(l => l.trim() === '#EXT-X-DISCONTINUITY');
            const prevFloor = (switched && prevState)
                ? Math.max(
                    typeof prevState.lastOutputDiscSeq === 'number' && prevState.lastOutputDiscSeq >= 0 ? prevState.lastOutputDiscSeq : 0,
                    typeof prevState.lastOutputMaxDsn === 'number' && prevState.lastOutputMaxDsn >= 0 ? prevState.lastOutputMaxDsn : 0
                )
                : 0;
            state = {
                source,
                sequence: first.sequence,
                added: switched && !hasBoundary,
                discSeqOffset: Math.max(0, prevFloor - nativeDiscSeq),
                lastOutputDiscSeq: (switched && prevState && typeof prevState.lastOutputDiscSeq === 'number') ? prevState.lastOutputDiscSeq : -1,
                lastOutputMaxDsn: (switched && prevState && typeof prevState.lastOutputMaxDsn === 'number') ? prevState.lastOutputMaxDsn : -1
            };
            streamInfo.sourceBoundaries.set(key, state);
            while (streamInfo.sourceBoundaries.size > 20) streamInfo.sourceBoundaries.delete(streamInfo.sourceBoundaries.keys().next().value);
        }
        if (typeof state.discSeqOffset !== 'number') state.discSeqOffset = 0;
        if (state.added) {
            const boundary = segments.find(segment => segment.sequence === state.sequence);
            if (boundary) {
                if (!lines.slice(boundary.scanStart, boundary.end).some(l => l.trim() === '#EXT-X-DISCONTINUITY')) {
                    lines.splice(boundary.start, 0, '#EXT-X-DISCONTINUITY');
                } else {
                    state.added = false;
                }
            } else {
                // Whether the boundary slid out forward (sequence > state.sequence) or the
                // same source rolled back past it (sequence < state.sequence), fold the
                // synthetic discontinuity permanently into discSeqOffset so DSN never drops.
                state.discSeqOffset += 1;
                state.added = false;
            }
        }
        let outDiscSeq = nativeDiscSeq + state.discSeqOffset;
        if (typeof state.lastOutputDiscSeq === 'number' && state.lastOutputDiscSeq >= 0 && outDiscSeq < state.lastOutputDiscSeq) {
            state.discSeqOffset += (state.lastOutputDiscSeq - outDiscSeq);
            outDiscSeq = state.lastOutputDiscSeq;
        }
        if (state.discSeqOffset > 0) {
            applyDiscSeqHeader(lines, outDiscSeq);
        }
        let inlineDiscCount = 0;
        for (let idx = 0; idx < lines.length; idx++) {
            if (lines[idx].trim() === '#EXT-X-DISCONTINUITY') inlineDiscCount++;
        }
        state.lastOutputDiscSeq = outDiscSeq;
        state.lastOutputMaxDsn = outDiscSeq + inlineDiscCount;

        // For fMP4 (CMAF) streams: couple #EXT-X-MAP with #EXT-X-DISCONTINUITY to avoid Error #3000 MSE decoder crashes
        const isFmp4 = lines.some(l => l.includes('.mp4') || l.includes('.m4s') || l.startsWith('#EXT-X-MAP'));
        if (isFmp4) {
            const isAdMapLine = (l) => {
                if (!l || !l.startsWith('#EXT-X-MAP')) return true;
                if (/commercial|stitched|amazon|twitch-ad|ad-break/i.test(l)) return true;
                const m = l.match(/URI="([^"]+)"/);
                if (!m || !m[1]) return false;
                const uri = m[1];
                const uriNoQuery = uri.split('?')[0];
                let fullUri = uri;
                try { fullUri = new URL(uri, playlistUrl || 'https://www.twitch.tv').href; } catch (e) {}
                const fullUriNoQuery = fullUri.split('?')[0];
                if (typeof AdInitMapCache !== 'undefined' && (AdInitMapCache.has(uri) || AdInitMapCache.has(uriNoQuery) || AdInitMapCache.has(fullUri) || AdInitMapCache.has(fullUriNoQuery))) {
                    return true;
                }
                if (typeof AdSegmentCache !== 'undefined' && (AdSegmentCache.has(uri) || AdSegmentCache.has(uriNoQuery) || AdSegmentCache.has(fullUri) || AdSegmentCache.has(fullUriNoQuery))) {
                    return true;
                }
                return false;
            };
            const canInheritFlatMap = !streamInfo._lastMapVariantKey || streamInfo._lastMapVariantKey === key;
            const canInheritFlatNativeMap = !streamInfo._lastNativeMapVariantKey || streamInfo._lastNativeMapVariantKey === key;
            let variantLastLiveMap = variantState ? variantState.lastLiveMapTag : (canInheritFlatMap ? streamInfo.lastLiveMapTag : null);
            let variantNativeMap = variantState ? variantState.nativeSourceMapTag : (canInheritFlatNativeMap ? streamInfo.nativeSourceMapTag : null);
            const saveVariantMap = (tag, isNative) => {
                if (variantState) {
                    variantState.lastLiveMapTag = tag;
                    if (isNative) variantState.nativeSourceMapTag = tag;
                }
                variantLastLiveMap = tag;
                streamInfo.lastLiveMapTag = tag;
                streamInfo._lastMapVariantKey = key;
                if (isNative) {
                    variantNativeMap = tag;
                    streamInfo.nativeSourceMapTag = tag;
                    streamInfo._lastNativeMapVariantKey = key;
                }
            };

            const nativeMapInLines = lines.find(l => l.startsWith('#EXT-X-MAP') && !isAdMapLine(l));
            if (nativeMapInLines) {
                saveVariantMap(nativeMapInLines, source === 'original');
            }
            const anyMapInLines = lines.find(l => l.startsWith('#EXT-X-MAP') && !isAdMapLine(l));
            const activeMapTag = (source === 'original')
                ? (nativeMapInLines || variantNativeMap || variantLastLiveMap || anyMapInLines || null)
                : (nativeMapInLines || variantLastLiveMap || variantNativeMap || anyMapInLines || null);

            if (activeMapTag && activeMapTag !== '#EXT-X-MAP:URI="index-dvr.mp4"') {
                if (source === 'original') {
                    saveVariantMap(activeMapTag, !variantNativeMap);
                } else if (!variantLastLiveMap) {
                    saveVariantMap(activeMapTag, false);
                }
            }

            for (let i = 0; i < lines.length; i++) {
                if (lines[i].trim() === '#EXT-X-DISCONTINUITY') {
                    let j = i + 1;
                    let hasMap = false;
                    while (j < lines.length) {
                        const tLine = lines[j].trim();
                        if (!tLine) { j++; continue; }
                        if (!tLine.startsWith('#')) break;
                        if (tLine.startsWith('#EXT-X-MAP')) {
                            hasMap = true;
                            break;
                        }
                        if (tLine.startsWith('#EXTINF:')) break;
                        j++;
                    }
                    // Never inject a live #EXT-X-MAP onto an ad segment (prevents cross-codec/cross-init #4000 errors)
                    let nextSegIsAd = false;
                    let scanSeg = i + 1;
                    while (scanSeg < lines.length) {
                        const ln = lines[scanSeg].trim();
                        if (!ln) { scanSeg++; continue; }
                        if (ln.startsWith('#EXTINF:')) {
                            if (/,(?:stitched[^,]*|commercial|amazon[^,]*|ad)(?:\b|$)/i.test(ln)) nextSegIsAd = true;
                        } else if (!ln.startsWith('#')) {
                            const lnNoQ = ln.split('?')[0];
                            let fullLn = ln;
                            try { fullLn = new URL(ln, playlistUrl || 'https://www.twitch.tv').href; } catch (e) {}
                            if (typeof AdSegmentCache !== 'undefined' && (AdSegmentCache.has(ln) || AdSegmentCache.has(lnNoQ) || AdSegmentCache.has(fullLn) || AdSegmentCache.has(fullLn.split('?')[0]))) {
                                nextSegIsAd = true;
                            }
                            break;
                        }
                        scanSeg++;
                    }
                    if (!hasMap && !nextSegIsAd && activeMapTag && activeMapTag !== '#EXT-X-MAP:URI="index-dvr.mp4"') {
                        lines.splice(i + 1, 0, activeMapTag);
                        i++;
                    }
                }
            }
        }
        return lines.join('\n');
    }

    function summarizePlaylistTimeline(playlist) {
        const summary = {mediaSequence:0, discontinuitySequence:0, segments:0, durationSeconds:0,
            firstDatedSegmentMs:null, datedEdgeMs:null};
        let clock = null;
        for (const line of playlist.split('\n')) {
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:') || line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
                const number = Number(line.slice(line.indexOf(':') + 1));
                const key = line.startsWith('#EXT-X-MEDIA-SEQUENCE:') ? 'mediaSequence' : 'discontinuitySequence';
                summary[key] = Number.isSafeInteger(number) && number >= 0 ? number : null;
            } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                const timestamp = Date.parse(line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length).trim());
                clock = Number.isFinite(timestamp) ? timestamp : null;
            } else if (line.startsWith('#EXTINF:')) {
                summary.segments++;
                const duration = Number(line.slice('#EXTINF:'.length).split(',')[0]);
                if (!Number.isFinite(duration) || duration < 0) {clock = null; continue;}
                summary.durationSeconds += duration;
                if (clock !== null) {
                    if (summary.firstDatedSegmentMs === null) summary.firstDatedSegmentMs = clock;
                    clock += duration * 1000;
                    summary.datedEdgeMs = clock;
                }
            }
        }
        summary.durationSeconds = Math.round(summary.durationSeconds * 1000) / 1000;
        return summary;
    }

    function recordPlaylistTransition(streamInfo, playlistUrl, input, output) {
        if (!streamInfo.playlistTimelines) streamInfo.playlistTimelines = new Map();
        const key = playlistUrl.split('?')[0];
        const previous = streamInfo.playlistTimelines.get(key);
        const variantStateForKey = streamInfo.variantStates ? streamInfo.variantStates.get(key) : null;
        const activeSource = (variantStateForKey ? variantStateForKey.activeBackupPlayerType : streamInfo.ActiveBackupPlayerType) || 'original';
        const current = {source: activeSource, output: summarizePlaylistTimeline(output)};
        streamInfo.playlistTimelines.set(key, current);
        while (streamInfo.playlistTimelines.size > 20) streamInfo.playlistTimelines.delete(streamInfo.playlistTimelines.keys().next().value);
        const switched = previous ? previous.source !== current.source : current.source !== 'original';
        const regressed = previous && previous.source === current.source &&
            previous.output.mediaSequence !== null && current.output.mediaSequence !== null &&
            current.output.mediaSequence < previous.output.mediaSequence;
        if ((switched || regressed) && typeof postMessage === 'function') {
            // Only numeric timing summaries and internal source labels cross the
            // worker boundary. Never include signed URLs, tokens or playlist text.
            postMessage({key:'AdBlockDiagnostic', event:switched?'playlist-source-transition':'playlist-sequence-regression',
                timeline:{previous:previous || null, current, input:summarizePlaylistTimeline(input)}});
        }
    }

    function parseAttributes(str) {
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
                .filter(Boolean)
                .map(x => {
                    const idx = x.indexOf('=');
                    const key = x.substring(0, idx).trim();
                    const value = x.substring(idx + 1).replace(/^"|"$/g, '').trim();
                    return [key, value];
                })
        );
    }

    function getServerTimeFromM3u8(textStr) {
        const matches = textStr.match(/SERVER-TIME="([^"]*)"/);
        return matches?.[1] ?? null;
    }

    function replaceServerTimeInM3u8(textStr, serverTime) {
        return textStr.replace(/SERVER-TIME="[^"]*"/, `SERVER-TIME="${serverTime}"`);
    }

    async function fetchBackupPlaylist(streamInfo, requestedUrl, realFetch, retainOnly = false) {
        const reportIssue = (reason, rendition) => {
            const issueKey = reason + (rendition ? JSON.stringify(rendition) : '');
            if (streamInfo.lastBackupIssue !== issueKey) {
                streamInfo.lastBackupIssue = issueKey;
                if (typeof postMessage === 'function') postMessage({key:'AdBlockDiagnostic', event:'backup-unavailable', error:reason, ...(rendition ? {rendition} : {})});
            }
        };
        if (!streamInfo.ChannelName) {
            streamInfo.ChannelName = (typeof ActiveWorkerChannel !== 'undefined' && ActiveWorkerChannel) || (typeof window !== 'undefined' && window.location?.pathname?.split('/')[1]?.toLowerCase()) || '';
        }
        if (!streamInfo.UsherUrl && streamInfo.ChannelName) {
            streamInfo.UsherUrl = (typeof StreamInfos !== 'undefined' && StreamInfos[streamInfo.ChannelName]?.UsherUrl)
                ? StreamInfos[streamInfo.ChannelName].UsherUrl
                : `https://usher.ttvnw.net/api/channel/hls/${streamInfo.ChannelName}.m3u8?client_id=kimne78kx3ncx6brgo4mv6wki5h1ko&allow_source=true&fast_bread=true`;
        }
        if (!streamInfo.ChannelName || !streamInfo.UsherUrl) {
            reportIssue('missing-stream-metadata');
            return null;
        }
        const baseUrl = requestedUrl.split('?')[0];
        let resolution = streamInfo.Urls?.[requestedUrl] || Object.entries(streamInfo.Urls || {})
            .find(([key]) => key.split('?')[0] === baseUrl)?.[1];
        if (!resolution?.Resolution && streamInfo.ChannelName && typeof StreamInfos !== 'undefined' && StreamInfos[streamInfo.ChannelName]?.Urls) {
            resolution = StreamInfos[streamInfo.ChannelName].Urls[requestedUrl] || Object.entries(StreamInfos[streamInfo.ChannelName].Urls)
                .find(([key]) => key.split('?')[0] === baseUrl)?.[1];
        }
        if (!resolution?.Resolution) {
            resolution = { Resolution: '1920x1080', FrameRate: 60 };
        }
        const renditionKey = [resolution.Resolution, resolution.FrameRate, resolution.Codecs].join('|');
        if (!streamInfo.backupPendingByRendition) streamInfo.backupPendingByRendition = new Map();
        const pendingForRendition = streamInfo.backupPendingByRendition.get(renditionKey);
        if (pendingForRendition) {
            return pendingForRendition.url === requestedUrl ? pendingForRendition.promise : null;
        }
        const retryAfterForRendition = streamInfo.backupRetryAfterByRendition
            ? (streamInfo.backupRetryAfterByRendition.get(renditionKey) || 0)
            : (streamInfo.backupRetryAfter || 0);
        const adCooldownActive = !retainOnly && streamInfo.allBackupsAdvertisingUntil && Date.now() < streamInfo.allBackupsAdvertisingUntil;
        if (Date.now() < retryAfterForRendition || adCooldownActive) return null;
        const run = async () => {
            if (!streamInfo.backupVariants) streamInfo.backupVariants = new Map();
            let adRejectedProfiles = 0;
            let nonThunderdomeMissingRendition = 0;
            const readMedia = async (mediaUrl, signal, issueReporter = reportIssue) => {
                const mediaResponse = await realFetch(mediaUrl.href, {signal});
                if (!mediaResponse.ok) {issueReporter('media-http-' + mediaResponse.status); return { playlist: null, rejectedForAds: false };}
                const playlist = await mediaResponse.text();
                if (!playlist.startsWith('#EXTM3U') || !playlist.includes('#EXTINF:')) {
                    issueReporter('media-invalid-format');
                    return { playlist: null, rejectedForAds: false };
                }
                const adMarkers = [
                    ['stitched', /stitched/i],
                    ['twitch-ad', /X-TV-TWITCH-AD/i],
                    ['ad-daterange', /#EXT-X-DATERANGE:[^\r\n]*(?:(?:CLASS|ID)="[^"]*\b(?:ad|ads|commercial|preroll|midroll|postroll|adbreak)\b|SCTE35-)/i],
                    ['cue-out', /#EXT-X-CUE-OUT/i],
                    ['ad-title', /,(?:commercial|ad\b|amazon(?:\||$|\b))/i]
                ].filter(([, pattern]) => pattern.test(playlist)).map(([name]) => name);
                if (adMarkers.length) {
                    adRejectedProfiles++;
                    issueReporter('media-rejected-markers:' + adMarkers.join(','));
                    return { playlist: null, rejectedForAds: true };
                }
                const normalizedPlaylist = playlist.split('\n').map(line => {
                    if (line.trim() && !line.startsWith('#')) return new URL(line.trim(), mediaUrl).href;
                    return line.replace(/URI="([^"]+)"/g, (_, uri) => 'URI="' + new URL(uri, mediaUrl).href + '"');
                }).join('\n');
                return { playlist: normalizedPlaylist, rejectedForAds: false };
            };
            const searchStartTime = Date.now();
            const MAX_SEARCH_DURATION_MS = (typeof BackupSearchDurationMs !== 'undefined') ? BackupSearchDurationMs : 250;
            const perRequestTimeout = (typeof BackupSearchDurationMs !== 'undefined')
                ? (BackupSearchDurationMs <= 250 ? BackupSearchDurationMs : Math.min(2000, BackupSearchDurationMs))
                : 250;
            const cached = streamInfo.backupVariants.get(renditionKey);
            if (cached && (retainOnly || Date.now() < cached.expires)) {
                const controller = new AbortController();
                const timeoutMs = Math.min(perRequestTimeout, Math.max(50, searchStartTime + MAX_SEARCH_DURATION_MS - Date.now()));
                const timeout = setTimeout(() => controller.abort(), timeoutMs);
                try {
                    const cachedRes = await readMedia(new URL(cached.url), controller.signal, reportIssue);
                    if (cachedRes.playlist) return {playerType: cached.playerType, playlist: cachedRes.playlist};
                } catch {} finally {clearTimeout(timeout);}
            }
            streamInfo.backupVariants.delete(renditionKey);
            if (retainOnly) return null;
            const extractVideoCodecFamily = (codecsStr) => {
                if (!codecsStr || typeof codecsStr !== 'string') return null;
                const lower = codecsStr.toLowerCase();
                if (lower.includes('hev1') || lower.includes('hvc1')) return 'hevc';
                if (lower.includes('av01')) return 'av1';
                if (lower.includes('avc1') || lower.includes('avc3')) return 'avc';
                return null;
            };
            const requestedCodecFamily = extractVideoCodecFamily(resolution.Codecs);
            const rawCandidateTypes = (typeof BackupPlayerTypes !== 'undefined' && Array.isArray(BackupPlayerTypes))
                ? BackupPlayerTypes
                : ['popout', { playerType: 'site', platform: 'ps4' }, 'frontpage', 'channel_home_live', 'channel_home_carousel', { playerType: 'site', platform: 'android' }, { playerType: 'site', platform: 'ios' }, { playerType: 'site', platform: 'tv' }, 'embed', 'thunderdome'];
            const candidateTypes = rawCandidateTypes.map(entry => (
                typeof entry === 'string'
                    ? { playerType: entry, platform: 'web' }
                    : { playerType: entry?.playerType || 'popout', platform: entry?.platform || 'web' }
            ));
            const requestedHeight = Number((resolution.Resolution || '').split('x')[1]) || 0;
            const preferAuthenticatedFirst = (requestedHeight > 1080 || requestedCodecFamily === 'hevc' || requestedCodecFamily === 'av1') && typeof AuthorizationHeader !== 'undefined' && Boolean(AuthorizationHeader);
            if (candidateTypes.length > 1) {
                const targetProfile = preferAuthenticatedFirst ? streamInfo.proactiveHighResProfile : streamInfo.proactiveProfile;
                if (targetProfile) {
                    const activeIdx = candidateTypes.findIndex(c => {
                        const baseLbl = c.platform === 'web' ? c.playerType : `${c.playerType}-${c.platform}`;
                        return preferAuthenticatedFirst ? baseLbl === targetProfile : `${baseLbl}-anonymous` === targetProfile;
                    });
                    if (activeIdx !== -1 && activeIdx < candidateTypes.length - 1) {
                        const [activeCandidate] = candidateTypes.splice(activeIdx, 1);
                        candidateTypes.push(activeCandidate);
                    }
                }
            }
            const profiles = preferAuthenticatedFirst
                ? [
                    ...candidateTypes.map(entry => ({...entry, anonymous: false})),
                    ...candidateTypes.map(entry => ({...entry, anonymous: true}))
                ]
                : [
                    ...candidateTypes.map(entry => ({...entry, anonymous: true})),
                    ...candidateTypes.map(entry => ({...entry, anonymous: false}))
                ];
            const isAudioOnlyTarget = resolution.Resolution === 'audio_only';
            const describe = (dimensions, frameRate, codecs) => ({
                resolution:/^\d+x\d+$/.test(dimensions || '') ? dimensions : (dimensions === 'audio_only' ? 'audio_only' : null),
                fps:Number.isFinite(Number(frameRate)) ? Number(frameRate) : null,
                codecs:/^[a-zA-Z0-9., -]{1,150}$/.test(codecs || '') ? codecs : null
            });

            const fetchProfileAccessToken = async (channelName, playerType, platform, anonymous, signal) => {
                const parseTokenFromResp = async (resp) => {
                    if (!resp || !resp.ok) return { ok: false, status: resp ? resp.status : 0, token: null };
                    let tokenData = null;
                    try {
                        const tokenText = await resp.text();
                        if (tokenText && tokenText.trim()) tokenData = JSON.parse(tokenText);
                    } catch (e) {}
                    const tok = tokenData?.data?.streamPlaybackAccessToken;
                    return { ok: Boolean(tok?.value && tok?.signature), status: resp.status, token: tok || null };
                };
                // Align with fetchProactiveCleanUsher / fetchHighResAuthMaster:
                // anonymous probes omit Client-Integrity first and fall back to sending it on failure;
                // authenticated probes send Client-Integrity first and retry omitting it if stale/rejected.
                const primaryOmitIntegrity = Boolean(anonymous);
                let tokenResponse = primaryOmitIntegrity
                    ? await getAccessToken(channelName, playerType, signal, true, platform, true)
                    : ((platform === 'web')
                        ? await getAccessToken(channelName, playerType, signal, false)
                        : await getAccessToken(channelName, playerType, signal, false, platform));
                let parsedTok = await parseTokenFromResp(tokenResponse);
                if (!parsedTok.ok && typeof ClientIntegrityHeader !== 'undefined' && ClientIntegrityHeader && !signal?.aborted) {
                    tokenResponse = await getAccessToken(channelName, playerType, signal, anonymous, platform, !primaryOmitIntegrity);
                    parsedTok = await parseTokenFromResp(tokenResponse);
                }
                return { tokenResponse, parsedTok };
            };

            const probeProfile = async (profile, parentSignal, issueReporter) => {
                const { playerType, platform, anonymous } = profile;
                const remainingMs = searchStartTime + MAX_SEARCH_DURATION_MS - Date.now();
                if (remainingMs < 50 || (parentSignal && parentSignal.aborted)) return null;
                const baseLabel = platform === 'web' ? playerType : `${playerType}-${platform}`;
                const profileName = anonymous ? `${baseLabel}-anonymous` : baseLabel;
                const controller = new AbortController();
                let parentAbortHandler = null;
                if (parentSignal) {
                    if (parentSignal.aborted) {
                        controller.abort();
                    } else {
                        parentAbortHandler = () => controller.abort();
                        parentSignal.addEventListener('abort', parentAbortHandler, { once: true });
                    }
                }
                const timeoutMs = (remainingMs >= perRequestTimeout - 20) ? perRequestTimeout : Math.max(50, remainingMs);
                const timeout = setTimeout(() => controller.abort(), timeoutMs);
                try {
                    const { tokenResponse, parsedTok } = await fetchProfileAccessToken(streamInfo.ChannelName, playerType, platform, anonymous, controller.signal);
                    if (!tokenResponse?.ok && !parsedTok.ok) {
                        issueReporter('token-http-' + (parsedTok.status || 0));
                        return null;
                    }
                    if (!parsedTok.ok) {
                        issueReporter('token-response-missing-token');
                        return null;
                    }
                    const token = parsedTok.token;
                    const masterUrl = new URL(streamInfo.UsherUrl);
                    masterUrl.searchParams.set('token', token.value);
                    masterUrl.searchParams.set('sig', token.signature);
                    masterUrl.searchParams.set('p', String(Math.floor(Math.random() * 9999999)));
                    const stripBackupParams = [
                        'play_session_id', 'acmb', 'player_type', 'platform',
                        'browser_family', 'browser_version', 'os_name', 'os_version',
                        'enable_score', 'include_unavailable'
                    ];
                    for (const paramKey of stripBackupParams) {
                        masterUrl.searchParams.delete(paramKey);
                    }
                    if (platform !== 'web') {
                        masterUrl.searchParams.delete('cdm');
                        masterUrl.searchParams.delete('player_version');
                    }
                    if (playerType === 'embed') {
                        masterUrl.searchParams.set('parent_domains', 'twitch.tv');
                    } else {
                        masterUrl.searchParams.delete('parent_domains');
                    }
                    const masterResponse = await realFetch(masterUrl.href, {signal: controller.signal});
                    if (!masterResponse.ok) {issueReporter('master-http-' + masterResponse.status); return null;}
                    const master = await masterResponse.text();
                    // Match by resolution, frame-rate, and compatible video codec family (preventing HEVC/AV1 <-> AVC #4000 SourceBuffer crashes)
                    const lines = master.replaceAll('\r', '').split('\n');
                    let matchedRendition = false;
                    const available = [];

                    for (let i = 0; i < lines.length; i++) {
                        if (isAudioOnlyTarget && lines[i].startsWith('#EXT-X-MEDIA:') && lines[i].includes('TYPE=AUDIO') && lines[i].includes('URI="')) {
                            const uriMatch = lines[i].match(/URI="([^"]+)"/);
                            if (uriMatch && uriMatch[1]) {
                                matchedRendition = true;
                                const mediaUrl = new URL(uriMatch[1].trim(), masterUrl);
                                const mediaRes = await readMedia(mediaUrl, controller.signal, issueReporter);
                                if (mediaRes.playlist) {
                                    streamInfo.lastBackupIssue = null;
                                    streamInfo.allBackupsAdvertisingUntil = 0;
                                    streamInfo.backupVariants.set(renditionKey, {url:mediaUrl.href, playerType:profileName, expires:Date.now() + 60000});
                                    return {playerType:profileName, playlist:mediaRes.playlist};
                                }
                                if (mediaRes.rejectedForAds) break;
                            }
                            continue;
                        }
                        if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
                        const headerStr = lines[i].includes(':') ? lines[i].slice(lines[i].indexOf(':') + 1) : lines[i];
                        const attrs = parseAttributes(headerStr);
                        const isAudioOnlyCandidate = !attrs.RESOLUTION && (
                            attrs.VIDEO === 'audio_only' ||
                            (typeof attrs.CODECS === 'string' && /mp4a/i.test(attrs.CODECS) && !/avc|hev|hvc|av01|vp09|vp9/i.test(attrs.CODECS))
                        );
                        if (available.length < 20) available.push(describe(isAudioOnlyCandidate ? 'audio_only' : attrs.RESOLUTION, isAudioOnlyCandidate ? 0 : attrs['FRAME-RATE'], attrs.CODECS));
                        const resMatch = isAudioOnlyTarget ? isAudioOnlyCandidate : (attrs.RESOLUTION === resolution.Resolution);
                        const fpsMatch = isAudioOnlyTarget || !resolution.FrameRate || !attrs['FRAME-RATE'] ||
                            Number(attrs['FRAME-RATE']) === Number(resolution.FrameRate) ||
                            Math.round(Number(attrs['FRAME-RATE'])) === Math.round(Number(resolution.FrameRate)) ||
                            Math.abs(Number(attrs['FRAME-RATE']) - Number(resolution.FrameRate)) < 1.0;
                        const candidateCodecFamily = extractVideoCodecFamily(attrs.CODECS);
                        const codecFamilyCompatible = !requestedCodecFamily || !candidateCodecFamily || requestedCodecFamily === candidateCodecFamily;

                        let nextLineIdx = i + 1;
                        while (nextLineIdx < lines.length && (!lines[nextLineIdx].trim() || lines[nextLineIdx].startsWith('#'))) {
                            nextLineIdx++;
                        }
                        if (nextLineIdx >= lines.length) continue;
                        const mediaUrl = new URL(lines[nextLineIdx].trim(), masterUrl);

                        if (resMatch && fpsMatch && codecFamilyCompatible) {
                            matchedRendition = true;
                            const mediaRes = await readMedia(mediaUrl, controller.signal, issueReporter);
                            if (mediaRes.playlist) {
                                streamInfo.lastBackupIssue = null;
                                streamInfo.allBackupsAdvertisingUntil = 0;
                                streamInfo.backupVariants.set(renditionKey, {url:mediaUrl.href, playerType:profileName, expires:Date.now() + 60000});
                                return {playerType:profileName, playlist:mediaRes.playlist};
                            }
                            if (mediaRes.rejectedForAds) break;
                        }
                    }

                    if (!matchedRendition) {
                        if (playerType !== 'thunderdome') nonThunderdomeMissingRendition++;
                        issueReporter('no-matching-rendition', {profile:profileName,
                            requested:describe(resolution.Resolution, resolution.FrameRate, resolution.Codecs), available});
                    }
                } catch (error) {
                    if (!parentSignal?.aborted) {
                        console.warn('[TwitchAdBlocker] Backup unavailable:', playerType, error.name);
                    }
                } finally {
                    clearTimeout(timeout);
                    if (parentSignal && parentAbortHandler) {
                        try { parentSignal.removeEventListener('abort', parentAbortHandler); } catch {}
                    }
                }
                return null;
            };

            const raceWave = (waveProfiles) => new Promise((resolve) => {
                const waveController = new AbortController();
                const perProfileIssues = waveProfiles.map(() => []);
                let settled = false;
                let remaining = waveProfiles.length;
                waveProfiles.forEach((profile, idx) => {
                    const collect = (reason, rendition) => perProfileIssues[idx].push({ reason, rendition });
                    Promise.resolve()
                        .then(() => probeProfile(profile, waveController.signal, collect))
                        .catch(() => null)
                        .then((res) => {
                            if (settled) return;
                            if (res) {
                                settled = true;
                                try { waveController.abort(); } catch {}
                                resolve(res);
                                return;
                            }
                            remaining--;
                            if (remaining === 0) {
                                settled = true;
                                for (const list of perProfileIssues) {
                                    for (const iss of list) reportIssue(iss.reason, iss.rendition);
                                }
                                resolve(null);
                            }
                        });
                });
            });

            if (profiles.length > 0) {
                const primaryResult = await probeProfile(profiles[0], null, reportIssue);
                if (primaryResult) return primaryResult;
                const remainingProfiles = profiles.slice(1);
                const waveSize = (candidateTypes.length > 3) ? 4 : 1;
                const minWaveBudgetMs = MAX_SEARCH_DURATION_MS >= 1000 ? 350 : 50;
                for (let idx = 0; idx < remainingProfiles.length; idx += waveSize) {
                    const remainingMs = searchStartTime + MAX_SEARCH_DURATION_MS - Date.now();
                    if (remainingMs < minWaveBudgetMs) break;
                    const batch = remainingProfiles.slice(idx, idx + waveSize);
                    const batchResult = (batch.length === 1)
                        ? await probeProfile(batch[0], null, reportIssue)
                        : await raceWave(batch);
                    if (batchResult) return batchResult;
                }
            }
            const retryAt = Date.now() + 30000;
            if (!streamInfo.backupRetryAfterByRendition) streamInfo.backupRetryAfterByRendition = new Map();
            streamInfo.backupRetryAfterByRendition.set(renditionKey, retryAt);
            streamInfo.backupRetryAfter = retryAt;
            // If every non-thunderdome backup profile matched the rendition yet returned stitched ads,
            // share the 30s ad cooldown across renditions so ABR 1080p->720p probes don't block 2.5s again
            // and starve the 2.0s MSE buffer (`Playhead stalling at 2.0s`).
            if (adRejectedProfiles > 0 && nonThunderdomeMissingRendition === 0) {
                streamInfo.allBackupsAdvertisingUntil = retryAt;
            }
            return null;
        };
        const pendingObj = {url: requestedUrl, promise: run()};
        streamInfo.backupPendingByRendition.set(renditionKey, pendingObj);
        streamInfo.backupPending = pendingObj;
        try { return await pendingObj.promise; }
        finally {
            streamInfo.backupPendingByRendition.delete(renditionKey);
            if (streamInfo.backupPendingByRendition.size === 0) {
                streamInfo.backupPending = null;
            }
        }
    }

    async function gqlRequest(body, headers, signal, anonymous = false, omitIntegrity = false) {
        const defaultHeaders = {
            'Client-Id': (typeof ClientID !== 'undefined' && ClientID) ? ClientID : 'kimne78kx3ncx6brgo4mv6wki5h1ko',
            'Accept': 'application/json',
            'Content-Type': 'application/json'
        };
        if (!anonymous && typeof AuthorizationHeader !== 'undefined' && AuthorizationHeader) {
            defaultHeaders['Authorization'] = AuthorizationHeader;
        }
        if (!omitIntegrity && typeof ClientIntegrityHeader !== 'undefined' && ClientIntegrityHeader) {
            defaultHeaders['Client-Integrity'] = ClientIntegrityHeader;
        }
        if (!anonymous && typeof ClientSession !== 'undefined' && ClientSession) {
            defaultHeaders['Client-Session-Id'] = ClientSession;
        }
        if (!anonymous && typeof ClientVersion !== 'undefined' && ClientVersion) {
            defaultHeaders['Client-Version'] = ClientVersion;
        }
        if (!anonymous && typeof GQLDeviceID !== 'undefined' && GQLDeviceID) {
            defaultHeaders['X-Device-Id'] = GQLDeviceID;
        }
        const fetchFn = (typeof realFetch === 'function') ? realFetch : fetch;
        return fetchFn('https://gql.twitch.tv/gql', {
            method: 'POST',
            signal,
            credentials: 'omit',
            body: JSON.stringify(body),
            headers: { ...defaultHeaders, ...(headers || {}) }
        });
    }

    async function getAccessToken(channelName, playerType, signal, anonymous = false, platform = 'web', omitIntegrity = false) {
        return gqlRequest({
            operationName: 'PlaybackAccessToken_Template',
            // Explicit query observed in logs/twitch_requests.log; avoid a stale persisted-query hash.
            query: 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature authorization { isForbidden forbiddenReasonCode } __typename } }',
            variables: {
                isLive: true,
                login: channelName,
                playerType: playerType,
                platform: platform || 'web'
            }
        }, undefined, signal, anonymous, omitIntegrity);
    }

    function postTwitchWorkerMessage(key, value) {
        twitchWorkers.forEach((worker) => {
            try {
                worker.postMessage({ key: key, value: value });
            } catch {
                twitchWorkers.delete(worker);
            }
        });
    }

    function publishSubscriberStatus(isSub, isBackupRequest) {
        if (typeof window === 'undefined') return;
        if (isBackupRequest && window.__twitchSubscriberStatus === true && !isSub) {
            return;
        }
        if (window.__twitchSubscriberStatus === isSub) {
            return;
        }
        window.__twitchSubscriberStatus = isSub;
        if (typeof window.dispatchEvent === 'function') {
            try {
                const event = typeof CustomEvent !== 'undefined'
                    ? new CustomEvent('twitch-sub-status', { detail: { isSub } })
                    : (typeof window.CustomEvent !== 'undefined'
                        ? new window.CustomEvent('twitch-sub-status', { detail: { isSub } })
                        : { type: 'twitch-sub-status', detail: { isSub } });
                window.dispatchEvent(event);
            } catch (e) {}
        }
    }

    async function handleWorkerFetchRequest(fetchRequest) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutId = setTimeout(() => controller?.abort(), 7500);
        try {
            const requestOptions = controller
                ? { ...(fetchRequest.options || {}), signal: controller.signal }
                : fetchRequest.options;
            const response = await window.realFetch(fetchRequest.url, requestOptions);
            const responseBody = await response.text();

            if (typeof fetchRequest.url === 'string' && fetchRequest.url.includes('gql') &&
                fetchRequest.options && typeof fetchRequest.options.body === 'string' &&
                fetchRequest.options.body.includes('PlaybackAccessToken')) {
                try {
                    let isBackupRequest = false;
                    try {
                        const bodyJson = JSON.parse(fetchRequest.options.body);
                        const queries = Array.isArray(bodyJson) ? bodyJson : [bodyJson];
                        for (const q of queries) {
                            const pt = q?.variables?.playerType;
                            const plat = q?.variables?.platform || 'web';
                            const backupTypes = (typeof BackupPlayerTypes !== 'undefined' && Array.isArray(BackupPlayerTypes)) ? BackupPlayerTypes : ['embed', 'popout', 'thunderdome'];
                            const isBackupEntry = Boolean(pt && backupTypes.some(entry =>
                                typeof entry === 'string'
                                    ? (entry === pt && plat === 'web')
                                    : (entry && entry.playerType === pt && (entry.platform || 'web') === plat)
                            ));
                            if (isBackupEntry) {
                                isBackupRequest = true;
                                break;
                            }
                        }
                    } catch(e) {}

                    const data = JSON.parse(responseBody);
                    const queries = Array.isArray(data) ? data : [data];
                    for (const query of queries) {
                        if (query?.data?.streamPlaybackAccessToken?.value) {
                            const tokenData = JSON.parse(query.data.streamPlaybackAccessToken.value);
                            const isSub = tokenData.subscriber === true || tokenData.hide_ads === true;
                            publishSubscriberStatus(isSub, isBackupRequest);
                        }
                    }
                } catch (e) {
                    console.log('[TwitchAdBlocker] Error parsing token JSON for sub status from worker', e);
                }
            }

            const responseObject = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                body: responseBody
            };
            clearTimeout(timeoutId);
            return responseObject;
        } catch (err) {
            clearTimeout(timeoutId);
            if (err.name === 'AbortError') {
                console.warn('[TwitchAdBlocker] Playback token request timed out');
            }
            return {
                id: fetchRequest.id,
                status: 0,
                statusText: 'Fetch Failed',
                headers: {},
                body: ''
            };
        }
    }



    function getPlayerAndState() {
        if (typeof document === 'undefined' || !document.querySelector('.video-player__container, .video-player__default-player, video')) {
            return null;
        }
        function findReactNode(root, constraint) {
            if (root.stateNode && constraint(root.stateNode)) {
                return root.stateNode;
            }
            let node = root.child;
            while (node) {
                const result = findReactNode(node, constraint);
                if (result) {
                    return result;
                }
                node = node.sibling;
            }
            return null;
        }
        function findReactRootNode() {
            let reactRootNode = null;
            const rootNode = document.querySelector('#root');
            if (rootNode && rootNode._reactRootContainer && rootNode._reactRootContainer._internalRoot && rootNode._reactRootContainer._internalRoot.current) {
                reactRootNode = rootNode._reactRootContainer._internalRoot.current;
            }
            if (reactRootNode == null && rootNode != null) {
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            return null;
        }
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        return {
            player: player,
            state: playerState
        };
    }

    // Retry only a stalled live player after a positively identified blocked ad.
    // New gap events do not reset the retry budget; decoded playback must resume first.
    function createAdRecoveryController({now, getSnapshot, reload, report}) {
        let pending = null;
        const budgets = new Map();
        const delays = [15000, 30000, 60000, 60000];
        return {
            noteGap(channel) {
                const snapshot = getSnapshot();
                if (!snapshot || snapshot.channel !== channel || !snapshot.enabled || !snapshot.live) return;
                if (pending?.channel === channel) return;
                const key = channel + '|' + snapshot.route;
                if (!budgets.has(key)) {
                    // Bound state when navigating through many different channels.
                    if (budgets.size >= 20) budgets.delete(budgets.keys().next().value);
                    budgets.set(key, {key, channel, route:snapshot.route, attempt:0, next:now() + delays[0], position:snapshot.position, lastSyntheticAdvanceAt:0});
                }
                pending = budgets.get(key);
            },
            tick() {
                if (!pending) return;
                const snapshot = getSnapshot();
                // Twitch temporarily removes its React player while setSrc recreates it.
                // Missing state is not evidence of navigation or successful recovery.
                if (!snapshot) return;
                if (!snapshot.enabled || !snapshot.live || snapshot.channel !== pending.channel || snapshot.route !== pending.route) {
                    pending = null;
                    return;
                }
                if (snapshot.syntheticMedia) {
                    if (snapshot.position > pending.position) {
                        pending.position = snapshot.position;
                        if (snapshot.readyState >= 2 && !snapshot.paused) {
                            pending.lastSyntheticAdvanceAt = now();
                        }
                    }
                } else if (snapshot.readyState >= 2 && !snapshot.paused) {
                    if (snapshot.position > pending.position) {
                        report('ad-recovery-playing');
                        budgets.delete(pending.key);
                        pending = null;
                        return;
                    }
                    if (snapshot.position < pending.position) {
                        pending.position = snapshot.position;
                    }
                }
                // Do not restart a paused, buffered video or interfere with DVR playback.
                if (snapshot.dvr || snapshot.seeking || snapshot.readyState >= 2 || !['Idle', 'Error', 'Buffering'].includes(snapshot.state)) return;
                if (pending.attempt >= delays.length || now() < pending.next) return;
                if (snapshot.state !== 'Error' && pending.lastSyntheticAdvanceAt > 0 && now() - pending.lastSyntheticAdvanceAt < 5000) return;
                pending.attempt++;
                pending.next = now() + (delays[pending.attempt] || delays[delays.length - 1]);
                try { reload(); report('ad-recovery-retry-' + pending.attempt); }
                catch { report('ad-recovery-reload-failed'); }
                if (pending.attempt === delays.length) report('ad-recovery-retries-exhausted');
            }
        };
    }

    const adRecovery = createAdRecoveryController({
        now: () => Date.now(),
        getSnapshot: () => {
            if (typeof document === 'undefined') return null;
            const current = getPlayerAndState();
            const player = current?.player;
            const path = player?.core?.state?.path;
            if (!path) return null;
            const video = player?.getHTMLVideoElement?.();
            if (!video) return null;
            let channel;
            try { channel = new URL(path).pathname.match(/\/channel\/hls\/([^/]+)\.m3u8$/)?.[1]; } catch {return null;}
            if (!channel || !current.state?.props?.content?.type) return null;
            return {channel, route:window.location.pathname, enabled:AdBlockEnabled,
                live:current.state?.props?.content?.type === 'live', state:player.getState?.(),
                position:video.currentTime, readyState:video.readyState, paused:video.paused, seeking:video.seeking,
                syntheticMedia:Boolean(isActivelyStrippingAds || (isServingNeutralMedia && (!neutralMediaChannel || neutralMediaChannel === channel.toLowerCase()))),
                dvr:!!document.querySelector('#dvr-vod-overlay')};
        },
        reload: () => {
            const current = getPlayerAndState();
            if (!current?.player) throw new Error('Player unavailable');
            postTwitchWorkerMessage('TriggeredPlayerReload', { isNewMediaPlayerInstance: false });
            try {
                const video = current.player.getHTMLVideoElement?.();
                if (video && video.buffered && video.buffered.length > 0) {
                    const lastIdx = video.buffered.length - 1;
                    const latestStart = typeof video.buffered.start === 'function' ? video.buffered.start(lastIdx) : 0;
                    const liveEdge = video.buffered.end(lastIdx);
                    const curTime = video.currentTime || 0;
                    if (Number.isFinite(latestStart) && Number.isFinite(liveEdge) && Number.isFinite(curTime) &&
                        liveEdge > latestStart && (curTime < latestStart - 0.05 || curTime > liveEdge + 0.5 || curTime < liveEdge - 4)) {
                        video.currentTime = (typeof computeLiveBufferTarget === 'function')
                            ? computeLiveBufferTarget(latestStart, liveEdge, 1.5)
                            : ((liveEdge - latestStart) > 0.2
                                ? Math.min(liveEdge - 0.05, Math.max(latestStart + 0.1, liveEdge - 1.5))
                                : latestStart);
                    }
                }
            } catch {}
            if (typeof current.player.play === 'function') {
                current.player.play();
            }
            playerForMonitoringBuffering = null;
        },
        report: event => console.info('[TwitchAdBlocker Diagnostic]', event)
    });

    let lastTwitchPlayerReloadTime = 0;
    function doTwitchPlayerTask(isPausePlay, isReload) {
        if (!AdBlockEnabled || document.querySelector('#dvr-vod-overlay')) return;
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            return;
        }
        const player = playerAndState.player;
        const playerState = playerAndState.state;
        if (!player || !playerState) {
            return;
        }
        const video = player.getHTMLVideoElement?.();
        if (playerState.props?.content?.type !== 'live' || !video || video.seeking || video.paused || player.isPaused() || player.core?.paused) {
            return;
        }
        const readLatestRange = (targetVideo) => {
            try {
                if (!targetVideo || !targetVideo.buffered || targetVideo.buffered.length === 0) return null;
                const lastIdx = targetVideo.buffered.length - 1;
                const latestStart = typeof targetVideo.buffered.start === 'function' ? targetVideo.buffered.start(lastIdx) : 0;
                const liveEdge = targetVideo.buffered.end(lastIdx);
                const curTime = targetVideo.currentTime || 0;
                if (!Number.isFinite(latestStart) || !Number.isFinite(liveEdge) || !Number.isFinite(curTime)) return null;
                return { latestStart, liveEdge, curTime };
            } catch {
                return null;
            }
        };
        const latestRange = readLatestRange(video);
        const isStrandedOutsideBuffer = Boolean(
            latestRange && latestRange.liveEdge > latestRange.latestStart &&
            (latestRange.curTime < latestRange.latestStart - 0.05 || latestRange.curTime > latestRange.liveEdge + 0.5)
        );
        if (isPausePlay && !video.paused && video.readyState >= 3 && (!video.buffered || video.buffered.length <= 1) && !isStrandedOutsideBuffer) {
            return;
        }
        playerBufferState.lastFixTime = Date.now();
        playerBufferState.numSame = 0;
        const seekVideoIntoLiveBuffer = (targetVideo, lagThreshold, edgeMargin) => {
            const range = readLatestRange(targetVideo);
            if (!range) return;
            const { latestStart, liveEdge, curTime } = range;
            if (liveEdge > latestStart && (curTime < latestStart - 0.05 || curTime > liveEdge + 0.5 || (liveEdge - curTime) > lagThreshold)) {
                targetVideo.currentTime = (typeof computeLiveBufferTarget === 'function')
                    ? computeLiveBufferTarget(latestStart, liveEdge, edgeMargin)
                    : ((liveEdge - latestStart) > 0.2
                        ? Math.min(liveEdge - 0.05, Math.max(latestStart + 0.08, liveEdge - edgeMargin))
                        : latestStart);
            }
        };
        if (isPausePlay) {
            seekVideoIntoLiveBuffer(video, 2.2, 1.5);
            return;
        }
        if (isReload) {
            const now = Date.now();
            if (now - lastTwitchPlayerReloadTime < 8000) {
                return;
            }
            lastTwitchPlayerReloadTime = now;
            postTwitchWorkerMessage('TriggeredPlayerReload', { isNewMediaPlayerInstance: false });
            if (typeof playerState.setSrc === 'function') {
                playerState.setSrc({ isNewMediaPlayerInstance: false, refreshAccessToken: true });
            }
            seekVideoIntoLiveBuffer(video, 4.0, 1.5);
            if (typeof player.play === 'function') {
                player.play();
            }
            return;
        }
    }

    function monitorPlayerBuffering() {
        try { adRecovery.tick(); } catch {}
        const nonStreamRoutes = ['/directory', '/settings', '/subscriptions', '/drops', '/wallet', '/friends', '/messages', '/inventory'];
        const isNonStreamRoute = typeof window !== 'undefined' && window.location && nonStreamRoutes.some(route => window.location.pathname.startsWith(route));

        if (playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const state = playerForMonitoringBuffering.state;
                if (!player?.core || isNonStreamRoute) {
                    playerForMonitoringBuffering = null;
                } else {
                    const videoEl = player.getHTMLVideoElement?.();
                    if (videoEl) attachLiveVideoGapListeners(videoEl);
                    if (state.props?.content?.type === 'live' && !player.isPaused() && !videoEl?.ended) {
                        const position = player.core?.state?.position;
                        const isPosStationary = Boolean(playerBufferState.hasStreamStarted && playerBufferState.position !== undefined && position !== undefined && playerBufferState.position === position);
                        healLivePlaybackGap(player, state, isPosStationary);
                        if (playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay) {
                            const m3u8Url = player.core?.state?.path;
                            if (m3u8Url) {
                                const fileName = new URL(m3u8Url).pathname.split('/').pop();
                                if (fileName?.endsWith('.m3u8')) {
                                    const channelName = fileName.slice(0, -5);
                                    if (playerBufferState.channelName !== channelName) {
                                        const hadPreviousChannel = playerBufferState.channelName !== null;
                                        playerBufferState.channelName = channelName;
                                        playerBufferState.hasStreamStarted = false;
                                        playerBufferState.numSame = 0;
                                        if (hadPreviousChannel) {
                                            if (typeof isActivelyStrippingAds !== 'undefined') isActivelyStrippingAds = false;
                                            if (typeof adStrippingChannel !== 'undefined') adStrippingChannel = '';
                                            if (typeof lastAdStrippingEndedTime !== 'undefined') lastAdStrippingEndedTime = 0;
                                            if (typeof isServingNeutralMedia !== 'undefined') isServingNeutralMedia = false;
                                            if (typeof lastNeutralMediaEndedTime !== 'undefined') lastNeutralMediaEndedTime = 0;
                                            if (typeof neutralMediaChannel !== 'undefined') neutralMediaChannel = '';
                                            if (typeof resetPostAdContiguousHealState === 'function') resetPostAdContiguousHealState();
                                        }
                                    }
                                }
                            }
                            if (player.getState?.() === 'Playing') {
                                playerBufferState.hasStreamStarted = true;
                            }
                            const bufferedPosition = player.core?.state?.bufferedPosition;
                            const bufferDuration = player.getBufferDuration ? player.getBufferDuration() : 0;
                            if (position !== undefined && bufferedPosition !== undefined &&
                                playerBufferState.hasStreamStarted &&
                                (!PlayerBufferingPrerollCheckEnabled || position > PlayerBufferingPrerollCheckOffset) &&
                                playerBufferState.position !== undefined &&
                                playerBufferState.position === position &&
                                bufferDuration <= PlayerBufferingDangerZone &&
                                (position != 0 || bufferedPosition != 0 || bufferDuration != 0)
                            ) {
                                playerBufferState.numSame++;
                                if (playerBufferState.numSame >= PlayerBufferingSameStateCount) {
                                    const isPausePlay = !PlayerBufferingDoPlayerReload;
                                    const isReload = PlayerBufferingDoPlayerReload;
                                    doTwitchPlayerTask(isPausePlay, isReload);
                                    playerBufferState.lastFixTime = Date.now();
                                    playerBufferState.numSame = 0;
                                }
                            } else {
                                playerBufferState.numSame = 0;
                            }
                            playerBufferState.position = position;
                            playerBufferState.bufferedPosition = bufferedPosition;
                            playerBufferState.bufferDuration = bufferDuration;
                        }
                    }
                }
            } catch (err) {
                playerForMonitoringBuffering = null;
            }
        }
        if (!playerForMonitoringBuffering && !isNonStreamRoute) {
            const playerAndState = getPlayerAndState();
            if (playerAndState && playerAndState.player && playerAndState.state) {
                playerForMonitoringBuffering = {
                    player: playerAndState.player,
                    state: playerAndState.state
                };
            }
        }
        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        playerBufferState.isLive = isLive;
        const nextDelay = (playerForMonitoringBuffering && !isNonStreamRoute) ? PlayerBufferingDelay : 2500;
        const bufferingTimer = setTimeout(monitorPlayerBuffering, nextDelay);
        if (bufferingTimer && typeof bufferingTimer.unref === 'function') bufferingTimer.unref();
    }

    let lastLiveGapHealTime = 0;
    let lastContiguousPostAdHealTime = 0;
    let postAdContiguousHealCount = 0;
    let lastContiguousHealWasNeutral = false;
    function resetPostAdContiguousHealState() {
        lastContiguousPostAdHealTime = 0;
        postAdContiguousHealCount = 0;
        lastContiguousHealWasNeutral = false;
    }

    function readLatestBufferedRange(video) {
        try {
            if (!video || !video.buffered || video.buffered.length === 0) return null;
            const lastIdx = video.buffered.length - 1;
            const latestStart = typeof video.buffered.start === 'function' ? video.buffered.start(lastIdx) : 0;
            const latestEnd = video.buffered.end(lastIdx);
            const currentTime = video.currentTime || 0;
            if (!Number.isFinite(latestStart) || !Number.isFinite(latestEnd) || !Number.isFinite(currentTime)) {
                return null;
            }
            return { lastIdx, latestStart, latestEnd, currentTime };
        } catch {
            return null;
        }
    }

    function computeLiveBufferTarget(latestStart, latestEnd, edgeMargin = 2.0) {
        if (!Number.isFinite(latestStart) || !Number.isFinite(latestEnd)) {
            return 0;
        }
        if (latestEnd <= latestStart + 0.2) {
            return latestStart;
        }
        return Math.min(latestEnd - 0.05, Math.max(latestStart + 0.1, latestEnd - edgeMargin));
    }

    function seekAndResumeLiveVideo(video, targetTime) {
        if (!Number.isFinite(targetTime) || targetTime < 0) return;
        video.currentTime = targetTime;
        if (video.paused && typeof video.play === 'function') {
            try { video.play().catch(() => {}); } catch {}
        }
    }

    function healLivePlaybackGap(player, state, isWaitingOrFrozen = false) {
        if ((typeof AdBlockEnabled !== 'undefined' && !AdBlockEnabled) || (typeof document !== 'undefined' && document.querySelector?.('#dvr-vod-overlay'))) {
            return false;
        }
        if (!player || !state || state.props?.content?.type !== 'live') {
            return false;
        }
        if (player.isPaused?.() || player.core?.paused) {
            return false;
        }
        const video = player.getHTMLVideoElement?.();
        if (!video || video.seeking || video.ended) {
            return false;
        }
        const now = Date.now();
        const strippingActive = (typeof isActivelyStrippingAds !== 'undefined' && Boolean(isActivelyStrippingAds));
        if (strippingActive) {
            resetPostAdContiguousHealState();
        }
        if (now - lastLiveGapHealTime < 1500) {
            return false;
        }
        const range = readLatestBufferedRange(video);
        if (!range) {
            return false;
        }
        const { lastIdx, latestStart, latestEnd, currentTime } = range;

        const neutralActive = (typeof isServingNeutralMedia !== 'undefined' && Boolean(isServingNeutralMedia));
        let adStripEndedAt = (typeof lastAdStrippingEndedTime !== 'undefined' && lastAdStrippingEndedTime > 0) ? lastAdStrippingEndedTime : 0;
        let neutralEndedAt = (typeof lastNeutralMediaEndedTime !== 'undefined' && lastNeutralMediaEndedTime > 0) ? lastNeutralMediaEndedTime : 0;
        let latestAdEndAt = Math.max(adStripEndedAt, neutralEndedAt);
        if (lastContiguousPostAdHealTime > 0 && latestAdEndAt > lastContiguousPostAdHealTime + 6000) {
            resetPostAdContiguousHealState();
        } else if (postAdContiguousHealCount >= 1 && lastContiguousPostAdHealTime > 0 && (now - lastContiguousPostAdHealTime) > 6000) {
            if (typeof lastAdStrippingEndedTime !== 'undefined') lastAdStrippingEndedTime = 0;
            if (typeof lastNeutralMediaEndedTime !== 'undefined') lastNeutralMediaEndedTime = 0;
            adStripEndedAt = 0;
            neutralEndedAt = 0;
            latestAdEndAt = 0;
            if ((now - lastContiguousPostAdHealTime) >= 15000) {
                resetPostAdContiguousHealState();
            }
        }
        const recentlyEndedAdStrip = !strippingActive && latestAdEndAt > 0 && (now - latestAdEndAt) < 20000;
        const postAdLiveReady = recentlyEndedAdStrip && (
            !neutralActive ||
            (adStripEndedAt > 0 && (now - adStripEndedAt) >= 1000)
        );
        const playerStateName = player.getState?.();
        const isStalledOrBuffering = isWaitingOrFrozen || (video.readyState !== undefined && video.readyState < 3) || playerStateName === 'Buffering' || video.paused;

        // 1. Stranded playhead ahead of buffer (e.g., after hybrid high-res preroll timeline reset)
        if (currentTime > latestEnd + 0.5 && latestEnd > latestStart + 0.5 && (isStalledOrBuffering || recentlyEndedAdStrip || currentTime > latestEnd + 1.0)) {
            const targetTime = computeLiveBufferTarget(latestStart, latestEnd, 2.0);
            lastLiveGapHealTime = now;
            if (recentlyEndedAdStrip) {
                if (typeof lastAdStrippingEndedTime !== 'undefined') lastAdStrippingEndedTime = 0;
                if (typeof lastNeutralMediaEndedTime !== 'undefined') lastNeutralMediaEndedTime = 0;
                resetPostAdContiguousHealState();
            }
            seekAndResumeLiveVideo(video, targetTime);
            return true;
        }

        // 2. Disjoint MSE TimeRanges or currentTime stranded before the latest buffered range
        if (currentTime < latestStart - 0.05 && latestEnd > latestStart + 0.5) {
            let inActiveSubRange = false;
            if (!recentlyEndedAdStrip) {
                try {
                    for (let i = 0; i < lastIdx; i++) {
                        const rStart = video.buffered.start(i);
                        const rEnd = video.buffered.end(i);
                        if (currentTime >= rStart - 0.05 && currentTime < rEnd - 0.3 && video.readyState >= 3 && !video.paused && !isWaitingOrFrozen) {
                            inActiveSubRange = true;
                            break;
                        }
                    }
                } catch {}
            }
            if (!inActiveSubRange) {
                const targetTime = (latestEnd - latestStart) > 4.0
                    ? computeLiveBufferTarget(latestStart, latestEnd, 3.0)
                    : (latestStart + 0.1);
                lastLiveGapHealTime = now;
                if (recentlyEndedAdStrip) {
                    if (typeof lastAdStrippingEndedTime !== 'undefined') lastAdStrippingEndedTime = 0;
                    if (typeof lastNeutralMediaEndedTime !== 'undefined') lastNeutralMediaEndedTime = 0;
                    resetPostAdContiguousHealState();
                }
                seekAndResumeLiveVideo(video, targetTime);
                return true;
            }
        }

        // 3. Paused <video> element while Twitch player expects playback
        const minAutoPlayBuf = currentTime < 1.0 ? 1.5 : 3.0;
        if (video.paused && !player.isPaused?.() && (video.readyState >= 3 || (latestEnd - currentTime) >= minAutoPlayBuf)) {
            lastLiveGapHealTime = now;
            if (typeof video.play === 'function') {
                try { video.play().catch(() => {}); } catch {}
            }
            return true;
        }

        // 4. Post-midroll / post-neutral-media contiguous catch-up: jump promptly past stale looped
        // cachedMedia filler (~12-14s) to the fresh live edge once the ad burst ends.
        const postAdLag = latestEnd - currentTime;
        const canFirstContiguousHeal = postAdContiguousHealCount === 0 && postAdLag > 4.0;
        const settleLagThreshold = (lastContiguousHealWasNeutral && !neutralActive) ? 5.0 : 7.5;
        const canSettleContiguousHeal = postAdContiguousHealCount === 1 && (now - lastContiguousPostAdHealTime) <= 6000 && postAdLag > settleLagThreshold;
        if (postAdLiveReady && (canFirstContiguousHeal || canSettleContiguousHeal) && latestEnd > latestStart + 2.5) {
            const targetTime = computeLiveBufferTarget(latestStart, latestEnd, 2.0);
            if (targetTime > currentTime + 1.5) {
                lastLiveGapHealTime = now;
                lastContiguousPostAdHealTime = now;
                if (canSettleContiguousHeal) {
                    postAdContiguousHealCount = 2;
                    if (typeof lastAdStrippingEndedTime !== 'undefined') lastAdStrippingEndedTime = 0;
                    if (typeof lastNeutralMediaEndedTime !== 'undefined') lastNeutralMediaEndedTime = 0;
                } else {
                    postAdContiguousHealCount = 1;
                    lastContiguousHealWasNeutral = neutralActive;
                }
                seekAndResumeLiveVideo(video, targetTime);
                return true;
            }
        }

        // 5. General contiguous range stall: never seek within normal IVS live buffer (<= 8.5s ahead of currentTime).
        if (isStalledOrBuffering && (latestEnd - currentTime) > 8.5 && latestEnd > latestStart + 3.0) {
            const targetTime = computeLiveBufferTarget(latestStart, latestEnd, 3.0);
            if (targetTime > currentTime + 1.0) {
                lastLiveGapHealTime = now;
                seekAndResumeLiveVideo(video, targetTime);
                return true;
            }
        }
        return false;
    }

    function attachLiveVideoGapListeners(video) {
        if (!video || video.__twitchGapListenerAttached || typeof video.addEventListener !== 'function') {
            return;
        }
        video.__twitchGapListenerAttached = true;
        const onWaitingOrStalled = () => {
            try {
                const current = getPlayerAndState();
                if (current?.player && current?.state) {
                    healLivePlaybackGap(current.player, current.state, true);
                }
            } catch {}
        };
        const onTimeOrProgress = () => {
            try {
                const current = getPlayerAndState();
                if (current?.player && current?.state) {
                    healLivePlaybackGap(current.player, current.state, false);
                }
            } catch {}
        };
        video.addEventListener('waiting', onWaitingOrStalled, { passive: true });
        video.addEventListener('stalled', onWaitingOrStalled, { passive: true });
        video.addEventListener('timeupdate', onTimeOrProgress, { passive: true });
        video.addEventListener('progress', onTimeOrProgress, { passive: true });
    }

    function hookFetch() {
        if (typeof window === 'undefined' || !window.fetch || window.__twitchFetchHooked) {
            return;
        }
        window.__twitchFetchHooked = true;
        const realFetch = window.fetch;
        window.realFetch = realFetch;

        window.fetch = function (url, init, ...args) {
            let isPlaybackAccessTokenQuery = false;
            let isVodAccessTokenQuery = false;
            let isLiveAccessTokenQuery = false;
            let targetChannelLogin = null;
            let isArrayGqlPayload = false;
            let parsedGqlQueries = null;

            const urlStr = typeof url === 'string' ? url : (url && typeof url.url === 'string' ? url.url : (url && typeof url.href === 'string' ? url.href : String(url || '')));
            const reqHeaders = init?.headers || (url && typeof url === 'object' && url.headers);
            let reqBody = init?.body;

            if (urlStr.includes('gql')) {
                if (reqBody && typeof reqBody === 'string' && reqBody.includes('PlaybackAccessToken')) {
                    isPlaybackAccessTokenQuery = true;
                    try {
                        const parsed = JSON.parse(reqBody);
                        isArrayGqlPayload = Array.isArray(parsed);
                        parsedGqlQueries = isArrayGqlPayload ? parsed : [parsed];
                        for (const q of parsedGqlQueries) {
                            if (q?.operationName === 'PlaybackAccessToken_Template' || q?.operationName === 'PlaybackAccessToken') {
                                if (q?.variables?.isVod === true) {
                                    isVodAccessTokenQuery = true;
                                } else if (q?.variables?.isLive === true || (!q?.variables?.isVod && q?.variables?.login)) {
                                    isLiveAccessTokenQuery = true;
                                    targetChannelLogin = q.variables.login;
                                }
                            }
                        }
                    } catch (e) {}
                }

                const headers = reqHeaders;
                const deviceId = getHeaderValue(headers, 'X-Device-Id') || getHeaderValue(headers, 'Device-ID');
                if (deviceId && GQLDeviceID !== deviceId) {
                    GQLDeviceID = deviceId;
                    postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                }

                const clientVersion = getHeaderValue(headers, 'Client-Version');
                if (clientVersion && ClientVersion !== clientVersion) {
                    ClientVersion = clientVersion;
                    postTwitchWorkerMessage('UpdateClientVersion', ClientVersion);
                }

                const clientSession = getHeaderValue(headers, 'Client-Session-Id');
                if (clientSession && ClientSession !== clientSession) {
                    ClientSession = clientSession;
                    postTwitchWorkerMessage('UpdateClientSession', ClientSession);
                }

                const clientIntegrity = getHeaderValue(headers, 'Client-Integrity');
                if (clientIntegrity && ClientIntegrityHeader !== clientIntegrity) {
                    ClientIntegrityHeader = clientIntegrity;
                    postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader);
                }

                const auth = getHeaderValue(headers, 'Authorization');
                if (auth && AuthorizationHeader !== auth) {
                    AuthorizationHeader = auth;
                    postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader);
                }
            }

            if (VodUnlockEnabled && isVodAccessTokenQuery) {
                const activeRealFetch = (typeof window !== 'undefined' && typeof window.realFetch === 'function') ? window.realFetch : realFetch;
                return activeRealFetch.apply(this, [url, init, ...args]).then(async function (response) {
                    try {
                        const text = await response.text();
                        const data = JSON.parse(text);
                        const queries = Array.isArray(data) ? data : [data];
                        for (const query of queries) {
                            if (query?.data?.videoPlaybackAccessToken?.value) {
                                const tokenData = JSON.parse(query.data.videoPlaybackAccessToken.value);
                                if (tokenData.chansub && tokenData.chansub.restricted_bitrates && tokenData.chansub.restricted_bitrates.length > 0) {
                                    tokenData.chansub.restricted_bitrates = [];
                                    query.data.videoPlaybackAccessToken.value = JSON.stringify(tokenData);
                                }
                            }
                        }
                        return new Response(JSON.stringify(data), {
                            status: response.status,
                            statusText: response.statusText,
                            headers: cleanResponseHeaders(response.headers, 'application/json')
                        });
                    } catch (e) {
                        return response;
                    }
                });
            }

            const selfContext = this;

            function proceedNativeFetch() {
                const activeRealFetch = (typeof window !== 'undefined' && typeof window.realFetch === 'function') ? window.realFetch : realFetch;
                let fetchOptions = init;
                if (init && typeof init === 'object') {
                    fetchOptions = { ...init };
                }

                let fetchPromise;
                try {
                    fetchPromise = activeRealFetch.apply(selfContext, [url, fetchOptions, ...args]);
                } catch (e) {
                    fetchPromise = Promise.reject(e);
                }

                if (isPlaybackAccessTokenQuery) {
                    fetchPromise = fetchPromise.catch(async (fetchErr) => {
                        console.warn('[TwitchAdBlocker] PlaybackAccessToken fetch error, retrying safely:', fetchErr);
                        try {
                            const retryResp = await activeRealFetch.apply(selfContext, [url, fetchOptions, ...args]);
                            if (retryResp) return retryResp;
                        } catch (retryErr) {
                            console.error('[TwitchAdBlocker] PlaybackAccessToken retry failed:', retryErr);
                        }
                        throw fetchErr;
                    });
                }

                if (isPlaybackAccessTokenQuery || urlStr.includes('gql')) {
                    let isBackupTokenRequest = false;
                    if (reqBody && typeof reqBody === 'string') {
                        try {
                            const bodyJson = JSON.parse(reqBody);
                            const queries = Array.isArray(bodyJson) ? bodyJson : [bodyJson];
                            for (const q of queries) {
                                const pt = q?.variables?.playerType;
                                const plat = q?.variables?.platform || 'web';
                                const backupTypes = (typeof BackupPlayerTypes !== 'undefined' && Array.isArray(BackupPlayerTypes)) ? BackupPlayerTypes : ['embed', 'popout', 'thunderdome'];
                                const isBackupEntry = Boolean(pt && backupTypes.some(entry =>
                                    typeof entry === 'string'
                                        ? (entry === pt && plat === 'web')
                                        : (entry && entry.playerType === pt && (entry.platform || 'web') === plat)
                                ));
                                if (isBackupEntry) {
                                    isBackupTokenRequest = true;
                                    break;
                                }
                            }
                        } catch (e) {}
                    }

                    fetchPromise.then(async (response) => {
                        try {
                            if (!response || !response.clone) return;
                            const clone = response.clone();
                            const text = await clone.text();
                            if (!text || !text.includes('streamPlaybackAccessToken')) return;
                            const data = JSON.parse(text);
                            const queries = Array.isArray(data) ? data : [data];
                            for (const query of queries) {
                                const tokenObj = query?.data?.streamPlaybackAccessToken;
                                if (tokenObj?.value && tokenObj?.signature) {
                                    let cleanCh = targetChannelLogin ? String(targetChannelLogin).trim().toLowerCase() : null;
                                    try {
                                        const tokenData = JSON.parse(tokenObj.value);
                                        if (!cleanCh && tokenData?.channel) {
                                            cleanCh = String(tokenData.channel).trim().toLowerCase();
                                        }
                                        const isSub = tokenData.subscriber === true || tokenData.hide_ads === true;
                                        publishSubscriberStatus(isSub, isBackupTokenRequest);
                                    } catch (e) {}
                                    if (cleanCh) {
                                        if (typeof NativeAccountTokens === 'undefined') NativeAccountTokens = {};
                                        NativeAccountTokens[cleanCh] = {
                                            value: tokenObj.value,
                                            signature: tokenObj.signature
                                        };
                                        if (typeof window !== 'undefined') {
                                            window.NativeAccountTokens = NativeAccountTokens;
                                        }
                                        postTwitchWorkerMessage('UpdateNativeToken', {
                                            channel: cleanCh,
                                            value: tokenObj.value,
                                            signature: tokenObj.signature
                                        });
                                    }
                                }
                            }
                        } catch (e) {}
                    }).catch(() => {});
                }

                return fetchPromise;
            }

            return proceedNativeFetch();
        };
    }

    declareOptions(window);
    hookFetch();
    if (typeof window.realFetch === 'undefined') {
        window.realFetch = window.fetch;
    }
    try {
        hookWindowWorker();
        console.log('[TwitchAdBlocker] Worker hook installed successfully');
    } catch (error) {
        console.error('[TwitchAdBlocker] Worker hook failed:', error);
    }
    if (PlayerBufferingFix) {
        const bufferingTimer = setTimeout(monitorPlayerBuffering, PlayerBufferingDelay);
        if (bufferingTimer && typeof bufferingTimer.unref === 'function') bufferingTimer.unref();
    }
    window.addEventListener('message', (event) => {
        if (!event.data) return;
        if (event.data.type === 'TWITCH_ADBLOCK_SETTINGS') {
            const settings = event.data.settings;
            if (settings) {
                if (typeof settings.adBlockEnabled !== 'undefined') {
                    AdBlockEnabled = settings.adBlockEnabled !== false;
                    if (typeof window !== 'undefined') window.AdBlockEnabled = AdBlockEnabled;
                }
                if (typeof settings.vodUnlockEnabled !== 'undefined') {
                    VodUnlockEnabled = settings.vodUnlockEnabled !== false;
                    if (typeof window !== 'undefined') window.VodUnlockEnabled = VodUnlockEnabled;
                }
                postTwitchWorkerMessage('UpdateSettings', settings);
            }
        }
    });
})();
