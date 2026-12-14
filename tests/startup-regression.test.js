const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('scripts/twitch-interceptor.js');

test('an ordinary untitled live HLS playlist remains unchanged and emits no blocked-ad event', () => {
    const code = source.slice(source.indexOf('function stripAdSegments('), source.indexOf('function getStreamUrlForResolution('));
    const cache = new Map();
    const messages = [];
    const ctx = vm.createContext({ URL, Map, Set, Date, AdBlockEnabled: true, AdSegmentCache: cache,
        AdSignifier: 'stitched', AllSegmentsAreAdSegments: false, postMessage: m => messages.push(m) });
    vm.runInContext(code, ctx);
    const input = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,\nhttps://example.invalid/100.ts\n#EXTINF:2.000,\nhttps://example.invalid/101.ts';
    assert.equal(ctx.stripAdSegments(input, false, {}, 'https://example.invalid/live.m3u8'), input);
    assert.equal(cache.size, 0);
    assert.deepEqual(messages, []);
});

test('DVR second execution does not register more listeners or timers', () => {
    let listenerCount = 0;
    let timerCount = 0;
    const ctx = vm.createContext({
        window: {location: {pathname: '/'}, addEventListener: () => listenerCount++},
        localStorage: {getItem: () => null},
        document: {readyState: 'loading',addEventListener: () => listenerCount++},
        history: {pushState() {},replaceState() {}},
        setTimeout: () => timerCount++,
        console: {log() {}},
    });
    const dvr = read('scripts/dvr-ui.js');
    vm.runInContext(dvr, ctx);
    const before = {listenerCount, timerCount};
    vm.runInContext(dvr, ctx);
    assert.deepEqual({listenerCount, timerCount}, before);
    assert.equal(ctx.window.__twitchDvrUiLoaded, true);
});

test('ordinary Twitch date ranges neither strip live segments nor trigger backup requests', async () => {
    const strip=source.slice(source.indexOf('function stripAdSegments('),source.indexOf('function getStreamUrlForResolution('));
    const process=source.slice(source.indexOf('async function processM3U8('),source.indexOf('function parseAttributes('));
    const cache=new Map(),messages=[];
    const ctx=vm.createContext({URL,Map,Set,Date,AdBlockEnabled:true,AdSegmentCache:cache,AdSignifier:'stitched',
        AllSegmentsAreAdSegments:false,StreamInfosByUrl:{},HasTriggeredPlayerReload:false,SimulatedAdsDepth:0,
        IsAdStrippingEnabled:true,postMessage:m=>messages.push(m),fetchBackupPlaylist:()=>{throw new Error('unexpected backup');}});
    vm.runInContext(strip+'\n'+process,ctx);
    const tags=['timestamp','twitch-session','twitch-stream-source','twitch-trigger'].map(name=>
        '#EXT-X-DATERANGE:ID="deadbeef-'+name+'",CLASS="'+name+'",START-DATE="2026-09-14T17:00:00Z",X-TV-TWITCH-SESSIONID="test"').join('\n');
    const input='#EXTM3U\n#EXT-X-TARGETDURATION:2\n'+tags+'\n#EXTINF:2,\nlive.ts';
    assert.equal(ctx.stripAdSegments(input,false,{},'https://example.invalid/live.m3u8'),input);
    assert.equal(await ctx.processM3U8('https://example.invalid/live.m3u8',input,()=>{}),input);
    assert.equal(cache.size,0);
    assert.equal(messages.some(m=>m.key==='AdBlocked'||m.hasAds===true),false);
});

test('production manifest and build config exclude debug logger and localhost permissions', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const hostPerms = manifest.host_permissions || [];
    assert.equal(hostPerms.some(p => /127\.0\.0\.1|localhost/i.test(p)), false);

    const contentScripts = (manifest.content_scripts || []).flatMap(cs => cs.js || []);
    assert.equal(contentScripts.includes('scripts/twitch-logger.js'), false);

    const warResources = (manifest.web_accessible_resources || []).flatMap(r => r.resources || []);
    assert.equal(warResources.includes('scripts/twitch-logger.js'), false);
    assert.deepEqual(manifest.web_accessible_resources?.[0]?.resources, ['scripts/hls.min.js']);

    const expectedIcons = {
        '16': 'icons/icon16.png',
        '48': 'icons/icon48.png',
        '128': 'icons/icon128.png'
    };
    assert.deepEqual(manifest.icons, expectedIcons);
    assert.deepEqual(manifest.action?.default_icon, expectedIcons);
    for (const iconPath of Object.values(expectedIcons)) {
        assert.equal(fs.statSync(path.join(__dirname, '..', iconPath)).isFile(), true);
    }

    const buildSrc = read('build.js');
    const buildCtx = vm.createContext({});
    const listCode = buildSrc.slice(buildSrc.indexOf('const RUNTIME_FILES ='), buildSrc.indexOf('function copyFolderSync('));
    vm.runInContext(`${listCode}\nthis.RUNTIME_FILES = RUNTIME_FILES;`, buildCtx);
    assert.equal(buildCtx.RUNTIME_FILES.includes('scripts/twitch-logger.js'), false);
});

test('DVR handles SecurityError when localStorage is blocked in sandboxed iframes', () => {
    const ctx = vm.createContext({
        window: { location: { pathname: '/' }, addEventListener: () => {} },
        document: { readyState: 'loading', addEventListener: () => {} },
        history: { pushState() {}, replaceState() {} },
        setTimeout: () => 0,
        console: { log() {} }
    });
    Object.defineProperty(ctx, 'localStorage', {
        get() {
            const err = new Error('Access is denied for this document.');
            err.name = 'SecurityError';
            throw err;
        }
    });
    const dvr = read('scripts/dvr-ui.js');
    assert.doesNotThrow(() => {
        vm.runInContext(dvr, ctx);
    });
    assert.equal(ctx.window.__twitchDvrUiLoaded, true);
});

test('release workflow automatically builds and releases from manifest version on main pushes', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const pkg = JSON.parse(read('package.json'));
    const versionPattern = /^\d+\.\d+\.\d+(\.\d+)?$/;

    assert.match(String(manifest.version || ''), versionPattern);
    assert.match(String(pkg.version || ''), versionPattern);
    assert.equal(manifest.version, pkg.version);

    const workflow = read('.github/workflows/release.yml');
    const triggerMatch = workflow.match(/^on:\r?\n([\s\S]*?)^\S/m);
    assert.ok(triggerMatch, 'Expected top-level "on:" block in release.yml');
    assert.match(triggerMatch[1], /^\s+branches:\r?\n\s+-\s+main\b/m);
    assert.equal(/^\s+tags:/m.test(triggerMatch[1]), false);

    assert.match(workflow, /^concurrency:\r?\n[\s\S]*?^\s+cancel-in-progress:\s*false\b/m);
    assert.match(workflow, /^\s+run:\s*npm test\b/m);

    const heredocMatch = workflow.match(/^([ \t]*)node <<'EOF'\r?\n([\s\S]*?)\r?\n\1EOF\r?$/m);
    assert.ok(heredocMatch, 'Expected indented node heredoc in release_check step');
    assert.doesNotThrow(() => new Function(heredocMatch[2]));

    const gateMatches = workflow.match(/if:\s*steps\.release_check\.outputs\.should_release == 'true'/g) || [];
    assert.equal(gateMatches.length, 3);

    assert.match(workflow, /uses:\s*softprops\/action-gh-release@v2/);
    assert.match(workflow, /tag_name:\s*\$\{\{\s*steps\.release_check\.outputs\.tag\s*\}\}/);
    assert.match(workflow, /name:\s*\$\{\{\s*steps\.release_check\.outputs\.tag\s*\}\}/);
    assert.match(workflow, /target_commitish:\s*\$\{\{\s*github\.sha\s*\}\}/);
    assert.match(workflow, /dist\/TwitchAdBlocker-Chrome\.zip/);
});
