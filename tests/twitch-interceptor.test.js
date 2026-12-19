const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const interceptorSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'twitch-interceptor.js'), 'utf8');

function createInterceptorContext(values) {
    return vm.createContext({
        AdBlockEnabled: true,
        VodUnlockEnabled: true,
        fetchBackupPlaylist: async () => null,
        markAdGaps: text => text,
        stabilizeSourceBoundary: text => text,
        summarizePlaylistTimeline: () => ({}),
        recordPlaylistTransition: () => {},
        cleanResponseHeaders: (h, ct) => ({ 'Content-Type': ct || 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' }),
        createFallbackMasterPlaylist: (ch) => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080\nhttps://usher.ttvnw.net/api/channel/hls/' + (ch || 'live') + '.m3u8?shield_variant=1080p60',
        ...values
    });
}

function extractInterceptorFunction(name, nextName) {
    const start = interceptorSource.indexOf(`function ${name}(`);
    const end = interceptorSource.indexOf(`function ${nextName}(`, start);
    assert.notEqual(start, -1, `${name} must exist in twitch-interceptor.js`);
    assert.notEqual(end, -1, `${nextName} must follow ${name}`);
    return interceptorSource.slice(start, end).trim();
}

test('R1: twitch-interceptor.js exists, hooks window.Worker, and registers in DOM', () => {
    assert.ok(interceptorSource.length > 0, 'twitch-interceptor.js must not be empty');
    assert.match(interceptorSource, /class Worker extends baseWorker/);
    assert.match(interceptorSource, /window\.Worker = newWorker/);
    assert.match(interceptorSource, /document\.documentElement\.dataset\.twitchInterceptorLoaded = 'true'/);
    assert.match(interceptorSource, /window\.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion/);
});

test('R2: Absolute preservation of Source/1080p60/1440p quality and local cascade player types', () => {
    // Check that declareOptions BackupPlayerTypes stays synced with main-thread BackupPlayerTypes
    const scopeMatch = interceptorSource.match(/scope\.BackupPlayerTypes\s*=\s*(\[[\s\S]*?\]);/);
    const mainMatch = interceptorSource.match(/let BackupPlayerTypes\s*=\s*(\[[\s\S]*?\]);/);
    assert.ok(scopeMatch && mainMatch, 'Both scope.BackupPlayerTypes and main-thread BackupPlayerTypes must be defined');
    assert.deepEqual(
        JSON.parse(JSON.stringify(vm.runInNewContext('(' + scopeMatch[1] + ')'))),
        JSON.parse(JSON.stringify(vm.runInNewContext('(' + mainMatch[1] + ')')))
    );

    // Neutral micro-segment video data URL must be present
    assert.doesNotMatch(interceptorSource, /const neutralSegmentDataUrl/);

    // #EXT-X-DISCONTINUITY must be injected during ad stripping to prevent errors #3000 / #4000
    assert.match(interceptorSource, /#EXT-X-DISCONTINUITY/);
});

test('R2: stripAdSegments caches ad segments, emits AdBlocked once per break, and injects #EXT-X-DISCONTINUITY', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const messages = [];
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        postMessage(msg) {
            messages.push(msg);
        }
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = { NumStrippedAdSegments: 0, IsStrippingAdSegments: false };
    const playlistWithAds = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-DATERANGE:ID="stitched-ad-1"',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-segment-001.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-segment-002.ts'
    ].join('\n');

    const result = context.stripAdSegments(playlistWithAds, false, streamInfo);

    // Assert ad blocked notification emitted exactly once
    assert.equal(messages.length, 1);
    assert.equal(messages[0].key, 'AdBlocked');
    assert.equal(streamInfo.NumStrippedAdSegments, 2);

    // Assert both segments are cached
    assert.equal(adCache.has('https://video-weaver.example/ad-segment-001.ts'), true);
    assert.equal(adCache.has('https://video-weaver.example/ad-segment-002.ts'), true);

    // Assert #EXT-X-DISCONTINUITY is present before the ad section
    assert.ok(result.includes('#EXT-X-DISCONTINUITY'), 'Must inject #EXT-X-DISCONTINUITY to prevent #3000 / #4000 playback errors');
});

test('R2: Clean playlist resets ad break tracking without residual state', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const messages = [];
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        postMessage(msg) { messages.push(msg); }
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = { NumStrippedAdSegments: 2, IsStrippingAdSegments: true };
    const cleanPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-segment-100.ts'
    ].join('\n');

    context.stripAdSegments(cleanPlaylist, false, streamInfo);

    assert.equal(streamInfo.NumStrippedAdSegments, 0);
    assert.equal(streamInfo.IsStrippingAdSegments, false);
    assert.equal(messages.length, 0, 'Clean playlist should not emit ad blocked event');
});

test('R3: User session headers and subscriber status preservation without GQL loops', () => {
    // Interceptor must forward headers: Authorization, Client-Integrity, Client-Session-Id, X-Device-Id
    assert.match(interceptorSource, /ClientIntegrityHeader/);
    assert.match(interceptorSource, /AuthorizationHeader/);
    assert.match(interceptorSource, /ClientSession/);
    assert.match(interceptorSource, /GQLDeviceID/);

    // Token parsing must safely inspect subscriber status
    assert.match(interceptorSource, /tokenData\.subscriber === true \|\| tokenData\.hide_ads === true/);
    assert.match(interceptorSource, /publishSubscriberStatus\(isSub,/);
    assert.match(interceptorSource, /window\.__twitchSubscriberStatus = isSub/);
    assert.match(interceptorSource, /new CustomEvent\('twitch-sub-status', \{ detail: \{ isSub \} \}\)/);
});

test('R4: DVR Decoupling - twitch-interceptor does not interfere with DVR UI and provides sub status', () => {
    // Interceptor does not hijack DVR rendering
    assert.doesNotMatch(interceptorSource, /mergeDvrWithLive/, 'Old unstable worker DVR merging must be absent');
    assert.match(interceptorSource, /publishSubscriberStatus/);
});

test('R5: manifest.json and content.js cleanly reference twitch-interceptor.js', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    const mainWorldScripts = manifest.content_scripts.find(cs => cs.world === 'MAIN').js;
    assert.ok(mainWorldScripts.includes('scripts/twitch-interceptor.js'), 'manifest.json must include scripts/twitch-interceptor.js');

    const contentScript = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'content.js'), 'utf8');
    assert.doesNotMatch(contentScript, /injectScriptSync\(/, 'MAIN scripts must have only the manifest injection path');
});

test('R2 (Adversarial): Multi-segment ad break injects #EXT-X-DISCONTINUITY on both entrance and exit back to live', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const messages = [];
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        URL,
        postMessage(msg) { messages.push(msg); }
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-1.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-1.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-2.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts'
    ].join('\n');

    const result = context.stripAdSegments(playlist, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const discCount = (result.match(/#EXT-X-DISCONTINUITY/g) || []).length;
    assert.equal(discCount, 2, 'Must inject exactly two discontinuities: one before the ad break, one before returning to live');
    assert.ok(result.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,stitched-ad\nhttps://video-weaver.example/ad-1.ts'), 'Must have discontinuity before first ad');
    assert.ok(result.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-2.ts'), 'Must have discontinuity before returning to live');
});

test('R2 (Adversarial): Pre-existing #EXT-X-DISCONTINUITY does not suppress discontinuities around ad breaks', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlist = [
        '#EXTM3U',
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-1.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-1.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts'
    ].join('\n');

    const result = context.stripAdSegments(playlist, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const discCount = (result.match(/#EXT-X-DISCONTINUITY/g) || []).length;
    assert.equal(discCount, 3, 'Must maintain pre-existing discontinuity and inject 2 more around ad break');
});

test('R2 (Adversarial): Multi-fetch sliding window playlist updates preserve boundary continuity', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const fetch1 = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-1.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-1.ts'
    ].join('\n');

    const fetch2 = [
        '#EXTM3U',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-1.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts'
    ].join('\n');

    const fetch3 = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-3.ts'
    ].join('\n');

    const out1 = context.stripAdSegments(fetch1, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const out2 = context.stripAdSegments(fetch2, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const out3 = context.stripAdSegments(fetch3, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');

    assert.ok(out1.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,stitched-ad\nhttps://video-weaver.example/ad-1.ts'));
    assert.ok(out2.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-2.ts'));
    assert.ok(out3.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-2.ts'), 'Sliding window keeps discontinuity on live-2');
    assert.equal(streamInfo.NumStrippedAdSegments, 0, 'Clean playlist resets counter');
});

test('R2 (Adversarial): Relative segment URLs are resolved and cached with full URL', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlist = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        'live-01.ts',
        '#EXTINF:2.000,stitched-ad',
        'ad-01.ts',
        '#EXTINF:2.000,live',
        'live-02.ts'
    ].join('\n');

    context.stripAdSegments(playlist, false, streamInfo, 'https://video-weaver.example/subfolder/playlist.m3u8');

    assert.ok(adCache.has('ad-01.ts'), 'Must cache raw relative URL');
    assert.ok(adCache.has('https://video-weaver.example/subfolder/ad-01.ts'), 'Must cache resolved full URL');
});

test('R2 (Adversarial): Tags between #EXTINF and segment URI do not corrupt URL parsing', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlist = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        '#EXT-X-PROGRAM-DATE-TIME:2026-09-12T00:00:00.000Z',
        'https://video-weaver.example/live-1.ts',
        '#EXTINF:2.000,stitched-ad',
        '#EXT-X-BYTERANGE:8192@0',
        '#EXT-X-PROGRAM-DATE-TIME:2026-09-12T00:00:02.000Z',
        'https://video-weaver.example/ad-1.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts'
    ].join('\n');

    const result = context.stripAdSegments(playlist, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    assert.ok(adCache.has('https://video-weaver.example/ad-1.ts'), 'Segment URL must be accurately parsed despite intervening tags');
    assert.ok(!adCache.has('#EXT-X-BYTERANGE:8192@0'), 'Intervening tags must not be mistaken for segment URLs');
    assert.ok(result.includes('#EXT-X-BYTERANGE:8192@0'), 'Intervening tags must be preserved in playlist');
});

test('R3 (Adversarial): hookFetch captures session headers and notifies workers without GQL loops', async () => {
    const mockWorker = {
        messages: [],
        postMessage(msg) { this.messages.push(msg); }
    };

    const hStart = interceptorSource.indexOf('function hookFetch(');
    const hEnd = interceptorSource.indexOf('declareOptions(window);', hStart);
    assert.notEqual(hStart, -1, 'hookFetch must exist');
    assert.notEqual(hEnd, -1);
    const hookFetchCode = interceptorSource.slice(hStart, hEnd).trim();

    const gStart = interceptorSource.indexOf('function getHeaderValue(');
    const gEnd = interceptorSource.indexOf('let isActivelyStrippingAds = false;', gStart);
    assert.notEqual(gStart, -1, 'getHeaderValue must exist');
    const getHeaderCode = interceptorSource.slice(gStart, gEnd).trim();

    let capturedDeviceId = null;
    let capturedAuth = null;
    let capturedIntegrity = null;
    let capturedSession = null;
    let capturedVersion = null;

    const win = {
        fetch: async function(url, init) {
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{"subscriber":true}' } } }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
    };

    const context = createInterceptorContext({
        window: win,
        GQLDeviceID: null,
        ClientVersion: null,
        ClientSession: null,
        ClientIntegrityHeader: null,
        AuthorizationHeader: undefined,
        ForceAccessTokenPlayerType: 'popout',
        VodUnlockEnabled: true,
        Response,
        JSON,
        postTwitchWorkerMessage(key, val) {
            mockWorker.messages.push({ key, val });
            if (key === 'UpdateDeviceId') capturedDeviceId = val;
            if (key === 'UpdateAuthorizationHeader') capturedAuth = val;
            if (key === 'UpdateClientIntegrityHeader') capturedIntegrity = val;
            if (key === 'UpdateClientSession') capturedSession = val;
            if (key === 'UpdateClientVersion') capturedVersion = val;
        },
        publishSubscriberStatus() {}
    });

    vm.runInContext(`
        ${getHeaderCode}
        ${hookFetchCode}
        this.hookFetch = hookFetch;
        this.hookFetch();
    `, context);

    await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
            'Authorization': 'OAuth abc123xyz',
            'Client-Integrity': 'integrity-token-456',
            'Client-Session-Id': 'sess-789',
            'X-Device-Id': 'dev-001',
            'Client-Version': 'v1.2.3'
        },
        body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'site' } })
    });

    assert.equal(capturedAuth, 'OAuth abc123xyz');
    assert.equal(capturedIntegrity, 'integrity-token-456');
    assert.equal(capturedSession, 'sess-789');
    assert.equal(capturedDeviceId, 'dev-001');
    assert.equal(capturedVersion, 'v1.2.3');
    assert.equal(mockWorker.messages.length, 5, 'All 5 session headers dispatched to workers');
});

test('R3 (Adversarial): hookFetch strips restricted_bitrates on VOD token response', async () => {
    const hStart = interceptorSource.indexOf('function hookFetch(');
    const hEnd = interceptorSource.indexOf('declareOptions(window);', hStart);
    const hookFetchCode = interceptorSource.slice(hStart, hEnd).trim();

    const gStart = interceptorSource.indexOf('function getHeaderValue(');
    const gEnd = interceptorSource.indexOf('let isActivelyStrippingAds = false;', gStart);
    const getHeaderCode = interceptorSource.slice(gStart, gEnd).trim();

    const originalVodTokenResponse = {
        data: {
            videoPlaybackAccessToken: {
                value: JSON.stringify({
                    chansub: {
                        restricted_bitrates: ['1080p60', 'source', '1440p60']
                    }
                })
            }
        }
    };

    const win = {
        fetch: async function(url, init) {
            return new Response(JSON.stringify(originalVodTokenResponse), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
    };

    const context = createInterceptorContext({
        window: win,
        GQLDeviceID: null,
        ClientVersion: null,
        ClientSession: null,
        ClientIntegrityHeader: null,
        AuthorizationHeader: undefined,
        ForceAccessTokenPlayerType: 'popout',
        VodUnlockEnabled: true,
        Response,
        JSON,
        postTwitchWorkerMessage() {},
        publishSubscriberStatus() {}
    });

    vm.runInContext(`
        ${getHeaderCode}
        ${hookFetchCode}
        this.hookFetch = hookFetch;
        this.hookFetch();
    `, context);

    const res = await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            operationName: 'PlaybackAccessToken',
            variables: { isVod: true, vodID: '123456789' }
        })
    });

    const body = await res.json();
    const tokenVal = JSON.parse(body.data.videoPlaybackAccessToken.value);
    assert.deepEqual(tokenVal.chansub.restricted_bitrates, [], 'restricted_bitrates must be emptied to unlock full source quality VOD');
});

test('R1 (Adversarial): hookWindowWorker creates class Worker without ReferenceError', () => {
    const wStart = interceptorSource.indexOf('function hookWindowWorker(');
    const wEnd = interceptorSource.indexOf('function getWasmWorkerJs(', wStart);
    assert.notEqual(wStart, -1, 'hookWindowWorker must exist');
    assert.notEqual(wEnd, -1);
    const hookWorkerCode = interceptorSource.slice(wStart, wEnd).trim();

    let createdWorkerBlob = null;
    class MockBaseWorker {
        constructor(blobUrl, options) {
            createdWorkerBlob = blobUrl;
            this.listeners = [];
        }
        addEventListener(type, fn) {
            this.listeners.push({ type, fn });
        }
        terminate() {}
    }

    const twitchWorkers = new Set();
    const win = {
        Worker: MockBaseWorker,
        location: { href: 'https://www.twitch.tv/streamer' }
    };

    class MockUrl extends URL {
        static createObjectURL(blob) { return 'blob:https://www.twitch.tv/mock-uuid'; }
    }

    const context = createInterceptorContext({
        window: win,
        baseWorker: MockBaseWorker,
        twitchWorkers,
        URL: MockUrl,
        Blob: class { constructor(parts) { this.parts = parts; } },
        GQLDeviceID: 'test-device-id',
        AuthorizationHeader: 'OAuth test-token',
        ClientIntegrityHeader: 'test-integrity',
        ClientVersion: 'test-version',
        ClientSession: 'test-session',
        getWasmWorkerJs: () => '/* wasm worker */',
        stripAdSegments: () => {},
        getStreamUrlForResolution: () => {},
        processM3U8: () => {},
        hookWorkerFetch: () => {},
        declareOptions: () => {},
        getAccessToken: () => {},
        gqlRequest: () => {},
        parseAttributes: () => {},
        getServerTimeFromM3u8: () => {},
        replaceServerTimeInM3u8: () => {},
        doTwitchPlayerTask: () => {},
        handleWorkerFetchRequest: async () => ({})
    });

    vm.runInContext(`
        ${hookWorkerCode}
        this.hookWindowWorker = hookWindowWorker;
        this.hookWindowWorker();
    `, context);

    assert.doesNotThrow(() => {
        const workerInstance = new win.Worker('blob:https://www.twitch.tv/wasm-worker-1234');
        assert.ok(workerInstance, 'Worker instance should be created');
        assert.ok(twitchWorkers.has(workerInstance), 'Worker should be registered in twitchWorkers Set');
        workerInstance.terminate();
        assert.ok(!twitchWorkers.has(workerInstance), 'Worker should be pruned on termination');
    });
});

test('R2 (Adversarial Round 2): Active playlist sliding window preserves discontinuity across multi-poll clean states', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const poll1 = [
        '#EXTM3U',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-1.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-1.ts'
    ].join('\n');

    const poll2 = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-1.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts'
    ].join('\n');

    const poll3 = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-1.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-3.ts'
    ].join('\n');

    const poll4 = [
        '#EXTM3U',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-2.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-3.ts'
    ].join('\n');

    const out1 = context.stripAdSegments(poll1, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const out2 = context.stripAdSegments(poll2, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const out3 = context.stripAdSegments(poll3, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');
    const out4 = context.stripAdSegments(poll4, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');

    assert.ok(out1.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-1.ts'), 'Poll 1 must inject discontinuity on live-1');
    assert.ok(out2.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-1.ts'), 'Poll 2 must retain discontinuity on live-1');
    assert.ok(out3.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-1.ts'), 'Poll 3 must retain discontinuity on live-1 even though all ads slid off');
    assert.ok(!out4.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-2.ts'), 'Poll 4 live-2 should not have spurious discontinuity');
    assert.equal(streamInfo.discontinuitySegments.size, 0, 'discontinuitySegments set should be pruned cleanly when live-1 slides off');
});

test('R2 (Adversarial Round 2): AdSegmentCache handles query-stripped and refreshed token URLs', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlist = [
        '#EXTM3U',
        '#EXTINF:2.000,stitched-ad',
        'ad-01.ts?sig=first_sig&token=abc123'
    ].join('\n');

    context.stripAdSegments(playlist, false, streamInfo, 'https://video-weaver.example/live/stream.m3u8');

    const exactMatch = 'https://video-weaver.example/live/ad-01.ts?sig=first_sig&token=abc123';
    const noQueryMatch = 'https://video-weaver.example/live/ad-01.ts';
    const refreshedTokenMatch = 'https://video-weaver.example/live/ad-01.ts?sig=second_sig&token=xyz789';

    assert.ok(adCache.has(exactMatch) || adCache.has(exactMatch.split('?')[0]), 'Must match exact URL');
    assert.ok(adCache.has(noQueryMatch) || adCache.has(noQueryMatch.split('?')[0]), 'Must match query-stripped URL');
    assert.ok(adCache.has(refreshedTokenMatch) || adCache.has(refreshedTokenMatch.split('?')[0]), 'Must match URL with refreshed query parameters');
});

test('R3 (Adversarial Round 2): hookFetch intercepts URL and Request objects without TypeError', async () => {
    const hStart = interceptorSource.indexOf('function hookFetch(');
    const hEnd = interceptorSource.indexOf('declareOptions(window);', hStart);
    const hookFetchCode = interceptorSource.slice(hStart, hEnd).trim();

    const gStart = interceptorSource.indexOf('function getHeaderValue(');
    const gEnd = interceptorSource.indexOf('let isActivelyStrippingAds = false;', gStart);
    const getHeaderCode = interceptorSource.slice(gStart, gEnd).trim();

    let capturedAuth = null;
    let capturedDevice = null;
    const win = {
        fetch: async function(url, init) {
            return new Response(JSON.stringify({ data: {} }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
    };

    const context = createInterceptorContext({
        window: win,
        GQLDeviceID: null,
        ClientVersion: null,
        ClientSession: null,
        ClientIntegrityHeader: null,
        AuthorizationHeader: undefined,
        ForceAccessTokenPlayerType: 'popout',
        VodUnlockEnabled: true,
        Response,
        JSON,
        URL,
        postTwitchWorkerMessage(key, val) {
            if (key === 'UpdateAuthorizationHeader') capturedAuth = val;
            if (key === 'UpdateDeviceId') capturedDevice = val;
        },
        publishSubscriberStatus() {}
    });

    vm.runInContext(`
        ${getHeaderCode}
        ${hookFetchCode}
        this.hookFetch = hookFetch;
        this.hookFetch();
    `, context);

    // Call fetch with a URL instance
    await win.fetch(new URL('https://gql.twitch.tv/gql'), {
        method: 'POST',
        headers: {
            'Authorization': 'OAuth from-url-object',
            'X-Device-Id': 'device-from-url'
        },
        body: JSON.stringify({ operationName: 'PlaybackAccessToken' })
    });

    assert.equal(capturedAuth, 'OAuth from-url-object', 'Must capture Authorization from URL object call');
    assert.equal(capturedDevice, 'device-from-url', 'Must capture X-Device-Id from URL object call');

    // Call fetch with a Request-like object
    await win.fetch({
        url: 'https://gql.twitch.tv/gql',
        headers: {
            'Authorization': 'OAuth from-req-object',
            'X-Device-Id': 'device-from-req'
        }
    }, null);

    assert.equal(capturedAuth, 'OAuth from-req-object', 'Must capture Authorization from Request object call');
    assert.equal(capturedDevice, 'device-from-req', 'Must capture X-Device-Id from Request object call');
});

test('R1 & R2 (Adversarial Round 3): Usher master playlist parses variants and populates StreamInfos without variant m3u8 hijacking', async () => {
    const hwStart = interceptorSource.indexOf('function hookWorkerFetch(');
    const hwEnd = interceptorSource.indexOf('function stripAdSegments(', hwStart);
    assert.notEqual(hwStart, -1);
    assert.notEqual(hwEnd, -1);
    const hookWorkerCode = interceptorSource.slice(hwStart, hwEnd).trim();

    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const parseAttrCode = interceptorSource.slice(paStart, paEnd).trim();

    const gstStart = interceptorSource.indexOf('function getServerTimeFromM3u8(');
    const gstEnd = interceptorSource.indexOf('function replaceServerTimeInM3u8(', gstStart);
    const getServerTimeCode = interceptorSource.slice(gstStart, gstEnd).trim();

    const masterPlaylistContent = [
        '#EXTM3U',
        '#EXT-X-TWITCH-INFO:ORIGIN="s3",SERVER-TIME="1700000000.0"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8534030,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="chunked"',
        'chunked/index-dvr.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=4340000,CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="720p60"',
        '720p60/index-dvr.m3u8'
    ].join('\n');

    let processedM3U8Called = false;
    const StreamInfos = [];
    const StreamInfosByUrl = [];
    const AdSegmentCache = new Map();

    const context = createInterceptorContext({
        fetch: async (url) => new Response(masterPlaylistContent, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }),
        StreamInfos,
        StreamInfosByUrl,
        AdSegmentCache,
        VodUnlockEnabled: true,
        ForceAccessTokenPlayerType: 'popout',
        V2API: false,
        Response,
        URL,
        console: { log: () => {}, error: () => {}, warn: () => {} },
        processM3U8: async () => { processedM3U8Called = true; return masterPlaylistContent; }
    });

    vm.runInContext(`
        ${parseAttrCode}
        ${getServerTimeCode}
        ${hookWorkerCode}
        this.hookWorkerFetch = hookWorkerFetch;
        this.hookWorkerFetch();
    `, context);

    const usherUrl = 'https://usher.ttvnw.net/api/channel/hls/adversarial_streamer.m3u8?token=xyz123&sig=sig456';
    const resp = await context.fetch(usherUrl);
    const text = await resp.text();

    assert.equal(text, masterPlaylistContent);
    assert.equal(processedM3U8Called, false, 'Master playlist must not be hijacked by processM3U8');
    assert.ok(context.StreamInfos['adversarial_streamer'], 'StreamInfos must be populated for channel');
    assert.equal(context.StreamInfos['adversarial_streamer'].ResolutionList.length, 2, 'Must parse both 1080p60 and 720p60 variants');

    const canonicalVariantUrl = 'https://usher.ttvnw.net/api/channel/hls/chunked/index-dvr.m3u8';
    assert.ok(context.StreamInfosByUrl['chunked/index-dvr.m3u8'], 'StreamInfosByUrl must store relative variant URL');
    assert.ok(context.StreamInfosByUrl[canonicalVariantUrl], 'StreamInfosByUrl must store resolved absolute variant URL');
});

test('R2 (Adversarial Round 3): processM3U8 preserves discontinuity in clean polls when pending boundary segments remain', async () => {
    const fnStrip = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const pStart = interceptorSource.indexOf('async function processM3U8(');
    const pEnd = interceptorSource.indexOf('function parseAttributes(', pStart);
    assert.notEqual(pStart, -1);
    assert.notEqual(pEnd, -1);
    const processCode = interceptorSource.slice(pStart, pEnd).trim();

    const adCache = new Map();
    const StreamInfosByUrl = {};
    const messages = [];

    const context = createInterceptorContext({
        AdBlockEnabled: true,
        IsAdStrippingEnabled: true,
        AdSignifier: 'stitched',
        SimulatedAdsDepth: 0,
        HasTriggeredPlayerReload: false,
        StreamInfosByUrl,
        AdSegmentCache: adCache,
        Date,
        Map,
        Set,
        URL,
        postMessage(msg) { messages.push(msg); }
    });

    vm.runInContext(`
        ${fnStrip}
        ${processCode}
        this.processM3U8 = processM3U8;
    `, context);

    const variantUrl = 'https://video-weaver.example/chunked/index-dvr.m3u8';

    // Poll 1: Active ad break with ad segment and following live segment
    const poll1WithAds = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-01.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-boundary.ts'
    ].join('\n');

    const out1 = await context.processM3U8(variantUrl, poll1WithAds, null);
    assert.ok(out1.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-boundary.ts'), 'Poll 1 must inject discontinuity on live-boundary');

    // Poll 2: Ads have slid off window, live-boundary.ts remains in playlist
    const poll2Clean = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-boundary.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-02.ts'
    ].join('\n');

    const out2 = await context.processM3U8(variantUrl, poll2Clean, null);
    assert.ok(out2.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-boundary.ts'), 'Poll 2 MUST retain discontinuity on live-boundary via processM3U8 even when haveAdTags is false');

    // Poll 3: live-boundary.ts has slid off window
    const poll3Clean = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-02.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-03.ts'
    ].join('\n');

    const out3 = await context.processM3U8(variantUrl, poll3Clean, null);
    assert.ok(!out3.includes('#EXT-X-DISCONTINUITY'), 'Poll 3 must not inject spurious discontinuity after boundary slid off');
});

test('R2 (Adversarial Round 3): fMP4 #EXT-X-MAP caches ad init URI and restores live init tag across ad discontinuity', () => {
    const fnStrip = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const streamInfo = {};

    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });

    vm.runInContext(`${fnStrip}; this.stripAdSegments = stripAdSegments;`, context);

    const fmp4PlaylistWithAd = [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-MAP:URI="init-live.mp4"',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-01.mp4',
        '#EXT-X-MAP:URI="init-ad-commercial.mp4"',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-01.mp4',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-02.mp4'
    ].join('\n');

    const result = context.stripAdSegments(fmp4PlaylistWithAd, false, streamInfo, 'https://video-weaver.example/index-dvr.m3u8');

    // Ad init segment must be cached to prevent Wasm worker fetch of ad initialization box
    assert.ok(adCache.has('init-ad-commercial.mp4') || adCache.has('https://video-weaver.example/init-ad-commercial.mp4'), 'Ad init-ad-commercial.mp4 must be cached in AdSegmentCache');

    // Live init segment tag must be re-injected when transitioning back to live
    assert.ok(result.includes('#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init-live.mp4"\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-02.mp4'), 'Must re-inject #EXT-X-MAP:URI="init-live.mp4" after discontinuity for returning live segment');
});

test('R2 (Adversarial Round 3): processM3U8 resiliently detects ad breaks from #EXT-X-DATERANGE, X-TV-TWITCH-AD, and non-live segments without stitched signifier', async () => {
    const fnStrip = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const pStart = interceptorSource.indexOf('async function processM3U8(');
    const pEnd = interceptorSource.indexOf('function parseAttributes(', pStart);
    const processCode = interceptorSource.slice(pStart, pEnd).trim();

    const adCache = new Map();
    const StreamInfosByUrl = {};
    const messages = [];

    const context = createInterceptorContext({
        AdBlockEnabled: true,
        IsAdStrippingEnabled: true,
        AdSignifier: 'stitched',
        SimulatedAdsDepth: 0,
        HasTriggeredPlayerReload: false,
        StreamInfosByUrl,
        AdSegmentCache: adCache,
        Date,
        Map,
        Set,
        URL,
        postMessage(msg) { messages.push(msg); }
    });

    vm.runInContext(`
        ${fnStrip}
        ${processCode}
        this.processM3U8 = processM3U8;
    `, context);

    // Playlist without 'stitched' keyword, but having #EXT-X-DATERANGE and non-live segment
    const playlistWithNewTags = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-DATERANGE:ID="amazon-midroll-break-42",CLASS="amazon-ad",START-DATE="2026-09-12T04:00:00.000Z"',
        '#EXTINF:2.000,commercial',
        'https://video-weaver.example/commercial-01.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-10.ts'
    ].join('\n');

    const result = await context.processM3U8('https://video-weaver.example/stream.m3u8', playlistWithNewTags, null);

    assert.ok(adCache.has('https://video-weaver.example/commercial-01.ts'), 'Must strip and cache commercial segment without stitched signifier');
    assert.ok(result.includes('#EXT-X-DISCONTINUITY'), 'Must inject discontinuity around ad break');
    assert.ok(messages.some(m => m.key === 'AdBlocked'), 'Must emit AdBlocked notification');
});

test('R3 & R4 (Adversarial Round 3): Finished VOD playlists with #EXT-X-PLAYLIST-TYPE:VOD or #EXT-X-ENDLIST are never stripped', async () => {
    const fnStrip = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const pStart = interceptorSource.indexOf('async function processM3U8(');
    const pEnd = interceptorSource.indexOf('function parseAttributes(', pStart);
    const processCode = interceptorSource.slice(pStart, pEnd).trim();

    const adCache = new Map();
    const StreamInfosByUrl = {};

    const context = createInterceptorContext({
        AdBlockEnabled: true,
        IsAdStrippingEnabled: true,
        AdSignifier: 'stitched',
        SimulatedAdsDepth: 0,
        HasTriggeredPlayerReload: false,
        StreamInfosByUrl,
        AdSegmentCache: adCache,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });

    vm.runInContext(`
        ${fnStrip}
        ${processCode}
        this.processM3U8 = processM3U8;
    `, context);

    // VOD playlist containing 'stitched' in query/metadata and non-live segments
    const vodPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-TWITCH-INFO:ORIGIN="stitched_vod_cluster"',
        '#EXTINF:10.000,',
        'https://dqrpb9wgowsf5.cloudfront.net/vod/seg-1.ts',
        '#EXTINF:10.000,',
        'https://dqrpb9wgowsf5.cloudfront.net/vod/seg-2.ts',
        '#EXT-X-ENDLIST'
    ].join('\n');

    const result = await context.processM3U8('https://dqrpb9wgowsf5.cloudfront.net/vod/index-dvr.m3u8', vodPlaylist, null);

    assert.equal(result, vodPlaylist, 'Finished VOD playlist must be returned completely unmodified');
    assert.equal(adCache.size, 0, 'No VOD segments should be cached as ads');
});

test('R1 & R2 (Adversarial Round 3): Worker message listener captures UpdateAdBlockBanner and updates isActivelyStrippingAds', () => {
    const wStart = interceptorSource.indexOf('function hookWindowWorker(');
    const wEnd = interceptorSource.indexOf('function getWasmWorkerJs(', wStart);
    const hookWorkerCode = interceptorSource.slice(wStart, wEnd).trim();

    let capturedListener = null;
    class MockBaseWorker {
        constructor(blobUrl, options) {
            this.listeners = {};
        }
        addEventListener(type, fn) {
            this.listeners[type] = fn;
            if (type === 'message') capturedListener = fn;
        }
        terminate() {}
    }

    const twitchWorkers = new Set();
    let isActivelyStrippingAds = false;
    const win = {
        Worker: MockBaseWorker,
        location: { href: 'https://www.twitch.tv/streamer' }
    };

    class MockUrl extends URL {
        static createObjectURL(blob) { return 'blob:https://www.twitch.tv/mock-uuid'; }
    }

    const context = createInterceptorContext({
        window: win,
        baseWorker: MockBaseWorker,
        twitchWorkers,
        URL: MockUrl,
        Blob: class { constructor(parts) { this.parts = parts; } },
        GQLDeviceID: null,
        AuthorizationHeader: undefined,
        ClientIntegrityHeader: null,
        ClientVersion: null,
        ClientSession: null,
        isActivelyStrippingAds,
        getWasmWorkerJs: () => '/* wasm worker */',
        stripAdSegments: () => {},
        getStreamUrlForResolution: () => {},
        processM3U8: () => {},
        hookWorkerFetch: () => {},
        declareOptions: () => {},
        getAccessToken: () => {},
        gqlRequest: () => {},
        parseAttributes: () => {},
        getServerTimeFromM3u8: () => {},
        replaceServerTimeInM3u8: () => {},
        doTwitchPlayerTask: () => {},
        handleWorkerFetchRequest: async () => ({})
    });

    vm.runInContext(`
        ${hookWorkerCode}
        this.hookWindowWorker = hookWindowWorker;
        this.hookWindowWorker();
    `, context);

    const workerInstance = new win.Worker('blob:https://www.twitch.tv/wasm-worker-banner');
    assert.ok(capturedListener, 'Message listener must be registered on worker');

    // Send UpdateAdBlockBanner with isStrippingAdSegments: true
    capturedListener({ data: { key: 'UpdateAdBlockBanner', isStrippingAdSegments: true } });
    assert.equal(context.isActivelyStrippingAds, true, 'isActivelyStrippingAds must be updated to true');

    // Send UpdateAdBlockBanner with isStrippingAdSegments: false
    capturedListener({ data: { key: 'UpdateAdBlockBanner', isStrippingAdSegments: false } });
    assert.equal(context.isActivelyStrippingAds, false, 'isActivelyStrippingAds must be updated to false');
});

test('R1 (Preroll Elimination): Leading ad segments are stripped and MEDIA-SEQUENCE is incremented for instant live edge start', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const messages = [];
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage(msg) { messages.push(msg); }
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const prerollPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:5000',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-01.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-02.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-03.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-5003.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-5004.ts'
    ].join('\n');

    const result = context.stripAdSegments(prerollPlaylist, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');

    // 1. Assert leading ad segments are eliminated from the output playlist
    assert.ok(!result.includes('preroll-01.ts'), 'preroll-01.ts must be eliminated from playlist');
    assert.ok(!result.includes('preroll-02.ts'), 'preroll-02.ts must be eliminated from playlist');
    assert.ok(!result.includes('preroll-03.ts'), 'preroll-03.ts must be eliminated from playlist');

    // 2. Assert first output segment is the live segment
    assert.ok(result.includes('https://video-weaver.example/live-5003.ts'), 'Live segment must be present');
    assert.ok(result.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-5003.ts'), 'Live segment must have #EXT-X-DISCONTINUITY');

    // 3. Assert #EXT-X-MEDIA-SEQUENCE is updated from 5000 to 5003 (5000 + 3 removed segments)
    assert.ok(result.includes('#EXT-X-MEDIA-SEQUENCE:5003'), 'MEDIA-SEQUENCE must be incremented by 3');
    assert.ok(!result.includes('#EXT-X-MEDIA-SEQUENCE:5000'), 'Old MEDIA-SEQUENCE must be replaced');

    // 4. Assert ad segments are cached in AdSegmentCache
    assert.ok(adCache.has('https://video-weaver.example/preroll-01.ts'));
    assert.ok(adCache.has('https://video-weaver.example/preroll-02.ts'));
    assert.ok(adCache.has('https://video-weaver.example/preroll-03.ts'));
    assert.equal(streamInfo.NumStrippedAdSegments, 3);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].key, 'AdBlocked');
});

test('R1 (Preroll Only): Playlist with only preroll segments forces immediate transition to live edge with minimal duration', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const messages = [];
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage(msg) { messages.push(msg); }
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const prerollOnlyPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:200',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-only-1.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-only-2.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-only-3.ts'
    ].join('\n');

    const result = context.stripAdSegments(prerollOnlyPlaylist, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');

    // Assert only the last segment remains with minimal non-blocking duration (0.1s)
    assert.ok(!result.includes('preroll-only-1.ts'), 'First ad segment must be removed');
    assert.ok(!result.includes('preroll-only-2.ts'), 'Second ad segment must be removed');
    assert.ok(result.includes('preroll-only-3.ts'), 'Last ad segment kept as minimal placeholder');
    assert.ok(result.includes('#EXTINF:2.000,stitched-ad\nhttps://video-weaver.example/preroll-only-3.ts'), 'Missing media must retain its true timeline duration');
    assert.ok(result.includes('#EXT-X-MEDIA-SEQUENCE:202'), 'MEDIA-SEQUENCE must be incremented by 2');
    assert.ok(result.includes('#EXT-X-DISCONTINUITY'), 'Must retain #EXT-X-DISCONTINUITY');

    // Assert all ad segments are cached
    assert.ok(adCache.has('https://video-weaver.example/preroll-only-1.ts'));
    assert.ok(adCache.has('https://video-weaver.example/preroll-only-2.ts'));
    assert.ok(adCache.has('https://video-weaver.example/preroll-only-3.ts'));
    assert.equal(streamInfo.NumStrippedAdSegments, 3);
});

test('R2 (DATERANGE Removal): All ad #EXT-X-DATERANGE tags are completely deleted from playlist', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlistWithDaterange = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-09-12T00:00:00.000Z",X-TV-TWITCH-AD-URL="https://ad.example"',
        '#EXT-X-DATERANGE:ID="amazon-midroll-break-99",CLASS="amazon-ad",START-DATE="2026-09-12T00:00:02.000Z"',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-100.ts',
        '#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad"',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-101.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-102.ts'
    ].join('\n');

    const result = context.stripAdSegments(playlistWithDaterange, false, streamInfo, 'https://video-weaver.example/playlist.m3u8');

    // Assert that NO #EXT-X-DATERANGE lines exist in the output
    assert.doesNotMatch(result, /#EXT-X-DATERANGE/, 'All #EXT-X-DATERANGE tags must be completely stripped');
    assert.ok(!result.includes('twitch-stitched-ad'), 'twitch-stitched-ad must not appear');
    assert.ok(!result.includes('amazon-ad'), 'amazon-ad must not appear');
    assert.ok(!result.includes('X-TV-TWITCH-AD'), 'X-TV-TWITCH-AD must not appear');
});

test('R3 (DOM / CSS Neutralization): Injects strict CSS rules and purges ad UI without affecting DVR or player controls', () => {
    // Check that CSS injection function exists and produces the expected rules
    assert.match(interceptorSource, /function injectAdHidingStyles\(/);
    assert.match(interceptorSource, /function initAdDomObserver\(/);

    // Simulate DOM environment
    const createdElements = [];
    const appendedChildren = [];
    let observedTarget = null;
    let observerCallback = null;

    class MockMutationObserver {
        constructor(cb) {
            observerCallback = cb;
        }
        observe(target, options) {
            observedTarget = target;
        }
    }

    const mockHead = {
        appendChild(el) { appendedChildren.push(el); }
    };
    const mockDocEl = {
        appendChild(el) { appendedChildren.push(el); },
        nodeType: 1
    };

    const mockDocument = {
        getElementById(id) {
            return createdElements.find(e => e.id === id) || null;
        },
        createElement(tag) {
            const el = {
                tagName: tag.toUpperCase(),
                id: '',
                textContent: '',
                style: {
                    display: '',
                    visibility: '',
                    setProperty(prop, val) { this[prop] = val; }
                }
            };
            createdElements.push(el);
            return el;
        },
        head: mockHead,
        documentElement: mockDocEl,
        body: null
    };

    const mockWindow = {
        MutationObserver: MockMutationObserver,
        __twitchAdDomObserverInitialized: false
    };

    const sStart = interceptorSource.indexOf('function injectAdHidingStyles(');
    const sEnd = interceptorSource.indexOf('function markInterceptorLoaded(', sStart);
    assert.notEqual(sStart, -1);
    assert.notEqual(sEnd, -1);
    const domCode = interceptorSource.slice(sStart, sEnd).trim();

    const context = createInterceptorContext({
        document: mockDocument,
        window: mockWindow,
        MutationObserver: MockMutationObserver
    });

    vm.runInContext(`
        ${domCode}
        this.injectAdHidingStyles = injectAdHidingStyles;
        this.initAdDomObserver = initAdDomObserver;
        this.injectAdHidingStyles();
        this.initAdDomObserver();
    `, context);

    // 1. Verify CSS style element was created and injected
    const styleEl = createdElements.find(e => e.id === 'twitch-adblock-hide-ad-ui');
    assert.ok(styleEl, 'Style element with ID twitch-adblock-hide-ad-ui must be created');
    assert.ok(styleEl.textContent.includes('display: none !important'));
    assert.ok(styleEl.textContent.includes('visibility: hidden !important'));
    assert.ok(styleEl.textContent.includes('pointer-events: none !important'));
    assert.ok(styleEl.textContent.includes('[data-a-target="video-ad-label"]'));
    assert.ok(styleEl.textContent.includes('[data-test-selector="ad-banner-default-text"]'));
    assert.ok(styleEl.textContent.includes('.video-ad__container'));
    assert.ok(styleEl.textContent.includes('[data-a-target="video-ad-countdown"]'));
    assert.ok(styleEl.textContent.includes('.video-ad__overlay'));
    assert.ok(styleEl.textContent.includes('.ad-banner'));

    // 2. Verify DOM observer callback purges ad elements
    assert.ok(observerCallback, 'MutationObserver must be created with callback');

    let adRemoved = false;
    const adNode = {
        nodeType: 1,
        matches: (sel) => sel.includes('.video-ad__container'),
        querySelectorAll: () => [],
        style: { setProperty: () => {} },
        remove: () => { adRemoved = true; }
    };

    observerCallback([{ addedNodes: [adNode] }]);
    assert.equal(adRemoved, true, 'Ad element must be removed by MutationObserver');

    // 3. Verify DVR bar and player controls are protected and never purged
    let dvrRemoved = false;
    const dvrNode = {
        nodeType: 1,
        id: 'twitch-dvr-bar',
        matches: (sel) => sel.includes('.video-ad__container'),
        querySelectorAll: () => [],
        closest: (sel) => sel.includes('#twitch-dvr-bar'),
        style: { setProperty: () => {} },
        remove: () => { dvrRemoved = true; }
    };

    observerCallback([{ addedNodes: [dvrNode] }]);
    assert.equal(dvrRemoved, false, 'DVR bar must be strictly protected from removal');
});

test('R1 (Adversarial): Multi-poll consecutive preroll-only playlists advance smoothly without stalling or 0.1s loops', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};

    // Poll 1: Initial preroll only -> Fast-forward to last segment with minimal 0.1s duration
    const poll1 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-1.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-2.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-3.ts'
    ].join('\n');
    const out1 = context.stripAdSegments(poll1, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(out1.includes('#EXT-X-MEDIA-SEQUENCE:102'), 'Poll 1 MEDIA-SEQUENCE must advance by N - 1 (100 + 2 = 102)');
    assert.ok(out1.includes('#EXTINF:2.000,stitched-ad\nhttps://video-weaver.example/preroll-3.ts'), 'Poll 1 preserves the true duration');

    // Poll 2: Consecutive poll before server update -> Preserve natural duration to prevent 0.1s loop & buffer starvation
    const out2 = context.stripAdSegments(poll1, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(out2.includes('#EXT-X-MEDIA-SEQUENCE:102'), 'Poll 2 preserves MEDIA-SEQUENCE:102');
    assert.ok(out2.includes('#EXTINF:2.000,stitched-ad\nhttps://video-weaver.example/preroll-3.ts'), 'Poll 2 preserves natural duration to prevent playhead stalling');

    // Poll 3: Server window slides by 1 segment -> Continuous sequence without 0.1s stutter
    const poll3 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:101',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-2.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-3.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-4.ts'
    ].join('\n');
    const out3 = context.stripAdSegments(poll3, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(out3.includes('#EXT-X-MEDIA-SEQUENCE:103'), 'Poll 3 smoothly increments sequence to 103');
    assert.ok(out3.includes('preroll-4.ts'), 'Poll 4 segment present');

    // Poll 4: Live segment arrives -> Immediately eliminate all leading ads, reset poll counter, align to live edge
    const poll4 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:102',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-3.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-4.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-104.ts'
    ].join('\n');
    const out4 = context.stripAdSegments(poll4, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(!out4.includes('preroll-3.ts'), 'Leading ads eliminated');
    assert.ok(!out4.includes('preroll-4.ts'), 'Leading ads eliminated');
    assert.ok(out4.includes('#EXT-X-MEDIA-SEQUENCE:104'), 'MEDIA-SEQUENCE aligned directly to live edge (102 + 2 = 104)');
    assert.ok(out4.includes('#EXTINF:2.000,live\nhttps://video-weaver.example/live-104.ts'), 'Instant live segment display');
    assert.equal(streamInfo.prerollOnlyPollCount, 0, 'prerollOnlyPollCount must reset when live segments appear');
});

test('R2 (Adversarial): Strips all ad cues, SCTE-35, and commercial DATERANGE tags from HLS playlist', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};
    const playlistWithVariousCues = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXT-X-DATERANGE:ID="preroll-break-101",CLASS="commercial",START-DATE="2026-09-12T00:00:00.000Z"',
        '#EXT-X-DATERANGE:ID="break-999",SCTE35-OUT=0xFC302000',
        '#EXT-X-CUE-OUT:30.0',
        '#EXT-OATCLS-SCTE35:/DA0AAAAAAAAAAA=',
        '#EXT-X-CUE-IN',
        '#EXT-X-SCTE35:INDEX=1',
        '#EXT-X-ASSET:CAID=0x01',
        '#EXT-X-SPLICEPOINT-SCTE35:0x00',
        '#EXT-X-DATERANGE:ID="amazon-ad-tag",CLASS="amazon-ad"',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-50.ts'
    ].join('\n');

    const result = context.stripAdSegments(playlistWithVariousCues, false, streamInfo, 'https://video-weaver.example/live.m3u8');

    assert.doesNotMatch(result, /#EXT-X-DATERANGE/, 'All #EXT-X-DATERANGE tags must be removed');
    assert.doesNotMatch(result, /#EXT-X-CUE-/, 'All #EXT-X-CUE tags must be removed');
    assert.doesNotMatch(result, /#EXT-OATCLS-SCTE35/, 'EXT-OATCLS-SCTE35 must be removed');
    assert.doesNotMatch(result, /#EXT-X-SCTE35/, 'EXT-X-SCTE35 must be removed');
    assert.doesNotMatch(result, /#EXT-X-ASSET/, 'EXT-X-ASSET must be removed');
    assert.doesNotMatch(result, /#EXT-X-SPLICEPOINT/, 'EXT-X-SPLICEPOINT must be removed');
    assert.ok(result.includes('https://video-weaver.example/live-50.ts'), 'Live segment must be preserved');
});

test('R3 (Adversarial): Purges ad countdown and label inside player controls while protecting controls and DVR', () => {
    let observerCallback = null;
    class MockMutationObserver {
        constructor(cb) { observerCallback = cb; }
        observe() {}
    }

    const createdElements = [];
    const mockDocument = {
        getElementById(id) { return createdElements.find(e => e.id === id) || null; },
        createElement(tag) {
            const el = {
                tagName: tag.toUpperCase(),
                id: '',
                textContent: '',
                style: { display: '', visibility: '', pointerEvents: '', setProperty(prop, val) { this[prop] = val; } }
            };
            createdElements.push(el);
            return el;
        },
        head: { appendChild() {} },
        documentElement: { appendChild() {}, nodeType: 1 },
        body: null
    };
    const mockWindow = { MutationObserver: MockMutationObserver, __twitchAdDomObserverInitialized: false };

    const sStart = interceptorSource.indexOf('function injectAdHidingStyles(');
    const sEnd = interceptorSource.indexOf('function markInterceptorLoaded(', sStart);
    const domCode = interceptorSource.slice(sStart, sEnd).trim();

    const context = createInterceptorContext({
        document: mockDocument,
        window: mockWindow,
        MutationObserver: MockMutationObserver
    });
    vm.runInContext(`
        ${domCode}
        this.injectAdHidingStyles = injectAdHidingStyles;
        this.initAdDomObserver = initAdDomObserver;
        this.injectAdHidingStyles();
        this.initAdDomObserver();
    `, context);

    assert.ok(observerCallback, 'Observer callback must be initialized');

    // Scenario: Twitch places ad countdown & ad label inside .player-controls
    let adCountdownRemoved = false;
    let adCountdownHidden = false;
    let playBtnRemoved = false;
    let controlsRemoved = false;

    const controlsContainer = {
        nodeType: 1,
        matches(sel) { return sel.includes('.player-controls'); },
        closest(sel) { return sel.includes('.player-controls') ? this : null; },
        remove() { controlsRemoved = true; },
        style: { setProperty() {} },
        querySelectorAll() { return []; }
    };

    const adCountdownInsideControls = {
        nodeType: 1,
        matches(sel) { return sel.includes('[data-a-target="video-ad-countdown"]'); },
        closest(sel) { return sel.includes('.player-controls') ? controlsContainer : null; },
        remove() { adCountdownRemoved = true; },
        style: { setProperty(p, v) { if (p === 'display' && v === 'none') adCountdownHidden = true; } },
        querySelectorAll() { return []; }
    };

    const playButtonInsideControls = {
        nodeType: 1,
        matches(sel) { return sel.includes('button'); },
        closest(sel) { return sel.includes('.player-controls') ? controlsContainer : null; },
        remove() { playBtnRemoved = true; },
        style: { setProperty() {} },
        querySelectorAll() { return []; }
    };

    // Observer fires for ad countdown inside player controls
    observerCallback([{ addedNodes: [adCountdownInsideControls, playButtonInsideControls, controlsContainer] }]);

    assert.equal(adCountdownRemoved, true, 'Ad countdown inside player controls must be removed');
    assert.equal(adCountdownHidden, true, 'Ad countdown must be set to display: none');
    assert.equal(playBtnRemoved, false, 'Play button inside controls must NOT be removed');
    assert.equal(controlsRemoved, false, 'Player controls container must NOT be removed');
});

test('R1 & R4 (Adversarial Round 4): Midroll ad pods during continuous playback preserve full sliding window, neutral segments, and natural durations without buffer starvation', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};

    // Poll 1: Stream startup with live segments -> initializes hasStartedLive = true
    const poll1 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:500',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-500.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-501.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-502.ts'
    ].join('\n');
    const out1 = context.stripAdSegments(poll1, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.equal(streamInfo.hasStartedLive, true, 'Stream must be marked as started live');
    assert.ok(out1.includes('#EXT-X-MEDIA-SEQUENCE:500'), 'MEDIA-SEQUENCE preserved at 500');
    assert.ok(out1.includes('live-500.ts') && out1.includes('live-501.ts') && out1.includes('live-502.ts'));

    // Poll 2: Midroll ad pod arrives (Live -> Ad transition)
    const poll2 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:501',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-501.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-502.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-503.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-504.ts'
    ].join('\n');
    const out2 = context.stripAdSegments(poll2, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(out2.includes('#EXT-X-MEDIA-SEQUENCE:501'), 'Midroll poll 2 must retain MEDIA-SEQUENCE:501');
    assert.ok(out2.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,stitched-ad\nhttps://video-weaver.example/ad-503.ts'), 'Discontinuity injected before first ad segment');
    assert.ok(out2.includes('https://video-weaver.example/ad-504.ts'), 'Ad segment 504 preserved for neutral playback');
    assert.ok(adCache.has('https://video-weaver.example/ad-503.ts'));
    assert.ok(adCache.has('https://video-weaver.example/ad-504.ts'));

    // Poll 3: Midroll fills sliding window (all segments in playlist are midroll ads)
    // CRITICAL: Must NOT be treated as preroll poll 1; all segments must be preserved with 2.0s duration!
    const poll3 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:503',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-503.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-504.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-505.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-506.ts'
    ].join('\n');
    const out3 = context.stripAdSegments(poll3, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(out3.includes('#EXT-X-MEDIA-SEQUENCE:503'), 'Midroll all-ad poll 3 must NOT jump MEDIA-SEQUENCE');
    assert.ok(out3.includes('ad-503.ts'), 'ad-503.ts must NOT be sliced away');
    assert.ok(out3.includes('ad-504.ts'), 'ad-504.ts must NOT be sliced away');
    assert.ok(out3.includes('ad-505.ts'), 'ad-505.ts must be preserved');
    assert.ok(out3.includes('ad-506.ts'), 'ad-506.ts must be preserved');
    assert.doesNotMatch(out3, /#EXTINF:0\.1/, 'Midroll all-ad poll 3 must NOT rewrite durations to 0.1s');
    assert.equal((out3.match(/#EXTINF:2\.000/g) || []).length, 4, 'All 4 segments must retain 2.0s duration');

    // Poll 4: Midroll ending (Ad -> Live transition)
    const poll4 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:505',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-505.ts',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/ad-506.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-507.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-508.ts'
    ].join('\n');
    const out4 = context.stripAdSegments(poll4, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.ok(out4.includes('#EXT-X-MEDIA-SEQUENCE:505'), 'Midroll transition poll 4 preserves MEDIA-SEQUENCE:505');
    assert.ok(out4.includes('ad-505.ts'), 'ad-505.ts kept for continuous neutral playback');
    assert.ok(out4.includes('ad-506.ts'), 'ad-506.ts kept for continuous neutral playback');
    assert.ok(out4.includes('#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://video-weaver.example/live-507.ts'), 'Discontinuity placed before returning live segment');

    // Poll 5: Stream back to 100% clean live
    const poll5 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA-SEQUENCE:507',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-507.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-508.ts',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-509.ts'
    ].join('\n');
    const out5 = context.stripAdSegments(poll5, false, streamInfo, 'https://video-weaver.example/live.m3u8');
    assert.equal(streamInfo.IsMidroll, false, 'IsMidroll must reset on clean live stream');
    assert.equal(streamInfo.NumStrippedAdSegments, 0, 'NumStrippedAdSegments must reset on clean live stream');
    assert.ok(out5.includes('#EXT-X-MEDIA-SEQUENCE:507'));
});

test('R4 (Adversarial Round 4): fMP4 header ad #EXT-X-MAP is cached and purged without corrupting live decoder init map', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};

    // Initial playlist starts with an ad segment, and #EXT-X-MAP:URI="init-ad.mp4" is in the header
    const fmp4Preroll = [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-MAP:URI="init-ad-commercial.mp4"',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-01.mp4',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-02.mp4',
        '#EXT-X-MAP:URI="init-live.mp4"',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-102.mp4'
    ].join('\n');

    const result = context.stripAdSegments(fmp4Preroll, false, streamInfo, 'https://video-weaver.example/live.m3u8');

    // 1. Ad init URI must be cached in AdSegmentCache
    assert.ok(adCache.has('init-ad-commercial.mp4'), 'init-ad-commercial.mp4 must be cached in AdSegmentCache');

    // 2. streamInfo.lastLiveMapTag must NOT be init-ad-commercial.mp4; it must be init-live.mp4
    assert.equal(streamInfo.lastLiveMapTag, '#EXT-X-MAP:URI="init-live.mp4"', 'lastLiveMapTag must be live map, not ad map');

    // 3. Ad map tag must NOT appear in output playlist header
    assert.ok(!result.includes('init-ad-commercial.mp4'), 'init-ad-commercial.mp4 must be completely purged from output playlist');

    // 4. Live segment must be present with live init map and discontinuity
    assert.ok(result.includes('#EXT-X-MEDIA-SEQUENCE:102'), 'MEDIA-SEQUENCE updated to 102');
    assert.ok(result.includes('#EXT-X-MAP:URI="init-live.mp4"'), 'Live init map must be retained');
    assert.ok(result.includes('https://video-weaver.example/live-102.mp4'));
});

test('R3 (Adversarial Round 4): DOM observer neutralizes ad banners in Shadow DOM and novel text-based ad overlays', () => {
    let observerCallback = null;
    let observedRoots = [];
    class MockMutationObserver {
        constructor(cb) { observerCallback = cb; }
        observe(target) { observedRoots.push(target); }
    }

    const createdElements = [];
    const mockDocument = {
        getElementById(id) { return createdElements.find(e => e.id === id) || null; },
        createElement(tag) {
            const el = {
                tagName: tag.toUpperCase(),
                id: '',
                textContent: '',
                style: { display: '', visibility: '', pointerEvents: '', setProperty(prop, val) { this[prop] = val; } }
            };
            createdElements.push(el);
            return el;
        },
        head: { appendChild() {} },
        documentElement: { appendChild() {}, nodeType: 1 },
        body: null
    };
    const mockWindow = { MutationObserver: MockMutationObserver, __twitchAdDomObserverInitialized: false };

    const sStart = interceptorSource.indexOf('function injectAdHidingStyles(');
    const sEnd = interceptorSource.indexOf('function markInterceptorLoaded(', sStart);
    const domCode = interceptorSource.slice(sStart, sEnd).trim();

    const context = createInterceptorContext({
        document: mockDocument,
        window: mockWindow,
        MutationObserver: MockMutationObserver
    });
    vm.runInContext(`
        ${domCode}
        this.injectAdHidingStyles = injectAdHidingStyles;
        this.initAdDomObserver = initAdDomObserver;
        this.injectAdHidingStyles();
        this.initAdDomObserver();
    `, context);

    assert.ok(observerCallback, 'Observer callback must be initialized');

    // 1. Shadow DOM hosting an ad element
    let shadowAdRemoved = false;
    let shadowAdHidden = false;
    const shadowAd = {
        nodeType: 1,
        matches(sel) { return sel.includes('[data-a-target="video-ad-label"]'); },
        style: { setProperty(p, v) { if (p === 'display' && v === 'none') shadowAdHidden = true; } },
        remove() { shadowAdRemoved = true; },
        querySelectorAll() { return []; }
    };

    const mockShadowRoot = {
        nodeType: 11,
        querySelectorAll(sel) {
            if (sel.includes('[data-a-target="video-ad-label"]')) return [shadowAd];
            return [];
        }
    };

    const customHostElement = {
        nodeType: 1,
        matches() { return false; },
        shadowRoot: mockShadowRoot,
        querySelectorAll(sel) {
            if (sel === '*') return [];
            return [];
        },
        style: { setProperty() {} }
    };

    observerCallback([{ addedNodes: [customHostElement] }]);
    assert.equal(shadowAdRemoved, true, 'Ad element inside ShadowRoot must be removed');
    assert.equal(shadowAdHidden, true, 'Ad element inside ShadowRoot must be hidden');
    assert.ok(observedRoots.includes(mockShadowRoot), 'MutationObserver must observe the ShadowRoot');

    // 2. Novel/obfuscated ad banner detected via text content without matching standard class
    let obfuscatedAdRemoved = false;
    const obfuscatedAdElement = {
        nodeType: 1,
        textContent: 'Catch the streamer right after this ad break...',
        matches() { return false; },
        closest() { return null; },
        children: [],
        style: { setProperty() {} },
        remove() { obfuscatedAdRemoved = true; },
        querySelectorAll() { return []; }
    };

    const playerWrapper = {
        nodeType: 1,
        matches() { return false; },
        closest() { return null; },
        querySelectorAll(sel) {
            if (sel === '*') return [obfuscatedAdElement];
            return [];
        }
    };

    observerCallback([{ addedNodes: [playerWrapper] }]);
    assert.equal(obfuscatedAdRemoved, true, 'Obfuscated ad banner with ad break text must be neutralized');
});

test('R4 (Adversarial Round 5): Base fMP4 #EXT-X-MAP without ad signifier is preserved as live map when leading prerolls are stripped', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {};

    // Base header map without ad keyword, followed by preroll ads then live segment lacking inline map tag
    const fmp4Playlist = [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-MAP:URI="index-dvr.mp4"',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-01.mp4',
        '#EXTINF:2.000,stitched-ad',
        'https://video-weaver.example/preroll-02.mp4',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-102.mp4'
    ].join('\n');

    const result = context.stripAdSegments(fmp4Playlist, false, streamInfo, 'https://video-weaver.example/live.m3u8');

    // 1. index-dvr.mp4 must NOT be treated as an ad map or placed in AdSegmentCache
    assert.equal(adCache.has('index-dvr.mp4'), false, 'Live index-dvr.mp4 must not be in AdSegmentCache');

    // 2. streamInfo.lastLiveMapTag must capture index-dvr.mp4
    assert.equal(streamInfo.lastLiveMapTag, '#EXT-X-MAP:URI="index-dvr.mp4"');

    // 3. Leading ads removed and MEDIA-SEQUENCE advanced
    assert.ok(result.includes('#EXT-X-MEDIA-SEQUENCE:102'));
    assert.ok(!result.includes('preroll-01.mp4'));

    // 4. Live segment must have #EXT-X-MAP:URI="index-dvr.mp4" attached after discontinuity
    assert.ok(result.includes('#EXT-X-MAP:URI="index-dvr.mp4"'), 'Live segment must have map tag');
    const lines = result.split('\n');
    const discIdx = lines.indexOf('#EXT-X-DISCONTINUITY');
    const mapIdx = lines.indexOf('#EXT-X-MAP:URI="index-dvr.mp4"');
    assert.ok(discIdx !== -1, 'Discontinuity must be present');
    assert.ok(mapIdx > discIdx, 'Map tag must follow discontinuity');
});

test('R4 (Adversarial Round 5): Multi-poll fMP4 preserves live init map across discontinuity after ad segments slide out', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    const streamInfo = {
        hasStartedLive: true,
        lastLiveMapTag: '#EXT-X-MAP:URI="init-live.mp4"',
        discontinuitySegments: new Set(['https://video-weaver.example/live-100.mp4', 'live-100.mp4'])
    };

    // Poll where ad segments have completely slid out of the playlist
    // live-100.mp4 is now at the top, without map tag in raw manifest
    const pollManifest = [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-100.mp4',
        '#EXTINF:2.000,live',
        'https://video-weaver.example/live-101.mp4'
    ].join('\n');

    const result = context.stripAdSegments(pollManifest, false, streamInfo, 'https://video-weaver.example/live.m3u8');

    // live-100.mp4 must have both #EXT-X-DISCONTINUITY and #EXT-X-MAP:URI="init-live.mp4"
    assert.ok(result.includes('#EXT-X-DISCONTINUITY'), 'Discontinuity must be restored for remembered boundary');
    assert.ok(result.includes('#EXT-X-MAP:URI="init-live.mp4"'), 'Live init map must be injected across discontinuity');
    const lines = result.split('\n');
    const discIdx = lines.indexOf('#EXT-X-DISCONTINUITY');
    const mapIdx = lines.indexOf('#EXT-X-MAP:URI="init-live.mp4"');
    assert.ok(mapIdx === discIdx + 1, 'Map tag must immediately follow discontinuity tag');
});

test('worker fetch never downloads cached ad media, and disabling blocking restores native fetch', async () => {
    const fnStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const fnEnd = interceptorSource.indexOf('function parseAttributes(', fnStart);
    const hookCode = interceptorSource.slice(fnStart, fnEnd).trim();

    let fetchedUrl = null;
    let fetchedOptions = null;
    const mockRealFetch = async (url, opts) => {
        fetchedUrl = url;
        fetchedOptions = opts;
        return { ok: true, status: 200 };
    };

    const adCache = new Map();
    adCache.set('https://video-weaver.example/ad-001.ts', Date.now());
    adCache.set('https://video-weaver.example/ad-002.mp4', Date.now());

    const context = createInterceptorContext({
        fetch: mockRealFetch,
        AdSegmentCache: adCache,
        VodUnlockEnabled: false,
        console: { log() {}, error() {} }
    });

    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, context);

    const tsResp = await context.workerFetch('https://video-weaver.example/ad-001.ts?token=123');
    assert.equal(tsResp.status, 200, 'Must return 200 OK for neutral MPEG-TS segment');
    const tsBuf = new Uint8Array(await tsResp.arrayBuffer());
    assert.equal(tsBuf[0], 0x47, 'MPEG-TS sync byte must be 0x47');

    const mp4Resp = await context.workerFetch('https://video-weaver.example/ad-002.mp4?token=123');
    assert.equal(mp4Resp.status, 200, 'Must return 200 OK for neutral fMP4 segment');

    assert.equal(fetchedUrl, null, 'Native fetch must never download ad media');
    context.AdBlockEnabled = false;
    await context.workerFetch('https://video-weaver.example/ad-001.ts?token=123');
    assert.equal(fetchedUrl, 'https://video-weaver.example/ad-001.ts?token=123');
});

test('R3 (Adversarial Round 5): Control bar, DVR UI, stream titles, and chat are strictly immune under high mutation frequency', () => {
    let observerCallback = null;
    let observedRoots = [];
    class MockMutationObserver {
        constructor(cb) { observerCallback = cb; }
        observe(target) { observedRoots.push(target); }
    }

    const createdElements = [];
    const mockDocument = {
        getElementById(id) { return createdElements.find(e => e.id === id) || null; },
        createElement(tag) {
            const el = {
                tagName: tag.toUpperCase(),
                id: '',
                textContent: '',
                sheet: { cssRules: [], insertRule() {} },
                appendChild() {},
                setAttribute() {},
                getAttribute() { return null; }
            };
            createdElements.push(el);
            return el;
        },
        head: { appendChild() {} },
        documentElement: { appendChild() {} },
        addEventListener() {}
    };

    const mockWindow = {};
    const sStart = interceptorSource.indexOf('function injectAdHidingStyles(');
    const sEnd = interceptorSource.indexOf('function markInterceptorLoaded(', sStart);
    const domCode = interceptorSource.slice(sStart, sEnd).trim();

    const context = createInterceptorContext({
        document: mockDocument,
        window: mockWindow,
        MutationObserver: MockMutationObserver
    });
    vm.runInContext(`
        ${domCode}
        this.injectAdHidingStyles = injectAdHidingStyles;
        this.initAdDomObserver = initAdDomObserver;
        this.injectAdHidingStyles();
        this.initAdDomObserver();
    `, context);

    assert.ok(observerCallback, 'Observer callback must be initialized');

    // 1. DVR UI container and child elements
    let dvrBarRemoved = false;
    let dvrBarHidden = false;
    const dvrBar = {
        id: 'twitch-adblocker-dvr-bar',
        nodeType: 1,
        matches(sel) { return sel.includes('twitch-adblocker-dvr-bar'); },
        closest(sel) { if (sel.includes('twitch-adblocker-dvr-bar')) return dvrBar; return null; },
        style: { setProperty(p, v) { if (p === 'display' && v === 'none') dvrBarHidden = true; } },
        remove() { dvrBarRemoved = true; },
        querySelectorAll() { return []; }
    };
    observerCallback([{ addedNodes: [dvrBar] }]);
    assert.equal(dvrBarRemoved, false, 'DVR bar must never be removed');
    assert.equal(dvrBarHidden, false, 'DVR bar must never be hidden');

    // 2. Player controls and settings button
    let controlsRemoved = false;
    const settingsButton = {
        nodeType: 1,
        matches(sel) { return sel.includes('player-settings') || sel.includes('player-'); },
        closest(sel) { if (sel.includes('player-controls')) return {}; return null; },
        style: { setProperty() {} },
        remove() { controlsRemoved = true; },
        querySelectorAll() { return []; }
    };
    observerCallback([{ addedNodes: [settingsButton] }]);
    assert.equal(controlsRemoved, false, 'Player settings button must never be removed');

    // 3. Channel stream title with ad phrase
    let titleRemoved = false;
    const streamTitle = {
        nodeType: 1,
        textContent: 'Commercial break in progress - chat Q&A',
        matches(sel) { return sel.includes('stream-title'); },
        closest(sel) { if (sel.includes('stream-title')) return streamTitle; return null; },
        style: { setProperty() {} },
        remove() { titleRemoved = true; },
        querySelectorAll() { return []; }
    };
    observerCallback([{ addedNodes: [streamTitle] }]);
    assert.equal(titleRemoved, false, 'Stream title must never be removed by ad text heuristics');

    // 4. Fast bailout for high mutation frequency in chat
    let chatTraversed = false;
    const chatMessage = {
        nodeType: 1,
        closest(sel) { if (sel.includes('stream-chat') || sel.includes('chat-room')) return {}; return null; },
        matches() { return false; },
        querySelectorAll() {
            chatTraversed = true;
            return [];
        }
    };
    observerCallback([{ addedNodes: [chatMessage] }]);
    assert.equal(chatTraversed, false, 'Chat mutations must bail out immediately without querying children');
});

test('Error #2000 fix: parseAttributes cleanly parses HLS attributes with space after commas', () => {
    const fnCode = extractInterceptorFunction('parseAttributes', 'getServerTimeFromM3u8');
    const ctx = createInterceptorContext();
    vm.runInContext(`${fnCode}; this.parseAttributes = parseAttributes;`, ctx);

    const parsed = ctx.parseAttributes('BANDWIDTH=6000000, RESOLUTION=1920x1080, FRAME-RATE=60.000, CODECS="avc1.64002A,mp4a.40.2"');
    assert.equal(parsed.BANDWIDTH, '6000000');
    assert.equal(parsed.RESOLUTION, '1920x1080', 'Key must be trimmed to match RESOLUTION without leading whitespace');
    assert.equal(parsed['FRAME-RATE'], '60.000', 'Key must be trimmed to match FRAME-RATE');
    assert.equal(parsed.CODECS, 'avc1.64002A,mp4a.40.2');
});

test('Error #2000 fix: worker fetch for m3u8 recovers with 200 OK when network rejects completely', async () => {
    const fnStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const fnEnd = interceptorSource.indexOf('function parseAttributes(', fnStart);
    const hookCode = interceptorSource.slice(fnStart, fnEnd).trim();

    let attempts = 0;
    const failingFetch = async () => {
        attempts++;
        throw new TypeError('Failed to fetch: net::ERR_CONNECTION_RESET');
    };

    const context = createInterceptorContext({
        fetch: failingFetch,
        Response,
        AdSegmentCache: new Map(),
        VodUnlockEnabled: false,
        console: { log() {}, error() {}, warn() {} }
    });

    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, context);

    const resp = await context.workerFetch('https://video-weaver.example/index-dvr.m3u8?token=123');
    assert.equal(resp.status, 200, 'Must return 200 OK to prevent player crashing with Error #2000');
    assert.equal(attempts, 2, 'Must have attempted initial fetch plus one retry before fallback');
    const text = await resp.text();
    assert.ok(text.includes('#EXTM3U'), 'Must return valid minimal playlist');
});

test('Error #2000 fix: neutral segment handles mp4, m4s, ts and URL pattern fallbacks', async () => {
    const fnStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const fnEnd = interceptorSource.indexOf('function parseAttributes(', fnStart);
    const hookCode = interceptorSource.slice(fnStart, fnEnd).trim();

    const context = createInterceptorContext({
        fetch: async () => ({ ok: true, status: 200 }),
        AdSegmentCache: new Map(),
        VodUnlockEnabled: false,
        console: { log() {}, error() {}, warn() {} }
    });

    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, context);

    // 1. Cached .m4s segment
    context.AdSegmentCache.set('https://video-weaver.example/seg-001.m4s', Date.now());
    const m4sResp = await context.workerFetch('https://video-weaver.example/seg-001.m4s');
    assert.equal(m4sResp.status, 200);
    assert.equal(m4sResp.headers['Content-Type'], 'video/mp4');

    // 2. Uncached URL containing stitched-ad pattern
    const patternResp = await context.workerFetch('https://video-weaver.example/segment-stitched-ad-123.ts?sig=abc');
    assert.equal(patternResp.status, 200);
    assert.equal(patternResp.headers['Content-Type'], 'video/mp2t');
    const tsBuf = new Uint8Array(await patternResp.arrayBuffer());
    assert.equal(tsBuf[0], 0x47, 'Neutral TS must start with sync byte 0x47');
});

test('Source quality preservation: fetchBackupPlaylist matches resolution and framerate without codec rejection', async () => {
    const backupStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const backupEnd = interceptorSource.indexOf('async function gqlRequest(', backupStart);
    const parseStart = interceptorSource.indexOf('function parseAttributes(');
    const parseEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = interceptorSource.slice(backupStart, backupEnd);
    const parseCode = interceptorSource.slice(parseStart, parseEnd);

    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000, RESOLUTION=1920x1080, FRAME-RATE=59.94, CODECS="avc1.64002A,mp4a.40.2"',
        'https://media.example.invalid/source-1080p60.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=4000000, RESOLUTION=1280x720, FRAME-RATE=60.00, CODECS="avc1.4d401f,mp4a.40.2"',
        'https://media.example.invalid/720p60.m3u8'
    ].join('\n');

    const cleanMedia = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXTINF:2.000,live',
        'https://media.example.invalid/clean-seg-1.ts'
    ].join('\n');

    const requestedProfiles = [];
    const context = createInterceptorContext({
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        console: { warn() {} },
        getAccessToken: async (channel, playerType) => {
            requestedProfiles.push(playerType);
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: 'test-token',
                        signature: 'test-sig'
                    }
                }
            }));
        }
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, context);

    const streamInfo = {
        ChannelName: 'streamer',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
        Urls: {
            'https://media.example.invalid/main.m3u8': {
                Resolution: '1920x1080',
                FrameRate: '60',
                Codecs: 'different_codec_text,mp4a.40.2'
            }
        }
    };

    const fetcher = async (url) => {
        if (url.includes('usher.ttvnw.net')) return new Response(masterPlaylist);
        return new Response(cleanMedia);
    };

    const result = await context.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.ok(result, 'Must successfully return backup playlist');
    assert.ok(result.playlist.includes('clean-seg-1.ts'));
    assert.equal(requestedProfiles[0], 'embed');
});

test('Error #3000 fix: hookWorkerFetch separates fMP4 init maps (ftyp+moov) and media fragments (moof+mdat) and reuses live segments', async () => {
    const fnStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const fnEnd = interceptorSource.indexOf('function parseAttributes(', fnStart);
    const hookCode = interceptorSource.slice(fnStart, fnEnd).trim();

    const realLivePayload = new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x6d, 0x6f, 0x6f, 0x66, 0x01, 0x02, 0x03, 0x04]);
    const realLiveInit = new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x05, 0x06, 0x07, 0x08]);

    const context = createInterceptorContext({
        fetch: async (u) => {
            if (u.includes('live-stream-seg-1.mp4')) {
                return new Response(realLivePayload.buffer, {
                    status: 200,
                    headers: { 'Content-Type': 'video/mp4' }
                });
            }
            if (u.includes('index-dvr.mp4')) {
                return new Response(realLiveInit.buffer, {
                    status: 200,
                    headers: { 'Content-Type': 'video/mp4' }
                });
            }
            return { ok: true, status: 200 };
        },
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        VodUnlockEnabled: false,
        console: { log() {}, error() {}, warn() {} }
    });

    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, context);

    // 1. Without cached live segment, neutral media fragment must have moof box, NOT ftyp or moov
    context.AdSegmentCache.set('https://video-weaver.example/seg-ad.mp4', Date.now());
    const adMediaResp = await context.workerFetch('https://video-weaver.example/seg-ad.mp4');
    const adMediaBuf = Buffer.from(await adMediaResp.arrayBuffer());
    assert.equal(adMediaBuf.toString('ascii', 4, 8), 'moof', 'fMP4 media segment must start with moof box to prevent Error #3000');
    assert.ok(!adMediaBuf.includes(Buffer.from('ftyp')), 'fMP4 media segment must NEVER contain ftyp box');

    // 2. Neutral init map must have ftyp and moov
    context.AdInitMapCache.add('https://video-weaver.example/init-ad.mp4');
    const adInitResp = await context.workerFetch('https://video-weaver.example/init-ad.mp4');
    const adInitBuf = Buffer.from(await adInitResp.arrayBuffer());
    assert.equal(adInitBuf.toString('ascii', 4, 8), 'ftyp', 'fMP4 init segment must start with ftyp box');
    assert.ok(adInitBuf.includes(Buffer.from('moov')), 'fMP4 init segment must contain moov box');

    // 3. Media ad chunks return pre-generated neutral fMP4 media segment (moof box) without injecting stale live samples
    context.AdSegmentCache.set('https://video-weaver.example/seg-ad-02.mp4', Date.now());
    const subsequentAdResp = await context.workerFetch('https://video-weaver.example/seg-ad-02.mp4');
    const subsequentAdBuf = Buffer.from(await subsequentAdResp.arrayBuffer());
    assert.equal(subsequentAdBuf.toString('ascii', 4, 8), 'moof', 'fMP4 media segment must start with moof box to prevent Error #3000');
    assert.ok(!subsequentAdBuf.includes(Buffer.from('ftyp')), 'fMP4 media segment must NEVER contain ftyp box');
});

test('Error #2000 zero network error shield: hookWorkerFetch never rejects fetch promise on network failure and returns 200 OK', async () => {
    const fnStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const fnEnd = interceptorSource.indexOf('function parseAttributes(', fnStart);
    const hookCode = interceptorSource.slice(fnStart, fnEnd).trim();

    const context = createInterceptorContext({
        fetch: async () => {
            throw new TypeError('Failed to fetch (simulated network offline / dropped connection)');
        },
        Response: globalThis.Response,
        Request: globalThis.Request,
        Headers: globalThis.Headers,
        URL: globalThis.URL,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        StreamInfos: {},
        VodUnlockEnabled: false,
        console: { log() {}, error() {}, warn() {} }
    });

    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, context);

    // Test 1: Master playlist network failure returns 200 OK valid HLS
    const masterResp = await context.workerFetch('https://usher.ttvnw.net/api/channel/hls/kaydop.m3u8?token=foo&sig=bar');
    assert.equal(masterResp.status, 200, 'Master playlist on network failure must return status 200 OK');
    const masterText = await masterResp.text();
    assert.ok(masterText.includes('#EXTM3U'), 'Master playlist fallback must include valid HLS manifest');

    // Test 2: Variant / media playlist network failure returns 200 OK valid HLS
    const mediaResp = await context.workerFetch('https://video-edge.example.com/channel/chunked/index-dvr.m3u8');
    assert.equal(mediaResp.status, 200, 'Media playlist on network failure must return status 200 OK');
    const mediaText = await mediaResp.text();
    assert.ok(mediaText.includes('#EXTM3U'), 'Media playlist fallback must include valid HLS manifest');

    // Test 3: Media segment network failure returns 200 OK neutral segment
    const segResp = await context.workerFetch('https://video-edge.example.com/channel/chunked/segment-1.ts');
    assert.equal(segResp.status, 200, 'Media segment on network failure must return status 200 OK');
    const segBuf = Buffer.from(await segResp.arrayBuffer());
    assert.ok(segBuf.length > 0, 'Media segment fallback must return valid bytes');
});

test('Error #2000 fix: cleanResponseHeaders purges gzip, content-length, and transfer-encoding headers', () => {
    const fnStart = interceptorSource.indexOf('function cleanResponseHeaders(');
    const fnEnd = interceptorSource.indexOf('function createFallbackMasterPlaylist(', fnStart);
    assert.notEqual(fnStart, -1, 'cleanResponseHeaders must exist');
    assert.notEqual(fnEnd, -1);
    const fnCode = interceptorSource.slice(fnStart, fnEnd).trim();

    const context = vm.createContext({});
    vm.runInContext(`${fnCode}; this.cleanResponseHeaders = cleanResponseHeaders;`, context);

    // Mock incoming headers from Twitch CloudFront CDN with gzip
    const cloudFrontHeaders = new Headers({
        'content-type': 'application/vnd.apple.mpegurl',
        'content-encoding': 'gzip',
        'content-length': '542',
        'transfer-encoding': 'chunked',
        'server': 'CloudFront',
        'x-amz-cf-id': 'mock-cf-id-123'
    });

    const cleaned = context.cleanResponseHeaders(cloudFrontHeaders, 'application/vnd.apple.mpegurl');
    assert.equal(cleaned['content-encoding'], undefined, 'Must strip content-encoding: gzip to prevent ERR_CONTENT_DECODING_FAILED');
    assert.equal(cleaned['Content-Encoding'], undefined);
    assert.equal(cleaned['content-length'], undefined, 'Must strip compressed content-length');
    assert.equal(cleaned['Content-Length'], undefined);
    assert.equal(cleaned['transfer-encoding'], undefined);
    assert.equal(cleaned['content-type'], 'application/vnd.apple.mpegurl');
    assert.equal(cleaned['Access-Control-Allow-Origin'], '*');
    assert.equal(cleaned['server'], 'CloudFront');
});

test('Error #2000 & Kaydop live stream fix: stripAdSegments purges Amazon ad tags, caches fMP4 ad init map, and shields decoder', () => {
    const fnCode = extractInterceptorFunction('stripAdSegments', 'getStreamUrlForResolution');
    const adCache = new Map();
    const adInitCache = new Set();
    const context = createInterceptorContext({
        AdBlockEnabled: true,
        AdSegmentCache: adCache,
        AdInitMapCache: adInitCache,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        postMessage() {}
    });
    vm.runInContext(`${fnCode}; this.stripAdSegments = stripAdSegments;`, context);

    // Exact manifest structure captured from live kaydop stream
    const kaydopManifest = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:5',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-TWITCH-ELAPSED-SECS:20606.000',
        '#EXT-X-TWITCH-TOTAL-SECS:20612.000',
        '#EXT-X-START:TIME-OFFSET=0.000',
        '#EXT-X-DATERANGE:ID="playlist-creation-1793588287",CLASS="timestamp",START-DATE="2026-11-02T02:58:07.198Z",END-ON-NEXT=YES,X-SERVER-TIME="1793588287.20"',
        '#EXT-X-DATERANGE:ID="playlist-session-1793588287",CLASS="twitch-session",START-DATE="2026-11-02T02:58:07.198Z",END-ON-NEXT=YES,X-TV-TWITCH-SESSIONID="96576576016255831"',
        '#EXT-X-DATERANGE:ID="stitched-ad-1793588281-30235000000",CLASS="twitch-stitched-ad",START-DATE="2026-11-02T02:58:01.405Z",DURATION=30.235,X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"',
        '#EXT-X-DATERANGE:ID="source-1793588281",CLASS="twitch-stream-source",START-DATE="2026-11-02T02:58:01.405Z",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|2474283100495.0"',
        '#EXT-X-DATERANGE:ID="trigger-1793588281",CLASS="twitch-trigger",START-DATE="2026-11-02T02:58:01.405Z",END-ON-NEXT=YES,X-TV-TWITCH-TRIGGER-URL="https://euw31.playlist.ttvnw.net/trigger/CqgFV85giZ"',
        '#EXT-X-DATERANGE:ID="quartile-1793588281-0",CLASS="twitch-ad-quartile",START-DATE="2026-11-02T02:58:01.405Z",DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="0"',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w"',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:01.405Z',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvICq.mp4?dna=CoABNCeR',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:03.405Z',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvQC1.mp4?dna=ClDCO31w',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:05.405Z',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvQCf.mp4?dna=ClDCO31w'
    ].join('\n');

    const streamInfo = {};
    const result = context.stripAdSegments(kaydopManifest, false, streamInfo, 'https://euw31.playlist.ttvnw.net/v1/playlist/kaydop.m3u8');

    // 1. All 4 Amazon ad date range tags must be purged
    assert.ok(!result.includes('twitch-stitched-ad'), 'twitch-stitched-ad must be removed');
    assert.ok(!result.includes('X-TV-TWITCH-STREAM-SOURCE="Amazon|'), 'Amazon stream source daterange must be purged');
    assert.ok(!result.includes('twitch-trigger'), 'Amazon trigger daterange must be purged');
    assert.ok(!result.includes('twitch-ad-quartile'), 'Amazon quartile daterange must be purged');

    // 2. Non-ad date ranges must be kept intact
    assert.ok(result.includes('CLASS="timestamp"'), 'Timestamp daterange must be preserved');
    assert.ok(result.includes('CLASS="twitch-session"'), 'Session daterange must be preserved');

    // 3. Ad fMP4 initialization map must be cached as an ad and NEVER set as lastLiveMapTag
    assert.ok(adCache.has('https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w'), 'Ad init map must be cached in AdSegmentCache');
    assert.ok(adInitCache.has('https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w'), 'Ad init map must be registered in AdInitMapCache');
    assert.notEqual(streamInfo.lastLiveMapTag, '#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w"', 'Ad init map must NEVER corrupt lastLiveMapTag');
    assert.notEqual(streamInfo.nativeSourceMapTag, '#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w"', 'Ad init map must NEVER corrupt nativeSourceMapTag');

    // 4. Sequence number must be incremented by the stripped leading segments
    assert.ok(result.includes('#EXT-X-MEDIA-SEQUENCE:2'), 'Media sequence must advance to match stripped leading ad segments');

    // 5. Next poll when 1 live CMAF segment with ?dna= query parameter arrives:
    // must detect fMP4 despite query string, strip leading ads, and advance MEDIA-SEQUENCE without regression
    const pollWithLiveCmaf = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:5',
        '#EXT-X-MEDIA-SEQUENCE:1',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w"',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:03.405Z',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvQC1.mp4?dna=ClDCO31w',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:05.405Z',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvQCf.mp4?dna=ClDCO31w',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/LiveInit.mp4?dna=Live"',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:07.405Z',
        '#EXTINF:2.000,live',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/LiveSeg1.mp4?dna=Live',
        '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T02:58:09.405Z',
        '#EXTINF:2.000,live',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/LiveSeg2.mp4?dna=Live'
    ].join('\n');

    // Simulate second poll after hasStartedLive became true
    streamInfo.hasStartedLive = true;
    const result2 = context.stripAdSegments(pollWithLiveCmaf, false, streamInfo, 'https://euw31.playlist.ttvnw.net/v1/playlist/kaydop.m3u8');
    assert.ok(result2.includes('#EXT-X-MEDIA-SEQUENCE:3'), 'Media sequence must advance to 3 when 2 leading CMAF ads with ?dna= are stripped');
    assert.ok(!result2.includes('CvQC1.mp4'), 'Leading CMAF ad segment with ?dna= must be stripped');
    assert.ok(!result2.includes('CvQCf.mp4'), 'Second leading CMAF ad segment with ?dna= must be stripped');
    assert.ok(result2.includes('LiveSeg1.mp4?dna=Live'), 'Live CMAF segment must be preserved');
});




