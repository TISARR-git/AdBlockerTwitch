const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../scripts/twitch-interceptor.js'), 'utf8');
const backupFn = source.slice(source.indexOf('async function fetchBackupPlaylist('), source.indexOf('async function gqlRequest('));
const parseFn = source.slice(source.indexOf('function parseAttributes('), source.indexOf('function getServerTimeFromM3u8('));
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.64002A,mp4a.40.2"\nhttps://media.example.invalid/backup/index.m3u8';
const clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,live\nsegment.mp4';
test('backup token request includes the observed query and platform without relying on a persisted hash', async () => {
    const fn = source.slice(source.indexOf('async function getAccessToken('), source.indexOf('function postTwitchWorkerMessage('));
    let request;
    const signal = new AbortController().signal;
    const ctx = vm.createContext({gqlRequest: async (body, headers, passedSignal) => {
        request = body;
        assert.equal(passedSignal, signal);
        return 'response';
    }});
    vm.runInContext(fn, ctx);
    assert.equal(await ctx.getAccessToken('example', 'embed', signal), 'response');
    assert.equal(request.operationName, 'PlaybackAccessToken_Template');
    assert.match(request.query, /streamPlaybackAccessToken\(channelName: \$login/);
    assert.equal(request.variables.platform, 'web');
    assert.equal(request.variables.login, 'example');
    assert.equal(request.variables.playerType, 'embed');
    assert.equal(request.extensions, undefined);
});
function setup() {
    const requests = [];
    const tokens = [];
    const ctx = vm.createContext({ URL, AbortController, setTimeout, clearTimeout, Date,
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'], console: {warn() {}},
        getAccessToken: async (channel, type, signal) => {
            tokens.push({channel, type, signal});
            return new Response(JSON.stringify({data: {streamPlaybackAccessToken: {value: 'test-token', signature: 'test-signature'}}}));
        },
    });
    vm.runInContext(parseFn + '\n' + backupFn, ctx);
    const stream = {ChannelName:'example', UsherUrl:'https://usher.ttvnw.net/api/channel/hls/example.m3u8',
        Urls: {'https://media.example.invalid/main.m3u8': {Resolution:'1920x1080',FrameRate:'60',Codecs:'avc1.64002A,mp4a.40.2'}}};
    const fetcher = async (url, options) => {
        requests.push({url, signal: options.signal});
        return new Response(url.includes('usher.') ? master : clean);
    };
    return {ctx, stream, requests, tokens, fetcher};
}

test('retained backup revalidates an expired URL without requesting another token', async () => {
    const {ctx, stream, tokens, fetcher} = setup();
    const url = Object.keys(stream.Urls)[0];
    await ctx.fetchBackupPlaylist(stream, url, fetcher);
    for (const cached of stream.backupVariants.values()) cached.expires = 0;
    const count = tokens.length;
    const held = await ctx.fetchBackupPlaylist(stream, url, async () => new Response(clean.replace('segment.mp4', 'next.mp4')), true);
    assert.match(held.playlist, /next.mp4/);
    assert.equal(tokens.length, count);
    assert.equal(await ctx.fetchBackupPlaylist(stream, url, async () => new Response('#EXTM3U\n#EXTINF:2,stitched-ad\nad.mp4'), true), null);
    assert.equal(tokens.length, count);
});

test('clean original keeps backup without pause or discontinuity, then releases a failed backup', async () => {
    const url = 'https://example.invalid/live.m3u8';
    const state = {IsShowingAd:true, ActiveBackupPlayerType:'embed', RequestedAds:new Set()};
    const messages = [];
    let available = true;
    const ctx = vm.createContext({URL, Map, Set, Date, AdBlockEnabled:true, AdSignifier:'stitched',
        AdSegmentCache:new Map(), StreamInfosByUrl:{[url]:state}, HasTriggeredPlayerReload:false,
        SimulatedAdsDepth:0, IsAdStrippingEnabled:false, postMessage:m=>messages.push(m), console:{log() {}},
        fetchBackupPlaylist:async(s, u, f, retain)=>{
            assert.equal(retain, true);
            return available ? {playerType:'embed', playlist:clean} : null;
        }});
    vm.runInContext(source.slice(source.indexOf('async function processM3U8('), source.indexOf('function parseAttributes(')), ctx);
    const original = clean.replace('segment.mp4', 'original.mp4');
    const held = await ctx.processM3U8(url, original, async()=>{});
    assert.match(held, /segment.mp4/);
    assert.doesNotMatch(held, /#EXT-X-DISCONTINUITY/);
    assert.equal(state.IsShowingAd, false);
    assert.equal(state.ActiveBackupPlayerType, 'embed');
    assert.equal(messages.some(m=>m.key === 'PauseResumePlayer'), false);
    available = false;
    const restored = await ctx.processM3U8(url, original, async()=>{});
    assert.match(restored, /original.mp4/);
    assert.equal(state.ActiveBackupPlayerType, null);
});

test('anonymous backup token omits account headers and cookies without changing authenticated requests', async () => {
    const requests = [];
    const ctx = vm.createContext({ClientID:'fixture-client', AuthorizationHeader:'OAuth fixture',
        ClientIntegrityHeader:'fixture-integrity', ClientSession:'fixture-session',
        ClientVersion:'fixture-version', GQLDeviceID:'fixture-device',
        fetch:async (url, options) => {requests.push(options); return 'response';}});
    const gql = source.slice(source.indexOf('async function gqlRequest('), source.indexOf('function postTwitchWorkerMessage('));
    vm.runInContext(gql, ctx);
    await ctx.getAccessToken('example', 'embed', undefined, true);
    await ctx.getAccessToken('example', 'embed');
    assert.equal(requests[0].credentials, 'omit');
    assert.deepEqual(Object.keys(requests[0].headers).sort(), ['Accept','Client-Id','Client-Integrity','Content-Type']);
    assert.equal(requests[0].headers['Client-Integrity'], 'fixture-integrity');
    assert.equal(requests[1].headers.Authorization, 'OAuth fixture');
    assert.equal(requests[1].headers['Client-Integrity'], 'fixture-integrity');
    assert.equal(ctx.AuthorizationHeader, 'OAuth fixture');
});

test('authenticated advertising backups prioritize anonymous playback at the same rendition and reuse it', async () => {
    const s = setup();
    s.ctx.AuthorizationHeader = 'OAuth fixture';
    const profiles = [];
    s.ctx.getAccessToken = async (channel, type, signal, anonymous) => {
        profiles.push({type, anonymous});
        return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:anonymous?'public':'account',signature:'fixture'}}}));
    };
    const fetcher = async url => {
        if (url.includes('usher.')) return new Response(master.replace('/backup/', new URL(url).searchParams.get('token') === 'public' ? '/public/' : '/account/'));
        return new Response(url.includes('/public/') ? clean : clean.replace(',live', ',stitched-ad'));
    };
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.equal(result.playerType, 'embed-anonymous');
    assert.equal(profiles.length, 1);
    assert.deepEqual(profiles.map(p=>p.anonymous), [true]);
    assert.match(result.playlist, /\/public\/segment.mp4/);
    await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.equal(profiles.length, 1, 'cache refresh must keep using the public backup');
});

test('anonymous fallback does not accept a lower quality rendition', async () => {
    const s = setup();
    s.ctx.AuthorizationHeader = 'OAuth fixture';
    let mediaRequests = 0;
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', async url => {
        if (!url.includes('usher.')) mediaRequests++;
        return new Response(master.replace('1920x1080', '640x360'));
    });
    assert.equal(result, null);
    assert.equal(s.tokens.length, 6);
    assert.equal(mediaRequests, 0);
});

test('rendition mismatch diagnostics identify quality differences without media URLs', async () => {
    const s = setup();
    const messages = [];
    s.ctx.postMessage = message => messages.push(message);
    await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', async () => new Response(master.replace('1920x1080', '640x360')));
    const failures = messages.filter(message => message.error === 'no-matching-rendition');
    assert.equal(failures.length, 6);
    assert.equal(failures[0].rendition.profile, 'embed-anonymous');
    assert.equal(failures[1].rendition.profile, 'popout-anonymous');
    assert.equal(failures[0].rendition.requested.resolution, '1920x1080');
    assert.equal(failures[0].rendition.available[0].resolution, '640x360');
    assert.equal(failures[0].rendition.available[0].fps, 60);
    assert.doesNotMatch(JSON.stringify(failures), /https:|example\.invalid|test-token|test-signature/);
});
test('backup requests a token and matched rendition, resolving relative media and init URLs', async () => {
    const s = setup();
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', s.fetcher);
    assert.equal(result.playerType, 'embed-anonymous');
    assert.equal(s.tokens.length, 1);
    assert.equal(s.requests.length, 2);
    assert.equal(new URL(s.requests[0].url).searchParams.get('token'), 'test-token');
    assert.match(result.playlist, /URI="https:\/\/media.example.invalid\/backup\/init.mp4"/);
    assert.match(result.playlist, /https:\/\/media.example.invalid\/backup\/segment.mp4/);
    assert.equal(s.stream.backupPending, null);
});
test('ad-bearing backup is rejected and exhausted profiles are rate limited', async () => {
    const s = setup();
    const fetcher = async url => new Response(url.includes('usher.') ? master : clean.replace(',live', ',stitched-ad'));
    assert.equal(await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher), null);
    assert.equal(s.tokens.length, 6);
    assert.equal(await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher), null);
    assert.equal(s.tokens.length, 6);
});

test('backup diagnostics preserve the actual media rejection without logging signed URLs', async () => {
    const s = setup();
    const events = [];
    s.ctx.postMessage = event => events.push(event);
    const fetcher = async url => new Response(url.includes('usher.') ? master : clean.replace(',live', ',stitched-ad'));
    assert.equal(await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher), null);
    assert.equal(events.length, 1);
    assert.equal(events[0].error, 'media-rejected-markers:stitched');
    assert.doesNotMatch(JSON.stringify(events), /https:|test-token|test-signature/);
});

test('backup accepts non-ad Twitch date ranges and still rejects an explicit ad date range', async () => {
    for (const className of ['timestamp','twitch-session','twitch-stream-source','twitch-trigger','twitch-ad']) {
        const s=setup();
        const tag='#EXT-X-DATERANGE:ID="deadbeef",CLASS="'+className+'",START-DATE="2026-09-14T17:00:00Z",X-TV-TWITCH-SESSIONID="test"';
        const fetcher=async url=>new Response(url.includes('usher.')?master:clean.replace('#EXTINF:',tag+'\n#EXTINF:'));
        const result=await s.ctx.fetchBackupPlaylist(s.stream,'https://media.example.invalid/main.m3u8',fetcher);
        if(className==='twitch-ad') assert.equal(result,null);
        else {assert.equal(result.playerType,'embed-anonymous');assert.ok(result.playlist.includes(tag));}
    }
});

test('a validated backup URL is refreshed without requesting a new token for every playlist poll', async () => {
    const s = setup();
    await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', s.fetcher);
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8?refresh=1', s.fetcher);
    assert.equal(result.playerType, 'embed-anonymous');
    assert.equal(s.tokens.length, 1);
    assert.equal(s.requests.length, 3);
    assert.equal(s.requests[2].url, 'https://media.example.invalid/backup/index.m3u8');
});

test('cached backup is revalidated and rejected when it starts serving ads', async () => {
    const s = setup();
    await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', s.fetcher);
    const fetcher = async url => new Response(url.includes('usher.') ? master : clean.replace(',live', ',stitched-ad'));
    assert.equal(await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher), null);
    assert.equal(s.stream.backupVariants.size, 0);
});
test('backup never silently switches to a different codec or resolution', async () => {
    const s = setup();
    let mediaRequests = 0;
    const fetcher = async url => {
        if (!url.includes('usher.')) mediaRequests++;
        return new Response(master.replace('1920x1080', '640x360'));
    };
    assert.equal(await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher), null);
    assert.equal(mediaRequests, 0);
});

test('an unavailable live backup shields ads without inserting HLS gaps while preserving media timing', async () => {
    const ctx = vm.createContext({URL, Map, Set, Date, AdBlockEnabled: true, AdSignifier:'stitched',
        AdSegmentCache:new Map(), AllSegmentsAreAdSegments:false, StreamInfosByUrl:{},
        HasTriggeredPlayerReload:false, SimulatedAdsDepth:0, IsAdStrippingEnabled:true,
        fetchBackupPlaylist:async () => null, postMessage() {}, console:{log() {}}});
    const strip = source.slice(source.indexOf('function stripAdSegments('), source.indexOf('function getStreamUrlForResolution('));
    const process = source.slice(source.indexOf('async function processM3U8('), source.indexOf('function parseAttributes('));
    vm.runInContext(strip + '\n' + process, ctx);
    const input = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA-SEQUENCE:42\n#EXTINF:2.000,stitched-ad\nhttps://example.invalid/ad.ts';
    const output = await ctx.processM3U8('https://example.invalid/live.m3u8', input, async () => {throw Error('unexpected fetch');});
    assert.doesNotMatch(output, /#EXT-X-GAP/);
    assert.match(output, /#EXTINF:2.000,stitched-ad/);
    assert.doesNotMatch(output, /0\.1|data:video/);
    assert.equal(ctx.AdSegmentCache.has('https://example.invalid/ad.ts'), true);
});

for (const hasAds of [true, false]) {
    test(`playlist processing failure ${hasAds ? 'never leaks ads through a native retry' : 'preserves a clean playlist'}`, async () => {
        let calls = 0;
        const playlist = '#EXTM3U\n#EXTINF:2,' + (hasAds ? 'stitched-ad' : 'live') + '\nsegment.ts';
        const ctx = vm.createContext({URL, Response, AdBlockEnabled:true, VodUnlockEnabled:false,
            AdSegmentCache:new Map(), console:{log() {}, error() {}},
            fetch: async () => {calls++; return new Response(playlist);},
            processM3U8: async () => {throw new Error('parser failed');}});
        const hook = source.slice(source.indexOf('function hookWorkerFetch('), source.indexOf('function stripAdSegments('));
        vm.runInContext(hook + '\nhookWorkerFetch();', ctx);
        const request = ctx.fetch('https://example.invalid/live.m3u8');
        const resp = await request;
        assert.equal(resp.status, 200, 'Must return 200 OK to prevent network error #2000');
        assert.equal(calls, 1);
    });
}

test('returning from a backup declares a decoder discontinuity before the original initialization map', async () => {
    const url = 'https://example.invalid/live.m3u8';
    const state = {IsShowingAd:true, ActiveBackupPlayerType:'embed', RequestedAds:new Set()};
    const ctx = vm.createContext({URL, Map, Set, Date, AdBlockEnabled:true, AdSignifier:'stitched',
        AdSegmentCache:new Map(), StreamInfosByUrl:{[url]:state}, HasTriggeredPlayerReload:false,
        SimulatedAdsDepth:0, IsAdStrippingEnabled:true, postMessage() {}, console:{log() {}},
        fetchBackupPlaylist:async()=>null});
    const code = source.slice(source.indexOf('async function processM3U8('), source.indexOf('function parseAttributes('));
    vm.runInContext(code, ctx);
    const input = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:123\n#EXT-X-MAP:URI="original.mp4"\n#EXTINF:2,live\noriginal-123.mp4';
    const output = await ctx.processM3U8(url, input, async () => {});
    assert.match(output, /#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="original.mp4"/);
    assert.equal(state.ActiveBackupPlayerType, null);
});

test('backup switch keeps the same discontinuity on overlapping polls and advances its sequence when it leaves', async () => {
    const url = 'https://example.invalid/live.m3u8';
    const state = {IsShowingAd:false, ActiveBackupPlayerType:null, RequestedAds:new Set()};
    let backupPlaylist = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DISCONTINUITY-SEQUENCE:7\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,live\nsegment100.mp4\n#EXTINF:2,live\nsegment101.mp4';
    const ctx = vm.createContext({URL, Map, Set, Date, AdBlockEnabled:true, AdSignifier:'stitched',
        AdSegmentCache:new Map(), StreamInfosByUrl:{[url]:state}, HasTriggeredPlayerReload:false,
        SimulatedAdsDepth:0, IsAdStrippingEnabled:false, postMessage() {}, console:{log() {}},
        fetchBackupPlaylist:async()=>({playerType:'embed',playlist:backupPlaylist})});
    const code = source.slice(source.indexOf('async function processM3U8('), source.indexOf('function parseAttributes('));
    vm.runInContext(code, ctx);
    const ad = '#EXTM3U\n#EXTINF:2,stitched-ad\nad.ts';
    const first = await ctx.processM3U8(url, ad, async()=>{});
    const second = await ctx.processM3U8(url, ad, async()=>{});
    assert.equal(second, first, 'an unchanged segment must retain its discontinuity on the next poll');
    assert.match(first, /#EXT-X-DISCONTINUITY\n#EXT-X-MAP/);
    backupPlaylist = backupPlaylist.replace('SEQUENCE:100','SEQUENCE:101').replace('#EXTINF:2,live\nsegment100.mp4\n','');
    const third = await ctx.processM3U8(url, ad, async()=>{});
    assert.match(third, /#EXT-X-DISCONTINUITY-SEQUENCE:8/);
    assert.doesNotMatch(third, /#EXT-X-DISCONTINUITY\n/);
    assert.equal(await ctx.processM3U8(url, ad, async()=>{}), third, 'repeated polls must not increment the offset again');
});

test('source boundary handling preserves native discontinuities and keeps rendition state separate', () => {
    const ctx = vm.createContext({Map});
    vm.runInContext(source.slice(source.indexOf('function stabilizeSourceBoundary('), source.indexOf('function parseAttributes(')), ctx);
    const state = {ActiveBackupPlayerType:'embed'};
    const native = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,live\n100.mp4';
    assert.equal(ctx.stabilizeSourceBoundary(native, 'https://example.invalid/720.m3u8', state, true), native);
    const next = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:101\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXTINF:2,live\n101.mp4';
    assert.equal(ctx.stabilizeSourceBoundary(next, 'https://example.invalid/720.m3u8', state, false), next);
    const clean = native.replace('#EXT-X-DISCONTINUITY\n','');
    assert.equal(ctx.stabilizeSourceBoundary(clean, 'https://example.invalid/1080.m3u8', state, false), clean);
    const lateBoundary = clean + '\n#EXT-X-DISCONTINUITY\n#EXTINF:2,live\n101.mp4';
    const switched = ctx.stabilizeSourceBoundary(lateBoundary, 'https://example.invalid/480.m3u8', state, true);
    assert.equal(switched.split('#EXT-X-DISCONTINUITY\n').length - 1, 2, 'a later upstream boundary does not cover the first switched segment');
    assert.equal(ctx.stabilizeSourceBoundary(lateBoundary, 'https://example.invalid/480.m3u8?refresh=1', state, false), switched);
});

test('timeline diagnostics expose timing differences without exporting signed URLs or playlist metadata', () => {
    const messages = [];
    const ctx = vm.createContext({Map, Date, postMessage:message=>messages.push(message)});
    vm.runInContext(source.slice(source.indexOf('function summarizePlaylistTimeline('), source.indexOf('function parseAttributes(')), ctx);
    const playlist = sequence => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + sequence + '\n#EXT-X-DISCONTINUITY-SEQUENCE:7\n#EXT-X-PROGRAM-DATE-TIME:2026-09-15T01:00:00Z\n#EXTINF:2.5,live\nhttps://private.invalid/segment?token=SECRET\n#EXTINF:2,live\nhttps://private.invalid/next?sig=SECRET';
    const state = {ActiveBackupPlayerType:null};
    const url = 'https://private.invalid/master?token=SECRET';
    ctx.recordPlaylistTransition(state, url, playlist(100), playlist(100));
    assert.equal(messages.length, 0);
    state.ActiveBackupPlayerType = 'embed-anonymous';
    ctx.recordPlaylistTransition(state, url, playlist(101), playlist(900));
    assert.equal(messages.length, 1);
    assert.equal(messages[0].event, 'playlist-source-transition');
    assert.equal(messages[0].timeline.previous.output.mediaSequence, 100);
    assert.equal(messages[0].timeline.current.output.mediaSequence, 900);
    assert.equal(messages[0].timeline.current.output.durationSeconds, 4.5);
    assert.equal(messages[0].timeline.current.output.datedEdgeMs, Date.parse('2026-09-15T01:00:04.500Z'));
    ctx.recordPlaylistTransition(state, url, playlist(102), playlist(901));
    assert.equal(messages.length, 1, 'normal polls must not flood logs');
    ctx.recordPlaylistTransition(state, url, playlist(103), playlist(899));
    assert.equal(messages[1].event, 'playlist-sequence-regression');
    assert.doesNotMatch(JSON.stringify(messages), /SECRET|private\.invalid|token=|sig=/);
    const unknown = ctx.summarizePlaylistTimeline('#EXTM3U\n#EXTINF:2,live\nsegment.ts');
    assert.equal(unknown.firstDatedSegmentMs, null);
    assert.equal(unknown.datedEdgeMs, null);
});

test('parser failure does not expose a playlist identified only by an advertising date range', async () => {
    for (const marker of ['CLASS="twitch-ad"', 'ID="preroll-123"', 'SCTE35-OUT=0x1234']) {
        const playlist='#EXTM3U\n#EXT-X-DATERANGE:ID="test",'+marker+',START-DATE="2026-09-14T17:00:00Z"\n#EXTINF:2,\nsegment.ts';
        let calls=0;
        const ctx=vm.createContext({URL,Response,AdBlockEnabled:true,VodUnlockEnabled:false,AdSegmentCache:new Map(),
            console:{log(){},error(){}},fetch:async()=>{calls++;return new Response(playlist);},
            processM3U8:async()=>{throw new Error('parser failed');}});
        const hook=source.slice(source.indexOf('function hookWorkerFetch('),source.indexOf('function stripAdSegments('));
        vm.runInContext(hook+'\nhookWorkerFetch();',ctx);
        const resp = await ctx.fetch('https://example.invalid/live.m3u8');
        assert.equal(resp.status, 200, 'Must return 200 OK without crashing with network error #2000');
        assert.equal(calls, 1);
    }
});

test('fetchBackupPlaylist uses 250ms reactive timeout per profile', async () => {
    const s = setup();
    const timeoutDelays = [];
    s.ctx.setTimeout = (fn, delay) => {
        timeoutDelays.push(delay);
        return setTimeout(fn, delay);
    };
    const now = Date.now();
    s.ctx.Date = { now: () => now };
    const fetcher = async url => new Response(url.includes('usher.') ? master : clean);
    await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.ok(timeoutDelays.length > 0, 'setTimeout must be invoked for controller timeout');
    assert.equal(timeoutDelays[0], 250, 'Timeout must be 250ms per profile');
});

test('backupRetryAfter cooldown is set to 30000ms upon failure to prevent 2nd freeze in midroll', async () => {
    const s = setup();
    const startTime = Date.now();
    const fetcher = async () => new Response('invalid');
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.equal(result, null);
    assert.ok(s.stream.backupRetryAfter >= startTime + 30000, 'backupRetryAfter must be at least 30s in future');
    assert.ok(s.stream.backupRetryAfter <= startTime + 35000, 'backupRetryAfter must not exceed expected 30s range');
});

test('fetchBackupPlaylist avoids excessive blocking and returns null cleanly when search duration exceeds limit', async () => {
    const s = setup();
    let profileCount = 0;
    let fakeTime = 1000000;
    s.ctx.Date = {
        now() {
            return fakeTime;
        }
    };
    s.ctx.getAccessToken = async (channel, type, signal) => {
        profileCount++;
        fakeTime += 300; // Advance time past MAX_SEARCH_DURATION_MS (250ms)
        return new Response(JSON.stringify({data: {streamPlaybackAccessToken: {value: 'test', signature: 'sig'}}}));
    };
    const fetcher = async () => new Response('invalid');
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.equal(result, null);
    assert.equal(profileCount, 1, 'Search loop must abort after first profile if duration limit exceeded');
    assert.equal(s.stream.backupRetryAfter, 1000000 + 300 + 30000);
});

test('cached variant revalidation failure accounts for overall search budget and prevents secondary blocking loop', async () => {
    const s = setup();
    let profileCount = 0;
    let fakeTime = 1000000;
    s.ctx.Date = {
        now() {
            return fakeTime;
        }
    };
    s.stream.backupVariants = new Map([
        ['1920x1080|60|avc1.64002A,mp4a.40.2', {
            url: 'https://media.example.invalid/cached.m3u8',
            playerType: 'embed',
            expires: fakeTime + 10000
        }]
    ]);
    s.ctx.getAccessToken = async () => {
        profileCount++;
        return new Response(JSON.stringify({data: {streamPlaybackAccessToken: {value: 'test', signature: 'sig'}}}));
    };
    const fetcher = async url => {
        if (url.includes('cached.m3u8')) {
            fakeTime += 300;
            return new Response('invalid');
        }
        return new Response('invalid');
    };
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.equal(result, null);
    assert.equal(profileCount, 0, 'Candidate profile search must not run if cached revalidation consumed entire budget');
    assert.equal(s.stream.backupRetryAfter, 1000000 + 300 + 30000);
});

test('profile loop aborts early when remaining search duration is below 50ms threshold', async () => {
    const s = setup();
    let profileCount = 0;
    let fakeTime = 1000000;
    s.ctx.Date = {
        now() {
            return fakeTime;
        }
    };
    s.ctx.getAccessToken = async () => {
        profileCount++;
        fakeTime += 210; // Leaves 40ms (< 50ms)
        return new Response('invalid');
    };
    const fetcher = async () => new Response('invalid');
    const result = await s.ctx.fetchBackupPlaylist(s.stream, 'https://media.example.invalid/main.m3u8', fetcher);
    assert.equal(result, null);
    assert.equal(profileCount, 1, 'Search loop must stop when remaining time < 50ms instead of launching futile requests');
});


