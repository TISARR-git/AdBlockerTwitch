const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'chat-undelete.js'), 'utf8');

test('chat-undelete does not throw when document.head is null at document_start', () => {
    let appendedTo = null;
    let appendedElement = null;
    const documentElement = {
        appendChild(el) {
            appendedTo = 'documentElement';
            appendedElement = el;
            el.parentElement = documentElement;
        }
    };

    const domListeners = {};
    const context = vm.createContext({
        window: {
            addEventListener: (event, cb) => { domListeners[event] = cb; }
        },
        globalThis: { console },
        localStorage: { getItem: () => null },
        document: {
            head: null,
            documentElement,
            getElementById: () => null,
            querySelector: () => null,
            createElement: (tag) => ({ tagName: tag.toUpperCase() }),
            addEventListener: (event, cb) => { domListeners[event] = cb; },
            readyState: 'loading'
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: class {
            observe() {}
            disconnect() {}
        },
        setInterval: () => {},
        setTimeout: () => {}
    });

    assert.doesNotThrow(() => {
        vm.runInContext(source, context);
    });

    assert.equal(appendedTo, 'documentElement');
    assert.equal(appendedElement?.tagName, 'STYLE');
    assert.equal(appendedElement?.id, 'chat-undelete-style');
});

test('chat-undelete waits for DOMContentLoaded if document.head and documentElement are null', () => {
    let appendedTo = null;
    const domListeners = [];

    const context = vm.createContext({
        window: {
            addEventListener: (event, cb) => {}
        },
        globalThis: { console },
        localStorage: { getItem: () => null },
        document: {
            head: null,
            documentElement: null,
            getElementById: () => null,
            querySelector: () => null,
            createElement: (tag) => ({ tagName: tag.toUpperCase() }),
            addEventListener: (event, cb) => {
                if (event === 'DOMContentLoaded') domListeners.push(cb);
            },
            readyState: 'loading'
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: class {
            observe() {}
            disconnect() {}
        },
        setInterval: () => {},
        setTimeout: () => {}
    });

    assert.doesNotThrow(() => {
        vm.runInContext(source, context);
    });

    assert.ok(domListeners.length >= 1);

    // Simulate head becoming available upon DOMContentLoaded
    context.document.head = {
        appendChild(el) {
            appendedTo = 'head';
        }
    };

    domListeners.forEach(cb => cb());
    assert.equal(appendedTo, 'head');
});

test('chat-undelete migrates style from documentElement to head once DOMContentLoaded fires', () => {
    let styleEl = null;
    const documentElement = {
        appendChild(el) {
            styleEl = el;
            el.parentElement = documentElement;
        }
    };
    const head = {
        appendChild(el) {
            el.parentElement = head;
        }
    };

    const domListeners = [];
    const context = vm.createContext({
        window: {
            addEventListener: () => {}
        },
        globalThis: { console },
        localStorage: { getItem: () => null },
        document: {
            head: null,
            documentElement,
            getElementById: () => null,
            querySelector: () => null,
            createElement: (tag) => ({ tagName: tag.toUpperCase() }),
            addEventListener: (event, cb) => {
                if (event === 'DOMContentLoaded') domListeners.push(cb);
            },
            readyState: 'loading'
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: class {
            observe() {}
            disconnect() {}
        },
        setInterval: () => {},
        setTimeout: () => {}
    });

    vm.runInContext(source, context);
    assert.equal(styleEl.parentElement, documentElement);

    // Head becomes available, DOMContentLoaded fires
    context.document.head = head;
    domListeners.forEach(cb => cb());

    assert.equal(styleEl.parentElement, head);
});

test('extractMessageFromAriaLabel correctly strips timestamps, replies, and handles colons in text', () => {
    // Extract the function from source
    const fnMatch = source.match(/function extractMessageFromAriaLabel\([^)]*\)\s*\{[\s\S]*?\n    \}/);
    assert.ok(fnMatch, 'extractMessageFromAriaLabel should exist in source');
    const extractMessageFromAriaLabel = new Function(`return (${fnMatch[0]})`)();

    // 1. Standard message with timestamp
    assert.equal(
        extractMessageFromAriaLabel("Sent at 12:48, ChxCha: t'as combien de stats avec ta first augment ?", "chxcha", "ChxCha"),
        "t'as combien de stats avec ta first augment ?"
    );

    // 2. Reply message with timestamp
    assert.equal(
        extractMessageFromAriaLabel("Replying to NorbertLeCamembert, Sent at 12:45, NofaceTV1: et, pourquoi pas mais non...", "nofacetv1", "NofaceTV1"),
        "et, pourquoi pas mais non..."
    );

    // 3. Message containing colons and URL
    assert.equal(
        extractMessageFromAriaLabel("Sent at 12:45, Nightbot: Retrouve le merch ici ► https://www.gentlemates.com/fr/shop gotagaM8ultra", "nightbot", "Nightbot"),
        "Retrouve le merch ici ► https://www.gentlemates.com/fr/shop gotagaM8ultra"
    );

    // 4. 12-hour AM/PM timestamp
    assert.equal(
        extractMessageFromAriaLabel("Sent at 1:45 PM, CoolUser: Hello world!", "cooluser", "CoolUser"),
        "Hello world!"
    );

    // 5. French localized timestamp
    assert.equal(
        extractMessageFromAriaLabel("Envoyé à 12:48, ChxCha: bonjour", "chxcha", "ChxCha"),
        "bonjour"
    );

    // 6. German localized timestamp
    assert.equal(
        extractMessageFromAriaLabel("Gesendet um 12:48, ChxCha: hallo", "chxcha", "ChxCha"),
        "hallo"
    );

    // 7. Message without timestamp
    assert.equal(
        extractMessageFromAriaLabel("ChxCha: direct message", "chxcha", "ChxCha"),
        "direct message"
    );

    // 8. Username with dots, dashes, and regex chars
    assert.equal(
        extractMessageFromAriaLabel("Sent at 12:45, cool.user-name_99: test regex escaping!", "cool.user-name_99", "cool.user-name_99"),
        "test regex escaping!"
    );

    // 9. Author unknown (fallback)
    assert.equal(
        extractMessageFromAriaLabel("Sent at 12:45, UnknownUser: fallback message", null, null),
        "fallback message"
    );

    // 10. Null/empty inputs
    assert.equal(extractMessageFromAriaLabel(null, null, null), "");
    assert.equal(extractMessageFromAriaLabel("", "", ""), "");
});

test('chat-undelete handles message deletion mutation and restores text', () => {
    let mutationCallback = null;

    class FakeElement {
        constructor(tagName = 'DIV', classList = [], attrs = {}) {
            this.tagName = tagName.toUpperCase();
            this.nodeType = 1;
            const set = new Set(classList);
            this.classList = {
                has: (cls) => set.has(cls),
                contains: (cls) => set.has(cls),
                add: (cls) => set.add(cls)
            };
            this.attributes = { ...attrs };
            this.children = [];
            this.parentElement = null;
            this.textContent = '';
        }
        getAttribute(name) { return this.attributes[name] || null; }
        setAttribute(name, val) { this.attributes[name] = val; }
        matches(sel) {
            if (sel.includes('.chat-line__message') && this.classList.has('chat-line__message')) return true;
            return false;
        }
        closest(sel) {
            let curr = this;
            while (curr) {
                if (curr.matches && curr.matches(sel)) return curr;
                curr = curr.parentElement;
            }
            return null;
        }
        querySelector(sel) {
            for (const child of this.children) {
                if (sel.includes('chat-undelete-restored') && child.classList.has('chat-undelete-restored')) return child;
                if (sel.includes('chat-line__message--deleted-notice') && child.classList.has('chat-line__message--deleted-notice')) return child;
                if (sel.includes('chat-line__message-body') && child.classList.has('chat-line__message-body')) return child;
                const found = child.querySelector?.(sel);
                if (found) return found;
            }
            return null;
        }
        querySelectorAll(sel) {
            const results = [];
            for (const child of this.children) {
                if (child.matches && child.matches(sel)) results.push(child);
                if (child.querySelectorAll) results.push(...child.querySelectorAll(sel));
            }
            return results;
        }
        appendChild(child) {
            child.parentElement = this;
            this.children.push(child);
        }
    }

    const docEl = new FakeElement('HTML');
    const headEl = new FakeElement('HEAD');
    docEl.appendChild(headEl);

    const chatContainer = new FakeElement('DIV', ['chat-scrollable-area__message-container']);
    docEl.appendChild(chatContainer);

    const context = vm.createContext({
        window: {
            addEventListener: () => {}
        },
        globalThis: { console },
        localStorage: { getItem: () => null },
        document: {
            head: headEl,
            documentElement: docEl,
            getElementById: (id) => null,
            querySelector: (sel) => {
                if (sel.includes('chat-scrollable-area__message-container')) return chatContainer;
                return null;
            },
            createElement: (tag) => new FakeElement(tag),
            addEventListener: () => {},
            readyState: 'complete'
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: class {
            constructor(cb) { mutationCallback = cb; }
            observe() {}
            disconnect() {}
        },
        setInterval: () => {},
        setTimeout: (cb) => cb()
    });

    vm.runInContext(source, context);
    assert.ok(mutationCallback, 'MutationObserver should have been initialized');

    // 1. Simulate incoming chat message
    const line = new FakeElement('DIV', ['chat-line__message'], {
        'data-a-user': 'chxcha',
        'aria-label': "Sent at 12:48, ChxCha: t'as combien de stats avec ta first augment ?"
    });
    const body = new FakeElement('SPAN', ['chat-line__message-body']);
    body.textContent = "t'as combien de stats avec ta first augment ?";
    line.appendChild(body);
    chatContainer.appendChild(line);

    // Trigger childList mutation for new message
    mutationCallback([{
        type: 'childList',
        addedNodes: [line]
    }]);

    // 2. Simulate Twitch deleting the message: body replaced by deleted notice placeholder
    const placeholder = new FakeElement('SPAN', ['chat-line__message--deleted-notice']);
    placeholder.textContent = '<message deleted>';
    line.children = []; // Remove original body
    line.appendChild(placeholder);

    // Trigger childList mutation for the deleted placeholder
    mutationCallback([{
        type: 'childList',
        addedNodes: [placeholder]
    }]);

    // Check that placeholder text was restored from cache!
    assert.equal(placeholder.textContent, "t'as combien de stats avec ta first augment ?");
    assert.ok(placeholder.classList.has('chat-undelete-restored'));
});

// BUG-04 (chat): Sandboxed iframe localStorage security error handling
test('BUG-04 (chat): chat-undelete safely handles sandboxed iframe SecurityError on localStorage without crashing', () => {
    const context = vm.createContext({
        window: { addEventListener: () => {} },
        globalThis: { console },
        get localStorage() {
            const err = new Error('Access is denied for this document.');
            err.name = 'SecurityError';
            throw err;
        },
        document: {
            readyState: 'complete',
            head: { appendChild: () => {} },
            documentElement: { appendChild: () => {} },
            getElementById: () => null,
            querySelector: () => null,
            createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
            addEventListener: () => {}
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: class { observe() {} disconnect() {} },
        setInterval: () => 0,
        setTimeout: () => 0
    });

    assert.doesNotThrow(() => {
        vm.runInContext(source, context);
    }, 'chat-undelete must not throw when localStorage throws SecurityError');
});

// BUG-08: MutationObserver disconnect and container reference nullification on non-stream routes (/directory)
test('BUG-08: initObserver() disconnects observer and clears container reference on non-stream routes', () => {
    let observerDisconnected = false;

    class MockMutationObserver {
        constructor() {}
        observe() {}
        disconnect() { observerDisconnected = true; }
    }

    let chatContainerExists = true;
    const fakeContainer = {
        querySelectorAll: () => []
    };

    const context = vm.createContext({
        window: { addEventListener: () => {} },
        globalThis: { console },
        localStorage: { getItem: () => null },
        document: {
            readyState: 'complete',
            head: { appendChild: () => {} },
            documentElement: { appendChild: () => {} },
            getElementById: () => null,
            querySelector: (sel) => {
                if (sel.includes('chat-scrollable-area__message-container') && chatContainerExists) {
                    return fakeContainer;
                }
                return null;
            },
            createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
            addEventListener: () => {}
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: MockMutationObserver,
        setInterval: () => 0,
        setTimeout: () => 0
    });

    const instrumented = source.replace(
        'function initObserver() {',
        'window.__testChat = { initObserver, getObservedContainer: () => currentObservedContainer, getObserver: () => chatObserver }; function initObserver() {'
    );

    vm.runInContext(instrumented, context);
    const { initObserver, getObservedContainer, getObserver } = context.window.__testChat;

    // 1. Initial observation on stream page
    initObserver();
    assert.equal(getObservedContainer(), fakeContainer, 'currentObservedContainer should be set');
    assert.ok(getObserver(), 'chatObserver should be active');

    // 2. Navigates away to /directory where chatContainer is null
    chatContainerExists = false;
    initObserver();

    assert.equal(observerDisconnected, true, 'chatObserver.disconnect() must be called when chat container is absent');
    assert.equal(getObservedContainer(), null, 'currentObservedContainer must be nullified to prevent retaining detached DOM');
    assert.equal(getObserver(), null, 'chatObserver reference must be nullified');
});

// BUG-09: Fast SPA navigation detection via history.pushState / history.replaceState / popstate
test('BUG-09: Fast SPA navigation detection via history.pushState and replaceState invokes initObserver immediately', () => {
    const domListeners = {};
    const historyMock = {
        pushState(state, title, url) {},
        replaceState(state, title, url) {}
    };

    const context = vm.createContext({
        window: {
            addEventListener: (event, cb) => { domListeners[event] = cb; }
        },
        history: historyMock,
        globalThis: { console },
        localStorage: { getItem: () => null },
        document: {
            readyState: 'complete',
            head: { appendChild: () => {} },
            documentElement: { appendChild: () => {} },
            getElementById: () => null,
            querySelector: () => null,
            createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
            addEventListener: () => {}
        },
        Node: { ELEMENT_NODE: 1 },
        MutationObserver: class { observe() {} disconnect() {} },
        setInterval: () => 0,
        setTimeout: (cb) => { cb(); return 0; }
    });

    const instrumented = source.replace(
        'function initObserver() {',
        'function initObserver() { window.__initObserverCount = (window.__initObserverCount || 0) + 1;'
    );

    vm.runInContext(instrumented, context);

    const initialCalls = context.window.__initObserverCount || 0;

    // PushState (in-app channel switch)
    context.history.pushState({}, '', '/kamet0');
    assert.ok(context.window.__initObserverCount > initialCalls, 'history.pushState must trigger initObserver immediately');

    const afterPush = context.window.__initObserverCount;
    // ReplaceState
    context.history.replaceState({}, '', '/gotaga');
    assert.ok(context.window.__initObserverCount > afterPush, 'history.replaceState must trigger initObserver immediately');
});

// BUG-10: International timestamp and colon extraction across ES, IT, PT, RU, PL, TR, DE, FR, EN, JA locales
test('BUG-10: extractMessageFromAriaLabel correctly parses international timestamps and colons across 10+ locales', () => {
    const fnMatch = source.match(/function extractMessageFromAriaLabel\([^)]*\)\s*\{[\s\S]*?\n    \}/);
    assert.ok(fnMatch, 'extractMessageFromAriaLabel must exist in source');
    const extract = new Function('return (' + fnMatch[0] + ')')();

    const cases = [
        // Spanish
        { label: 'Enviado a las 14:30, Juan: Hola amigos', user: 'juan', expected: 'Hola amigos' },
        { label: 'Enviado a las 14:30:15, Juan: Hola amigos con segundos', user: 'juan', expected: 'Hola amigos con segundos' },
        { label: 'Respondiendo a @streamer, Enviado a las 14:30, Juan: Respuesta en español', user: 'juan', expected: 'Respuesta en español' },
        // Italian
        { label: 'Inviato alle 14:30, Marco: Ciao a tutti', user: 'marco', expected: 'Ciao a tutti' },
        { label: 'Risposta a @streamer, Inviato alle 14:30, Marco: Ciao ancora', user: 'marco', expected: 'Ciao ancora' },
        // Portuguese
        { label: 'Enviado às 14:30, Pedro: Olá mundo', user: 'pedro', expected: 'Olá mundo' },
        { label: 'Enviada em 14:30, Pedro: Olá mundo 2', user: 'pedro', expected: 'Olá mundo 2' },
        // Russian
        { label: 'Отправлено в 14:30, Иван: Привет всем', user: 'иван', expected: 'Привет всем' },
        { label: 'В ответ @user, Отправлено в 14:30, Иван: Привет снова', user: 'иван', expected: 'Привет снова' },
        // Polish
        { label: 'Wysłano o 14:30, Jan: Dzień dobry', user: 'jan', expected: 'Dzień dobry' },
        // Turkish
        { label: 'Gönderildi: 14:30, Ahmet: Merhaba arkadaşlar', user: 'ahmet', expected: 'Merhaba arkadaşlar' },
        // German
        { label: 'Gesendet um 14:30, Hans: Guten Tag', user: 'hans', expected: 'Guten Tag' },
        // French
        { label: 'Envoyé à 14:30, Pierre: Bonjour la commu', user: 'pierre', expected: 'Bonjour la commu' },
        // English
        { label: 'Sent at 14:30, John: Hello world', user: 'john', expected: 'Hello world' },
        // Japanese
        { label: '14:30に送信、Ken: こんにちは', user: 'ken', expected: 'こんにちは' },
        // Full-width colon
        { label: 'Ken：こんにちは full-width', user: 'ken', expected: 'こんにちは full-width' },
        // Colon inside message body with URL
        { label: 'Enviado a las 14:30, Bot: Visita: https://twitch.tv/example', user: 'bot', expected: 'Visita: https://twitch.tv/example' }
    ];

    for (const tc of cases) {
        const result = extract(tc.label, tc.user?.toLowerCase(), tc.user);
        assert.equal(result, tc.expected, `Failed for locale label: "${tc.label}"`);
    }
});

