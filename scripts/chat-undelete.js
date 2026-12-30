// Chat Undelete - Show deleted messages using Twitch's aria-labels
// Part of Twitch AdBlocker extension
(function () {
    'use strict';

    if (window.__twitchChatUndeleteLoaded) return;
    window.__twitchChatUndeleteLoaded = true;

    // Routine lifecycle messages are opt-in to keep the Twitch console quiet.
    const nativeConsole = globalThis.console;
    let debugEnabled = (() => {
        try {
            return typeof localStorage !== 'undefined' && localStorage !== null && localStorage.getItem('twDebug') === 'true';
        } catch (e) {
            return false;
        }
    })();
    const forwardDebug = (level, args) => {
        if (typeof window !== 'undefined' && window.__twitchAdBlockerDebug && typeof window.__twitchAdBlockerDebug.log === 'function') {
            window.__twitchAdBlockerDebug.log('chat-undelete', level, ...args);
        }
    };
    const console = {
        log: (...args) => { if (debugEnabled) nativeConsole.log(...args); forwardDebug('log', args); },
        warn: (...args) => { nativeConsole.warn(...args); forwardDebug('warn', args); },
        error: (...args) => { nativeConsole.error(...args); forwardDebug('error', args); }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('message', (event) => {
            if (!event || event.source !== window || !event.data) return;
            if (event.data.type === 'TWITCH_ADBLOCK_SETTINGS' && event.data.settings) {
                if (typeof event.data.settings.debugEnabled !== 'undefined') {
                    debugEnabled = event.data.settings.debugEnabled === true;
                }
            }
        });
    }

    console.log('[ChatUndelete] Extension script initialized v2.0 (Aria-Label strategy)');

    // CSS for deleted messages indicator
    function injectStyle() {
        const styleId = 'chat-undelete-style';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            .chat-undelete-restored {
                text-decoration: line-through !important;
                opacity: 0.6 !important;
                color: #adadb8 !important;
                font-style: italic;
            }
        `;

        const target = document.head || document.documentElement;
        if (target) {
            target.appendChild(style);
            // If appended to documentElement because head was not ready yet,
            // migrate to head once DOM is ready for clean DOM hierarchy
            if (target === document.documentElement) {
                const moveToHead = () => {
                    if (document.head && style.parentElement !== document.head) {
                        document.head.appendChild(style);
                    }
                };
                if (document.readyState === 'loading') {
                    document.addEventListener('DOMContentLoaded', moveToHead, { once: true });
                } else {
                    moveToHead();
                }
            }
        } else {
            const attach = () => {
                const targetLater = document.head || document.documentElement;
                if (targetLater && !document.getElementById(styleId)) {
                    targetLater.appendChild(style);
                }
            };
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', attach, { once: true });
            } else {
                attach();
            }
        }
    }
    injectStyle();

    // Cache to hold live message text in case Twitch strips aria-label upon deletion
    const messageTextCache = new WeakMap();

    function cacheMessageText(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
        const lines = node.matches?.('.chat-line__message, [data-a-target="chat-line-message"]')
            ? [node]
            : (node.querySelectorAll ? Array.from(node.querySelectorAll('.chat-line__message, [data-a-target="chat-line-message"]')) : []);

        for (const line of lines) {
            if (messageTextCache.has(line)) continue;
            if (line.querySelector?.('.chat-line__message--deleted-notice, [data-test-selector="chat-deleted-message-placeholder"]')) continue;
            const bodyEl = line.querySelector?.('.chat-line__message-body, [data-a-target="chat-line-message-body"], [data-test-selector="chat-line-message-body"]');
            const text = bodyEl?.textContent?.trim();
            if (text) {
                messageTextCache.set(line, text);
            }
        }
    }

    function extractMessageFromAriaLabel(ariaLabel, username, displayName) {
        if (!ariaLabel) return '';

        // Strategy 1: Match with known displayName or username
        const namesToTry = [displayName, username].filter(Boolean);
        for (const name of namesToTry) {
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp('(?:^|[,\\s])' + escaped + '\\s*[:：]\\s*(.*)$', 'i');
            const match = ariaLabel.match(regex);
            if (match && match[1] !== undefined) {
                return match[1].trim();
            }
        }

        // Strategy 2: Strip reply and timestamp metadata prefixes
        let stripped = ariaLabel;

        // Strip reply prefix across locales (Replying to, En réponse à, Antwort an, Respondiendo a, etc.)
        stripped = stripped.replace(/^(?:Replying to|En réponse à|Antwort an|Respondiendo a|Risposta a|Respondendo a|В ответ|W odpowiedzi do)\s+[^,]+[,、]\s*/i, '');

        // Strip localized timestamp prefix with explicit multilingual keywords
        const beforeTimestamp = stripped;
        stripped = stripped.replace(/^(?:Sent at|Envoyé à|Gesendet um|Enviado a las|Enviado a la\(s\)|Enviado às|Enviada em|Inviato alle|Отправлено в|Wysłano o|Gönderildi:?)\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?(?:[,、]|\s*,\s*)\s*/i, '');

        // Generic structural timestamp stripper fallback if no explicit keyword matched
        if (stripped === beforeTimestamp) {
            stripped = stripped.replace(/^[^:：]*?\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?\b[^:：]*?[,、]\s*/i, '');
        }

        const colonIdx = stripped.indexOf(':');
        if (colonIdx !== -1) {
            return stripped.substring(colonIdx + 1).trim();
        }

        // Support full-width colon used in CJK locales (：)
        const fullWidthColonIdx = stripped.indexOf('：');
        if (fullWidthColonIdx !== -1) {
            return stripped.substring(fullWidthColonIdx + 1).trim();
        }

        return stripped.trim();
    }

    // Process a message to check if it's deleted and restore it
    function handlePotentiallyDeletedMessage(messageNode) {
        // Fast exit if not an element node
        if (!messageNode || messageNode.nodeType !== Node.ELEMENT_NODE) return;

        // Determine if this is the placeholder span itself, or if we are passed the parent container
        const placeholder = (messageNode.classList?.contains('chat-line__message--deleted-notice') || messageNode.getAttribute?.('data-test-selector') === 'chat-deleted-message-placeholder')
            ? messageNode
            : messageNode.querySelector?.('.chat-line__message--deleted-notice, [data-test-selector="chat-deleted-message-placeholder"]');

        if (!placeholder) return;

        // Skip if we've already restored it
        if (placeholder.classList?.contains('chat-undelete-restored')) return;

        // Ascend to the parent container that holds the attributes
        const parentLine = placeholder.closest?.('.chat-line__message, [data-a-target="chat-line-message"]');
        if (!parentLine) return;

        let messageText = '';

        // Priority 1: Check live text cache
        if (messageTextCache.has(parentLine)) {
            messageText = messageTextCache.get(parentLine);
        }

        // Priority 2: Extract from parentLine aria-label
        if (!messageText) {
            const ariaLabel = parentLine.getAttribute('aria-label');
            const username = parentLine.getAttribute('data-a-user') || '';
            const displayName = parentLine.querySelector?.('.chat-author__display-name, [data-a-target="chat-message-username"]')?.textContent?.trim() || '';
            messageText = extractMessageFromAriaLabel(ariaLabel, username, displayName);
        }

        // Restore the text
        if (messageText && messageText.length > 0) {
            const username = parentLine.getAttribute('data-a-user') || '';
            console.log(`[ChatUndelete] Restored message from ${username}`);
            placeholder.textContent = messageText;
            placeholder.classList.add('chat-undelete-restored');
        }
    }

    // Process mutations for new or modified chat elements
    function processMutation(mutations) {
        for (const mutation of mutations) {
            // When Twitch deletes a message, it adds the placeholder span to the DOM (childList)
            if (mutation.type === 'childList') {
                for (const node of mutation.addedNodes) {
                    if (node && node.nodeType === Node.ELEMENT_NODE) {
                        cacheMessageText(node);

                        // Check if the added node itself is the placeholder
                        if (node.classList?.contains('chat-line__message--deleted-notice') || node.getAttribute?.('data-test-selector') === 'chat-deleted-message-placeholder') {
                            handlePotentiallyDeletedMessage(node);
                        } else if (node.classList?.contains('chat-line__message-container') || node.classList?.contains('chat-line__message') || node.hasAttribute?.('data-a-target')) {
                            // Check if the placeholder was added inside this new container
                            handlePotentiallyDeletedMessage(node);
                        } else if (node.querySelector) {
                            const notices = node.querySelectorAll('.chat-line__message--deleted-notice, [data-test-selector="chat-deleted-message-placeholder"]');
                            notices.forEach(handlePotentiallyDeletedMessage);
                        }
                    }
                }
            }
            // Also check if they modified attributes of a chat line
            else if (mutation.type === 'attributes') {
                if (mutation.target && mutation.target.nodeType === Node.ELEMENT_NODE) {
                    const line = mutation.target.closest?.('.chat-line__message, [data-a-target="chat-line-message"]') ||
                        (mutation.target.classList?.contains('chat-line__message') ? mutation.target : null);
                    if (line) {
                        handlePotentiallyDeletedMessage(line);
                    }
                }
            }
        }
    }

    // Initialize observer
    let currentObservedContainer = null;
    let chatObserver = null;

    function initObserver() {
        const chatContainer = document.querySelector('.chat-scrollable-area__message-container, [data-test-selector="chat-scrollable-area__message-container"]');
        if (!chatContainer) {
            // Cleanly disconnect observer and release detached container when leaving stream pages (BUG-08)
            if (chatObserver) {
                try {
                    chatObserver.disconnect();
                } catch (e) {}
                chatObserver = null;
            }
            currentObservedContainer = null;
            return;
        }

        if (currentObservedContainer === chatContainer && chatContainer.isConnected) {
            return;
        }

        if (chatObserver) {
            try {
                chatObserver.disconnect();
            } catch (e) {}
        }

        currentObservedContainer = chatContainer;
        chatObserver = new MutationObserver(processMutation);
        chatObserver.observe(chatContainer, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'aria-label']
        });

        console.log('[ChatUndelete] Attached MutationObserver to chat container.');

        // Cache initial messages and scan for any already deleted
        cacheMessageText(chatContainer);
        chatContainer.querySelectorAll('.chat-line__message, [data-a-target="chat-line-message"]').forEach(handlePotentiallyDeletedMessage);
    }

    // Wait for page to be ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initObserver();
            setInterval(initObserver, 2000);
        }, { once: true });
    } else {
        initObserver();
        setInterval(initObserver, 2000);
    }

    // Fast SPA navigation detection by intercepting pushState & replaceState (BUG-09)
    function handleSpaNavigation() {
        initObserver();
        if (typeof setTimeout === 'function') {
            setTimeout(initObserver, 300);
            setTimeout(initObserver, 1000);
        }
    }

    const hist = typeof history !== 'undefined' ? history : (typeof window !== 'undefined' ? window.history : null);
    if (hist) {
        const origPushState = hist.pushState;
        if (typeof origPushState === 'function') {
            hist.pushState = function (...args) {
                const result = origPushState.apply(this, args);
                try {
                    handleSpaNavigation();
                } catch (e) {}
                return result;
            };
        }
        const origReplaceState = hist.replaceState;
        if (typeof origReplaceState === 'function') {
            hist.replaceState = function (...args) {
                const result = origReplaceState.apply(this, args);
                try {
                    handleSpaNavigation();
                } catch (e) {}
                return result;
            };
        }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('popstate', () => {
            try {
                handleSpaNavigation();
            } catch (e) {}
        });
    }
})();
