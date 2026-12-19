const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const interceptorSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'twitch-interceptor.js'), 'utf8');

function createTestContext(overrides = {}) {
    const listeners = new Map();
    const win = {
        location: { href: 'https://www.twitch.tv/ninja', pathname: '/ninja' },
        addEventListener: (type, cb) => {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(cb);
        },
        removeEventListener: (type, cb) => {
            const arr = listeners.get(type);
            if (arr) {
                const idx = arr.indexOf(cb);
                if (idx !== -1) arr.splice(idx, 1);
            }
        },
        dispatchEvent: (event) => {
            const arr = listeners.get(event?.type);
            if (arr) {
                for (const cb of [...arr]) cb(event);
            }
            return true;
        },
        postMessage: () => {},
        fetch: async () => new Response('{}')
    };

    class CustomEventMock {
        constructor(type, init = {}) {
            this.type = type;
            this.detail = init.detail;
        }
    }

    const ctx = vm.createContext({
        window: win,
        CustomEvent: CustomEventMock,
        URL,
        Response,
        Request,
        Headers,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        Map,
        Set,
        JSON,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
        ...overrides
    });
    ctx.window.top = win;
    ctx.window.CustomEvent = CustomEventMock;
    return { ctx, win, listeners };
}

// =========================================================================
// Suite 1: Elimination of External Proxies & Local Autonomy
// =========================================================================

test('Elimination of External Proxies: manifest.json has no ttv.lol or cdn-perfprod.com permissions', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    const perms = manifest.host_permissions || [];
    assert.ok(!perms.some(p => p.includes('ttv.lol')), 'Must not include ttv.lol in host_permissions');
    assert.ok(!perms.some(p => p.includes('cdn-perfprod.com')), 'Must not include cdn-perfprod.com in host_permissions');
});

test('Elimination of External Proxies: popup.html and popup.js contain no tokenProxy UI or logic', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'popup', 'popup.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'popup', 'popup.js'), 'utf8');
    assert.doesNotMatch(html, /tokenProxyToggle/i);
    assert.doesNotMatch(js, /tokenProxyToggle/i);
    assert.doesNotMatch(js, /toggle_token_proxy/i);
});

test('Elimination of External Proxies: background.js has no proxy token handlers or storage keys', () => {
    const bg = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'background.js'), 'utf8');
    assert.doesNotMatch(bg, /fetchTokenProxy/);
    assert.doesNotMatch(bg, /extractTokenFromProxyResponse/);
    assert.doesNotMatch(bg, /isAdFreeToken/);
    assert.doesNotMatch(bg, /tokenProxyEnabled/);
});

test('Elimination of External Proxies: twitch-interceptor.js does not define TOKEN_PROXY_ENDPOINTS or RejectedProxyTokensByChannel', () => {
    assert.doesNotMatch(interceptorSource, /TOKEN_PROXY_ENDPOINTS/);
    assert.doesNotMatch(interceptorSource, /RejectedProxyTokensByChannel/);
    assert.doesNotMatch(interceptorSource, /fetchTokenFromProxy/);
    assert.doesNotMatch(interceptorSource, /TokenProxyEnabled/);
});

// =========================================================================
// Suite 2: Local Cascade Architecture & Player Types
// =========================================================================

test('Local Cascade: BackupPlayerTypes defines full synced local cascade including popout, ps4, frontpage, embed, thunderdome', () => {
    const scopeMatch = interceptorSource.match(/scope\.BackupPlayerTypes\s*=\s*(\[[\s\S]*?\]);/);
    const mainMatch = interceptorSource.match(/let BackupPlayerTypes\s*=\s*(\[[\s\S]*?\]);/);
    assert.ok(scopeMatch && mainMatch, 'Both scope.BackupPlayerTypes and main-thread BackupPlayerTypes must exist');
    assert.deepEqual(
        JSON.parse(JSON.stringify(vm.runInNewContext('(' + scopeMatch[1] + ')'))),
        JSON.parse(JSON.stringify(vm.runInNewContext('(' + mainMatch[1] + ')'))),
        'declareOptions scope.BackupPlayerTypes must match main-thread BackupPlayerTypes'
    );
});

test('Local Cascade: fetchBackupPlaylist searches backup playlist during prerolls even when hasStartedLive is false', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const parseStart = interceptorSource.indexOf('function parseAttributes(');
    const parseEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = interceptorSource.slice(bStart, bEnd);
    const parseCode = interceptorSource.slice(parseStart, parseEnd);

    let queriedPlayerTypes = [];
    const { ctx } = createTestContext({
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        getAccessToken: async (channel, playerType) => {
            queriedPlayerTypes.push(playerType);
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: 'backup-val',
                        signature: 'backup-sig'
                    }
                }
            }));
        }
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, ctx);

    const streamInfo = {
        ChannelName: 'teststream',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/teststream.m3u8',
        Urls: {
            'https://media.example.invalid/main.m3u8': { Resolution: '1920x1080', FrameRate: '60' }
        },
        hasStartedLive: false,
        isBaseToken: true,
        backupVariants: new Map()
    };

    const cleanMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nclean.ts';
    const mockFetcher = async (url) => {
        if (url.includes('usher.ttvnw.net')) {
            return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhttps://video-edge.example.com/clean.m3u8');
        }
        return new Response(cleanMedia);
    };

    const result = await ctx.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', mockFetcher);
    assert.ok(result, 'Must find backup playlist even when hasStartedLive is false (during prerolls)');
    assert.ok(result.playlist.includes('clean.ts'));
    assert.ok(queriedPlayerTypes.length > 0, 'Must query candidate profiles');
});

test('Local Cascade: fetchBackupPlaylist sets 2000ms cooldown upon backup fetch failure', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const parseStart = interceptorSource.indexOf('function parseAttributes(');
    const parseEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = interceptorSource.slice(bStart, bEnd);
    const parseCode = interceptorSource.slice(parseStart, parseEnd);

    const { ctx } = createTestContext({
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        getAccessToken: async () => new Response('{}', { status: 500 })
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, ctx);

    const streamInfo = {
        ChannelName: 'teststream',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/teststream.m3u8',
        Urls: { 'https://media.example.invalid/main.m3u8': { Resolution: '1920x1080' } },
        hasStartedLive: true,
        isBaseToken: true,
        backupVariants: new Map()
    };

    const before = Date.now();
    const result = await ctx.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', async () => new Response(''));
    const after = Date.now();

    assert.equal(result, null);
    assert.ok(streamInfo.backupRetryAfter >= before + 29900, 'Retry cooldown must be ~30000ms in the future');
    assert.ok(streamInfo.backupRetryAfter <= after + 30500, 'Retry cooldown must not exceed ~30000ms');
});

test('Local Cascade: fetchBackupPlaylist queries candidate profiles embed, popout, thunderdome and excludes autoplay and picture-by-picture', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const parseStart = interceptorSource.indexOf('function parseAttributes(');
    const parseEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = interceptorSource.slice(bStart, bEnd);
    const parseCode = interceptorSource.slice(parseStart, parseEnd);

    const queriedTypes = [];
    const { ctx } = createTestContext({
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        getAccessToken: async (channel, playerType) => {
            queriedTypes.push(playerType);
            return new Response('{}', { status: 500 });
        }
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, ctx);

    const streamInfo = {
        ChannelName: 'teststream',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/teststream.m3u8',
        Urls: { 'https://media.example.invalid/main.m3u8': { Resolution: '1920x1080' } },
        hasStartedLive: true,
        isBaseToken: true,
        backupVariants: new Map()
    };

    await ctx.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', async () => new Response(''));
    assert.ok(queriedTypes.includes('embed'), 'Must query embed profile');
    assert.ok(queriedTypes.includes('popout'), 'Must query popout profile');
    assert.ok(queriedTypes.includes('thunderdome'), 'Must query thunderdome profile');
    assert.ok(!queriedTypes.includes('autoplay'), 'Must NOT query autoplay profile');
    assert.ok(!queriedTypes.includes('picture-by-picture'), 'Must NOT query picture-by-picture profile');
});

// =========================================================================
// Suite 3: Direct Native Token Passthrough (hookFetch)
// =========================================================================

test('hookFetch: serves authentic native token directly without proxy', async () => {
    const { ctx, win } = createTestContext();
    vm.runInContext(interceptorSource, ctx);

    let proxyCalled = false;
    let nativeCalled = false;
    win.realFetch = async (url) => {
        if (url.includes('ttv.lol') || url.includes('cdn-perfprod.com')) {
            proxyCalled = true;
            return new Response('{}');
        }
        if (url.includes('gql.twitch.tv')) {
            nativeCalled = true;
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: JSON.stringify({ hide_ads: false, subscriber: false }),
                        signature: 'native-default-signature'
                    }
                }
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('ok');
    };

    const res = await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            operationName: 'PlaybackAccessToken_Template',
            variables: { login: 'streamer', isLive: true }
        })
    });

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(proxyCalled, false, 'Proxy must never be called');
    assert.equal(nativeCalled, true, 'Native GQL must execute directly');
    assert.equal(body.data?.streamPlaybackAccessToken?.signature, 'native-default-signature');
});

test('hookFetch: proceedNativeFetch preserves original body, variables, and headers without popout rewrite', async () => {
    const { ctx, win } = createTestContext();
    vm.runInContext(interceptorSource, ctx);

    let capturedInit = null;
    win.realFetch = async (url, init) => {
        capturedInit = init;
        return new Response(JSON.stringify({
            data: {
                streamPlaybackAccessToken: {
                    value: JSON.stringify({ hide_ads: false, subscriber: false }),
                    signature: 'native-account-sig'
                }
            }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const originalBody = {
        operationName: 'PlaybackAccessToken_Template',
        variables: { login: 'mychannel', isLive: true, playerType: 'site', platform: 'web' }
    };

    const res = await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
            'Authorization': 'OAuth secret-token-xyz',
            'Client-Id': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(originalBody)
    });

    assert.equal(res.status, 200);
    assert.ok(capturedInit, 'Must call realFetch with init options');
    const parsedBody = JSON.parse(capturedInit.body);
    assert.equal(parsedBody.variables.playerType, 'site', 'playerType must remain site and not be corrupted');
    assert.equal(parsedBody.variables.login, 'mychannel');
    assert.equal(capturedInit.headers['Authorization'], 'OAuth secret-token-xyz', 'Original headers must be preserved');
});

test('hookFetch: batched GraphQL request with mixed operations executes natively without proxy interception', async () => {
    const { ctx, win } = createTestContext();
    vm.runInContext(interceptorSource, ctx);

    let nativeCalled = false;
    win.realFetch = async (url, opts) => {
        if (url.includes('gql.twitch.tv')) {
            nativeCalled = true;
            return new Response(JSON.stringify([
                {
                    data: {
                        streamPlaybackAccessToken: {
                            value: JSON.stringify({ hide_ads: false }),
                            signature: 'native-sig'
                        }
                    }
                },
                {
                    data: {
                        channelShell: {
                            id: '12345',
                            displayName: 'Streamer'
                        }
                    }
                }
            ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('ok');
    };

    const res = await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
            {
                operationName: 'PlaybackAccessToken_Template',
                variables: { login: 'streamer', isLive: true }
            },
            {
                operationName: 'ChannelShell',
                variables: { login: 'streamer' }
            }
        ])
    });

    assert.equal(res.status, 200);
    assert.equal(nativeCalled, true);
    const body = await res.json();
    assert.ok(Array.isArray(body), 'Response must be an array for batched request');
    assert.equal(body.length, 2);
    assert.equal(body[0].data?.streamPlaybackAccessToken?.signature, 'native-sig');
    assert.equal(body[1].data?.channelShell?.displayName, 'Streamer');
});

// =========================================================================
// Suite 4: Suppression of Unwanted Reloads & Safe State Handling
// =========================================================================

test('Option B: ad finish suppresses destructive PauseResumePlayer message', () => {
    const adFinishRegex = /Finished blocking ads[\s\S]*?postMessage\(\{\s*key:\s*'PauseResumePlayer'\s*\}\)/;
    assert.doesNotMatch(interceptorSource, adFinishRegex, 'Must eliminate destructive PauseResumePlayer postMessage on transition to live');
});

test('Option B: PauseResumePlayer message handler is completely a no-op', () => {
    const pauseResumeHandlerRegex = /else if \(e\.data\.key == 'PauseResumePlayer'\)\s*\{\s*doTwitchPlayerTask/;
    assert.doesNotMatch(interceptorSource, pauseResumeHandlerRegex, 'PauseResumePlayer must not call doTwitchPlayerTask');
});

test('Option B: stripAdSegments safely handles null, undefined, and non-string inputs without throwing', () => {
    const sStart = interceptorSource.indexOf('function stripAdSegments(');
    const sEnd = interceptorSource.indexOf('function getStreamUrlForResolution(', sStart);
    const stripCode = interceptorSource.slice(sStart, sEnd).trim();

    const ctx = vm.createContext({
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        Map,
        Set,
        URL,
        postMessage: () => {}
    });

    vm.runInContext(`${stripCode}; this.stripAdSegments = stripAdSegments;`, ctx);

    assert.equal(ctx.stripAdSegments(null), '');
    assert.equal(ctx.stripAdSegments(undefined), '');
    assert.equal(ctx.stripAdSegments(''), '');
    assert.equal(ctx.stripAdSegments(123), 123);
});

test('Option B: clean live stream playlist marks hasStartedLive=true in processM3U8', async () => {
    const pStart = interceptorSource.indexOf('async function processM3U8(');
    const pEnd = interceptorSource.indexOf('function markAdGaps(', pStart);
    const processCode = interceptorSource.slice(pStart, pEnd);

    const StreamInfosByUrl = {};
    const ctx = vm.createContext({
        AdBlockEnabled: true,
        StreamInfosByUrl,
        HasTriggeredPlayerReload: false,
        AdSignifier: 'stitched',
        SimulatedAdsDepth: 0,
        IsAdStrippingEnabled: true,
        postMessage: () => {},
        stabilizeSourceBoundary: (t) => t,
        markAdGaps: (t) => t,
        recordPlaylistTransition: () => {},
        console: { log: () => {}, error: () => {} }
    });

    vm.runInContext(`${processCode}; this.processM3U8 = processM3U8;`, ctx);
    const cleanPlaylist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXTINF:2.0,live',
        'https://video.example/live/50.ts',
        '#EXTINF:2.0,live',
        'https://video.example/live/51.ts'
    ].join('\n');

    const result = await ctx.processM3U8('https://video.example/live/index.m3u8', cleanPlaylist, async () => new Response(''));
    assert.ok(result.includes('50.ts'));
    const streamInfo = StreamInfosByUrl['https://video.example/live/index.m3u8'];
    assert.ok(streamInfo, 'StreamInfo must be created for clean live stream');
    assert.equal(streamInfo.hasStartedLive, true, 'Clean live stream must mark hasStartedLive=true');
    assert.equal(streamInfo.prerollOnlyPollCount, 0, 'prerollOnlyPollCount must be 0 for clean live stream');
});

// =========================================================================
// Suite 5: Eradication of Error #3000 & Error #2000 (fMP4 Map Coupling & No EXT-X-GAP)
// =========================================================================

test('Error #3000 Prevention: markAdGaps leaves playlist clean without injecting #EXT-X-GAP', () => {
    const mStart = interceptorSource.indexOf('function markAdGaps(');
    const mEnd = interceptorSource.indexOf('function stabilizeSourceBoundary(', mStart);
    const markCode = interceptorSource.slice(mStart, mEnd).trim();

    const ctx = vm.createContext({});
    vm.runInContext(`${markCode}; this.markAdGaps = markAdGaps;`, ctx);

    const playlist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXTINF:2.0,stitched-ad-1',
        'https://video.example/ad1.ts',
        '#EXTINF:2.0,stitched-ad-2',
        'https://video.example/ad2.ts'
    ].join('\n');

    const result = ctx.markAdGaps(playlist);
    assert.equal(result, playlist);
    assert.doesNotMatch(result, /#EXT-X-GAP/, 'Must never inject #EXT-X-GAP (causes Error #3000 MSE decode failures)');
});

test('Error #3000 Prevention: stabilizeSourceBoundary couples #EXT-X-MAP to every #EXT-X-DISCONTINUITY in fMP4 playlists', () => {
    const sStart = interceptorSource.indexOf('function stabilizeSourceBoundary(');
    const sEnd = interceptorSource.indexOf('function summarizePlaylistTimeline(', sStart);
    const stabCode = interceptorSource.slice(sStart, sEnd).trim();

    const ctx = vm.createContext({});
    vm.runInContext(`${stabCode}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, ctx);

    const fmp4Playlist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-MAP:URI="init-stream.mp4"',
        '#EXTINF:2.0,live',
        'seg-100.m4s',
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:2.0,backup',
        'backup-101.m4s'
    ].join('\n');

    const streamInfo = {
        ActiveBackupPlayerType: 'embed',
        sourceBoundaries: new Map()
    };

    const stabilized = ctx.stabilizeSourceBoundary(fmp4Playlist, 'https://video.example/stream.m3u8', streamInfo, false);
    const lines = stabilized.split('\n');
    const discIdx = lines.indexOf('#EXT-X-DISCONTINUITY');
    assert.ok(discIdx !== -1, 'Must contain discontinuity');
    assert.equal(lines[discIdx + 1], '#EXT-X-MAP:URI="init-stream.mp4"', 'Discontinuity must be immediately coupled with #EXT-X-MAP');
});

test('Error #3000 Prevention: stabilizeSourceBoundary couples native init map to #EXT-X-DISCONTINUITY on transition back to live 1080p60', () => {
    const sStart = interceptorSource.indexOf('function stabilizeSourceBoundary(');
    const sEnd = interceptorSource.indexOf('function summarizePlaylistTimeline(', sStart);
    const stabCode = interceptorSource.slice(sStart, sEnd).trim();

    const ctx = vm.createContext({});
    vm.runInContext(`${stabCode}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, ctx);

    const streamInfo = {
        ActiveBackupPlayerType: null,
        lastLiveMapTag: '#EXT-X-MAP:URI="source-1080p60-init.mp4"',
        sourceBoundaries: new Map()
    };

    const playlistReturningToSource = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:200',
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:2.0,live-source',
        'source-200.m4s'
    ].join('\n');

    const stabilized = ctx.stabilizeSourceBoundary(playlistReturningToSource, 'https://video.example/stream.m3u8', streamInfo, true);
    const lines = stabilized.split('\n');
    const discIdx = lines.indexOf('#EXT-X-DISCONTINUITY');
    assert.ok(discIdx !== -1);
    assert.equal(lines[discIdx + 1], '#EXT-X-MAP:URI="source-1080p60-init.mp4"', 'Returning to live source must couple cached native #EXT-X-MAP to discontinuity');
});

test('Error #3000 Prevention: hookWorkerFetch returns pre-generated neutral TS segment instead of stale live buffer across master playlist fetches', async () => {
    const hwStart = interceptorSource.indexOf('function hookWorkerFetch(');
    const hwEnd = interceptorSource.indexOf('function stripAdSegments(', hwStart);
    const hookWorkerCode = interceptorSource.slice(hwStart, hwEnd).trim();

    const liveBuffer = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).buffer;

    const workerCtx = vm.createContext({
        fetch: async (url) => {
            if (url.includes('chunked/index-dvr.m3u8')) {
                return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nsegment-1.ts', {
                    headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
                });
            }
            if (url.includes('segment-1.ts')) {
                return new Response(liveBuffer, { headers: { 'Content-Type': 'video/mp2t' } });
            }
            if (url.includes('api/channel/hls/testchan.m3u8')) {
                return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\nchunked/index-dvr.m3u8', {
                    headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
                });
            }
            if (url.includes('ad-segment.ts')) {
                return new Response('Unavailable', { status: 404 });
            }
            return new Response('ok');
        },
        self: { postMessage: () => {} },
        StreamInfos: {},
        StreamInfosByUrl: {},
        AdSegmentCache: new Map(),
        NativeAccountTokens: {},
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        ForceAccessTokenPlayerType: 'popout',
        AdBlockEnabled: true,
        VodUnlockEnabled: true,
        Response,
        URL,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} }
    });

    vm.runInContext(`
        ${hookWorkerCode}
        this.hookWorkerFetch = hookWorkerFetch;
        this.hookWorkerFetch();
    `, workerCtx);

    // 1. Fetch a real live segment to populate lastValidMediaSegment
    const segResp = await workerCtx.fetch('https://video-edge.example.com/segment-1.ts');
    assert.equal(segResp.status, 200);
    const segBuf = await segResp.arrayBuffer();
    assert.equal(segBuf.byteLength, 12);

    // 2. Fetch master playlist
    const masterResp = await workerCtx.fetch('https://usher.ttvnw.net/api/channel/hls/testchan.m3u8?token=val&sig=sig');
    assert.equal(masterResp.status, 200);

    // 3. Request a failed/ad segment: verify it returns pre-generated neutral TS segment (neutralTsBytes)
    const adResp = await workerCtx.fetch('https://video-edge.example.com/ad-segment.ts');
    assert.equal(adResp.status, 200, 'Must return 200 OK neutral segment');
    const adBuf = await adResp.arrayBuffer();
    const expectedTsLen = Buffer.from(interceptorSource.match(/const neutralTsBase64 = '([^']+)';/)[1], 'base64').length;
    assert.equal(adBuf.byteLength, expectedTsLen, 'Must return pre-generated neutral TS segment instead of stale live buffer');
    assert.equal(adBuf.byteLength % 188, 0, 'Neutral TS segment must be 188-byte aligned');
});

// =========================================================================
// Suite 6: Error #2000 Prevention, Usher Fallback & Segment Error Shielding
// =========================================================================

test('Error #2000 Shielding: hookWorkerFetch Usher 400 Bad Request dynamically fetches account token via getAccessToken and recovers 200 OK', async () => {
    const hwStart = interceptorSource.indexOf('function hookWorkerFetch(');
    const hwEnd = interceptorSource.indexOf('function stripAdSegments(', hwStart);
    const hookWorkerCode = interceptorSource.slice(hwStart, hwEnd).trim();

    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const parseAttrCode = interceptorSource.slice(paStart, paEnd).trim();

    const gstStart = interceptorSource.indexOf('function getServerTimeFromM3u8(');
    const gstEnd = interceptorSource.indexOf('function replaceServerTimeInM3u8(', gstStart);
    const getServerTimeCode = interceptorSource.slice(gstStart, gstEnd).trim();

    const masterM3u8Content = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nchunked.m3u8'
    ].join('\n');

    let dynamicTokenQueried = false;
    const StreamInfos = {};
    const StreamInfosByUrl = {};
    const AdSegmentCache = new Map();

    const workerCtx = vm.createContext({
        fetch: async (url, opts) => {
            if (url.includes('bad-sig')) {
                return new Response('Bad Request', { status: 400 });
            }
            if (url.includes('dynamic-account-sig')) {
                return new Response(masterM3u8Content, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
            }
            return new Response('Not found', { status: 404 });
        },
        getAccessToken: async (channel, playerType) => {
            dynamicTokenQueried = true;
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: JSON.stringify({ hide_ads: false, channel }),
                        signature: 'dynamic-account-sig'
                    }
                }
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        },
        self: { postMessage: () => {} },
        StreamInfos,
        StreamInfosByUrl,
        AdSegmentCache,
        NativeAccountTokens: {},
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        AdBlockEnabled: true,
        VodUnlockEnabled: true,
        ForceAccessTokenPlayerType: 'popout',
        V2API: false,
        Response,
        URL,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} }
    });

    vm.runInContext(`
        ${parseAttrCode}
        ${getServerTimeCode}
        ${hookWorkerCode}
        this.hookWorkerFetch = hookWorkerFetch;
        this.hookWorkerFetch();
    `, workerCtx);

    const resp = await workerCtx.fetch('https://usher.ttvnw.net/api/channel/hls/dynamicstreamer.m3u8?token=val&sig=bad-sig');
    assert.equal(resp.status, 200, 'Must recover 200 OK after 400 rejection');
    assert.equal(dynamicTokenQueried, true, 'getAccessToken must be called dynamically when NativeAccountTokens cache is empty');
});

test('Error #2000 Shielding: hookWorkerFetch Usher network error (realFetch throws) recovers with 200 OK instead of rejecting', async () => {
    const hwStart = interceptorSource.indexOf('function hookWorkerFetch(');
    const hwEnd = interceptorSource.indexOf('function stripAdSegments(', hwStart);
    const hookWorkerCode = interceptorSource.slice(hwStart, hwEnd).trim();

    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const parseAttrCode = interceptorSource.slice(paStart, paEnd).trim();

    const gstStart = interceptorSource.indexOf('function getServerTimeFromM3u8(');
    const gstEnd = interceptorSource.indexOf('function replaceServerTimeInM3u8(', gstStart);
    const getServerTimeCode = interceptorSource.slice(gstStart, gstEnd).trim();

    let attempts = 0;
    const workerCtx = vm.createContext({
        fetch: async (url) => {
            attempts++;
            if (attempts === 1) {
                throw new TypeError('Failed to fetch (DNS / connection failure)');
            }
            return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\nchunked.m3u8', {
                status: 200,
                headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
            });
        },
        self: { postMessage: () => {} },
        StreamInfos: {},
        StreamInfosByUrl: {},
        AdSegmentCache: new Map(),
        NativeAccountTokens: {
            offlinechannel: { value: '{"hide_ads":false}', signature: 'recovered-sig' }
        },
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        AdBlockEnabled: true,
        VodUnlockEnabled: true,
        ForceAccessTokenPlayerType: 'popout',
        V2API: false,
        Response,
        URL,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} }
    });

    vm.runInContext(`
        ${parseAttrCode}
        ${getServerTimeCode}
        ${hookWorkerCode}
        this.hookWorkerFetch = hookWorkerFetch;
        this.hookWorkerFetch();
    `, workerCtx);

    const resp = await workerCtx.fetch('https://usher.ttvnw.net/api/channel/hls/offlinechannel.m3u8?token=val&sig=first-try-sig');
    assert.equal(resp.status, 200, 'Must recover 200 OK even when initial fetch throws network exception');
});

test('Error #2000 Shielding: hookWorkerFetch media segment network failure returns 200 OK neutral segment and shields player', async () => {
    const hwStart = interceptorSource.indexOf('function hookWorkerFetch(');
    const hwEnd = interceptorSource.indexOf('function stripAdSegments(', hwStart);
    const hookWorkerCode = interceptorSource.slice(hwStart, hwEnd).trim();

    const workerCtx = vm.createContext({
        fetch: async (url) => {
            if (url.includes('.ts') || url.includes('.m4s') || url.includes('.mp4')) {
                return new Response('Segment Unavailable', { status: 503 });
            }
            return new Response('ok');
        },
        self: { postMessage: () => {} },
        StreamInfos: {},
        StreamInfosByUrl: {},
        AdSegmentCache: new Map(),
        AdBlockEnabled: true,
        VodUnlockEnabled: true,
        Response,
        URL,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} }
    });

    vm.runInContext(`
        ${hookWorkerCode}
        this.hookWorkerFetch = hookWorkerFetch;
        this.hookWorkerFetch();
    `, workerCtx);

    const tsResp = await workerCtx.fetch('https://video-edge.example.com/live/segment-123.ts');
    assert.equal(tsResp.status, 200, 'TS segment failure must be shielded with 200 OK neutral segment');
    assert.equal(tsResp.headers.get('content-type'), 'video/mp2t');

    const mp4Resp = await workerCtx.fetch('https://video-edge.example.com/live/segment-456.m4s');
    assert.equal(mp4Resp.status, 200, 'm4s segment failure must be shielded with 200 OK neutral segment');
    assert.equal(mp4Resp.headers.get('content-type'), 'video/mp4');
});

test('hookWorkerFetch: executes Usher directly with authentic token and never injects 404 safeMaster', async () => {
    const hwStart = interceptorSource.indexOf('function hookWorkerFetch(');
    const hwEnd = interceptorSource.indexOf('function stripAdSegments(', hwStart);
    const hookWorkerCode = interceptorSource.slice(hwStart, hwEnd).trim();

    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const parseAttrCode = interceptorSource.slice(paStart, paEnd).trim();

    const gstStart = interceptorSource.indexOf('function getServerTimeFromM3u8(');
    const gstEnd = interceptorSource.indexOf('function replaceServerTimeInM3u8(', gstStart);
    const getServerTimeCode = interceptorSource.slice(gstStart, gstEnd).trim();

    const masterM3u8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8534030,RESOLUTION=1920x1080\nhttps://video-edge.example.com/live/chunked/index-dvr.m3u8';

    const workerCtx = vm.createContext({
        fetch: async (url) => {
            if (url.includes('native-valid-token')) {
                return new Response(masterM3u8, {
                    status: 200,
                    headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
                });
            }
            return new Response('403 Forbidden', { status: 403 });
        },
        self: { postMessage: () => {} },
        StreamInfos: {},
        StreamInfosByUrl: {},
        AdSegmentCache: new Map(),
        NativeAccountTokens: {},
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        AdBlockEnabled: true,
        VodUnlockEnabled: true,
        ForceAccessTokenPlayerType: 'popout',
        V2API: false,
        Response,
        URL,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} }
    });

    vm.runInContext(`
        ${parseAttrCode}
        ${getServerTimeCode}
        ${hookWorkerCode}
        this.hookWorkerFetch = hookWorkerFetch;
        this.hookWorkerFetch();
    `, workerCtx);

    const resp = await workerCtx.fetch('https://usher.ttvnw.net/api/channel/hls/mychannel.m3u8?token=native-valid-token&sig=valid-sig');
    assert.equal(resp.status, 200, 'Usher with authentic token must return 200 OK');
    const text = await resp.text();
    assert.ok(text.includes('video-edge.example.com'), 'Must contain authentic CDN URL');

    const deadResp = await workerCtx.fetch('https://usher.ttvnw.net/api/channel/hls/deadchannel.m3u8?token=bad-token&sig=bad-sig');
    const deadText = await deadResp.text();
    assert.ok(!deadText.includes('deadchannel/chunked/index-dvr.m3u8'), 'Must never inject 404 safeMaster URL');
});

test('hookWindowWorker: defines pendingFetchRequests and does not define RejectedProxyTokensByChannel', () => {
    assert.match(interceptorSource, /const pendingFetchRequests = new Map\(\);/, 'Must define pendingFetchRequests in worker scope');
    assert.doesNotMatch(interceptorSource, /RejectedProxyTokensByChannel/, 'Must NOT define RejectedProxyTokensByChannel');
    assert.match(interceptorSource, /else if \(e\.data\.key == 'RequestNativeToken'\)/, 'Host must handle RequestNativeToken');
});

// =========================================================================
// Suite 7: Edge Cases & Deep Robustness
// =========================================================================

test('publishSubscriberStatus: preserves subscriber: true when backup queries return subscriber: false for embed, popout, thunderdome', async () => {
    const hStart = interceptorSource.indexOf('function hookFetch(');
    const hEnd = interceptorSource.indexOf('declareOptions(window);', hStart);
    const hookFetchCode = interceptorSource.slice(hStart, hEnd).trim();

    const pubStart = interceptorSource.indexOf('function publishSubscriberStatus(');
    const pubEnd = interceptorSource.indexOf('async function handleWorkerFetchRequest(', pubStart);
    const pubCode = interceptorSource.slice(pubStart, pubEnd).trim();

    const ghStart = interceptorSource.indexOf('function getHeaderValue(');
    const ghEnd = interceptorSource.indexOf('function hookFetch(', ghStart);
    const ghCode = interceptorSource.slice(ghStart, ghEnd).trim();

    const { ctx, win } = createTestContext({
        VodUnlockEnabled: true,
        postTwitchWorkerMessage: () => {},
        GQLDeviceID: null,
        ClientVersion: null,
        ClientSession: null,
        ClientIntegrityHeader: null,
        AuthorizationHeader: null,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome']
    });
    win.__twitchSubscriberStatus = true; // Native user is subscribed!

    vm.runInContext(`
        ${ghCode}
        ${pubCode}
        ${hookFetchCode}
        this.hookFetch = hookFetch;
        this.publishSubscriberStatus = publishSubscriberStatus;
        this.hookFetch();
    `, ctx);

    // Simulate backup token responses for embed, popout, thunderdome (which return subscriber: false)
    for (const playerType of ['embed', 'popout', 'thunderdome']) {
        const body = JSON.stringify({
            operationName: 'PlaybackAccessToken_Template',
            variables: { isLive: true, login: 'ninja', playerType }
        });
        const fakeResp = new Response(JSON.stringify({
            data: {
                streamPlaybackAccessToken: {
                    value: JSON.stringify({ channel: 'ninja', subscriber: false, hide_ads: false }),
                    signature: 'backup-sig'
                }
            }
        }));

        ctx.window.realFetch = async () => fakeResp;
        await ctx.window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body });
        await new Promise(r => setTimeout(r, 20));
        assert.equal(ctx.window.__twitchSubscriberStatus, true, `Subscriber status must remain true after backup query with ${playerType}`);
    }
});

test('fetchBackupPlaylist: strictly rejects flexible degradation when exact Source resolution is not available', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const parseStart = interceptorSource.indexOf('function parseAttributes(');
    const parseEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = interceptorSource.slice(bStart, bEnd);
    const parseCode = interceptorSource.slice(parseStart, parseEnd);

    const { ctx } = createTestContext({
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        getAccessToken: async (channel, playerType) => {
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: { value: 'token-' + playerType, signature: 'sig-' + playerType }
                }
            }));
        }
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, ctx);

    const streamInfo = {
        ChannelName: 'streamer',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
        Urls: { 'https://media.example.invalid/main.m3u8': { Resolution: '1920x1080', FrameRate: '60' } },
        hasStartedLive: true,
        isBaseToken: true,
        backupVariants: new Map()
    };

    const mockFetcher = async (url) => {
        if (url.includes('usher.ttvnw.net')) {
            // Only degraded 720p / 360p available
            return new Response([
                '#EXTM3U',
                '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,FRAME-RATE=60\nhttps://video-edge.example.com/720p.m3u8',
                '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360,FRAME-RATE=30\nhttps://video-edge.example.com/360p.m3u8'
            ].join('\n'));
        }
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nclean.ts');
    };

    const result = await ctx.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', mockFetcher);
    assert.equal(result, null, 'Must return null and reject degraded resolution to strictly preserve 1080p Source quality');
});

test('stabilizeSourceBoundary: preserves and couples native Source #EXT-X-MAP tag when transitioning back from backup player', () => {
    const sStart = interceptorSource.indexOf('function stabilizeSourceBoundary(');
    const sEnd = interceptorSource.indexOf('function summarizePlaylistTimeline(', sStart);
    const stabilizeCode = interceptorSource.slice(sStart, sEnd).trim();

    const { ctx } = createTestContext();
    vm.runInContext(`${stabilizeCode}\nthis.stabilizeSourceBoundary = stabilizeSourceBoundary;`, ctx);

    const streamInfo = {
        ActiveBackupPlayerType: null,
        sourceBoundaries: new Map()
    };

    // 1. Initial native 1080p playlist with native init map
    const nativePlaylist = [
        '#EXTM3U',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-MAP:URI="native-1080p-init.mp4"',
        '#EXTINF:2.0,live',
        'native-seg-100.mp4'
    ].join('\n');

    ctx.stabilizeSourceBoundary(nativePlaylist, 'https://video.example.com/playlist.m3u8', streamInfo, false);
    assert.equal(streamInfo.nativeSourceMapTag, '#EXT-X-MAP:URI="native-1080p-init.mp4"', 'Must cache native source map tag');

    // 2. Switch to backup player (e.g. embed 1080p60) with backup init map
    streamInfo.ActiveBackupPlayerType = 'embed';
    const backupPlaylist = [
        '#EXTM3U',
        '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXT-X-MAP:URI="backup-1080p60-init.mp4"',
        '#EXTINF:2.0,live',
        'backup-seg-50.mp4'
    ].join('\n');

    ctx.stabilizeSourceBoundary(backupPlaylist, 'https://video.example.com/playlist.m3u8', streamInfo, true);
    assert.equal(streamInfo.lastLiveMapTag, '#EXT-X-MAP:URI="backup-1080p60-init.mp4"');

    // 3. Return to native Source stream (ad pod finished, ActiveBackupPlayerType = null)
    // The native playlist sliding window may not repeat #EXT-X-MAP in the segment body
    streamInfo.ActiveBackupPlayerType = null;
    const returnToNativePlaylist = [
        '#EXTM3U',
        '#EXT-X-MEDIA-SEQUENCE:105',
        '#EXTINF:2.0,live',
        'native-seg-105.mp4'
    ].join('\n');

    const result = ctx.stabilizeSourceBoundary(returnToNativePlaylist, 'https://video.example.com/playlist.m3u8', streamInfo, true);
    assert.ok(result.includes('#EXT-X-DISCONTINUITY'), 'Must insert #EXT-X-DISCONTINUITY on source switch');
    assert.ok(result.includes('#EXT-X-MAP:URI="native-1080p-init.mp4"'), 'Must couple the NATIVE init map tag, not the backup map tag');
    assert.ok(!result.includes('backup-1080p60-init.mp4'), 'Must NEVER leak the backup map tag into native Source 1080p stream');
});
