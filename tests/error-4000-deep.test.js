const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const interceptorSource = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'twitch-interceptor.js'), 'utf8');

function extractFn(src, name, nextName) {
    const start = src.indexOf(`function ${name}(`);
    const end = src.indexOf(`function ${nextName}(`, start);
    assert.notEqual(start, -1, `${name} must exist`);
    assert.notEqual(end, -1, `${nextName} must follow ${name}`);
    return src.slice(start, end).trim();
}

// Build a minimal authentic fMP4 media fragment (moof + traf + tfdt + mdat)
function createMockFmp4Fragment(trackId, baseDecodeTime, is64Bit = false) {
    const tfdtSize = is64Bit ? 20 : 16;
    const trafSize = 8 + tfdtSize;
    const moofSize = 8 + trafSize;
    const mdatSize = 16;
    const totalSize = moofSize + mdatSize;
    const buf = Buffer.alloc(totalSize);

    // moof box
    buf.writeUInt32BE(moofSize, 0);
    buf.write('moof', 4, 'ascii');

    // traf box
    buf.writeUInt32BE(trafSize, 8);
    buf.write('traf', 12, 'ascii');

    // tfdt box
    buf.writeUInt32BE(tfdtSize, 16);
    buf.write('tfdt', 20, 'ascii');
    buf.writeUInt8(is64Bit ? 1 : 0, 24); // version
    buf.writeUInt8(0, 25); buf.writeUInt8(0, 26); buf.writeUInt8(0, 27); // flags

    if (is64Bit) {
        buf.writeBigUInt64BE(BigInt(baseDecodeTime), 28);
    } else {
        buf.writeUInt32BE(Number(baseDecodeTime), 28);
    }

    // mdat box
    const mdatOffset = moofSize;
    buf.writeUInt32BE(mdatSize, mdatOffset);
    buf.write('mdat', mdatOffset + 4, 'ascii');
    buf.fill(0xAA, mdatOffset + 8, totalSize);

    return buf;
}

test('Error #4000 Fix 1: cloneAndAdvanceFmp4 advances tfdt monotonically and workerFetch serves zero-drift silent neutral CMAF (never looping streamer audio/video)', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const authenticFragment32 = createMockFmp4Fragment(1, 10000000, false);

    const sandbox = {
        fetch: async () => new Response(authenticFragment32.buffer, {
            status: 200,
            headers: { 'content-type': 'video/mp4' }
        }),
        Response,
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, sandbox);

    // 1. Direct cloneAndAdvanceFmp4 verification on 32-bit tfdt fragment
    const adv1 = Buffer.from(sandbox._cloneAndAdvanceFmp4({ buffer: authenticFragment32.buffer.slice(authenticFragment32.byteOffset, authenticFragment32.byteOffset + authenticFragment32.byteLength) }, 1));
    const adv2 = Buffer.from(sandbox._cloneAndAdvanceFmp4({ buffer: authenticFragment32.buffer.slice(authenticFragment32.byteOffset, authenticFragment32.byteOffset + authenticFragment32.byteLength) }, 2));
    assert.equal(adv1.toString('ascii', 4, 8), 'moof');
    assert.equal(adv2.toString('ascii', 4, 8), 'moof');
    const time1 = adv1.readUInt32BE(28);
    const time2 = adv2.readUInt32BE(28);
    assert.ok(time1 > 10000000, `First advanced timestamp (${time1}) must advance from original (10000000)`);
    assert.ok(time2 > time1, `Second advanced timestamp (${time2}) must strictly advance past first (${time1})`);

    // 2. workerFetch ad segments MUST serve silent neutral CMAF (never looping real live-segment-1.mp4!)
    const primeResp = await sandbox.workerFetch('https://video-edge.example/live-segment-1.mp4');
    assert.equal(primeResp.status, 200);
    await new Promise(r => setTimeout(r, 20));

    sandbox.AdSegmentCache.set('https://video-edge.example/ad-seg-1.mp4', Date.now());
    sandbox.AdSegmentCache.set('https://video-edge.example/ad-seg-2.mp4', Date.now());
    const adBytes1 = Buffer.from(await (await sandbox.workerFetch('https://video-edge.example/ad-seg-1.mp4')).arrayBuffer());
    const adBytes2 = Buffer.from(await (await sandbox.workerFetch('https://video-edge.example/ad-seg-2.mp4')).arrayBuffer());
    assert.notEqual(adBytes1.length, authenticFragment32.length, 'Ad segment must NEVER repeat cached real live media bytes');
    assert.equal(adBytes1.toString('ascii', 4, 8), 'moof');
    assert.equal(adBytes2.toString('ascii', 4, 8), 'moof');
    assert.ok(readMoofMetadata(adBytes2)[0].tfdt > readMoofMetadata(adBytes1)[0].tfdt, 'Consecutive neutral ad segments must strictly advance tfdt');
});


test('Error #4000 Fix 2: M3U8 network fallback never generates fake segment-live.ts or shield-segment.ts', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    let shouldFail = true;
    const validManifest = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,live\nhttps://video-edge.example/seg100.mp4';
    const sandbox = {
        fetch: async (url) => {
            if (shouldFail) {
                throw new TypeError('Simulated CDN drop');
            }
            return new Response(validManifest, {
                status: 200,
                headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
            });
        },
        Response,
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, sandbox);

    // 1. When no cached playlist is available, fallback must be valid minimal HLS without fake segments
    const initialResp = await sandbox.workerFetch('https://video-edge.example/channel/live.m3u8');
    assert.equal(initialResp.status, 200);
    const initialText = await initialResp.text();
    assert.ok(initialText.includes('#EXTM3U'), 'Fallback must contain valid HLS tag');
    assert.ok(!initialText.includes('segment-live.ts'), 'Must never emit fake segment-live.ts into MSE');
    assert.ok(!initialText.includes('shield-segment.ts'), 'Must never emit fake shield-segment.ts into MSE');

    // 2. Prime cache with valid manifest
    shouldFail = false;
    await sandbox.workerFetch('https://video-edge.example/channel/live.m3u8');

    // 3. Subsequent failure must serve genuine cached playlist, not fake shield-segment.ts or segment-live.ts
    shouldFail = true;
    const cachedResp = await sandbox.workerFetch('https://video-edge.example/channel/live.m3u8');
    assert.equal(cachedResp.status, 200);
    const cachedText = await cachedResp.text();

    assert.ok(cachedText.includes('#EXTM3U'), 'Fallback must contain valid HLS tag');
    assert.ok(!cachedText.includes('segment-live.ts'), 'Must never emit fake segment-live.ts into MSE');
    assert.ok(!cachedText.includes('shield-segment.ts'), 'Must never emit fake shield-segment.ts into MSE');
    assert.ok(cachedText.includes('#EXTINF:2.000,live'), 'Must contain authentic cached EXTINF segment');
});

test('Error #4000 Fix 2: Master and media playlist catches re-throw AbortError without poisoning sink', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const abortErr = new Error('The user aborted a request.');
    abortErr.name = 'AbortError';

    const sandbox = {
        fetch: async () => {
            throw abortErr;
        },
        Response,
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`
        ${hookCode}
        hookWorkerFetch();
        this.workerFetch = fetch;
    `, sandbox);

    // Master playlist abort
    await assert.rejects(
        async () => {
            await sandbox.workerFetch('https://usher.ttvnw.net/api/channel/hls/teststream.m3u8');
        },
        (err) => err.name === 'AbortError',
        'Master playlist must re-throw AbortError'
    );

    // Variant playlist abort
    await assert.rejects(
        async () => {
            await sandbox.workerFetch('https://video-edge.example/channel/1080p60.m3u8');
        },
        (err) => err.name === 'AbortError',
        'Variant playlist must re-throw AbortError'
    );
});

test('Error #4000 Fix 3: No fake shielded_token fabricated and only genuine GQL tokens accepted', () => {
    // Assert no fake signature or shielded_token strings exist in twitch-interceptor.js
    assert.ok(!interceptorSource.includes('shielded_token'), 'twitch-interceptor.js must not fabricate fake shielded_token');
    assert.ok(!interceptorSource.includes('"signature": "shielded_token"'), 'No fake signature: shielded_token permitted');
});

test('Error #4000 Fix 4: adRecovery.reload keeps buffering reloads gentle (no setSrc) and uses setSrc ONLY on terminal Error / dead detached MSE hardReset', () => {
    const reloadSection = interceptorSource.slice(
        interceptorSource.indexOf('const adRecovery = createAdRecoveryController({'),
        interceptorSource.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );

    let setSrcCalls = [];
    let playCalls = 0;
    const posted = [];
    const mockPlayer = {
        core: { state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8' } },
        getHTMLVideoElement: () => ({ paused: false, currentTime: 10, buffered: { length: 1, start: () => 0, end: () => 12 } }),
        getState: () => 'Buffering',
        isPaused: () => false,
        play: () => { playCalls++; }
    };
    const mockState = {
        props: { content: { type: 'live' } },
        setSrc: (opts) => setSrcCalls.push(opts)
    };
    const ctx = vm.createContext({
        Date, URL, AdBlockEnabled: true, isActivelyStrippingAds: false, isServingNeutralMedia: false,
        neutralMediaChannel: '', playerForMonitoringBuffering: { player: mockPlayer, state: mockState },
        document: { querySelector: () => null }, window: { location: { pathname: '/kaydop' } },
        console: { info() {} }, getPlayerAndState: () => ({ player: mockPlayer, state: mockState }),
        postTwitchWorkerMessage: (key, value) => posted.push({ key, value }),
        createAdRecoveryController: (opts) => opts
    });
    vm.runInContext(`${reloadSection}\nthis._opts = adRecovery;`, ctx);

    // 1. Gentle buffering reload (hardReset: false) must NEVER invoke setSrc and must send soft TriggeredPlayerReload
    ctx._opts.reload({ hardReset: false, reason: 'buffering-stall' });
    assert.equal(setSrcCalls.length, 0, 'Gentle buffering reload must NOT invoke setSrc');
    assert.equal(playCalls, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: false } }]);

    // 2. Hard reset (terminal Error #3000 / detached MSE) MUST reset worker caches and invoke setSrc cleanly
    posted.length = 0;
    ctx._opts.reload({ hardReset: true, reason: 'terminal-error' });
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: true } }]);
    assert.deepEqual(JSON.parse(JSON.stringify(setSrcCalls)), [{ isNewMediaPlayerInstance: false, refreshAccessToken: true }]);
    assert.equal(playCalls, 2);
});

test('Error #4000 Root Cause 2B: neutralTsBase64 is 188-byte aligned 1080p H.264 + AAC MPEG-TS with >= 0.5s duration', () => {
    const tsMatch = interceptorSource.match(/const neutralTsBase64 = '([^']+)';/);
    assert.ok(tsMatch, 'neutralTsBase64 must be present');
    const tsBuf = Buffer.from(tsMatch[1], 'base64');
    assert.equal(tsBuf.length % 188, 0, 'MPEG-TS buffer must be a multiple of 188 bytes');
    const packetCount = tsBuf.length / 188;
    assert.ok(packetCount >= 10, 'MPEG-TS buffer must contain enough packets for video + audio frames');
    for (let i = 0; i < packetCount; i++) {
        assert.equal(tsBuf[i * 188], 0x47, `Packet ${i} must start with 0x47 sync byte`);
    }
});

test('Error #4000 Root Cause 2C: stabilizeSourceBoundary never captures or re-injects an #EXT-X-MAP URI present in AdInitMapCache', () => {
    const fnStart = interceptorSource.lastIndexOf('function stabilizeSourceBoundary(');
    const fnEnd = interceptorSource.indexOf('function summarizePlaylistTimeline(', fnStart);
    const fnCode = interceptorSource.slice(fnStart, fnEnd);

    const adMapUri = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/OpaqueAdMap.mp4';
    const liveMapUri = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/OpaqueLiveMap.mp4';
    const sandbox = {
        AdInitMapCache: new Set([adMapUri]),
        AdSegmentCache: new Map([[adMapUri, Date.now()]])
    };
    vm.createContext(sandbox);
    vm.runInContext(`${fnCode}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, sandbox);

    const streamInfo = {};
    const playlistUrl = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/playlist/index-dvr.m3u8';
    const adPlaylist = `#EXTM3U\n#EXT-X-MAP:URI="${adMapUri}"\n#EXTINF:2.0,live\nseg1.mp4`;
    sandbox.stabilizeSourceBoundary(adPlaylist, playlistUrl, streamInfo, false);
    assert.equal(streamInfo.nativeSourceMapTag, undefined, 'stabilizeSourceBoundary must NOT capture opaque map URI known in AdInitMapCache');

    const livePlaylist = `#EXTM3U\n#EXT-X-MAP:URI="${liveMapUri}"\n#EXTINF:2.0,live\nseg2.mp4`;
    sandbox.stabilizeSourceBoundary(livePlaylist, playlistUrl, streamInfo, false);
    assert.equal(streamInfo.nativeSourceMapTag, `#EXT-X-MAP:URI="${liveMapUri}"`, 'stabilizeSourceBoundary must capture valid live map URI');
});

test('Error #4000 & Preroll Stall Root Cause 3A: gqlRequest always specifies credentials: omit to prevent CORS failure on gql.twitch.tv', async () => {
    const fnStart = interceptorSource.indexOf('async function gqlRequest(');
    const fnEnd = interceptorSource.indexOf('async function getAccessToken(', fnStart);
    const fnCode = interceptorSource.slice(fnStart, fnEnd);

    let capturedOptions = null;
    const sandbox = {
        ClientID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        AuthorizationHeader: 'OAuth secret-token',
        ClientIntegrityHeader: 'integrity-token',
        ClientSession: 'session-1',
        ClientVersion: 'version-1',
        GQLDeviceID: 'device-1',
        fetch: async (url, options) => {
            capturedOptions = options;
            return { status: 200, ok: true };
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${fnCode}; this.gqlRequest = gqlRequest;`, sandbox);

    await sandbox.gqlRequest({ operationName: 'PlaybackAccessToken' });
    assert.ok(capturedOptions, 'gqlRequest must call fetch');
    assert.equal(capturedOptions.credentials, 'omit', 'gqlRequest must always use credentials: omit even when AuthorizationHeader is set');
});

// Helper: build a multi-moof chunked CMAF segment (simulating real Twitch ~60-moof 2.0s segments)
function createMultiMoofFragment(moofCount, sampleDurationPerMoof, baseDecodeStart = 1000000) {
    const chunks = [];
    for (let m = 0; m < moofCount; m++) {
        const mfhdSize = 16;
        const tfhdSize = 20; // flags = 0x000008 (default-sample-duration-present)
        const tfdtSize = 16; // version 0
        const trunSize = 16; // sample_count = 1
        const trafSize = 8 + tfhdSize + tfdtSize + trunSize;
        const moofSize = 8 + mfhdSize + trafSize;
        const mdatSize = 12;
        const buf = Buffer.alloc(moofSize + mdatSize);
        let p = 0;
        buf.writeUInt32BE(moofSize, p); buf.write('moof', p + 4, 'ascii'); p += 8;
        buf.writeUInt32BE(mfhdSize, p); buf.write('mfhd', p + 4, 'ascii'); buf.writeUInt32BE(m + 1, p + 12); p += mfhdSize;
        buf.writeUInt32BE(trafSize, p); buf.write('traf', p + 4, 'ascii'); p += 8;
        buf.writeUInt32BE(tfhdSize, p); buf.write('tfhd', p + 4, 'ascii'); buf.writeUInt32BE(0x000008, p + 8); buf.writeUInt32BE(2, p + 12); buf.writeUInt32BE(sampleDurationPerMoof, p + 16); p += tfhdSize;
        buf.writeUInt32BE(tfdtSize, p); buf.write('tfdt', p + 4, 'ascii'); buf.writeUInt32BE(baseDecodeStart + m * sampleDurationPerMoof, p + 12); p += tfdtSize;
        buf.writeUInt32BE(trunSize, p); buf.write('trun', p + 4, 'ascii'); buf.writeUInt32BE(1, p + 12); p += trunSize;
        buf.writeUInt32BE(mdatSize, p); buf.write('mdat', p + 4, 'ascii');
        chunks.push(buf);
    }
    return Buffer.concat(chunks);
}

function readMoofMetadata(buf) {
    const out = [];
    let off = 0;
    while (off + 8 <= buf.length) {
        const sz = buf.readUInt32BE(off);
        const tp = buf.toString('ascii', off + 4, off + 8);
        if (sz < 8 || off + sz > buf.length) break;
        if (tp === 'moof') {
            let seq = null;
            let tfdt = null;
            let inner = off + 8;
            while (inner + 8 <= off + sz) {
                const ssz = buf.readUInt32BE(inner);
                const stp = buf.toString('ascii', inner + 4, inner + 8);
                if (stp === 'mfhd') seq = buf.readUInt32BE(inner + 12);
                if (stp === 'traf') {
                    let scan = inner + 8;
                    while (scan + 8 <= inner + ssz) {
                        const lsz = buf.readUInt32BE(scan);
                        const ltp = buf.toString('ascii', scan + 4, scan + 8);
                        if (ltp === 'tfdt') {
                            tfdt = buf[scan + 8] === 1
                                ? Number(buf.readBigUInt64BE(scan + 12))
                                : buf.readUInt32BE(scan + 12);
                        }
                        scan += lsz;
                    }
                }
                inner += ssz;
            }
            out.push({ seq, tfdt });
        }
        off += sz;
    }
    return out;
}

test('Error #4000 Fix 5: Codec-matched neutral CMAF serves matching hev1/hvc1/av01/mp4a/avc1 init+media and isolates cross-codec caches', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const avcLiveInit = Buffer.concat([
        Buffer.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
        Buffer.from([0, 0, 0, 20, 0x6d, 0x6f, 0x6f, 0x76, 0x61, 0x76, 0x63, 0x31, 0x6d, 0x70, 0x34, 0x61, 0, 0, 0, 0])
    ]);
    const segmentCodecByUrl = new Map([
        ['https://edge.example/hevc-init.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2'],
        ['https://edge.example/hevc-seg.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2'],
        ['https://edge.example/hvc1-init.mp4', 'hvc1.1.6.L150.90,mp4a.40.2'],
        ['https://edge.example/av1-init.mp4', 'av01.0.08M.08,mp4a.40.2'],
        ['https://edge.example/audio-init.mp4', 'mp4a.40.2'],
        ['https://edge.example/avc-live-init.mp4', 'avc1.4D401F,mp4a.40.2'],
        ['https://edge.example/hevc-err-init.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2']
    ]);
    const sandbox = {
        fetch: async (url) => {
            if (String(url).includes('avc-live-init.mp4')) {
                return new Response(avcLiveInit, { status: 200, headers: { 'content-type': 'video/mp4' } });
            }
            return new Response('unavailable', { status: 503 });
        },
        Response,
        URL,
        AdBlockEnabled: true,
        AdSegmentCache: new Map([
            ['https://edge.example/hevc-seg.mp4', Date.now()]
        ]),
        AdInitMapCache: new Set([
            'https://edge.example/hevc-init.mp4',
            'https://edge.example/hvc1-init.mp4',
            'https://edge.example/av1-init.mp4',
            'https://edge.example/audio-init.mp4'
        ]),
        LiveInitMapCache: new Set(['https://edge.example/avc-live-init.mp4']),
        SegmentCodecByUrl: segmentCodecByUrl,
        StreamInfos: { streamer: { ChannelName: 'streamer', isFmp4: true } },
        StreamInfosByUrl: {},
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${hookCode}; hookWorkerFetch(); this.workerFetch = fetch;`, sandbox);

    // 1. Prime AVC live init cache on the same channel
    const liveAvcResp = await sandbox.workerFetch('https://edge.example/avc-live-init.mp4');
    assert.equal(liveAvcResp.status, 200);
    await new Promise(r => setTimeout(r, 20));

    // 2. Switch to 1440p60 HEVC (hev1): MUST serve HEVC init (hev1), NEVER cached AVC init!
    const hevcInitBuf = Buffer.from(await (await sandbox.workerFetch('https://edge.example/hevc-init.mp4')).arrayBuffer());
    assert.equal(hevcInitBuf.toString('ascii', 4, 8), 'ftyp');
    assert.ok(hevcInitBuf.includes(Buffer.from('hev1')), 'HEVC init map must contain hev1 sample entry');
    assert.ok(!hevcInitBuf.includes(Buffer.from('avc1')), 'HEVC init map must NEVER serve avc1 (causes #4000)');

    const hevcMediaBuf = Buffer.from(await (await sandbox.workerFetch('https://edge.example/hevc-seg.mp4')).arrayBuffer());
    assert.equal(hevcMediaBuf.toString('ascii', 4, 8), 'moof');

    // 3. hvc1, av01, and audio-only must each receive their exact matching codec init box
    const hvc1InitBuf = Buffer.from(await (await sandbox.workerFetch('https://edge.example/hvc1-init.mp4')).arrayBuffer());
    assert.ok(hvc1InitBuf.includes(Buffer.from('hvc1')), 'hvc1 init must contain hvc1');
    const av1InitBuf = Buffer.from(await (await sandbox.workerFetch('https://edge.example/av1-init.mp4')).arrayBuffer());
    assert.ok(av1InitBuf.includes(Buffer.from('av01')), 'AV1 init must contain av01');
    const audioInitBuf = Buffer.from(await (await sandbox.workerFetch('https://edge.example/audio-init.mp4')).arrayBuffer());
    assert.ok(audioInitBuf.includes(Buffer.from('mp4a')), 'Audio-only init must contain mp4a');
    assert.ok(!audioInitBuf.includes(Buffer.from('avc1')), 'Audio-only init must NOT contain avc1 video track');

    // 4. Non-200 fallback on an HEVC init map must ALSO serve HEVC (never avc1)
    const hevcErrBuf = Buffer.from(await (await sandbox.workerFetch('https://edge.example/hevc-err-init.mp4')).arrayBuffer());
    assert.ok(hevcErrBuf.includes(Buffer.from('hev1')), 'HTTP 503 fallback for HEVC init must serve hev1');
});

test('Error #4000 Fix 6: Two-pass cloneAndAdvanceFmp4 advances multi-moof Twitch segments by full segment duration without overlapping timestamps', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    // 4 chunked moofs * 500000 ticks each = 2000000 total segment duration
    const multiMoofLive = createMultiMoofFragment(4, 500000, 10000000);

    const sandbox = {
        fetch: async () => new Response(multiMoofLive, { status: 200, headers: { 'content-type': 'video/mp4' } }),
        Response,
        URL,
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(`${hookCode}; hookWorkerFetch(); this.workerFetch = fetch;`, sandbox);

    const segObj = { buffer: multiMoofLive.buffer.slice(multiMoofLive.byteOffset, multiMoofLive.byteOffset + multiMoofLive.byteLength) };
    const rep1 = Buffer.from(sandbox._cloneAndAdvanceFmp4(segObj, 1));
    const rep2 = Buffer.from(sandbox._cloneAndAdvanceFmp4(segObj, 2));
    const meta1 = readMoofMetadata(rep1);
    const meta2 = readMoofMetadata(rep2);

    assert.equal(meta1.length, 4);
    assert.equal(meta2.length, 4);
    // Original ended at 10000000 + 2000000 = 12000000; repeat 1 must start at 12000000 (not 10500000!)
    assert.deepEqual(meta1.map(m => m.tfdt), [12000000, 12500000, 13000000, 13500000]);
    assert.deepEqual(meta1.map(m => m.seq), [5, 6, 7, 8]);
    assert.deepEqual(meta2.map(m => m.tfdt), [14000000, 14500000, 15000000, 15500000]);
    assert.deepEqual(meta2.map(m => m.seq), [9, 10, 11, 12]);
});

test('Error #4000 Fix 7: Random base64 segment URL containing substring "init" is NOT misclassified as an fMP4 init segment', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const opaqueSegUrl = 'https://64ec2c66edb9.j.cloudfront.hls.ttvnw.net/v1/segment/CoMDabcinitXYZ123.mp4';
    const sandbox = {
        fetch: async () => new Response('fail', { status: 503 }),
        Response,
        URL,
        AdBlockEnabled: true,
        AdSegmentCache: new Map([[opaqueSegUrl, Date.now()]]),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map([[opaqueSegUrl, 'avc1.4D401F,mp4a.40.2']]),
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${hookCode}; hookWorkerFetch(); this.workerFetch = fetch;`, sandbox);

    const bytes = Buffer.from(await (await sandbox.workerFetch(opaqueSegUrl)).arrayBuffer());
    assert.equal(bytes.toString('ascii', 4, 8), 'moof', 'Random base64 segment URL containing "init" must return media moof, not ftyp init box');
});

test('Error #4000 Fix 8: fetchBackupPlaylist rejects cross-codec-family swap (AVC into HEVC), prioritizes auth for 1440p, and rejects Amazon| ads', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const code = interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd);

    const queried = [];
    const ctx = vm.createContext({
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        AuthorizationHeader: 'OAuth logged-in-user',
        BackupPlayerTypes: ['popout', 'frontpage'],
        BackupSearchDurationMs: 2500,
        console: { warn() {} },
        getAccessToken: async (ch, pt, signal, anonymous) => {
            queried.push({ pt, anonymous });
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: anonymous ? 'anon' : 'auth', signature: 'sig' } } }));
        }
    });
    vm.runInContext(code, ctx);

    const avcOnlyMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,FRAME-RATE=60,CODECS="avc1.64002A,mp4a.40.2"\nhttps://media.example.invalid/avc1440.m3u8';
    const hevcMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=2560x1440,FRAME-RATE=60,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2"\nhttps://media.example.invalid/hevc1440.m3u8';
    const amazonAdMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,Amazon|2474283100495.0\nhttps://media.example.invalid/ad.mp4';
    const cleanHevcMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,live\nhttps://media.example.invalid/live-hevc.mp4';

    // 1. AVC backup MUST NOT match an HEVC 1440p stream
    const stream1 = {
        ChannelName: 'squeezie',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/squeezie.m3u8',
        Urls: { 'https://media.example.invalid/main.m3u8': { Resolution: '2560x1440', FrameRate: '60', Codecs: 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2' } }
    };
    const crossCodecRes = await ctx.fetchBackupPlaylist(stream1, 'https://media.example.invalid/main.m3u8', async (u) => {
        return new Response(u.includes('usher.') ? avcOnlyMaster : cleanHevcMedia);
    });
    assert.equal(crossCodecRes, null, 'Must never swap AVC backup into an HEVC SourceBuffer');
    // For >1080p with AuthorizationHeader, authenticated profile must be tried FIRST
    assert.equal(queried[0].anonymous, false, '1440p logged-in stream must query authenticated backup profile first');

    // 2. Amazon| ad marker must be rejected in backup media; clean HEVC backup accepted on next profile
    let mediaCall = 0;
    const stream2 = {
        ChannelName: 'squeezie',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/squeezie.m3u8',
        Urls: { 'https://media.example.invalid/main.m3u8': { Resolution: '2560x1440', FrameRate: '60', Codecs: 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2' } }
    };
    const hevcRes = await ctx.fetchBackupPlaylist(stream2, 'https://media.example.invalid/main.m3u8', async (u) => {
        if (u.includes('usher.')) return new Response(hevcMaster);
        mediaCall++;
        return new Response(mediaCall === 1 ? amazonAdMedia : cleanHevcMedia);
    });
    assert.ok(hevcRes, 'Must accept clean HEVC backup on matching codec family');
    assert.equal(mediaCall, 2, 'First backup with Amazon| segment must be rejected');
    assert.ok(hevcRes.playlist.includes('live-hevc.mp4'));
});

test('Error #4000 Fix 9: Master playlist parses last-line #EXT-X-MEDIA:TYPE=AUDIO and VIDEO="audio_only" streams to AAC-only neutral init', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const parseCode = extractFn(interceptorSource, 'parseAttributes', 'getServerTimeFromM3u8');
    const processStart = interceptorSource.indexOf('async function processM3U8(');
    const processEnd = interceptorSource.indexOf('function parseAttributes(', processStart);
    const processCode = interceptorSource.slice(processStart, processEnd);
    const stripCode = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/1080p60.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2",VIDEO="audio_only"',
        'https://weaver.example/audio_stream.m3u8',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_only",NAME="Audio Only",URI="https://weaver.example/audio_last_line.m3u8"'
    ].join('\n'); // Deliberately no trailing newline!
    const adPlaylist = (p) => [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        `#EXT-X-MAP:URI="https://cdn.example/${p}_map.mp4"`,
        '#EXTINF:2.000,Amazon|preroll',
        `https://cdn.example/${p}_ad.mp4`
    ].join('\n');

    const sandbox = {
        Response,
        Headers,
        URL,
        TextDecoder,
        Uint8Array,
        ArrayBuffer,
        DataView,
        BigInt,
        Map,
        Set,
        Date,
        atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
        AdBlockEnabled: true,
        AdSignifier: 'stitched',
        IsAdStrippingEnabled: true,
        AllSegmentsAreAdSegments: false,
        HasTriggeredPlayerReload: false,
        SimulatedAdsDepth: 0,
        VodUnlockEnabled: false,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(),
        StreamInfos: {},
        StreamInfosByUrl: {},
        ActiveWorkerChannel: '',
        getServerTimeFromM3u8: () => null,
        postMessage() {},
        fetchBackupPlaylist: async () => null,
        fetch: async (u) => {
            const s = String(u);
            if (s.includes('/channel/hls/')) return new Response(masterPlaylist, { status: 200 });
            if (s.includes('audio_stream.m3u8')) return new Response(adPlaylist('aud_stream'), { status: 200 });
            if (s.includes('audio_last_line.m3u8')) return new Response(adPlaylist('aud_last'), { status: 200 });
            return new Response('unexpected', { status: 404 });
        },
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${parseCode}\n${stripCode}\n${processCode}\n${hookCode}\nhookWorkerFetch(); this.workerFetch = fetch;`, sandbox);

    await sandbox.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/audiotest.m3u8');
    await (await sandbox.workerFetch('https://weaver.example/audio_stream.m3u8')).text();
    await (await sandbox.workerFetch('https://weaver.example/audio_last_line.m3u8')).text();

    for (const prefix of ['aud_stream', 'aud_last']) {
        const initResp = await sandbox.workerFetch(`https://cdn.example/${prefix}_map.mp4`);
        assert.equal(initResp.headers.get('content-type'), 'audio/mp4', `${prefix} must return audio/mp4 content-type`);
        const initBuf = Buffer.from(await initResp.arrayBuffer());
        assert.ok(initBuf.includes(Buffer.from('mp4a')), `${prefix} init must include mp4a`);
        assert.ok(!initBuf.includes(Buffer.from('avc1')), `${prefix} init must NOT include avc1 video track`);
        assert.ok(!initBuf.includes(Buffer.from('hev1')), `${prefix} init must NOT include hev1 video track`);
    }
});

test('Error #4000 Fix 10: Ongoing ad-break backup retry is non-blocking so 30s cooldown expiry never stalls HLS playback', async () => {
    const processStart = interceptorSource.indexOf('async function processM3U8(');
    const processEnd = interceptorSource.indexOf('function parseAttributes(', processStart);
    const processCode = interceptorSource.slice(processStart, processEnd);
    const stripCode = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const url = 'https://weaver.example/live.m3u8';
    const adM3u8 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:10',
        '#EXT-X-MAP:URI="https://cdn.example/ad_map.mp4"',
        '#EXTINF:2.000,Amazon|preroll',
        'https://cdn.example/ad_10.mp4'
    ].join('\n');

    let releaseSlowBackup;
    let backupCalls = 0;
    const state = {
        ChannelName: 'ramzes',
        IsShowingAd: true, // Already actively inside an ad break
        ActiveBackupPlayerType: null,
        RequestedAds: new Set(),
        backupRetryAfter: Date.now() - 1000, // 30s cooldown just expired
        backupVariants: new Map()
    };

    const ctx = vm.createContext({
        URL,
        Map,
        Set,
        Date,
        Promise,
        setTimeout,
        clearTimeout,
        AdBlockEnabled: true,
        AdSignifier: 'stitched',
        IsAdStrippingEnabled: true,
        AllSegmentsAreAdSegments: false,
        HasTriggeredPlayerReload: false,
        SimulatedAdsDepth: 0,
        BackupSearchDurationMs: 2500,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(),
        StreamInfosByUrl: { [url]: state },
        postMessage() {},
        console: { log() {}, warn() {}, error() {} },
        fetchBackupPlaylist: () => {
            backupCalls++;
            return new Promise((resolve) => { releaseSlowBackup = () => resolve(null); });
        }
    });
    vm.runInContext(`${stripCode}\n${processCode}`, ctx);

    const t0 = Date.now();
    const result = await ctx.processM3U8(url, adM3u8, async () => {});
    const elapsed = Date.now() - t0;

    assert.ok(result.includes('#EXTM3U'), 'Must immediately return valid stripped playlist');
    assert.ok(elapsed < 200, `Ongoing ad-break retry must return immediately without blocking (took ${elapsed}ms)`);
    // Wait a tick for the background promise to fire, then resolve it cleanly
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(backupCalls, 1, 'Background backup retry must still be launched');
    if (releaseSlowBackup) releaseSlowBackup();
});

function createWorkerFetchSandbox(mockFetch, overrides = {}) {
    const declareStart = interceptorSource.indexOf('function declareOptions(scope)');
    const declareEnd = interceptorSource.indexOf('    let GQLDeviceID = null;');
    const declareCode = interceptorSource.slice(declareStart, declareEnd);
    const workerStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const workerEnd = interceptorSource.indexOf('function postTwitchWorkerMessage(');
    const workerCode = interceptorSource.slice(workerStart, workerEnd);

    const listeners = [];
    const sandbox = {
        Response,
        Request,
        Headers,
        URL,
        AbortController,
        TextDecoder,
        TextEncoder,
        Uint8Array,
        Uint16Array,
        Uint32Array,
        ArrayBuffer,
        DataView,
        BigInt,
        Map,
        Set,
        Date,
        Math,
        JSON,
        Promise,
        setTimeout,
        clearTimeout,
        atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
        btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
        postMessage() {},
        addEventListener(type, fn) {
            if (type === 'message') listeners.push(fn);
        },
        fetch: mockFetch,
        location: { href: 'https://www.twitch.tv/' },
        console: { log() {}, warn() {}, error() {} },
        ...overrides
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(`${declareCode}\n${workerCode}\ndeclareOptions(self);\nhookWorkerFetch();\nthis.workerFetch = fetch;`, sandbox);
    sandbox._dispatchMessage = (data) => {
        for (const fn of listeners) fn({ data });
    };
    return sandbox;
}

test('Error #4000 Fix 11: Cross-variant #EXT-X-MAP and ActiveBackupPlayerType isolation (1080p60 AVC -> 1440p60 HEVC never leaks AVC init map)', async () => {
    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/v1080.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/v1440.m3u8'
    ].join('\n');
    const live1080 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXT-X-MAP:URI="https://cdn.example/live_1080_avc_init.mp4"',
        '#EXTINF:2.000,live',
        'https://cdn.example/live_1080_seg50.mp4'
    ].join('\n');
    const preroll1440 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:1',
        '#EXT-X-MAP:URI="https://cdn.example/stitched_1440_ad_init.mp4"',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
        '#EXTINF:2.000,Amazon|preroll',
        'https://cdn.example/stitched_1440_ad_1.mp4'
    ].join('\n');

    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(masterPlaylist, { status: 200 });
        if (s.includes('v1080.m3u8')) return new Response(live1080, { status: 200 });
        if (s.includes('v1440.m3u8')) return new Response(preroll1440, { status: 200 });
        return new Response('404', { status: 404 });
    });

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/testch.m3u8')).text();
    const out1080 = await (await w.workerFetch('https://weaver.example/v1080.m3u8')).text();
    assert.ok(out1080.includes('live_1080_avc_init.mp4'), '1080p60 live playlist must retain its AVC init map');

    // Simulate player upgrading to 1440p60 HEVC while an ad is stitched
    const out1440 = await (await w.workerFetch('https://weaver.example/v1440.m3u8')).text();
    assert.ok(!out1440.includes('live_1080_avc_init.mp4'), '1440p60 HEVC playlist must NEVER inject cached 1080p60 AVC init map');
    assert.ok(out1440.includes('stitched_1440_ad_init.mp4'), '1440p60 HEVC ad playlist must keep its own ad init URI for neutral HEVC substitution');

    const hevcInitResp = await w.workerFetch('https://cdn.example/stitched_1440_ad_init.mp4');
    const hevcInitBuf = Buffer.from(await hevcInitResp.arrayBuffer());
    assert.ok(hevcInitBuf.includes(Buffer.from('hev1')), '1440p60 ad init must be replaced with neutral hev1 moov');
    assert.ok(!hevcInitBuf.includes(Buffer.from('avc1')), '1440p60 ad init must NEVER contain avc1');
});

test('Error #4000 Fix 12: Video-only av01 (av1_only) and hvc1 (hvc1_only) neutral CMAF profiles have no mp4a track and no sidx box', async () => {
    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="av01.0.08M.08",FRAME-RATE=60.000',
        'https://weaver.example/av1_vo.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="hvc1.1.6.L120.90",FRAME-RATE=60.000',
        'https://weaver.example/hvc1_vo.m3u8'
    ].join('\n');
    const makeAd = (tag) => [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:1',
        `#EXT-X-MAP:URI="https://cdn.example/${tag}_map.mp4"`,
        '#EXTINF:2.000,Amazon|preroll',
        `https://cdn.example/${tag}_seg.mp4`
    ].join('\n');

    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(masterPlaylist, { status: 200 });
        if (s.includes('av1_vo.m3u8')) return new Response(makeAd('av1vo'), { status: 200 });
        if (s.includes('hvc1_vo.m3u8')) return new Response(makeAd('hvc1vo'), { status: 200 });
        return new Response('404', { status: 404 });
    });

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/demuxch.m3u8')).text();
    await (await w.workerFetch('https://weaver.example/av1_vo.m3u8')).text();
    await (await w.workerFetch('https://weaver.example/hvc1_vo.m3u8')).text();

    const av1Init = Buffer.from(await (await w.workerFetch('https://cdn.example/av1vo_map.mp4')).arrayBuffer());
    assert.ok(av1Init.includes(Buffer.from('av01')), 'av1_only init must include av01 sample entry');
    assert.ok(!av1Init.includes(Buffer.from('mp4a')), 'av1_only init must NOT include mp4a audio track');
    assert.ok(!av1Init.includes(Buffer.from('sidx')), 'av1_only init must NOT include sidx box');

    const hvc1Init = Buffer.from(await (await w.workerFetch('https://cdn.example/hvc1vo_map.mp4')).arrayBuffer());
    assert.ok(hvc1Init.includes(Buffer.from('hvc1')), 'hvc1_only init must include hvc1 sample entry');
    assert.ok(!hvc1Init.includes(Buffer.from('hev1')), 'hvc1_only init must NOT use hev1 sample entry');
    assert.ok(!hvc1Init.includes(Buffer.from('mp4a')), 'hvc1_only init must NOT include mp4a audio track');
    assert.ok(!hvc1Init.includes(Buffer.from('sidx')), 'hvc1_only init must NOT include sidx box');
});

test('Error #4000 Fix 13: HTTP 206 Partial Content and non-GET (POST 204) requests to .mp4 URLs pass through untouched', async () => {
    const partialPayload = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x11, 0x22, 0x33, 0x44]);
    const w = createWorkerFetchSandbox(async (u, opts) => {
        const s = String(u);
        const method = (opts?.method || 'GET').toUpperCase();
        if (method === 'POST' && s.includes('telemetry_seg.mp4')) {
            return new Response(null, { status: 204 });
        }
        if (s.includes('range_seg.mp4')) {
            return new Response(partialPayload, {
                status: 206,
                headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-7/1000' }
            });
        }
        return new Response('404', { status: 404 });
    });

    const r206 = await w.workerFetch('https://cdn.example/range_seg.mp4', { headers: { Range: 'bytes=0-7' } });
    assert.equal(r206.status, 206, 'Valid HTTP 206 Partial Content must not be overwritten with 200 OK neutral bytes');
    const r206Bytes = new Uint8Array(await r206.arrayBuffer());
    assert.deepEqual(Array.from(r206Bytes), Array.from(partialPayload), 'HTTP 206 byte payload must pass through intact');

    // Even if URL happens to be in AdSegmentCache, POST telemetry must never be converted into a 200 OK video segment
    w.AdSegmentCache.set('https://cdn.example/telemetry_seg.mp4', Date.now());
    const r204 = await w.workerFetch('https://cdn.example/telemetry_seg.mp4', { method: 'POST', body: '{}' });
    assert.equal(r204.status, 204, 'Non-GET POST 204 response must pass through untouched');
});

test('Error #4000 Fix 14: Per-rendition backup retry isolation, Audio-Only backup matching, and play_session_id/acmb stripping', async () => {
    const masterMain = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/main_1440.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/main_1080.m3u8',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_only",NAME="Audio Only",URI="https://weaver.example/main_audio.m3u8"'
    ].join('\n');
    const backupMaster = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://backup.example/clean_1080.m3u8',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_only",NAME="Audio Only",URI="https://backup.example/clean_audio.m3u8"'
    ].join('\n');
    const adPl = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2.000,Amazon|preroll\nhttps://cdn.example/ad_1.mp4';
    const clean1080 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2.000,live\nhttps://backup.example/clean_live_1080.mp4';
    const cleanAudio = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2.000,live\nhttps://backup.example/clean_live_audio.mp4';

    const backupUsherUrls = [];
    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{"adblock":false}', signature: 'sig123' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net') && s.includes('sig=sig123')) {
            backupUsherUrls.push(s);
            return new Response(backupMaster, { status: 200 });
        }
        if (s.includes('/channel/hls/')) return new Response(masterMain, { status: 200 });
        if (s.includes('main_1440.m3u8') || s.includes('main_1080.m3u8') || s.includes('main_audio.m3u8')) return new Response(adPl, { status: 200 });
        if (s.includes('clean_1080.m3u8')) return new Response(clean1080, { status: 200 });
        if (s.includes('clean_audio.m3u8')) return new Response(cleanAudio, { status: 200 });
        return new Response('404', { status: 404 });
    });
    w.AuthorizationHeader = 'OAuth test-token';

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/rendtest.m3u8?play_session_id=origsession&acmb=origacmb&token=t&sig=s')).text();
    // 1. 1440p60 HEVC backup search fails (backupMaster has no 1440p HEVC) -> sets cooldown ONLY for 1440p rendition
    const pl1440 = await (await w.workerFetch('https://weaver.example/main_1440.m3u8')).text();
    assert.ok(!pl1440.includes('clean_live_1080.mp4'), '1440p60 HEVC must reject 1080p60 AVC backup');

    // 2. Immediately switching to 1080p60 AVC MUST NOT be blocked by 1440p60's 30s cooldown
    const pl1080 = await (await w.workerFetch('https://weaver.example/main_1080.m3u8')).text();
    assert.ok(pl1080.includes('clean_live_1080.mp4'), '1080p60 AVC must succeed immediately despite 1440p60 backup cooldown');

    // 3. Switching to Audio Only MUST match #EXT-X-MEDIA:TYPE=AUDIO in backup master
    const plAud = await (await w.workerFetch('https://weaver.example/main_audio.m3u8')).text();
    assert.ok(plAud.includes('clean_live_audio.mp4'), 'Audio Only must match clean audio backup playlist');

    // 4. Every backup Usher request (auth & anon) must strip play_session_id and acmb
    assert.ok(backupUsherUrls.length > 0, 'Backup Usher requests must have been issued');
    for (const bu of backupUsherUrls) {
        const parsed = new URL(bu);
        assert.equal(parsed.searchParams.has('play_session_id'), false, `play_session_id must be stripped from backup Usher URL: ${bu}`);
        assert.equal(parsed.searchParams.has('acmb'), false, `acmb must be stripped from backup Usher URL: ${bu}`);
    }
});

test('Error #4000 Fix 15: SPA channel return, second Usher adding 1440p HEVC without duplicating ResolutionList, and TriggeredPlayerReload handling', async () => {
    const usherA1 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60\nhttps://cdn.example/chanA_1080.m3u8';
    const usherB1 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60\nhttps://cdn.example/chanB_1080.m3u8';
    const usherA2 = usherA1 + '\n#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://cdn.example/chanA_1440_new.m3u8';
    const ad1440 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/chanA_1440_ad_map.mp4"\n#EXTINF:2.000,Amazon|preroll\nhttps://cdn.example/chanA_1440_ad_0.mp4';

    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('chanA.m3u8?refresh=2')) return new Response(usherA2, { status: 200 });
        if (s.includes('chanA.m3u8')) return new Response(usherA1, { status: 200 });
        if (s.includes('chanB.m3u8')) return new Response(usherB1, { status: 200 });
        if (s.includes('chanA_1440_new.m3u8')) return new Response(ad1440, { status: 200 });
        return new Response('404', { status: 404 });
    });

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/chanA.m3u8')).text();
    assert.equal(w.ActiveWorkerChannel, 'chanA');
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/chanB.m3u8')).text();
    assert.equal(w.ActiveWorkerChannel, 'chanB');
    // Return to chanA with refreshed Usher adding 1440p HEVC while keeping the same first 1080p URL
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/chanA.m3u8?refresh=2')).text();
    assert.equal(w.ActiveWorkerChannel, 'chanA', 'Returning to chanA must update ActiveWorkerChannel back to chanA');
    assert.equal(w.StreamInfos.chanA.ResolutionList.length, 2, 'Refreshing Usher must not duplicate ResolutionList entries');

    await (await w.workerFetch('https://cdn.example/chanA_1440_new.m3u8')).text();
    const mapBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/chanA_1440_ad_map.mp4')).arrayBuffer());
    assert.ok(mapBuf.includes(Buffer.from('hev1')), 'Second Usher master must register newly added 1440p HEVC variant codecs');
    assert.ok(!mapBuf.includes(Buffer.from('avc1')), 'Newly added 1440p HEVC variant must not fall back to AVC');

    // Verify TriggeredPlayerReload listener is wired in hookWindowWorker's worker template
    assert.ok(
        interceptorSource.includes("e.data.key == 'TriggeredPlayerReload'"),
        'Worker message listener must handle TriggeredPlayerReload'
    );
    assert.equal(typeof w._resetChannelMediaCaches, 'function', 'hookWorkerFetch must expose _resetChannelMediaCaches for reload cleanup');
});

test('Error #4000 Fix 16: Interior midroll fMP4 ad stripping preserves exact MEDIA-SEQUENCE and respects SCTE35-IN', () => {
    const stripCode = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const ctx = vm.createContext({
        URL,
        Map,
        Set,
        Date,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        console: { log() {}, warn() {}, error() {} }
    });
    vm.runInContext(stripCode, ctx);

    const streamInfo = {
        ChannelName: 'midtest',
        IsShowingAd: true,
        IsStrippingAdSegments: false,
        NumStrippedAdSegments: 0,
        hasStartedLive: true,
        discontinuitySegments: new Set(),
        variantStates: new Map()
    };

    const interiorMidrollPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-MAP:URI="https://cdn.example/live_map.mp4"',
        '#EXTINF:2.000,live',
        'https://cdn.example/live_100.mp4',
        '#EXT-X-DATERANGE:ID="ad-mid",CLASS="twitch-stitched-ad",SCTE35-OUT=0xFC',
        '#EXT-X-MAP:URI="https://cdn.example/ad_map.mp4"',
        '#EXTINF:2.000,Amazon|mid',
        'https://cdn.example/ad_101.mp4',
        '#EXTINF:2.000,Amazon|mid',
        'https://cdn.example/ad_102.mp4',
        '#EXT-X-DATERANGE:ID="ad-mid-end",CLASS="twitch-stitched-ad",SCTE35-IN=0xFC',
        '#EXT-X-MAP:URI="https://cdn.example/live_map.mp4"',
        '#EXTINF:2.000,live',
        'https://cdn.example/live_103.mp4'
    ].join('\n');

    const out = ctx.stripAdSegments(interiorMidrollPlaylist, false, streamInfo, 'https://weaver.example/live.m3u8');
    const seqMatch = out.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
    const urls = out.split('\n').filter((l) => l.startsWith('https://'));

    assert.ok(seqMatch, 'Output playlist must include MEDIA-SEQUENCE');
    assert.equal(Number(seqMatch[1]), 103, 'MEDIA-SEQUENCE must advance to 103 when trimming live100 + ad101 + ad102');
    assert.deepEqual(urls, ['https://cdn.example/live_103.mp4'], 'Only contiguous post-ad live segment must remain so segment numbering stays monotonic');
    assert.ok(out.includes('#EXT-X-MAP:URI="https://cdn.example/live_map.mp4"'), 'Live init map must be preserved before live_103.mp4');
});

test('Error #4000 Fix 17: Shared allBackupsAdvertisingUntil cooldown prevents 1080p->720p ABR probe from blocking 2.5s and starving 2.0s buffer', async () => {
    const masterMain = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/main_1080.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/main_720.m3u8'
    ].join('\n');
    const adPl = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2.000,Amazon|preroll\nhttps://cdn.example/ad_1.mp4';

    let gqlCalls = 0;
    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            gqlCalls++;
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{"adblock":false}', signature: 'sigAD' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) return new Response(masterMain, { status: 200 });
        return new Response(adPl, { status: 200 });
    });

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/adall.m3u8')).text();
    // 1. 1080p60 probes backup profiles — all return stitched ads -> sets allBackupsAdvertisingUntil
    await (await w.workerFetch('https://weaver.example/main_1080.m3u8')).text();
    const callsAfter1080 = gqlCalls;
    assert.ok(callsAfter1080 > 0, 'First rendition must search backup profiles');
    assert.ok(w.StreamInfos.adall.allBackupsAdvertisingUntil > Date.now(), 'Shared all-backups-advertising cooldown must be armed');

    // 2. Immediately switching/probing 720p60 must NOT launch another blocking backup search
    await (await w.workerFetch('https://weaver.example/main_720.m3u8')).text();
    assert.equal(gqlCalls, callsAfter1080, '720p60 ABR probe must skip redundant backup search while allBackupsAdvertisingUntil is active');
});

test('Error #4000 Fix 18: Explicit ad init map URLs never passthrough over network even when AdSegmentCache is empty', async () => {
    let networkFetches = 0;
    const poisonedAvcInit = Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x35, 0x00, 0x00, 0x00, 0x01, 0x69, 0x73, 0x6f, 0x35, 0x61, 0x76, 0x63, 0x31,
        0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x76
    ]);
    const w = createWorkerFetchSandbox(async () => {
        networkFetches++;
        return new Response(poisonedAvcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
    });

    const hevcCodec = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    const stitchedInitUrl = 'https://cdn.example/stitched-ad-init.mp4';
    const commercialInitUrl = 'https://cdn.example/commercial_init_map.mp4';
    w.SegmentCodecByUrl.set(stitchedInitUrl, hevcCodec);
    w.SegmentCodecByUrl.set(commercialInitUrl, hevcCodec);
    w.AdInitMapCache.add(commercialInitUrl);

    const r1 = Buffer.from(await (await w.workerFetch(stitchedInitUrl)).arrayBuffer());
    const r2 = Buffer.from(await (await w.workerFetch(commercialInitUrl)).arrayBuffer());

    assert.equal(networkFetches, 0, 'Explicit ad init map URLs must NEVER hit network passthrough when AdSegmentCache is empty');
    assert.ok(r1.includes(Buffer.from('hev1')), 'stitched-ad init must return neutral hev1 init');
    assert.ok(!r1.includes(Buffer.from('avc1')), 'stitched-ad init must never return poisoned avc1');
    assert.ok(r2.includes(Buffer.from('hev1')), 'commercial AdInitMapCache init must return neutral hev1 init');
});

test('Error #4000 Fix 19: Per-variant ActiveBackupPlayerType in stabilizeSourceBoundary, recordPlaylistTransition, and saveLiveMapTag', async () => {
    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/v1080.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000',
        'https://weaver.example/v1440.m3u8'
    ].join('\n');
    const backupMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000\nhttps://backup.example/clean_1080.m3u8';
    const ad1080 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-MAP:URI="https://cdn.example/ad_1080_map.mp4"\n#EXTINF:2.000,Amazon|preroll\nhttps://cdn.example/ad_1080.mp4';
    const clean1080 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:20\n#EXT-X-MAP:URI="https://backup.example/backup_1080_map.mp4"\n#EXTINF:2.000,live\nhttps://backup.example/backup_1080_seg.mp4';
    const clean1440 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:30\n#EXT-X-MAP:URI="https://orig.example/orig_1440_map.mp4"\n#EXTINF:2.000,live\nhttps://orig.example/orig_1440_seg.mp4';

    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{"adblock":false}', signature: 'sigB' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net') && s.includes('sig=sigB')) return new Response(backupMaster, { status: 200 });
        if (s.includes('/channel/hls/')) return new Response(masterPlaylist, { status: 200 });
        if (s.includes('v1080.m3u8')) return new Response(ad1080, { status: 200 });
        if (s.includes('clean_1080.m3u8')) return new Response(clean1080, { status: 200 });
        if (s.includes('v1440.m3u8')) return new Response(clean1440, { status: 200 });
        return new Response('404', { status: 404 });
    });

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/pervar.m3u8')).text();
    await (await w.workerFetch('https://weaver.example/v1080.m3u8')).text();
    // Immediately switch to 1440p60 on original while streamInfo.ActiveBackupPlayerType was set by v1080
    await (await w.workerFetch('https://weaver.example/v1440.m3u8')).text();

    const si = w.StreamInfos.pervar;
    const vs1080 = si.variantStates.get('https://weaver.example/v1080.m3u8');
    const vs1440 = si.variantStates.get('https://weaver.example/v1440.m3u8');
    assert.equal(vs1080.activeBackupPlayerType, 'popout-anonymous', '1080p variant must keep its backup player type');
    assert.equal(vs1440.activeBackupPlayerType, null, '1440p original variant must remain original');
    assert.equal(vs1440.nativeSourceMapTag, '#EXT-X-MAP:URI="https://orig.example/orig_1440_map.mp4"', '1440p original variant must record its own nativeSourceMapTag even when another variant used backup');
    assert.equal(si.playlistTimelines.get('https://weaver.example/v1080.m3u8').source, 'popout-anonymous');
    assert.equal(si.playlistTimelines.get('https://weaver.example/v1440.m3u8').source, 'original');
});

test('Error #4000 Fix 20: Multi-poll fMP4 midroll onset avoids buffer starvation and ABR switch during midroll preserves IsMidroll', async () => {
    // Part A: Multi-poll fMP4 midroll onset -> all-ad -> live recovery
    const stripCode = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const ctx = vm.createContext({
        URL,
        Map,
        Set,
        Date,
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        console: { log() {}, warn() {}, error() {} }
    });
    vm.runInContext(stripCode, ctx);

    const streamInfo = {
        ChannelName: 'fmp4mid',
        IsShowingAd: true,
        IsMidroll: true,
        IsStrippingAdSegments: false,
        NumStrippedAdSegments: 0,
        hasStartedLive: true,
        discontinuitySegments: new Set(),
        variantStates: new Map()
    };
    const makeFmp4Mid = (seq, segs) => [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        `#EXT-X-MEDIA-SEQUENCE:${seq}`,
        '#EXT-X-MAP:URI="https://cdn.example/live_map.mp4"',
        ...segs
    ].join('\n');

    // Poll 1: [live101..live105, ad106] -> trailing ad must NOT shrink sliding window
    const out1 = ctx.stripAdSegments(makeFmp4Mid(101, [
        '#EXTINF:2.000,live', 'https://cdn.example/live_101.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_102.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_103.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_104.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_105.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_106.mp4'
    ]), false, streamInfo, 'https://weaver.example/live.m3u8');
    assert.equal(out1.split('\n').filter(l => l.startsWith('https://')).length, 6, 'Midroll onset must keep full 6-segment window');
    assert.equal(Number(out1.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]), 101);

    // Poll 2: [live102..live105, ad106, ad107] -> full 6-segment window preserved
    const out2 = ctx.stripAdSegments(makeFmp4Mid(102, [
        '#EXTINF:2.000,live', 'https://cdn.example/live_102.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_103.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_104.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/live_105.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_106.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_107.mp4'
    ]), false, streamInfo, 'https://weaver.example/live.m3u8');
    assert.equal(out2.split('\n').filter(l => l.startsWith('https://')).length, 6, 'Sliding window must stay full before all-ad break');

    // Poll 3: All-ad midroll window [ad106..ad110]
    const out3 = ctx.stripAdSegments(makeFmp4Mid(106, [
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_106.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_107.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_108.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_109.mp4',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_110.mp4'
    ]), false, streamInfo, 'https://weaver.example/live.m3u8');
    assert.equal(out3.split('\n').filter(l => l.startsWith('https://')).length, 5);
    assert.equal(Number(out3.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]), 106);

    // Poll 4: Post-ad live [ad110, live111] -> jump cleanly to live111 at MEDIA-SEQUENCE: 111
    const out4 = ctx.stripAdSegments(makeFmp4Mid(110, [
        '#EXT-X-MAP:URI="https://cdn.example/ad_map.mp4"',
        '#EXTINF:2.000,Amazon|mid', 'https://cdn.example/ad_110.mp4',
        '#EXT-X-MAP:URI="https://cdn.example/live_map.mp4"',
        '#EXTINF:2.000,live', 'https://cdn.example/live_111.mp4'
    ]), false, streamInfo, 'https://weaver.example/live.m3u8');
    assert.equal(Number(out4.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]), 111);
    assert.deepEqual(out4.split('\n').filter(l => l.startsWith('https://')), ['https://cdn.example/live_111.mp4']);

    // Part B: ABR switch to a newly polled 1440p rendition during an active midroll without literal "MIDROLL" tag
    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/abr_1080.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/abr_1440.m3u8'
    ].join('\n');
    const live1080 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/l1080_map.mp4"\n#EXTINF:2.000,live\nhttps://cdn.example/l1080_1.mp4';
    const mid1440NoMidrollTag = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:200',
        '#EXT-X-MAP:URI="https://cdn.example/l1440_map.mp4"',
        '#EXTINF:2.000,live', 'https://cdn.example/l1440_200.mp4',
        '#EXTINF:2.000,live', 'https://cdn.example/l1440_201.mp4',
        '#EXTINF:2.000,Amazon|break', 'https://cdn.example/ad1440_202.mp4'
    ].join('\n');
    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(masterPlaylist, { status: 200 });
        if (s.includes('abr_1080.m3u8')) return new Response(live1080, { status: 200 });
        if (s.includes('abr_1440.m3u8')) return new Response(mid1440NoMidrollTag, { status: 200 });
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 50;
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/abrmid.m3u8')).text();
    await (await w.workerFetch('https://weaver.example/abr_1080.m3u8')).text();
    const out1440 = await (await w.workerFetch('https://weaver.example/abr_1440.m3u8')).text();

    assert.equal(w.StreamInfos.abrmid.IsMidroll, true, 'Midroll state must stay true across ABR switch even without literal MIDROLL tag');
    assert.equal(w.StreamInfos.abrmid.variantStates.get('https://weaver.example/abr_1440.m3u8').hasStartedLive, true, 'New variant during live session must inherit hasStartedLive=true');
    assert.ok(out1440.includes('l1440_200.mp4') && out1440.includes('ad1440_202.mp4'), 'New variant during midroll onset must keep full continuous window');
});

test('Error #4000 Fix 21: Same-session Usher refresh preserves live caches and variantStates while channel switch resets them', async () => {
    const usherA1 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60\nhttps://cdn.example/same_1080.m3u8';
    const usherA2 = usherA1 + '\n#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://cdn.example/same_1440.m3u8';
    const usherB = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60\nhttps://cdn.example/other_1080.m3u8';
    const live1080Pl = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:5\n#EXT-X-MAP:URI="https://cdn.example/live1080_init.mp4"\n#EXTINF:2.000,live\nhttps://cdn.example/live1080_seg5.mp4';
    const liveInitBytes = Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x35, 0x00, 0x00, 0x00, 0x01, 0x69, 0x73, 0x6f, 0x35, 0x61, 0x76, 0x63, 0x31,
        0x00, 0x00, 0x00, 0x10, 0x6d, 0x6f, 0x6f, 0x76, 0x61, 0x76, 0x63, 0x31, 0x6d, 0x70, 0x34, 0x61
    ]);
    let failInitFetch = false;

    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('samech.m3u8?refresh=2')) return new Response(usherA2, { status: 200 });
        if (s.includes('samech.m3u8')) return new Response(usherA1, { status: 200 });
        if (s.includes('otherch.m3u8')) return new Response(usherB, { status: 200 });
        if (s.includes('same_1080.m3u8')) return new Response(live1080Pl, { status: 200 });
        if (s.includes('live1080_init.mp4')) {
            return failInitFetch
                ? new Response('err', { status: 503 })
                : new Response(liveInitBytes, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        return new Response('404', { status: 404 });
    });

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/samech.m3u8')).text();
    await (await w.workerFetch('https://cdn.example/same_1080.m3u8')).text();
    await (await w.workerFetch('https://cdn.example/live1080_init.mp4')).arrayBuffer();
    await new Promise((r) => setTimeout(r, 20));

    // Same-channel, same-session Usher refresh (same first variant URL, adding 1440p)
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/samech.m3u8?refresh=2')).text();
    assert.equal(w.StreamInfos.samech.ResolutionList.length, 2, 'New variant must be added without duplicating ResolutionList');
    assert.equal(w.StreamInfos.samech.variantStates.get('https://cdn.example/same_1080.m3u8')?.hasStartedLive, true, 'Same-session Usher refresh must preserve variantStates');
    assert.equal(w.StreamInfos.samech.variantStates.get('https://cdn.example/same_1080.m3u8')?.lastLiveMapTag, '#EXT-X-MAP:URI="https://cdn.example/live1080_init.mp4"');

    // Verify cached live init is STILL preserved across same-session Usher refresh
    failInitFetch = true;
    const cachedInitResp = await w.workerFetch('https://cdn.example/live1080_init.mp4');
    const cachedInitBuf = Buffer.from(await cachedInitResp.arrayBuffer());
    assert.deepEqual(cachedInitBuf, liveInitBytes, 'Cached live init segment must survive same-session Usher refresh');

    // Now switch to another channel and back -> must reset caches & variantStates cleanly
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/otherch.m3u8')).text();
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/samech.m3u8')).text();
    assert.equal(w.StreamInfos.samech.variantStates.size, 0, 'Switching away and returning to channel must reset variantStates');
    const postSwitchInit = Buffer.from(await (await w.workerFetch('https://cdn.example/live1080_init.mp4')).arrayBuffer());
    assert.notEqual(postSwitchInit.length, liveInitBytes.length, 'Channel switch return must reset stale cached live init bytes');
});

test('Error #4000 Fix 22: fetchBackupPlaylist prioritizes authenticated profile for 1080p60 HEVC/AV1 while keeping 1080p60 AVC anonymous-first', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const code = interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd);

    for (const testCase of [
        { codecs: 'hev1.1.6.L120.90,mp4a.40.2', expectAnonFirst: false, label: '1080p60 HEVC' },
        { codecs: 'av01.0.08M.08,mp4a.40.2', expectAnonFirst: false, label: '1080p60 AV1' },
        { codecs: 'avc1.4D401F,mp4a.40.2', expectAnonFirst: true, label: '1080p60 AVC' }
    ]) {
        const queried = [];
        const ctx = vm.createContext({
            URL,
            AbortController,
            setTimeout,
            clearTimeout,
            Date,
            AuthorizationHeader: 'OAuth logged-in',
            BackupPlayerTypes: ['popout'],
            BackupSearchDurationMs: 2500,
            console: { warn() {} },
            getAccessToken: async (ch, pt, sig, anonymous) => {
                queried.push(anonymous);
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'tok', signature: 'sig' } } }));
            }
        });
        vm.runInContext(code, ctx);
        const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="${testCase.codecs}"\nhttps://backup.example/clean.m3u8`;
        const clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,live\nhttps://backup.example/seg.mp4';
        const stream = {
            ChannelName: 'enhch',
            UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/enhch.m3u8',
            Urls: { 'https://media.example/main.m3u8': { Resolution: '1920x1080', FrameRate: '60', Codecs: testCase.codecs } }
        };
        await ctx.fetchBackupPlaylist(stream, 'https://media.example/main.m3u8', async (u) => new Response(u.includes('usher.') ? master : clean));
        assert.equal(queried[0], testCase.expectAnonFirst, `${testCase.label} first query anonymous must be ${testCase.expectAnonFirst}`);
    }
});

test('Error #4000 Fix 23: healLivePlaybackGap jumps promptly after ad-stripping ends and relative init.mp4 URIs do not collide in SegmentCodecByUrl', async () => {
    // Part A: healLivePlaybackGap prompt jump on recently ended ad break vs idle normal playback
    const fnHeal = interceptorSource.slice(interceptorSource.indexOf('let lastLiveGapHealTime = 0;'), interceptorSource.indexOf('function hookFetch('));
    let currentTime = 18.0;
    const buffered = {
        length: 2,
        start: (i) => (i === 0 ? 0 : 33.0),
        end: (i) => (i === 0 ? 22.0 : 37.0)
    };
    const video = {
        get currentTime() { return currentTime; },
        set currentTime(val) { currentTime = val; },
        seeking: false,
        ended: false,
        paused: false,
        readyState: 4,
        buffered,
        play: () => Promise.resolve()
    };
    const player = { isPaused: () => false, core: { paused: false }, getState: () => 'Playing', getHTMLVideoElement: () => video };
    const state = { props: { content: { type: 'live' } } };
    const healCtx = vm.createContext({
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        lastAdStrippingEndedTime: 0,
        document: { querySelector: () => null },
        Date
    });
    vm.runInContext(fnHeal, healCtx);

    // 1. Normal active sub-range playback without recent ad end must NOT jump unexpectedly
    assert.equal(healCtx.healLivePlaybackGap(player, state, false), false, 'Normal non-ad active sub-range must not jump');
    assert.equal(currentTime, 18.0);

    // 2. When ad stripping just ended, must jump promptly to live range and clear timer
    healCtx.lastAdStrippingEndedTime = Date.now() - 1000;
    assert.equal(healCtx.healLivePlaybackGap(player, state, false), true, 'Recently ended ad strip must jump promptly to live range');
    assert.ok(currentTime >= 33.0, `currentTime (${currentTime}) must jump into live range [33..37]`);
    assert.equal(healCtx.lastAdStrippingEndedTime, 0, 'lastAdStrippingEndedTime must reset after jump');

    // Part B: Relative init.mp4 across 1080p AVC and 1440p HEVC variants must never collide
    const master = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60',
        'https://cdn1.example/1080/live.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://cdn2.example/1440/live.m3u8'
    ].join('\n');
    const relPl = (seq) => `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${seq}\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.000,Amazon|preroll\nseg_${seq}.mp4`;
    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(master, { status: 200 });
        if (s.includes('/1080/live.m3u8')) return new Response(relPl(1), { status: 200 });
        if (s.includes('/1440/live.m3u8')) return new Response(relPl(2), { status: 200 });
        return new Response('404', { status: 404 });
    });
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/reltest.m3u8')).text();
    await (await w.workerFetch('https://cdn1.example/1080/live.m3u8')).text();
    await (await w.workerFetch('https://cdn2.example/1440/live.m3u8')).text();

    assert.equal(w.SegmentCodecByUrl.has('init.mp4'), false, 'Bare relative init.mp4 must NOT be stored globally in SegmentCodecByUrl');
    assert.equal(w.SegmentCodecByUrl.get('https://cdn1.example/1080/init.mp4'), 'avc1.4D401F,mp4a.40.2');
    assert.equal(w.SegmentCodecByUrl.get('https://cdn2.example/1440/init.mp4'), 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
});

test('Error #4000 Fix 24: Non-web backup platform support (ps4/android/ios), Usher param cleanup, and hookFetch backup vs native token classification', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const gStart = interceptorSource.indexOf('async function gqlRequest(');
    const gEnd = interceptorSource.indexOf('function postTwitchWorkerMessage(', gStart);
    const code = interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd) + '\n' + interceptorSource.slice(gStart, gEnd);

    const gqlBodies = [];
    const masterUsherUrls = [];
    const ctx = vm.createContext({
        URL,
        Response,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        ClientID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        AuthorizationHeader: undefined,
        BackupPlayerTypes: [{ playerType: 'site', platform: 'ps4' }],
        BackupSearchDurationMs: 2500,
        console: { warn() {} },
        realFetch: async (u, opts) => {
            if (String(u).includes('gql.twitch.tv/gql')) {
                gqlBodies.push(JSON.parse(opts.body));
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'ps4tok', signature: 'ps4sig' } } }), { status: 200 });
            }
            return new Response('404', { status: 404 });
        }
    });
    vm.runInContext(code, ctx);

    const master720 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4406221,RESOLUTION=1280x720,FRAME-RATE=30.000,CODECS="avc1.64001F,mp4a.40.2"\nhttps://media.example.invalid/ps4_720.m3u8';
    const clean720 = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,live\nhttps://media.example.invalid/ps4_seg.ts';
    const stream = {
        ChannelName: 'luckbot9',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/luckbot9.m3u8?cdm=wv&player_version=1.36.0&player_type=site&platform=web&play_session_id=psid&acmb=acmb1',
        Urls: { 'https://media.example.invalid/main.m3u8': { Resolution: '1280x720', FrameRate: '30.000', Codecs: 'avc1.64001F,mp4a.40.2' } }
    };
    const res = await ctx.fetchBackupPlaylist(stream, 'https://media.example.invalid/main.m3u8', async (u) => {
        if (String(u).includes('usher.')) {
            masterUsherUrls.push(new URL(String(u)));
            return new Response(master720, { status: 200 });
        }
        return new Response(clean720, { status: 200 });
    });

    assert.equal(res?.playerType, 'site-ps4-anonymous');
    assert.ok(res?.playlist.includes('ps4_seg.ts'));
    assert.equal(gqlBodies[0].variables.platform, 'ps4');
    assert.equal(gqlBodies[0].variables.playerType, 'site');
    for (const k of ['cdm', 'player_version', 'player_type', 'platform', 'play_session_id', 'acmb']) {
        assert.equal(masterUsherUrls[0].searchParams.has(k), false, `Non-web backup Usher URL must strip ${k}`);
    }

    // Verify hookFetch distinguishes native site/web from backup site/ps4 when tracking subscriber status
    const subStart = interceptorSource.indexOf('function publishSubscriberStatus(');
    const subEnd = interceptorSource.indexOf('async function handleWorkerFetchRequest(', subStart);
    const hfStart = interceptorSource.indexOf('function hookFetch(');
    const hfEnd = interceptorSource.indexOf('declareOptions(window);', hfStart);
    const win = {
        location: { href: 'https://www.twitch.tv/luckbot9' },
        __twitchSubscriberStatus: true,
        dispatchEvent() {},
        fetch: async (url, init) => {
            const body = JSON.parse(init.body);
            const isSiteWeb = body.variables.playerType === 'site' && body.variables.platform === 'web';
            return new Response(JSON.stringify({
                data: { streamPlaybackAccessToken: { value: JSON.stringify({ subscriber: isSiteWeb, hide_ads: false }), signature: 's' } }
            }), { status: 200 });
        }
    };
    const hfCtx = vm.createContext({
        window: win,
        CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o.detail; } },
        Response,
        BackupPlayerTypes: ['popout', { playerType: 'site', platform: 'ps4' }],
        GQLDeviceID: null, ClientVersion: null, ClientSession: null, ClientIntegrityHeader: null,
        AuthorizationHeader: undefined, VodUnlockEnabled: false, NativeAccountTokens: {},
        getHeaderValue: () => null,
        cleanResponseHeaders: () => ({ 'Content-Type': 'application/json' }),
        postTwitchWorkerMessage() {},
        console: { log() {}, warn() {}, error() {} }
    });
    vm.runInContext(interceptorSource.slice(subStart, subEnd) + '\n' + interceptorSource.slice(hfStart, hfEnd) + '\nhookFetch();', hfCtx);

    // Backup request site/ps4 with subscriber:false must NOT overwrite existing subscriber:true
    await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', variables: { isLive: true, login: 'luckbot9', playerType: 'site', platform: 'ps4' } })
    });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(win.__twitchSubscriberStatus, true, 'site/ps4 backup token must not overwrite native subscriber status');

    // Native request site/web with subscriber:true MUST work natively and update status if false
    win.__twitchSubscriberStatus = false;
    await win.fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', variables: { isLive: true, login: 'luckbot9', playerType: 'site', platform: 'web' } })
    });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(win.__twitchSubscriberStatus, true, 'Native site/web request must not be misclassified as a backup request');
});

test('Error #4000 Fix 25: 2-stage parallel wave race stops after 1 ad fetch per profile and returns fastest Wave 2 winner while aborting peers', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const code = interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd);

    let popoutMediaFetches = 0;
    let abortedCount = 0;
    const ctx = vm.createContext({
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['popout', { playerType: 'site', platform: 'ps4' }, 'frontpage', 'channel_home_live', 'channel_home_carousel', 'embed'],
        BackupSearchDurationMs: 2500,
        console: { warn() {} },
        getAccessToken: async (ch, pt, signal, anonymous, platform = 'web') => {
            if (signal) signal.addEventListener('abort', () => { abortedCount++; }, { once: true });
            const key = `${pt}_${platform}`;
            if (pt === 'frontpage' || pt === 'channel_home_live' || pt === 'channel_home_carousel') {
                await new Promise((res, rej) => {
                    const t = setTimeout(res, 400);
                    signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }, { once: true });
                });
            }
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: key, signature: 'sig_' + key } } }), { status: 200 });
        }
    });
    vm.runInContext(code, ctx);

    // Master with duplicate 720p30 variants (like luckbot9: 720p source + 720p30 transcode)
    const makeMaster = (tag) => [
        '#EXTM3U',
        `#EXT-X-STREAM-INF:BANDWIDTH=4400000,RESOLUTION=1280x720,FRAME-RATE=30.000,CODECS="avc1.64001F,mp4a.40.2"\nhttps://edge.example/${tag}_source.m3u8`,
        `#EXT-X-STREAM-INF:BANDWIDTH=2373000,RESOLUTION=1280x720,FRAME-RATE=30.000,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://edge.example/${tag}_transcode.m3u8`
    ].join('\n');
    const adMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,Amazon|preroll\nhttps://edge.example/ad.ts';
    const cleanMedia = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,live\nhttps://edge.example/clean_ps4_wave2.ts';

    const stream = {
        ChannelName: 'luckbot9',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/luckbot9.m3u8',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '1280x720', FrameRate: '30.000', Codecs: 'avc1.64001F,mp4a.40.2' } }
    };
    const res = await ctx.fetchBackupPlaylist(stream, 'https://edge.example/main.m3u8', async (u) => {
        const s = String(u);
        if (s.includes('usher.')) {
            const sig = new URL(s).searchParams.get('sig');
            return new Response(makeMaster(sig), { status: 200 });
        }
        if (s.includes('sig_popout_web')) {
            popoutMediaFetches++;
            return new Response(adMedia, { status: 200 });
        }
        if (s.includes('sig_site_ps4')) {
            return new Response(cleanMedia, { status: 200 });
        }
        return new Response(adMedia, { status: 200 });
    });

    assert.equal(popoutMediaFetches, 1, 'Advertising profile must break immediately after first ad variant instead of re-fetching duplicate 720p transcode');
    assert.equal(res?.playerType, 'site-ps4-anonymous', 'Fastest clean Wave 2 profile must win');
    assert.ok(res?.playlist.includes('clean_ps4_wave2.ts'));
    assert.ok(abortedCount >= 2, `Slower Wave 2 peers must be aborted promptly upon winner (aborted=${abortedCount})`);
});

test('Error #4000 Fix 26: Expired Client-Integrity anonymous GQL retry and cold-start healLivePlaybackGap auto-play threshold', async () => {
    // Part A: Expired Client-Integrity recovery
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const gStart = interceptorSource.indexOf('async function gqlRequest(');
    const gEnd = interceptorSource.indexOf('function postTwitchWorkerMessage(', gStart);
    const code = interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd) + '\n' + interceptorSource.slice(gStart, gEnd);

    let gqlWithIntegrity = 0;
    let gqlWithoutIntegrity = 0;
    const ctx = vm.createContext({
        URL,
        Response,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        ClientID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        ClientIntegrityHeader: 'stale-expired-integrity-token',
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['popout'],
        BackupSearchDurationMs: 2500,
        console: { warn() {} },
        realFetch: async (u, opts) => {
            if (String(u).includes('gql.twitch.tv/gql')) {
                if (opts?.headers?.['Client-Integrity']) {
                    gqlWithIntegrity++;
                    return new Response(JSON.stringify({ errors: [{ message: 'failed integrity check' }], data: { streamPlaybackAccessToken: null } }), { status: 200 });
                }
                gqlWithoutIntegrity++;
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'clean_no_integ', signature: 'sig_no_integ' } } }), { status: 200 });
            }
            return new Response('404', { status: 404 });
        }
    });
    vm.runInContext(code, ctx);
    const stream = {
        ChannelName: 'travelerschosenteam',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/travelerschosenteam.m3u8',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '1920x1080', FrameRate: '30.000', Codecs: 'avc1.640028,mp4a.40.2' } }
    };
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=30.000,CODECS="avc1.640028,mp4a.40.2"\nhttps://edge.example/clean_1080.m3u8';
    const clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,live\nhttps://edge.example/live.ts';
    const res = await ctx.fetchBackupPlaylist(stream, 'https://edge.example/main.m3u8', async (u) => new Response(String(u).includes('usher.') ? master : clean, { status: 200 }));
    assert.equal(gqlWithIntegrity, 0, 'Anonymous backup probe must omit Client-Integrity first to avoid wasting a roundtrip on stale integrity');
    assert.equal(gqlWithoutIntegrity, 1);
    assert.equal(res?.playerType, 'popout-anonymous');
    assert.ok(res?.playlist.includes('live.ts'));

    // Part A2: When omit-integrity anonymous GQL is rejected, fallback retries WITH Client-Integrity
    let fbWithoutIntegrity = 0;
    let fbWithIntegrity = 0;
    const ctxFb = vm.createContext({
        URL,
        Response,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        ClientID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        ClientIntegrityHeader: 'valid-integrity-token',
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['popout'],
        BackupSearchDurationMs: 2500,
        console: { warn() {} },
        realFetch: async (u, opts) => {
            if (String(u).includes('gql.twitch.tv/gql')) {
                if (!opts?.headers?.['Client-Integrity']) {
                    fbWithoutIntegrity++;
                    return new Response(JSON.stringify({ errors: [{ message: 'integrity required' }], data: { streamPlaybackAccessToken: null } }), { status: 200 });
                }
                fbWithIntegrity++;
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'clean_with_integ', signature: 'sig_with_integ' } } }), { status: 200 });
            }
            return new Response('404', { status: 404 });
        }
    });
    vm.runInContext(code, ctxFb);
    const streamFb = {
        ChannelName: 'travelerschosenteam',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/travelerschosenteam.m3u8',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '1920x1080', FrameRate: '30.000', Codecs: 'avc1.640028,mp4a.40.2' } }
    };
    const resFb = await ctxFb.fetchBackupPlaylist(streamFb, 'https://edge.example/main.m3u8', async (u) => new Response(String(u).includes('usher.') ? master : clean, { status: 200 }));
    assert.equal(fbWithoutIntegrity, 1, 'Anonymous backup must try omitIntegrity first');
    assert.equal(fbWithIntegrity, 1, 'Anonymous backup must fall back to Client-Integrity when omitIntegrity fails');
    assert.equal(resFb?.playerType, 'popout-anonymous');
    assert.ok(resFb?.playlist.includes('live.ts'));

    // Part B: Cold-start healLivePlaybackGap resumes paused video at 1.8s buffer without waiting for 3.0s
    const fnHeal = interceptorSource.slice(interceptorSource.indexOf('let lastLiveGapHealTime = 0;'), interceptorSource.indexOf('function hookFetch('));
    let playCalled = false;
    const video = {
        currentTime: 0,
        seeking: false,
        ended: false,
        paused: true,
        readyState: 2,
        buffered: { length: 1, start: () => 0, end: () => 1.8 },
        play: () => { playCalled = true; return Promise.resolve(); }
    };
    const player = { isPaused: () => false, core: { paused: false }, getState: () => 'Buffering', getHTMLVideoElement: () => video };
    const state = { props: { content: { type: 'live' } } };
    const healCtx = vm.createContext({
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        lastAdStrippingEndedTime: 0,
        document: { querySelector: () => null },
        Date
    });
    vm.runInContext(fnHeal, healCtx);
    assert.equal(healCtx.healLivePlaybackGap(player, state, false), true, 'Cold-start paused video with 1.8s buffer must auto-resume');
    assert.equal(playCalled, true);
});

test('Error #4000 Fix 27: Proactive clean Usher swap replaces site/web token with site/ps4 anonymous before native site/web hits Usher', async () => {
    const usherUrlsCalled = [];
    const gqlCalls = [];
    const diagEvents = [];
    const ps4Master = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002A,mp4a.40.2"',
        'https://edge.example/ps4_1080p60.m3u8'
    ].join('\n');

    const w = createWorkerFetchSandbox(async (u, opts) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            const body = JSON.parse(opts.body);
            gqlCalls.push({ headers: opts.headers || {}, variables: body.variables });
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: JSON.stringify({ player_type: body.variables.playerType, platform: body.variables.platform }),
                        signature: 'ps4_clean_sig'
                    }
                }
            }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) {
            usherUrlsCalled.push(s);
            assert.ok(s.includes('sig=ps4_clean_sig'), 'Native site/web sig must NEVER touch Usher first');
            return new Response(ps4Master, { status: 200 });
        }
        return new Response('404', { status: 404 });
    }, {
        ClientIntegrityHeader: 'stale-integrity-token',
        AuthorizationHeader: 'OAuth user-auth-token',
        postMessage: (m) => { if (m?.key === 'AdBlockDiagnostic') diagEvents.push(m); }
    });

    const nativeTok = encodeURIComponent(JSON.stringify({
        player_type: 'site',
        platform: 'web',
        subscriber: false,
        hide_ads: false,
        chansub: { restricted_bitrates: [] },
        authorization: { isForbidden: false }
    }));
    const rawUsherUrl = `https://usher.ttvnw.net/api/v2/channel/hls/strogo.m3u8?allow_source=true&allow_audio_only=true&fast_bread=true&playlist_include_framerate=true&reassignments_supported=true&supported_codecs=av1,h265,h264&transcode_mode=cbr_v1&player_backend=mediaplayer&browser_family=edge&browser_version=159.0&os_name=Windows&os_version=NT+10.0&enable_score=true&include_unavailable=true&cdm=wv&player_version=1.60.0&player_type=site&platform=web&play_session_id=ps123&acmb=acmb123&token=${nativeTok}&sig=native_web_sig`;

    const resp = await w.workerFetch(rawUsherUrl);
    assert.equal(resp.status, 200);
    const bodyText = await resp.text();
    assert.ok(bodyText.includes('https://edge.example/ps4_1080p60.m3u8'));

    assert.equal(usherUrlsCalled.length, 1, 'Usher must only be fetched once using proactive clean token');
    assert.equal(gqlCalls.length, 1);
    assert.equal(gqlCalls[0].variables.playerType, 'site');
    assert.equal(gqlCalls[0].variables.platform, 'ps4');
    assert.equal(Boolean(gqlCalls[0].headers['Client-Integrity']), false, 'Proactive anonymous GQL must omit Client-Integrity first');
    assert.equal(Boolean(gqlCalls[0].headers['Authorization']), false, 'Proactive anonymous GQL must omit Authorization');

    const sentUsher = new URL(usherUrlsCalled[0]);
    for (const k of ['play_session_id', 'acmb', 'player_type', 'platform', 'browser_family', 'browser_version', 'os_name', 'os_version', 'enable_score', 'include_unavailable', 'cdm', 'player_version']) {
        assert.equal(sentUsher.searchParams.has(k), false, `Proactive Usher URL must strip ${k}`);
    }
    assert.equal(sentUsher.searchParams.get('supported_codecs'), 'av1,h265,h264');
    assert.equal(sentUsher.searchParams.get('allow_source'), 'true');
    assert.equal(sentUsher.searchParams.get('fast_bread'), 'true');

    const si = w.StreamInfos['strogo'];
    assert.equal(si.proactiveProfile, 'site-ps4-anonymous');
    assert.equal(si.ResolutionList.length, 1);
    assert.equal(si.ResolutionList[0].Resolution, '1920x1080');
    assert.ok(diagEvents.some(e => e.event === 'proactive-clean-usher' && e.channel === 'strogo'));
});

test('Error #4000 Fix 28: Proactive clean Usher swap skips subscriber, Turbo hide_ads, sub-only restricted_bitrates, and opaque tokens', async () => {
    const cleanMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60\nhttps://edge.example/native.m3u8';
    const skipCases = [
        { name: 'subscriber', tok: JSON.stringify({ player_type: 'site', platform: 'web', subscriber: true, hide_ads: false }) },
        { name: 'hide_ads', tok: JSON.stringify({ player_type: 'site', platform: 'web', subscriber: false, hide_ads: true }) },
        { name: 'restricted_bitrates', tok: JSON.stringify({ player_type: 'site', platform: 'web', subscriber: false, hide_ads: false, chansub: { restricted_bitrates: ['chunked'] } }) },
        { name: 'non_json_opaque', tok: 'opaque-non-json-token' },
    ];

    for (const tc of skipCases) {
        let gqlCount = 0;
        const sentUsherUrls = [];
        const w = createWorkerFetchSandbox(async (u) => {
            const s = String(u);
            if (s.includes('gql.twitch.tv/gql')) {
                gqlCount++;
                return new Response('{}', { status: 500 });
            }
            if (s.includes('usher.ttvnw.net')) {
                sentUsherUrls.push(s);
                return new Response(cleanMaster, { status: 200 });
            }
            return new Response('404', { status: 404 });
        });

        const url = `https://usher.ttvnw.net/api/v2/channel/hls/subchan_${tc.name}.m3u8?allow_source=true&token=${encodeURIComponent(tc.tok)}&sig=native_sig_${tc.name}`;
        const resp = await w.workerFetch(url);
        assert.equal(resp.status, 200, `${tc.name} must succeed`);
        assert.equal(gqlCount, 0, `${tc.name} must NOT call getAccessToken proactively`);
        assert.equal(sentUsherUrls.length, 1);
        assert.equal(new URL(sentUsherUrls[0]).searchParams.get('sig'), `native_sig_${tc.name}`, `${tc.name} must pass native Usher URL untouched`);
        assert.equal(w.StreamInfos[`subchan_${tc.name}`].proactiveProfile, null);
    }
});

test('Error #4000 Fix 29: Proactive Usher fallback ps4->popout->native and midroll backup deprioritization + header strip', async () => {
    // Part A: ps4 GQL fails -> falls back to popout/web (preserving cdm & player_version for web platform)
    const popoutUrls = [];
    const popoutMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60\nhttps://edge.example/popout.m3u8';
    const w1 = createWorkerFetchSandbox(async (u, opts) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            const b = JSON.parse(opts.body);
            if (b.variables.platform === 'ps4') return new Response('{}', { status: 500 });
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'pop_tok', signature: 'pop_sig' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) {
            popoutUrls.push(new URL(s));
            return new Response(popoutMaster, { status: 200 });
        }
        return new Response('404', { status: 404 });
    });

    const nativeSiteTok = encodeURIComponent(JSON.stringify({ player_type: 'site', platform: 'web', subscriber: false, hide_ads: false }));
    const resPop = await w1.workerFetch(`https://usher.ttvnw.net/api/v2/channel/hls/fbchan.m3u8?cdm=wv&player_version=1.60.0&browser_family=edge&play_session_id=ps&acmb=a&token=${nativeSiteTok}&sig=native_sig`);
    assert.equal(resPop.status, 200);
    assert.equal(popoutUrls.length, 1);
    assert.equal(popoutUrls[0].searchParams.get('sig'), 'pop_sig');
    assert.equal(popoutUrls[0].searchParams.get('cdm'), 'wv', 'popout/web preserves cdm');
    assert.equal(popoutUrls[0].searchParams.has('browser_family'), false);
    assert.equal(w1.StreamInfos['fbchan'].proactiveProfile, 'popout-anonymous');

    // Part B: Both proactive profiles fail -> cleanly falls back to native site/web URL without breaking stream
    const nativeUrls = [];
    const w2 = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) return new Response('{}', { status: 500 });
        if (s.includes('usher.ttvnw.net')) {
            nativeUrls.push(new URL(s));
            return new Response(popoutMaster, { status: 200 });
        }
        return new Response('404', { status: 404 });
    });
    const resNative = await w2.workerFetch(`https://usher.ttvnw.net/api/v2/channel/hls/fbchan2.m3u8?token=${nativeSiteTok}&sig=native_sig_2`);
    assert.equal(resNative.status, 200);
    assert.equal(nativeUrls.length, 1);
    assert.equal(nativeUrls[0].searchParams.get('sig'), 'native_sig_2');
    assert.equal(w2.StreamInfos['fbchan2'].proactiveProfile, null);

    // Part C: Reactive fetchBackupPlaylist moves active proactiveProfile to end & strips browser_family/os_name/enable_score
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const queried = [];
    const backupUshers = [];
    const bCtx = vm.createContext({
        URL, Response, AbortController, setTimeout, clearTimeout, Date,
        AuthorizationHeader: undefined,
        BackupPlayerTypes: [{ playerType: 'site', platform: 'ps4' }, 'popout', 'frontpage'],
        BackupSearchDurationMs: 2500,
        console: { warn() {} },
        getAccessToken: async (ch, pt, sig, anon, plat = 'web') => {
            queried.push(`${pt}/${plat}`);
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: pt, signature: 'sig_' + pt } } }), { status: 200 });
        }
    });
    vm.runInContext(interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd), bCtx);
    const stream = {
        ChannelName: 'fbchan',
        proactiveProfile: 'site-ps4-anonymous',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/fbchan.m3u8?browser_family=edge&os_name=Windows&enable_score=true&include_unavailable=true',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '1920x1080', FrameRate: '60', Codecs: 'avc1.64002A,mp4a.40.2' } }
    };
    const bRes = await bCtx.fetchBackupPlaylist(stream, 'https://edge.example/main.m3u8', async (u) => {
        const s = String(u);
        if (s.includes('usher.')) {
            backupUshers.push(new URL(s));
            return new Response(popoutMaster, { status: 200 });
        }
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nhttps://edge.example/clean_midroll.ts', { status: 200 });
    });
    assert.equal(bRes?.playerType, 'popout-anonymous', 'Midroll backup must try fresh popout/web before already-active site/ps4');
    assert.deepEqual(queried, ['popout/web']);
    for (const k of ['browser_family', 'os_name', 'enable_score', 'include_unavailable']) {
        assert.equal(backupUshers[0].searchParams.has(k), false, `Backup Usher URL must strip ${k}`);
    }
});

test('Error #4000 Fix 30a: 1440p Enhanced Broadcasting hybrid merge prefers popout/web auth when site/ps4 auth is capped at FULL_HD', async () => {
    const usherUrlsCalled = [];
    const diagEvents = [];
    const ps4AnonMaster = [
        '#EXTM3U',
        '#EXT-X-SESSION-DATA:DATA-ID="TRANSCODESTACK",VALUE="Custom:2_Source_Max_1440p60_Total_14000000:9_Transcode_Max_1080p60_Total_17596000"',
        '#EXT-X-SESSION-DATA:DATA-ID="CHANNEL-METADATA",VALUE="multitrack_video,multigroup_video"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60",IVS-VARIANT-SOURCE="source"',
        'https://edge.example/ps4_anon_1080p60.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=206953,CODECS="mp4a.40.2",STABLE-VARIANT-ID="audio_only",IVS-NAME="audio_only",IVS-VARIANT-SOURCE="source"',
        'https://edge.example/ps4_anon_audio.m3u8'
    ].join('\n');
    const popoutAuthMaster = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1440p60",IVS-NAME="1440p60",IVS-VARIANT-SOURCE="source"',
        'https://edge.example/popout_auth_1440p60.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60",IVS-VARIANT-SOURCE="source"',
        'https://edge.example/popout_auth_1080p60.m3u8'
    ].join('\n');

    const w = createWorkerFetchSandbox(async (u, opts) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            const body = JSON.parse(opts.body);
            const hasAuth = Boolean(opts.headers?.Authorization);
            const pt = body.variables.playerType;
            const plat = body.variables.platform;
            if (!hasAuth && pt === 'site' && plat === 'ps4') {
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: JSON.stringify({ player_type: 'site', platform: 'ps4', user_id: null, maximum_resolution: 'FULL_HD' }), signature: 'sig_ps4_anon' } } }), { status: 200 });
            }
            if (hasAuth && pt === 'site' && plat === 'ps4') {
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: JSON.stringify({ player_type: 'site', platform: 'ps4', user_id: 42, maximum_resolution: 'FULL_HD' }), signature: 'sig_ps4_auth_capped' } } }), { status: 200 });
            }
            if (hasAuth && pt === 'popout' && plat === 'web') {
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: JSON.stringify({ player_type: 'popout', platform: 'web', user_id: 42, maximum_resolution: 'QUAD_HD' }), signature: 'sig_popout_auth_1440' } } }), { status: 200 });
            }
        }
        if (s.includes('usher.ttvnw.net')) {
            usherUrlsCalled.push(s);
            assert.equal(s.includes('sig_ps4_auth_capped'), false, 'Capped FULL_HD ps4 auth token must skip Usher fetch');
            if (s.includes('sig_ps4_anon')) return new Response(ps4AnonMaster, { status: 200 });
            if (s.includes('sig_popout_auth_1440')) return new Response(popoutAuthMaster, { status: 200 });
        }
        return new Response('404', { status: 404 });
    }, {
        postMessage: (m) => { if (m?.key === 'AdBlockDiagnostic') diagEvents.push(m); }
    });
    w.AuthorizationHeader = 'OAuth user-auth-token';

    const nativeTok = encodeURIComponent(JSON.stringify({ player_type: 'site', platform: 'web', user_id: 42, subscriber: false, hide_ads: false, maximum_resolution: 'QUAD_HD' }));
    const rawUsherUrl = `https://usher.ttvnw.net/api/v2/channel/hls/gotaga.m3u8?allow_source=true&allow_audio_only=true&fast_bread=true&supported_codecs=av1,h265,h264&cdm=wv&player_version=1.60.0&player_type=site&platform=web&token=${nativeTok}&sig=native_web_sig`;

    const resp = await w.workerFetch(rawUsherUrl);
    assert.equal(resp.status, 200);
    const bodyText = await resp.text();
    const variantUrls = bodyText.split('\n').filter(l => l.startsWith('https://'));
    assert.deepEqual(variantUrls, [
        'https://edge.example/popout_auth_1440p60.m3u8',
        'https://edge.example/ps4_anon_1080p60.m3u8',
        'https://edge.example/ps4_anon_audio.m3u8'
    ], '1440p must appear first from popout auth while 1080p60 remains clean from ps4 anon without duplicates');
    assert.equal(bodyText.includes('popout_auth_1080p60.m3u8'), false, 'Must never duplicate 1080p60 from authenticated master');

    const si = w.StreamInfos['gotaga'];
    assert.equal(si.proactiveProfile, 'site-ps4-anonymous');
    assert.equal(si.proactiveHighResProfile, 'popout');
    assert.deepEqual(Array.from(si.ResolutionList, r => r.Resolution), ['2560x1440', '1920x1080', 'audio_only']);
    assert.ok(diagEvents.some(e => e.event === 'proactive-highres-merged' && e.channel === 'gotaga' && e.profile === 'popout'));
});

test('Error #4000 Fix 30b: 1440p hybrid merge prefers site/ps4 auth when site/ps4 auth delivers >1080p', async () => {
    const ps4AnonMaster = [
        '#EXTM3U',
        '#EXT-X-SESSION-DATA:DATA-ID="TRANSCODESTACK",VALUE="Custom:2_Source_Max_1440p60"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60"',
        'https://edge.example/ps4_anon_1080p60.m3u8'
    ].join('\n');
    const makeAuth1440Master = (tag) => [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1440p60"',
        `https://edge.example/${tag}_1440p60.m3u8`,
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60"',
        `https://edge.example/${tag}_1080p60.m3u8`
    ].join('\n');

    const w = createWorkerFetchSandbox(async (u, opts) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            const body = JSON.parse(opts.body);
            const hasAuth = Boolean(opts.headers?.Authorization);
            const sig = !hasAuth ? 'sig_ps4_anon' : (body.variables.platform === 'ps4' ? 'sig_ps4_auth' : 'sig_popout_auth');
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: JSON.stringify({ maximum_resolution: hasAuth ? 'QUAD_HD' : 'FULL_HD' }), signature: sig } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) {
            if (s.includes('sig_ps4_anon')) return new Response(ps4AnonMaster, { status: 200 });
            if (s.includes('sig_ps4_auth')) return new Response(makeAuth1440Master('ps4_auth'), { status: 200 });
            if (s.includes('sig_popout_auth')) return new Response(makeAuth1440Master('popout_auth'), { status: 200 });
        }
        return new Response('404', { status: 404 });
    });
    w.AuthorizationHeader = 'OAuth user-auth-token';

    const nativeTok = encodeURIComponent(JSON.stringify({ player_type: 'site', platform: 'web', user_id: 42, subscriber: false, hide_ads: false }));
    const resp = await w.workerFetch(`https://usher.ttvnw.net/api/v2/channel/hls/hdchan.m3u8?allow_source=true&supported_codecs=av1,h265,h264&token=${nativeTok}&sig=native_sig`);
    const bodyText = await resp.text();
    assert.ok(bodyText.includes('https://edge.example/ps4_auth_1440p60.m3u8'), 'Must prefer site/ps4 auth when both deliver 1440p');
    assert.equal(bodyText.includes('popout_auth_1440p60.m3u8'), false);
    assert.equal(w.StreamInfos['hdchan'].proactiveHighResProfile, 'site-ps4');
});

test('Error #4000 Fix 30c: Cold-start fallback merges 1440p from origUsherUrl when AuthorizationHeader is not synced yet', async () => {
    const ps4AnonMaster = [
        '#EXTM3U',
        '#EXT-X-SESSION-DATA:DATA-ID="CHANNEL-METADATA",VALUE="multitrack_video,multigroup_video"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60"',
        'https://edge.example/ps4_anon_1080p60.m3u8'
    ].join('\n');
    const nativeMaster = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1440p60"',
        'https://edge.example/native_1440p60.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60"',
        'https://edge.example/native_1080p60.m3u8'
    ].join('\n');

    let gqlCount = 0;
    const w = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            gqlCount++;
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: JSON.stringify({ user_id: null, maximum_resolution: 'FULL_HD' }), signature: 'sig_ps4_anon' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) {
            if (s.includes('sig_ps4_anon')) return new Response(ps4AnonMaster, { status: 200 });
            if (s.includes('sig=native_coldstart')) return new Response(nativeMaster, { status: 200 });
        }
        return new Response('404', { status: 404 });
    }, { AuthorizationHeader: undefined });

    const nativeTok = encodeURIComponent(JSON.stringify({ player_type: 'site', platform: 'web', user_id: 777, subscriber: false, hide_ads: false, maximum_resolution: 'QUAD_HD' }));
    const resp = await w.workerFetch(`https://usher.ttvnw.net/api/v2/channel/hls/cold1440.m3u8?allow_source=true&supported_codecs=av1,h265,h264&token=${nativeTok}&sig=native_coldstart`);
    const bodyText = await resp.text();
    assert.equal(gqlCount, 1, 'Without AuthorizationHeader, must skip GQL auth probes and use origUsherUrl directly');
    assert.deepEqual(bodyText.split('\n').filter(l => l.startsWith('https://')), [
        'https://edge.example/native_1440p60.m3u8',
        'https://edge.example/ps4_anon_1080p60.m3u8'
    ]);
    assert.equal(w.StreamInfos['cold1440'].proactiveHighResProfile, 'site-native');
});

test('Error #4000 Fix 30d: Zero overhead on standard 1080p streams and anonymous viewers', async () => {
    const std1080Master = [
        '#EXTM3U',
        '#EXT-X-SESSION-DATA:DATA-ID="TRANSCODESTACK",VALUE="2025-Transcode-ELT-V1"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",FRAME-RATE=60.000',
        'https://edge.example/ps4_1080.m3u8'
    ].join('\n');
    const enhanced1440Master = [
        '#EXTM3U',
        '#EXT-X-SESSION-DATA:DATA-ID="TRANSCODESTACK",VALUE="Custom:2_Source_Max_1440p60"',
        '#EXT-X-SESSION-DATA:DATA-ID="CHANNEL-METADATA",VALUE="multitrack_video,multigroup_video"',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000',
        'https://edge.example/ps4_1080.m3u8'
    ].join('\n');

    // Case 1: Logged-in viewer on standard 1080p channel -> strictly 1 GQL + 1 Usher call
    let gql1 = 0, usher1 = 0;
    const w1 = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            gql1++;
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{}', signature: 'sig1' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) {
            usher1++;
            return new Response(std1080Master, { status: 200 });
        }
        return new Response('404', { status: 404 });
    });
    w1.AuthorizationHeader = 'OAuth user-auth-token';
    const loggedTok = encodeURIComponent(JSON.stringify({ player_type: 'site', platform: 'web', user_id: 42, subscriber: false, hide_ads: false }));
    await w1.workerFetch(`https://usher.ttvnw.net/api/v2/channel/hls/stdchan.m3u8?allow_source=true&supported_codecs=av1,h265,h264&token=${loggedTok}&sig=n1`);
    assert.equal(gql1, 1);
    assert.equal(usher1, 1);

    // Case 2: Anonymous viewer on 1440p channel -> strictly 1 GQL + 1 Usher call
    let gql2 = 0, usher2 = 0;
    const w2 = createWorkerFetchSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            gql2++;
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: '{}', signature: 'sig2' } } }), { status: 200 });
        }
        if (s.includes('usher.ttvnw.net')) {
            usher2++;
            return new Response(enhanced1440Master, { status: 200 });
        }
        return new Response('404', { status: 404 });
    }, { AuthorizationHeader: undefined });
    const anonTok = encodeURIComponent(JSON.stringify({ player_type: 'site', platform: 'web', user_id: null, subscriber: false, hide_ads: false, maximum_resolution: 'FULL_HD' }));
    await w2.workerFetch(`https://usher.ttvnw.net/api/v2/channel/hls/anon1440.m3u8?allow_source=true&supported_codecs=av1,h265,h264&token=${anonTok}&sig=n2`);
    assert.equal(gql2, 1);
    assert.equal(usher2, 1);
});

test('Error #4000 Fix 30e: mergeHighResVariantsIntoMaster preserves Usher v1 #EXT-X-MEDIA atomic 3-line video blocks', () => {
    const parseAttrs = extractFn(interceptorSource, 'parseAttributes', 'getServerTimeFromM3u8');
    const helperCode = interceptorSource.slice(
        interceptorSource.indexOf('function parseMasterVariantBlocks('),
        interceptorSource.indexOf('async function fetchHighResAuthMaster(')
    );
    const ctx = vm.createContext({ Set, Map, URL });
    vm.runInContext(`${parseAttrs}\n${helperCode}`, ctx);

    const baseV1 = [
        '#EXTM3U',
        '#EXT-X-TWITCH-INFO:NODE="edge"',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1080p60",NAME="1080p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.4D401F,mp4a.40.2"',
        'https://edge.example/v1_1080.m3u8'
    ].join('\n');
    const authV1 = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1440p60",NAME="1440p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,VIDEO="1440p60",CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2"',
        'https://edge.example/v1_1440.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1080p60",NAME="1080p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.4D401F,mp4a.40.2"',
        'https://edge.example/v1_auth_1080.m3u8'
    ].join('\n');

    const res = ctx.mergeHighResVariantsIntoMaster(baseV1, authV1);
    assert.equal(res.merged, true);
    assert.equal(res.addedCount, 1);
    assert.deepEqual(res.playlist.split('\n'), [
        '#EXTM3U',
        '#EXT-X-TWITCH-INFO:NODE="edge"',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1440p60",NAME="1440p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,VIDEO="1440p60",CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2"',
        'https://edge.example/v1_1440.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1080p60",NAME="1080p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.4D401F,mp4a.40.2"',
        'https://edge.example/v1_1080.m3u8'
    ]);
});

test('Hardening Fix 3: Expanded backup per-request timeout (2000ms) and authenticated stale-integrity retry avoid premature AbortErrors', async () => {
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const gStart = interceptorSource.indexOf('async function gqlRequest(');
    const gEnd = interceptorSource.indexOf('function postTwitchWorkerMessage(', gStart);
    const code = interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd) + '\n' + interceptorSource.slice(gStart, gEnd);

    // Part A: With BackupSearchDurationMs=3600, perRequestTimeout must be 2000ms (not 1200ms)
    const timeoutDelays = [];
    const authIntegrityLog = [];
    const ctx = vm.createContext({
        URL,
        Response,
        AbortController,
        setTimeout: (fn, delay) => {
            timeoutDelays.push(delay);
            return setTimeout(fn, delay);
        },
        clearTimeout,
        Date,
        ClientID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        ClientIntegrityHeader: 'stale-auth-integrity',
        AuthorizationHeader: 'OAuth logged-in-user',
        BackupPlayerTypes: ['popout'],
        BackupSearchDurationMs: 3600,
        console: { warn() {} },
        realFetch: async (u, opts) => {
            if (String(u).includes('gql.twitch.tv/gql')) {
                const hasIntegrity = Boolean(opts?.headers?.['Client-Integrity']);
                authIntegrityLog.push(hasIntegrity);
                if (hasIntegrity) {
                    return new Response(JSON.stringify({ errors: [{ message: 'failed integrity check' }], data: { streamPlaybackAccessToken: null } }), { status: 200 });
                }
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'hevc_auth_ok', signature: 'sig_ok' } } }), { status: 200 });
            }
            return new Response('404', { status: 404 });
        }
    });
    vm.runInContext(code, ctx);

    const hevcMaster = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,FRAME-RATE=60,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2"\nhttps://edge.example/hevc_1440.m3u8';
    const cleanHevc = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,live\nhttps://edge.example/hevc_seg.mp4';
    const stream = {
        ChannelName: 'mistermv',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/mistermv.m3u8',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '2560x1440', FrameRate: '60', Codecs: 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2' } }
    };
    const res = await ctx.fetchBackupPlaylist(stream, 'https://edge.example/main.m3u8', async (u) => {
        return new Response(String(u).includes('usher.') ? hevcMaster : cleanHevc, { status: 200 });
    });
    assert.equal(timeoutDelays[0], 2000, 'perRequestTimeout must be 2000ms under production BackupSearchDurationMs=3600');
    assert.deepEqual(authIntegrityLog, [true, false], 'Authenticated 1440p HEVC probe must send integrity first and retry without it on stale failure');
    assert.equal(res?.playerType, 'popout');
    assert.ok(res?.playlist.includes('hevc_seg.mp4'));

    // Part B: Verify declareOptions sets BackupSearchDurationMs = 3600
    const declStart = interceptorSource.indexOf('function declareOptions(scope)');
    const declEnd = interceptorSource.indexOf('    let GQLDeviceID = null;');
    const declCtx = vm.createContext({});
    vm.runInContext(interceptorSource.slice(declStart, declEnd), declCtx);
    const scope = {};
    declCtx.declareOptions(scope);
    assert.equal(scope.BackupSearchDurationMs, 3600);

    // Part C: Late waves must not launch when <350ms remain in a production 3600ms search budget
    let fakeTime = 10000;
    let waveProbes = 0;
    const budgetCtx = vm.createContext({
        URL, Response, AbortController, setTimeout, clearTimeout,
        Date: { now: () => fakeTime },
        ClientID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        ClientIntegrityHeader: null,
        AuthorizationHeader: undefined,
        BackupPlayerTypes: ['popout', 'frontpage', 'embed', 'thunderdome', 'channel_home_live'],
        BackupSearchDurationMs: 3600,
        console: { warn() {} },
        realFetch: async () => {
            waveProbes++;
            // Simulate primary probe burning 3350ms -> only 250ms left (< 350ms minWaveBudgetMs)
            fakeTime += 3350;
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: null } }), { status: 200 });
        }
    });
    vm.runInContext(code, budgetCtx);
    const budgetStream = {
        ChannelName: 'lirik',
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/lirik.m3u8',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '1920x1080', FrameRate: '60', Codecs: 'avc1.64002A,mp4a.40.2' } }
    };
    const budgetRes = await budgetCtx.fetchBackupPlaylist(budgetStream, 'https://edge.example/main.m3u8', async () => new Response('404', { status: 404 }));
    assert.equal(budgetRes, null);
    assert.equal(waveProbes, 1, 'Must skip doomed late parallel waves when <350ms remain in 3600ms budget');
});

test('Gotaga 1440p60 Cold-Start Fix: filters merged 1440p60 from com.amazon.ivs.unavailable-media, keeps UsherUrl clean, buffers 2 preroll segments on 4-seg TARGETDURATION:5, and never blocks 1440p polls during swap cooldown', async () => {
    // Part A: mergeHighResVariantsIntoMaster removes merged 1440p60 from com.amazon.ivs.unavailable-media and keeps UsherUrl clean on site-native fallback
    const unavailablePayload = Buffer.from(JSON.stringify([
        {
            'STABLE-VARIANT-ID': '1440p60',
            'IVS_NAME': '1440p60',
            'BANDWIDTH': 9528639,
            'CODECS': 'hev1.1.6.L150.B0.0.0.0.0.0,mp4a.40.2',
            'RESOLUTION': '2560x1440',
            'FILTER_REASONS': ['FR_CODEC_NOT_REQUESTED'],
            'AUTHORIZATION_REASONS': ['AUTHZ_NOT_LOGGED_IN'],
            'FRAME-RATE': 60
        },
        {
            'STABLE-VARIANT-ID': 'ertmpaudio1',
            'IVS_NAME': 'ertmpaudio1',
            'BANDWIDTH': 160000,
            'CODECS': 'mp4a.40.2',
            'RESOLUTION': '',
            'FILTER_REASONS': ['FR_AUDIO_DISALLOWED'],
            'AUTHORIZATION_REASONS': [],
            'FRAME-RATE': 0
        }
    ])).toString('base64');

    const ps4AnonGotagaMaster = [
        '#EXTM3U',
        '#EXT-X-SESSION-DATA:DATA-ID="TRANSCODESTACK",VALUE="Custom:2_Source_Max_1440p60_Total_14000000:9_Transcode_Max_1080p60_Total_17596000"',
        '#EXT-X-SESSION-DATA:DATA-ID="CHANNEL-METADATA",VALUE="multitrack_video,multigroup_video"',
        `#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.unavailable-media",VALUE="${unavailablePayload}"`,
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60"',
        'https://edge.example/gotaga_ps4_1080p60.m3u8'
    ].join('\n');

    const nativeGotagaMaster = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12500000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1440p60",IVS-NAME="1440p60"',
        'https://edge.example/gotaga_auth_1440p60.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60"',
        'https://edge.example/gotaga_auth_1080p60.m3u8'
    ].join('\n');

    const gotaga4SegPreroll = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:5',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",DURATION=30.000,X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cdn.example/gotaga_ad_init.mp4?dna=1"',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cdn.example/gotaga_ad_0.mp4?dna=1',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cdn.example/gotaga_ad_1.mp4?dna=1',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cdn.example/gotaga_ad_2.mp4?dna=1',
        '#EXTINF:2.000,Amazon|2474283100495.0',
        'https://cdn.example/gotaga_ad_3.mp4?dna=1'
    ].join('\n');

    let slowBackupCalled = 0;
    const w = createWorkerFetchSandbox(async (u, opts) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv/gql')) {
            const body = JSON.parse(opts.body);
            if (body.variables.platform === 'ps4') {
                return new Response(JSON.stringify({
                    data: { streamPlaybackAccessToken: { value: JSON.stringify({ user_id: null, maximum_resolution: 'FULL_HD' }), signature: 'sig_ps4_anon' } }
                }), { status: 200 });
            }
            // Simulate slow backup GQL probe (1200ms) if fetchBackupPlaylist were ever awaited synchronously
            slowBackupCalled++;
            await new Promise(r => setTimeout(r, 1200));
            return new Response('{}', { status: 500 });
        }
        if (s.includes('usher.ttvnw.net')) {
            if (s.includes('sig_ps4_anon')) return new Response(ps4AnonGotagaMaster, { status: 200 });
            if (s.includes('sig=native_gotaga')) return new Response(nativeGotagaMaster, { status: 200 });
        }
        if (s.includes('gotaga_auth_1440p60.m3u8')) {
            return new Response(gotaga4SegPreroll, { status: 200 });
        }
        return new Response('404', { status: 404 });
    }, { AuthorizationHeader: undefined });

    const nativeTok = encodeURIComponent(JSON.stringify({
        player_type: 'site', platform: 'web', user_id: 999, subscriber: false, hide_ads: false, maximum_resolution: 'QUAD_HD'
    }));
    const rawGotagaUsher = `https://usher.ttvnw.net/api/v2/channel/hls/gotaga.m3u8?allow_source=true&fast_bread=true&supported_codecs=av1,h265,h264&play_session_id=ps_dirty&acmb=acmb_dirty&include_unavailable=true&player_type=site&platform=web&token=${nativeTok}&sig=native_gotaga`;

    const masterResp = await w.workerFetch(rawGotagaUsher);
    const mergedMaster = await masterResp.text();

    // 1. unavailable-media must NOT list 1440p60 anymore, while preserving ertmpaudio1
    const unavailMatch = mergedMaster.match(/DATA-ID="com\.amazon\.ivs\.unavailable-media",VALUE="([^"]+)"/);
    assert.ok(unavailMatch, 'Remaining unavailable entry (ertmpaudio1) should stay valid');
    const decodedUnavail = JSON.parse(Buffer.from(unavailMatch[1], 'base64').toString('utf8'));
    assert.equal(decodedUnavail.some(x => x['STABLE-VARIANT-ID'] === '1440p60' || x.RESOLUTION === '2560x1440'), false,
        'Merged 1440p60 variant must be filtered out of com.amazon.ivs.unavailable-media');
    assert.equal(decodedUnavail.length, 1);
    assert.equal(decodedUnavail[0]['STABLE-VARIANT-ID'], 'ertmpaudio1');

    // 2. StreamInfos.gotaga.UsherUrl must NOT be polluted by site-native play_session_id / acmb / player_type=site
    const savedUsher = new URL(w.StreamInfos.gotaga.UsherUrl);
    for (const dirtyParam of ['play_session_id', 'acmb', 'include_unavailable', 'player_type']) {
        assert.equal(savedUsher.searchParams.has(dirtyParam), false, `StreamInfos.UsherUrl must not retain ${dirtyParam}`);
    }

    // 3. 4-segment Gotaga preroll (TARGETDURATION:5) must keep 2 segments (3.84s buffer) instead of starving on 1 segment (1.92s)
    const poll1Text = await (await w.workerFetch('https://edge.example/gotaga_auth_1440p60.m3u8')).text();
    const poll1Segs = poll1Text.split('\n').filter(l => l.startsWith('https://cdn.example/gotaga_ad_'));
    assert.equal(poll1Segs.length, 2, '4-segment preroll must emit 2 segments so buffer exceeds IVS startup threshold');
    assert.ok(poll1Text.includes('#EXT-X-MEDIA-SEQUENCE:2'));

    // 4. Even if highResSwapDeclinedUntil cooldown is active, 1440p60 poll must return immediately without blocking on doomed 20-profile backup search
    w._dispatchMessage({ key: 'HighResSwapDeclined', value: { channel: 'gotaga', permanent: false } });
    const t0 = Date.now();
    const poll2Text = await (await w.workerFetch('https://edge.example/gotaga_auth_1440p60.m3u8')).text();
    const elapsedMs = Date.now() - t0;
    assert.ok(poll2Text.includes('#EXTM3U'));
    assert.ok(elapsedMs < 250, `1440p60 poll under swap cooldown must never block synchronously on doomed backup probes (took ${elapsedMs}ms)`);
});





