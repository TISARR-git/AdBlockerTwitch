// Dedicated outstream ads have their own controls and media, outside the live player.
(function () {
    'use strict';
    if (window.__twitchAdSurfacesLoaded) return;
    window.__twitchAdSurfacesLoaded = true;
    let enabled = true;
    const hidden = new Map();
    const liveSelector = '[data-a-target="video-player"], .video-player, #dvr-vod-overlay, #channel-player, .highwind-video-player, .channel-root, [data-test-selector*="player"], [data-a-target*="player"]';

    function hideOutstream(control) {
        if (!control || (typeof control.closest === 'function' && control.closest(liveSelector))) return;
        for (let node = control.parentElement, depth = 0; node && depth < 8; node = node.parentElement, depth++) {
            if (node === document.body || node.tagName === 'MAIN' || (typeof node.querySelector === 'function' && node.querySelector(liveSelector)) || (typeof node.closest === 'function' && node.closest(liveSelector))) return;
            const videos = (typeof node.querySelectorAll === 'function') ? node.querySelectorAll('video') : [];
            if (videos.length > 1) return;
            if (videos.length !== 1) continue;
            const targetVideo = videos[0];
            if (targetVideo && typeof targetVideo.closest === 'function' && targetVideo.closest(liveSelector)) return;
            if (!hidden.has(node)) hidden.set(node, {
                value: node.style.getPropertyValue('display'),
                priority: node.style.getPropertyPriority('display')
            });
            if (typeof targetVideo?.pause === 'function') {
                targetVideo.pause();
            }
            node.style.setProperty('display', 'none', 'important');
            if (typeof window !== 'undefined' && window.__twitchAdBlockerDebug && typeof window.__twitchAdBlockerDebug.logEvent === 'function') {
                window.__twitchAdBlockerDebug.logEvent('ad-surfaces', 'info', 'outstream-hidden', { tag: node.tagName });
            }
            return;
        }
    }

    function scan() {
        for (const node of hidden.keys()) if (!node.isConnected) hidden.delete(node);
        if (!enabled) return;
        document.querySelectorAll('.outstream-controls').forEach(hideOutstream);
    }
    let queued = false;
    const observer = new MutationObserver(() => {
        if (queued || !enabled) return;
        queued = true;
        queueMicrotask(() => { queued = false; scan(); });
    });
    function start() {
        if (!document.documentElement) return;
        observer.observe(document.documentElement, {childList: true, subtree: true});
        scan();
    }
    window.addEventListener('message', event => {
        if (event.source !== window || event.data?.type !== 'TWITCH_ADBLOCK_SETTINGS') return;
        enabled = event.data.settings?.adBlockEnabled !== false;
        if (!enabled) {
            for (const [node, display] of hidden) {
                if (display.value) node.style.setProperty('display', display.value, display.priority);
                else node.style.removeProperty('display');
            }
            hidden.clear();
        } else scan();
    });
    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start, {once: true});
})();
