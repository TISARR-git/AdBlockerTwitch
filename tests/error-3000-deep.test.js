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

function parseMp4Boxes(buffer) {
    const boxes = [];
    let offset = 0;
    while (offset + 8 <= buffer.length) {
        const size = buffer.readUInt32BE(offset);
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        boxes.push({ type, size, offset });
        if (size <= 0) break;
        offset += size;
    }
    return boxes;
}

[
    { name: 'twitch-interceptor.js', src: interceptorSource }
].forEach(({ name, src }) => {
    test(`Error #3000 verification [${name}]: neutral payloads are valid AVC/AAC decodable streams`, async () => {
        const hookCode = extractFn(src, 'hookWorkerFetch', 'stripAdSegments');
        const sandbox = {
            fetch: async () => ({ status: 200, ok: true }),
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

        // Fetch uncached ad segments so workerFetch returns neutral payloads
        sandbox.AdSegmentCache.set('https://video-weaver.example/ad.ts', Date.now());
        sandbox.AdInitMapCache.add('https://video-weaver.example/ad-init.mp4');
        sandbox.AdSegmentCache.set('https://video-weaver.example/ad-media.mp4', Date.now());

        const tsResp = await sandbox.workerFetch('https://video-weaver.example/ad.ts');
        const initResp = await sandbox.workerFetch('https://video-weaver.example/ad-init.mp4');
        const mediaResp = await sandbox.workerFetch('https://video-weaver.example/ad-media.mp4');

        const tsBytes = Buffer.from(await tsResp.arrayBuffer());
        const initBytes = Buffer.from(await initResp.arrayBuffer());
        const mediaBytes = Buffer.from(await mediaResp.arrayBuffer());

        // 1. Neutral TS verification
        assert.equal(tsBytes.length % 188, 0, 'TS segment must be composed of 188-byte packets');
        assert.ok(tsBytes.length >= 752, 'TS segment must have multiple packets');
        for (let i = 0; i < tsBytes.length; i += 188) {
            assert.equal(tsBytes[i], 0x47, `TS packet at offset ${i} must start with sync byte 0x47`);
        }
        // Must contain PAT (PID 0)
        let foundPat = false;
        let foundPmt = false;
        let foundMedia = false;
        for (let i = 0; i < tsBytes.length; i += 188) {
            const pid = ((tsBytes[i + 1] & 0x1f) << 8) | tsBytes[i + 2];
            if (pid === 0) foundPat = true;
            if (pid === 4096 || pid === 256 || pid === 257) foundPmt = true;
            if (pid === 256 || pid === 257) foundMedia = true;
        }
        assert.ok(foundPat, 'TS segment must contain PAT (PID 0)');
        assert.ok(foundMedia, 'TS segment must contain real media PES packets (not just null packets)');

        // 2. Neutral MP4 Init segment verification
        const initBoxes = parseMp4Boxes(initBytes);
        assert.equal(initBoxes[0].type, 'ftyp', 'Init segment must start with ftyp');
        assert.ok(initBoxes.some(b => b.type === 'moov'), 'Init segment must contain moov box');
        assert.ok(initBytes.includes(Buffer.from('avc1')), 'Init segment must contain H.264 video track description (avc1)');
        assert.ok(initBytes.includes(Buffer.from('mp4a')), 'Init segment must contain AAC audio track description (mp4a)');

        // 3. Neutral MP4 Media Fragment verification
        const mediaBoxes = parseMp4Boxes(mediaBytes);
        assert.equal(mediaBoxes[0].type, 'moof', 'Media fragment must start with moof box (NOT ftyp or moov)');
        assert.ok(mediaBoxes.some(b => b.type === 'mdat'), 'Media fragment must contain mdat box');
        const mdatBox = mediaBoxes.find(b => b.type === 'mdat');
        assert.ok(mdatBox.size > 8, 'mdat payload must not be empty (must contain actual video/audio slices)');

        // Verify trun sample_count > 0 in moof
        let trunOffset = mediaBytes.indexOf(Buffer.from('trun'));
        assert.notEqual(trunOffset, -1, 'moof must contain at least one trun box');
        const sampleCount = mediaBytes.readUInt32BE(trunOffset + 8);
        assert.ok(sampleCount > 0, `trun sample count must be > 0 (found ${sampleCount})`);
    });

    test(`Error #3000 verification [${name}]: stripAdSegments never marks index-dvr.mp4 as ad map`, () => {
        const stripFn = extractFn(src, 'stripAdSegments', name.includes('interceptor') ? 'getStreamUrlForResolution' : 'getServerTimeFromM3u8');
        const adSegmentCache = new Map();
        const adInitMapCache = new Set();
        const streamInfo = { discontinuitySegments: new Set(), NumStrippedAdSegments: 0 };
        const sandbox = {
            AdBlockEnabled: true,
            AdSegmentCache: adSegmentCache,
            AdInitMapCache: adInitMapCache,
            AdSignifier: 'stitched',
            postMessage: () => {},
            console: { log() {}, warn() {}, error() {} }
        };
        vm.createContext(sandbox);
        vm.runInContext(`
            ${stripFn}
            this.stripAdSegments = stripAdSegments;
        `, sandbox);

        // Scenario: Twitch sends live playlist with index-dvr.mp4 header map, followed by stitched ad, then live segment
        const hlsPlaylist = [
            '#EXTM3U',
            '#EXT-X-VERSION:6',
            '#EXT-X-TARGETDURATION:2',
            '#EXT-X-MAP:URI="index-dvr.mp4"',
            '#EXTINF:2.000,',
            '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
            'stitched-ad-seg1.mp4',
            '#EXT-X-DISCONTINUITY',
            '#EXT-X-MAP:URI="index-dvr.mp4"',
            '#EXTINF:2.000,',
            'live-stream-seg2.mp4',
            '#EXT-X-ENDLIST'
        ].join('\n');

        const stripped = sandbox.stripAdSegments(hlsPlaylist, false, streamInfo, 'https://video-weaver.example/index-dvr.m3u8');

        // index-dvr.mp4 MUST NOT be in AdInitMapCache or AdSegmentCache
        assert.equal(adInitMapCache.has('index-dvr.mp4'), false, 'index-dvr.mp4 must not be in AdInitMapCache');
        assert.equal(adSegmentCache.has('index-dvr.mp4'), false, 'index-dvr.mp4 must not be in AdSegmentCache');
        assert.equal(streamInfo.lastLiveMapTag, '#EXT-X-MAP:URI="index-dvr.mp4"', 'lastLiveMapTag must be preserved');
    });

    test(`Error #3000 verification [${name}]: hookWorkerFetch never intercepts index-dvr.mp4 and clones for future ad maps`, async () => {
        const hookCode = extractFn(src, 'hookWorkerFetch', 'stripAdSegments');
        const realInitBytes = Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
        let nativeFetchCount = 0;

        const sandbox = {
            fetch: async (url) => {
                nativeFetchCount++;
                const u = String(url);
                if (u.includes('index-dvr.mp4')) {
                    return new Response(realInitBytes, {
                        status: 200,
                        headers: { 'content-type': 'video/mp4' }
                    });
                }
                return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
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

        // 1. Fetching index-dvr.mp4 directly must go to nativeFetch and NOT be replaced
        const initResp = await sandbox.workerFetch('https://video-weaver.example/hls/index-dvr.mp4');
        assert.equal(nativeFetchCount, 1, 'index-dvr.mp4 must be fetched via real native fetch');
        const initData = Buffer.from(await initResp.arrayBuffer());
        assert.deepEqual(initData, realInitBytes, 'index-dvr.mp4 must return real stream initialization map');

        // Allow microtasks for async clone to finish
        await new Promise(r => setTimeout(r, 20));

        // 2. Fetching an ad initialization map must now return the cloned real stream init map
        sandbox.AdInitMapCache.add('https://video-weaver.example/hls/stitched-ad-init.mp4');
        const adInitResp = await sandbox.workerFetch('https://video-weaver.example/hls/stitched-ad-init.mp4');
        const adInitData = Buffer.from(await adInitResp.arrayBuffer());
        assert.deepEqual(adInitData, realInitBytes, 'Ad init map must return cloned live init map (preserving resolution/codecs)');
    });
});

test('Error #3000 & #2000 Prevention: getAccessToken query contains no unused variables rejected by Twitch GQL', async () => {
    const fnStart = interceptorSource.indexOf('async function getAccessToken(');
    const fnEnd = interceptorSource.indexOf('function postTwitchWorkerMessage(', fnStart);
    const getAccessTokenCode = interceptorSource.slice(fnStart, fnEnd).trim();

    let capturedRequest;
    const sandbox = {
        gqlRequest: async (body) => {
            capturedRequest = body;
            return { ok: true, json: async () => ({ data: {} }) };
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${getAccessTokenCode}; this.getAccessToken = getAccessToken;`, sandbox);

    await sandbox.getAccessToken('kaydop', 'popout', undefined, true);
    assert.ok(capturedRequest, 'GQL request must be dispatched');
    assert.equal(capturedRequest.operationName, 'PlaybackAccessToken_Template');
    // Ensure no unused variable declarations in the GraphQL query template
    assert.ok(!capturedRequest.query.includes('$vodID'), 'GraphQL query must not declare unused $vodID');
    assert.ok(!capturedRequest.query.includes('$isVod'), 'GraphQL query must not declare unused $isVod');
    assert.equal(capturedRequest.variables.vodID, undefined, 'Variables must not contain vodID');
    assert.equal(capturedRequest.variables.isVod, undefined, 'Variables must not contain isVod');
    assert.equal(capturedRequest.variables.login, 'kaydop');
    assert.equal(capturedRequest.variables.playerType, 'popout');
    assert.equal(capturedRequest.variables.platform, 'web');
});

test('Error #3000 Prevention: stripAdSegments preserves #EXT-X-MAP header during prerolls so fMP4 playback retains init segment', () => {
    const stripFn = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const sandbox = {
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        AdSignifier: 'stitched',
        postMessage: () => {},
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${stripFn}; this.stripAdSegments = stripAdSegments;`, sandbox);

    const prerollManifest = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w"',
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:2.000,Amazon|123',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvICq1.mp4',
        '#EXTINF:2.000,Amazon|123',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvICq2.mp4'
    ].join('\n');

    const streamInfo = {};
    const result = sandbox.stripAdSegments(prerollManifest, false, streamInfo, 'https://video-weaver.example/live.m3u8');

    // The output playlist must retain #EXT-X-MAP in header lines so the player can request the init segment
    assert.ok(result.includes('#EXT-X-MAP:URI="https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w"'),
        'Output playlist must preserve #EXT-X-MAP header for fMP4 decode initialization');
    // Ad init map is safely cached in AdInitMapCache
    assert.ok(sandbox.AdInitMapCache.has('https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w'));
});

test('Error #3000 & Quality Preservation: hookWorkerFetch retrieves authentic CloudFront fMP4 init map from network when lastValidInitSegment is null', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    // Valid fMP4 1080p60 init segment bytes: ftyp + moov (without moof)
    const authenticInitBytes = Buffer.from([
        0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x35, // ftyp
        0x00, 0x00, 0x00, 0x28, 0x6d, 0x6f, 0x6f, 0x76, // moov
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
    ]);
    let nativeFetchCalls = [];

    const sandbox = {
        fetch: async (url) => {
            nativeFetchCalls.push(url);
            return new Response(authenticInitBytes, {
                status: 200,
                headers: { 'content-type': 'video/mp4' }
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

    const cloudFrontInitUrl = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w';
    sandbox.AdInitMapCache.add(cloudFrontInitUrl);

    // Initial fetch when lastValidInitSegment is null must dispatch to native fetch
    const response = await sandbox.workerFetch(cloudFrontInitUrl);
    assert.equal(nativeFetchCalls.length, 1, 'Authentic CloudFront fMP4 init map must be retrieved via network');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(bytes, authenticInitBytes, 'Player must receive authentic 1080p60/1440p init bytes, not 640x360 neutral fallback');

    // Wait a tick for background async clone and parser
    await new Promise(r => setTimeout(r, 20));

    // Subsequent ad init map requests must now be shielded by authentic captured init segment
    sandbox.AdInitMapCache.add('https://video-weaver.example/another-ad-init.mp4');
    const subsequentAdInitResp = await sandbox.workerFetch('https://video-weaver.example/another-ad-init.mp4');
    const subsequentBytes = Buffer.from(await subsequentAdInitResp.arrayBuffer());
    assert.deepEqual(subsequentBytes, authenticInitBytes, 'Subsequent ad init maps must return captured authentic init segment');
});

test('Error #3000 & Quality Preservation: hookWorkerFetch returns init map (not media fragment) on network error when init map URL lacks "init" keyword', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const sandbox = {
        fetch: async () => ({ status: 503, ok: false }),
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

    // Authentic CloudFront map URL without "init" or "index-dvr" in the path
    const cloudFrontInitUrl = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w';
    sandbox.AdInitMapCache.add(cloudFrontInitUrl);

    const response = await sandbox.workerFetch(cloudFrontInitUrl);
    const bytes = Buffer.from(await response.arrayBuffer());
    const boxType = bytes.toString('ascii', 4, 8);

    assert.equal(boxType, 'ftyp', 'Init segment fallback on network error MUST return ftyp box, never moof box (Decode Error #3000)');
    assert.ok(bytes.includes(Buffer.from('moov')), 'Init segment fallback MUST contain moov box');
    assert.ok(!bytes.includes(Buffer.from('moof')), 'Init segment fallback MUST NOT contain moof box');
});

test('Error #3000 Prevention: stripAdSegments and stabilizeSourceBoundary never corrupt lastLiveMapTag with dummy index-dvr.mp4 when manifest has real CloudFront map tag', () => {
    const stripFn = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const stabilizeFn = extractFn(interceptorSource, 'stabilizeSourceBoundary', 'summarizePlaylistTimeline');
    const streamInfo = {};
    const sandbox = {
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        StreamInfos: {},
        StreamInfosByUrl: {},
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        Date,
        URL,
        postMessage: () => {},
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${stripFn}; ${stabilizeFn}; this.stripAdSegments = stripAdSegments; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, sandbox);

    const cloudFrontMap = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w';
    const prerollManifest = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        `#EXT-X-MAP:URI="${cloudFrontMap}"`,
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:2.000,Amazon|123',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvICq1.mp4',
        '#EXTINF:2.000,Amazon|123',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CvICq2.mp4'
    ].join('\n');

    const stripped = sandbox.stripAdSegments(prerollManifest, false, streamInfo, 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/playlist/test.m3u8');
    const stabilized = sandbox.stabilizeSourceBoundary(stripped, 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/playlist/test.m3u8', streamInfo, false);

    assert.equal(streamInfo.lastLiveMapTag !== '#EXT-X-MAP:URI="index-dvr.mp4"', true, 'lastLiveMapTag must never be corrupted with dummy index-dvr.mp4');
    assert.ok(!stabilized.includes('index-dvr.mp4'), 'Stabilized manifest must never contain fabricated index-dvr.mp4');
    assert.ok(stabilized.includes(cloudFrontMap), 'Stabilized manifest must retain authentic CloudFront map URL');
});

test('Network Error #2000 Prevention: stabilizeSourceBoundary never injects dummy index-dvr.mp4 when switching sources on fMP4 manifest without map tag', () => {
    const stabilizeFn = extractFn(interceptorSource, 'stabilizeSourceBoundary', 'summarizePlaylistTimeline');
    const sandbox = {
        StreamInfos: {},
        StreamInfosByUrl: {},
        Date,
        URL,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${stabilizeFn}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, sandbox);

    const fmp4WithoutMap = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXTINF:2.000,',
        'https://example.com/segment-01.mp4',
        '#EXTINF:2.000,',
        'https://example.com/segment-02.mp4'
    ].join('\n');

    const streamInfo = { ActiveBackupPlayerType: null };
    const stabilized = sandbox.stabilizeSourceBoundary(fmp4WithoutMap, 'https://example.com/playlist.m3u8', streamInfo, true);

    // On source switch without a prior map tag, discontinuity must be inserted, but NEVER dummy index-dvr.mp4
    assert.ok(stabilized.includes('#EXT-X-DISCONTINUITY'), 'Discontinuity must be inserted on source change');
    assert.ok(!stabilized.includes('index-dvr.mp4'), 'Stabilized manifest must NEVER inject non-existent dummy index-dvr.mp4 (Network Error #2000)');
    assert.equal(streamInfo.lastLiveMapTag, undefined, 'lastLiveMapTag must remain undefined when no map tag existed');
});

test('Decode Error #3000 Prevention: hookWorkerFetch returns init segment (ftyp+moov, never moof) when index-dvr.mp4 fetch fails with 400 or network error', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const sandbox = {
        fetch: async () => ({ status: 400, ok: false }),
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

    const response = await sandbox.workerFetch('https://video-weaver.example/index-dvr.mp4');
    const bytes = Buffer.from(await response.arrayBuffer());
    const boxType = bytes.toString('ascii', 4, 8);

    assert.equal(boxType, 'ftyp', 'Failed index-dvr.mp4 fetch MUST return ftyp init segment, NEVER moof media fragment (Decode Error #3000)');
    assert.ok(bytes.includes(Buffer.from('moov')), 'Init segment fallback MUST contain moov box');
    assert.ok(!bytes.includes(Buffer.from('moof')), 'Init segment fallback MUST NOT contain moof box');
});

test('Decode Error #3000 & Quality Preservation: inspectMp4Boxes accurately captures large fMP4 init segments with moov beyond 4096 bytes', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    // Synthesize a large valid 1080p60 init segment where moov begins at byte offset 5000 (beyond 4096 bytes)
    const largeInitBuf = Buffer.alloc(6000);
    // ftyp box at 0
    largeInitBuf.writeUInt32BE(32, 0);
    largeInitBuf.write('ftypiso5', 4);
    // filler padding
    largeInitBuf.fill(0, 32, 5000);
    // moov box at offset 5000
    largeInitBuf.writeUInt32BE(1000, 5000);
    largeInitBuf.write('moov', 5004);

    let nativeFetchCount = 0;
    const sandbox = {
        fetch: async (url) => {
            nativeFetchCount++;
            return new Response(largeInitBuf, {
                status: 200,
                headers: { 'content-type': 'video/mp4' }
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

    const liveInitUrl = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/large-init.mp4';
    const resp = await sandbox.workerFetch(liveInitUrl);
    assert.equal(resp.status, 200);

    // Give microtask queue time to finish clone & parse
    await new Promise(r => setTimeout(r, 20));

    // Request an ad init map; it must now be served with the captured large authentic init segment
    sandbox.AdInitMapCache.add('https://video-weaver.example/ad-init.mp4');
    const adResp = await sandbox.workerFetch('https://video-weaver.example/ad-init.mp4');
    const adBytes = Buffer.from(await adResp.arrayBuffer());

    assert.equal(adBytes.length, 6000, 'Captured init segment must retain full 6000-byte length');
    assert.equal(adBytes.readUInt32BE(0), 32);
    assert.equal(adBytes.toString('ascii', 4, 8), 'ftyp');
    assert.equal(adBytes.toString('ascii', 5004, 5008), 'moov', 'moov box beyond 4096 bytes must be accurately captured');
});

test('Error #3000 & Quality Preservation: stripAdSegments never poisons AdInitMapCache when leading ads and live segments share the same CloudFront #EXT-X-MAP URI', () => {
    const stripFn = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const sandbox = {
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        AdSignifier: 'stitched',
        postMessage: () => {},
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${stripFn}; this.stripAdSegments = stripAdSegments;`, sandbox);

    const sharedMapUri = 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/CuoCCR.mp4?dna=ClDCO31w';
    const manifestWithSharedMap = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:100',
        `#EXT-X-MAP:URI="${sharedMapUri}"`,
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:2.000,Amazon|123',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/ad1.mp4',
        '#EXT-X-DISCONTINUITY',
        `#EXT-X-MAP:URI="${sharedMapUri}"`,
        '#EXTINF:2.000,live',
        'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/segment/live1.mp4'
    ].join('\n');

    const streamInfo = {};
    const stripped = sandbox.stripAdSegments(manifestWithSharedMap, false, streamInfo, 'https://cd1f0315f30a.j.cloudfront.hls.ttvnw.net/v1/playlist/test.m3u8');

    // Because the map URI is shared with live segments, it must NOT be marked as an ad map in AdInitMapCache
    assert.equal(sandbox.AdInitMapCache.has(sharedMapUri), false, 'Shared live init map must NEVER be poisoned into AdInitMapCache');
    assert.equal(streamInfo.lastLiveMapTag, `#EXT-X-MAP:URI="${sharedMapUri}"`, 'lastLiveMapTag must capture live map tag');
    assert.ok(stripped.includes(sharedMapUri), 'Output playlist must retain shared live map URI');
});

test('Error #2000 & #4000 Root Cause 1A: neutralMp4InitBase64 and neutralMp4MediaBase64 match Twitch CMAF track order (Track 1 = Audio 48kHz, Track 2 = Video 1080p 90kHz, >= 0.5s)', () => {
    for (const { name, src } of [
        { name: 'twitch-interceptor.js', src: interceptorSource }
    ]) {
        const initMatch = src.match(/const neutralMp4InitBase64 = '([^']+)';/);
        const mediaMatch = src.match(/const neutralMp4MediaBase64 = '([^']+)';/);
        assert.ok(initMatch && mediaMatch, `${name} must define neutralMp4InitBase64 and neutralMp4MediaBase64`);

        const initBuf = Buffer.from(initMatch[1], 'base64');
        const mediaBuf = Buffer.from(mediaMatch[1], 'base64');

        // Parse trak boxes inside moov to verify Track 1 = Audio (48000 Hz) and Track 2 = Video (1920x1080, 90000 Hz)
        const moovOffset = initBuf.indexOf(Buffer.from('moov')) - 4;
        const moovSize = initBuf.readUInt32BE(moovOffset);
        const tracks = [];
        let pos = moovOffset + 8;
        while (pos + 8 <= moovOffset + moovSize) {
            const bSize = initBuf.readUInt32BE(pos);
            const bType = initBuf.toString('ascii', pos + 4, pos + 8);
            if (bSize <= 0 || pos + bSize > moovOffset + moovSize) break;
            if (bType === 'trak') {
                const trakSlice = initBuf.subarray(pos, pos + bSize);
                const tkhdIdx = trakSlice.indexOf(Buffer.from('tkhd'));
                const tkhdVer = trakSlice[tkhdIdx + 4];
                const trackId = trakSlice.readUInt32BE(tkhdIdx + (tkhdVer === 1 ? 24 : 16));
                const width = trakSlice.readUInt16BE(tkhdIdx + (tkhdVer === 1 ? 92 : 80));
                const height = trakSlice.readUInt16BE(tkhdIdx + (tkhdVer === 1 ? 96 : 84));
                const mdhdIdx = trakSlice.indexOf(Buffer.from('mdhd'));
                const mdhdVer = trakSlice[mdhdIdx + 4];
                const timescale = trakSlice.readUInt32BE(mdhdIdx + (mdhdVer === 1 ? 24 : 16));
                const hdlrIdx = trakSlice.indexOf(Buffer.from('hdlr'));
                const handler = trakSlice.toString('ascii', hdlrIdx + 12, hdlrIdx + 16);
                tracks.push({ trackId, handler, timescale, width, height });
            }
            pos += bSize;
        }

        assert.equal(tracks.length, 2, `[${name}] moov must contain exactly 2 tracks`);
        assert.deepEqual(tracks[0], { trackId: 1, handler: 'soun', timescale: 48000, width: 0, height: 0 }, `[${name}] Track 1 must be Audio (soun, 48000 Hz)`);
        assert.deepEqual(tracks[1], { trackId: 2, handler: 'vide', timescale: 90000, width: 1920, height: 1080 }, `[${name}] Track 2 must be Video (vide, 1920x1080, 90000 Hz)`);

        // Verify moof traf boxes in media fragment match Track 1 (25 samples = 0.533s) and Track 2 (5 samples = 0.500s)
        const moofSize = mediaBuf.readUInt32BE(0);
        const trafs = [];
        let mPos = 8;
        while (mPos + 8 <= moofSize) {
            const bSize = mediaBuf.readUInt32BE(mPos);
            const bType = mediaBuf.toString('ascii', mPos + 4, mPos + 8);
            if (bSize <= 0 || mPos + bSize > moofSize) break;
            if (bType === 'traf') {
                const trafSlice = mediaBuf.subarray(mPos, mPos + bSize);
                const tfhdIdx = trafSlice.indexOf(Buffer.from('tfhd'));
                const trackId = trafSlice.readUInt32BE(tfhdIdx + 8);
                const defaultSampleDuration = trafSlice.readUInt32BE(tfhdIdx + 12);
                const trunIdx = trafSlice.indexOf(Buffer.from('trun'));
                const sampleCount = trafSlice.readUInt32BE(trunIdx + 8);
                trafs.push({ trackId, defaultSampleDuration, sampleCount });
            }
            mPos += bSize;
        }

        assert.equal(trafs.length, 2, `[${name}] moof must contain 2 traf boxes`);
        assert.deepEqual(trafs[0], { trackId: 1, defaultSampleDuration: 1024, sampleCount: 25 }, `[${name}] traf 1 must be Track 1 audio (25 samples, > 0.5s)`);
        assert.deepEqual(trafs[1], { trackId: 2, defaultSampleDuration: 10920, sampleCount: 5 }, `[${name}] traf 2 must be Track 2 video (5 samples, > 0.5s)`);
    }
});

test('Error #2000 Root Cause 1A: Cold-start preroll pairs neutralMp4InitBytes with neutralMp4MediaBytes without mixing network ad init map', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    let networkFetches = 0;
    const sandbox = {
        fetch: async () => {
            networkFetches++;
            return new Response(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 16, 0x6d, 0x6f, 0x6f, 0x76]), { status: 200 });
        },
        Response,
        AdBlockEnabled: true,
        AdSegmentCache: new Map([['https://video-weaver.example/preroll-seg-1.mp4', Date.now()]]),
        AdInitMapCache: new Set(['https://video-weaver.example/preroll-init.mp4']),
        LiveInitMapCache: new Set(),
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${hookCode}; hookWorkerFetch(); this.workerFetch = fetch;`, sandbox);

    // Cold-start preroll: AdSegmentCache has queued ad media segments and lastValidMediaSegment is null.
    // Fetching the ad init map MUST return neutralMp4InitBytes (0 network fetches) so init & media fragments are a 100% matched pair.
    const initResp = await sandbox.workerFetch('https://video-weaver.example/preroll-init.mp4');
    const initBytes = Buffer.from(await initResp.arrayBuffer());
    assert.equal(networkFetches, 0, 'Cold-start preroll must NOT fetch ad init map from network when ad media segments are queued');
    assert.equal(initBytes.toString('ascii', 4, 8), 'ftyp');

    const mediaResp1 = await sandbox.workerFetch('https://video-weaver.example/preroll-seg-1.mp4');
    const mediaBytes1 = Buffer.from(await mediaResp1.arrayBuffer());
    assert.equal(mediaBytes1.toString('ascii', 4, 8), 'moof');
});

test('Error #2000 & #4000 Root Cause 1B: Cross-channel isolation prevents Channel A cached fMP4 segments from polluting Channel B', async () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const channelAInit = Buffer.from([0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x76]);
    const channelAMedia = Buffer.from([0x00, 0x00, 0x00, 0x10, 0x6d, 0x6f, 0x6f, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x6d, 0x64, 0x61, 0x74]);

    const streamInfosByUrl = {
        'https://video-weaver.example/chanA/init.mp4': { ChannelName: 'channel_a' },
        'https://video-weaver.example/chanA/seg1.mp4': { ChannelName: 'channel_a' },
        'https://video-weaver.example/chanB/ad-init.mp4': { ChannelName: 'channel_b' },
        'https://video-weaver.example/chanB/ad-seg1.mp4': { ChannelName: 'channel_b' }
    };

    const sandbox = {
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('chanA/init.mp4')) return new Response(channelAInit, { status: 200 });
            if (u.includes('chanA/seg1.mp4')) return new Response(channelAMedia, { status: 200 });
            return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        },
        Response,
        AdBlockEnabled: true,
        AdSegmentCache: new Map([['https://video-weaver.example/chanB/ad-seg1.mp4', Date.now()]]),
        AdInitMapCache: new Set(['https://video-weaver.example/chanB/ad-init.mp4']),
        LiveInitMapCache: new Set(),
        StreamInfosByUrl: streamInfosByUrl,
        StreamInfos: {},
        VodUnlockEnabled: false,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${hookCode}; hookWorkerFetch(); this.workerFetch = fetch;`, sandbox);

    // Populate Channel A live init and media segments
    await sandbox.workerFetch('https://video-weaver.example/chanA/init.mp4');
    await sandbox.workerFetch('https://video-weaver.example/chanA/seg1.mp4');
    await new Promise(r => setTimeout(r, 20));

    // Switch to Channel B and hit a preroll ad: Channel A's 20-byte init/media MUST NOT be served!
    const chanBInitResp = await sandbox.workerFetch('https://video-weaver.example/chanB/ad-init.mp4');
    const chanBInitBytes = Buffer.from(await chanBInitResp.arrayBuffer());
    assert.notEqual(chanBInitBytes.length, channelAInit.length, 'Channel A init segment must never be served on Channel B');
    assert.equal(chanBInitBytes.length, 1252, 'Channel B cold-start preroll must serve clean neutralMp4InitBytes');
});

function createFullWorkerSandbox(mockFetch, overrides = {}) {
    const declareStart = interceptorSource.indexOf('function declareOptions(scope)');
    const declareEnd = interceptorSource.indexOf('    let GQLDeviceID = null;');
    const declareCode = interceptorSource.slice(declareStart, declareEnd);
    const workerStart = interceptorSource.indexOf('function hookWorkerFetch()');
    const workerEnd = interceptorSource.indexOf('function postTwitchWorkerMessage(');
    const workerCode = interceptorSource.slice(workerStart, workerEnd);

    const postedMessages = [];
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
        postMessage(msg) { postedMessages.push(msg); },
        fetch: mockFetch,
        location: { href: 'https://www.twitch.tv/' },
        console: { log() {}, warn() {}, error() {} },
        ...overrides
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(`${declareCode}\n${workerCode}\ndeclareOptions(self);\nhookWorkerFetch();\nthis.workerFetch = fetch;`, sandbox);
    sandbox._postedMessages = postedMessages;
    return sandbox;
}

function makeMockBox(type, payloadBytes) {
    const payload = Buffer.isBuffer(payloadBytes) ? payloadBytes : Buffer.from(payloadBytes);
    const out = Buffer.alloc(8 + payload.length);
    out.writeUInt32BE(out.length, 0);
    out.write(type, 4, 'ascii');
    payload.copy(out, 8);
    return out;
}

function makeMockLiveInit(codecFourcc) {
    const ftyp = makeMockBox('ftyp', Buffer.from('iso5\x00\x00\x00\x01iso5'));
    const moov = makeMockBox('moov', Buffer.from(`${codecFourcc}mp4a_1mhz_init_payload`));
    return Buffer.concat([ftyp, moov]);
}

function makeMockLiveMedia(tagByte = 0x55) {
    const tfdt = Buffer.alloc(16);
    tfdt.writeUInt32BE(16, 0);
    tfdt.write('tfdt', 4, 'ascii');
    tfdt.writeUInt32BE(1000000, 12);
    const traf = makeMockBox('traf', tfdt);
    const moof = makeMockBox('moof', traf);
    const mdat = makeMockBox('mdat', Buffer.alloc(16, tagByte));
    return Buffer.concat([moof, mdat]);
}

test('Kaydop Error #3000 Fix 1A: Same-channel Usher session/variant URL refresh preserves cached live init and media segments', async () => {
    const masterSession1 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://edge1.example/session1_1440.m3u8';
    const masterSession2 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://edge2.example/session2_1440.m3u8';
    const livePl1 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-MAP:URI="https://cdn.example/hevc_live_init.mp4"\n#EXTINF:2.000,live\nhttps://cdn.example/hevc_live_10.mp4';
    const adPl2 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:20\n#EXT-X-MAP:URI="https://cdn.example/hevc_ad_init.mp4"\n#EXTINF:2.000,Amazon|break\nhttps://cdn.example/hevc_ad_20.mp4';

    const realHevcInit = makeMockLiveInit('hev1');
    const realHevcMedia = makeMockLiveMedia(0x77);
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('kaydop.m3u8?refresh=2')) return new Response(masterSession2, { status: 200 });
        if (s.includes('kaydop.m3u8')) return new Response(masterSession1, { status: 200 });
        if (s.includes('session1_1440.m3u8')) return new Response(livePl1, { status: 200 });
        if (s.includes('session2_1440.m3u8')) return new Response(adPl2, { status: 200 });
        if (s.includes('hevc_live_init.mp4')) return new Response(realHevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('hevc_live_10.mp4')) return new Response(realHevcMedia, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 20;

    // 1. Load session 1 and populate real HEVC live init + live media caches
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    await (await w.workerFetch('https://edge1.example/session1_1440.m3u8')).text();
    await (await w.workerFetch('https://cdn.example/hevc_live_init.mp4')).arrayBuffer();
    await (await w.workerFetch('https://cdn.example/hevc_live_10.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // 2. Same-channel Usher token refresh returns a NEW variant session URL (edge2/session2)
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8?refresh=2')).text();
    await (await w.workerFetch('https://edge2.example/session2_1440.m3u8')).text();

    // 3. Cached live HEVC init and live HEVC media MUST survive the same-channel token refresh
    const adInitBytes = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_ad_init.mp4')).arrayBuffer());
    assert.deepEqual(adInitBytes, realHevcInit, 'Same-channel Usher refresh must preserve cached live HEVC init');

    const adMediaBytes = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_ad_20.mp4')).arrayBuffer());
    assert.equal(adMediaBytes.toString('ascii', 4, 8), 'moof', 'Ad media must reuse cached live HEVC media fragment');
    assert.equal(adMediaBytes.length, realHevcMedia.length, 'Must reuse exact cached live HEVC fragment rather than falling back to neutral');
});

test('Kaydop Error #3000 Fix 1B: Soft TriggeredPlayerReload preserves media caches while true new player instance resets them', async () => {
    const blobs = new Map();
    class TestURL extends URL {
        static createObjectURL(blob) {
            const id = `blob:https://www.twitch.tv/gen-${blobs.size}`;
            blobs.set(id, blob.parts.join(''));
            return id;
        }
        static revokeObjectURL() {}
    }
    class TestWorker {
        constructor(url) { this.url = url; this.listeners = {}; }
        addEventListener(type, cb) { (this.listeners[type] ||= []).push(cb); }
        postMessage() {}
        terminate() {}
    }
    const win = { Worker: TestWorker, location: { href: 'https://www.twitch.tv/kaydop' }, fetch: async () => new Response('{}'), addEventListener() {}, postMessage() {} };
    vm.runInNewContext(interceptorSource, { window: win, URL: TestURL, Blob: class { constructor(parts) { this.parts = parts; } }, setTimeout: () => 0, clearTimeout() {}, console: { log() {}, error() {}, info() {} } });
    const inst = new win.Worker('blob:https://www.twitch.tv/orig');
    const workerSrc = blobs.get(inst.url);

    const realInit = makeMockLiveInit('avc1');
    const realMedia = makeMockLiveMedia(0x42);
    const workerListeners = [];
    const workerMessages = [];
    const worker = {
        URL, Response, AbortController, setTimeout, clearTimeout,
        console: { log() {}, warn() {}, error() {} },
        fetch: async (u) => {
            if (String(u).includes('live_init.mp4')) return new Response(realInit, { status: 200 });
            if (String(u).includes('live_seg.mp4')) return new Response(realMedia, { status: 200 });
            return new Response('404', { status: 404 });
        },
        postMessage: (m) => workerMessages.push(m),
        addEventListener: (t, cb) => { if (t === 'message') workerListeners.push(cb); },
        XMLHttpRequest: class { open() {} overrideMimeType() {} send() { this.responseText = ''; } }
    };
    worker.self = worker;
    vm.runInNewContext(workerSrc, worker);

    worker.ActiveWorkerChannel = 'kaydop';
    worker.StreamInfos.kaydop = { ChannelName: 'kaydop', allBackupsAdvertisingUntil: Date.now() + 30000, backupRetryAfter: Date.now() + 30000 };
    worker.SegmentChannelByUrl.set('https://cdn.example/live_init.mp4', 'kaydop');
    worker.SegmentChannelByUrl.set('https://cdn.example/live_seg.mp4', 'kaydop');
    worker.SegmentChannelByUrl.set('https://cdn.example/ad_seg.mp4', 'kaydop');
    worker.LiveInitMapCache.add('https://cdn.example/live_init.mp4');

    await (await worker.fetch('https://cdn.example/live_init.mp4')).arrayBuffer();
    await (await worker.fetch('https://cdn.example/live_seg.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // Soft TriggeredPlayerReload (isNewMediaPlayerInstance: false) must clear backup cooldowns but KEEP media caches!
    for (const cb of workerListeners) cb({ data: { key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: false } } });
    assert.equal(worker.HasTriggeredPlayerReload, false, 'Soft reload must NOT set HasTriggeredPlayerReload');
    assert.equal(worker.StreamInfos.kaydop.allBackupsAdvertisingUntil, 0, 'Soft reload must clear backup cooldown');

    worker.AdSegmentCache.set('https://cdn.example/ad_seg.mp4', Date.now());
    const softReloadAd = Buffer.from(await (await worker.fetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    assert.equal(softReloadAd.length, realMedia.length, 'Soft reload must preserve cached live media segment');

    // True new player instance (isNewMediaPlayerInstance: true) MUST reset caches and set HasTriggeredPlayerReload
    for (const cb of workerListeners) cb({ data: { key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: true } } });
    assert.equal(worker.HasTriggeredPlayerReload, true, 'True player recreation must set HasTriggeredPlayerReload');
    const postRecreateAd = Buffer.from(await (await worker.fetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    assert.notEqual(postRecreateAd.length, realMedia.length, 'True player recreation must wipe stale cached media');
});

test('Kaydop Error #3000 Fix 2: Real 1 MHz init -> neutral media prepends neutral init (90 kHz) -> first live media prepends cached live init (1 MHz) and clears flag', async () => {
    for (const tc of [
        { name: 'AVC 1080p60', codecs: 'avc1.4D401F,mp4a.40.2', fourcc: 'avc1' },
        { name: 'HEVC 1440p60', codecs: 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2', fourcc: 'hev1' }
    ]) {
        const realInit = makeMockLiveInit(tc.fourcc);
        const liveSeg1 = makeMockLiveMedia(0x11);
        const liveSeg2 = makeMockLiveMedia(0x22);

        const w = createFullWorkerSandbox(async (u) => {
            const s = String(u);
            if (s.includes('live_init.mp4')) return new Response(realInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
            if (s.includes('live_seg_1.mp4')) return new Response(liveSeg1, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
            if (s.includes('live_seg_2.mp4')) return new Response(liveSeg2, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
            return new Response('404', { status: 404 });
        });

        for (const u of [
            'https://cdn.example/live_init.mp4',
            'https://cdn.example/ad_seg_1.mp4',
            'https://cdn.example/live_seg_1.mp4',
            'https://cdn.example/live_seg_2.mp4'
        ]) {
            w.SegmentCodecByUrl.set(u, tc.codecs);
            w.SegmentChannelByUrl.set(u, 'kaydop');
        }
        w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');
        w.AdSegmentCache.set('https://cdn.example/ad_seg_1.mp4', Date.now());

        // Step 1: Real 1 MHz init is served (no live media cached yet)
        const initBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/live_init.mp4')).arrayBuffer());
        assert.deepEqual(initBuf, realInit, `[${tc.name}] Real live init must pass through`);
        await new Promise(r => setTimeout(r, 20));

        // Step 2: Ad media segment arrives with !hasValidMediaForProfile -> MUST prepend neutral init (ftyp+moov) before neutral media (moof+mdat)!
        const adBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_seg_1.mp4')).arrayBuffer());
        const adBoxes = parseMp4Boxes(adBuf);
        assert.equal(adBoxes[0].type, 'ftyp', `[${tc.name}] Neutral fallback after real init MUST start with neutral ftyp init`);
        assert.ok(adBoxes.some(b => b.type === 'moov'), `[${tc.name}] Neutral fallback after real init MUST contain neutral moov init`);
        assert.ok(adBoxes.some(b => b.type === 'moof'), `[${tc.name}] Neutral fallback MUST also contain moof media fragment`);
        assert.ok(adBoxes.some(b => b.type === 'mdat'), `[${tc.name}] Neutral fallback MUST also contain mdat payload`);
        assert.ok(adBuf.includes(Buffer.from(tc.fourcc)), `[${tc.name}] Prepended neutral init must match codec ${tc.fourcc}`);
        assert.ok(w._postedMessages.some(m => m.key === 'NeutralMediaState' && m.active === true && m.channel === 'kaydop'),
            `[${tc.name}] Serving neutral media must post NeutralMediaState active=true`);

        // Step 3: Live resumes WITHOUT IVS re-fetching #EXT-X-MAP -> first live media MUST prepend cached real 1 MHz init!
        const recoveredLive1 = Buffer.from(await (await w.workerFetch('https://cdn.example/live_seg_1.mp4')).arrayBuffer());
        assert.equal(recoveredLive1.length, realInit.length + liveSeg1.length,
            `[${tc.name}] First recovered live segment must prepend cached real init to prevent 11.11x timescale trap`);
        assert.deepEqual(recoveredLive1.subarray(0, realInit.length), realInit,
            `[${tc.name}] Prepended bytes must be the exact cached real live init`);
        assert.deepEqual(recoveredLive1.subarray(realInit.length), liveSeg1,
            `[${tc.name}] Trailing bytes must be the exact live media segment`);
        assert.ok(w._postedMessages.some(m => m.key === 'NeutralMediaState' && m.active === false && m.channel === 'kaydop'),
            `[${tc.name}] Real live media must post NeutralMediaState active=false`);

        // Step 4: Second live media segment MUST pass through completely unmodified (flag was cleared!)
        const normalLive2 = Buffer.from(await (await w.workerFetch('https://cdn.example/live_seg_2.mp4')).arrayBuffer());
        assert.deepEqual(normalLive2, liveSeg2,
            `[${tc.name}] Subsequent live media must stream unmodified once neutral-init flag is cleared`);
    }
});

test('Kaydop Error #3000 Fix 2B: Re-fetching real live #EXT-X-MAP clears neutral-init flag so following live media streams untouched', async () => {
    const realInit = makeMockLiveInit('hev1');
    const liveSeg = makeMockLiveMedia(0x33);
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('live_init.mp4')) return new Response(realInit, { status: 200 });
        if (s.includes('live_seg.mp4')) return new Response(liveSeg, { status: 200 });
        return new Response('404', { status: 404 });
    });
    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const u of ['https://cdn.example/ad_init.mp4', 'https://cdn.example/live_init.mp4', 'https://cdn.example/live_seg.mp4']) {
        w.SegmentCodecByUrl.set(u, codecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.AdInitMapCache.add('https://cdn.example/ad_init.mp4');
    w.AdSegmentCache.set('https://cdn.example/ad_seg.mp4', Date.now());
    w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');

    // Cold-start neutral init sets neutral flag
    await (await w.workerFetch('https://cdn.example/ad_init.mp4')).arrayBuffer();
    // Real live init arrives -> clears neutral flag
    const initResp = Buffer.from(await (await w.workerFetch('https://cdn.example/live_init.mp4')).arrayBuffer());
    assert.deepEqual(initResp, realInit);
    // Live segment right after real init -> MUST pass through unmodified (no double init prepend)
    const segResp = Buffer.from(await (await w.workerFetch('https://cdn.example/live_seg.mp4')).arrayBuffer());
    assert.deepEqual(segResp, liveSeg);
});

test('Kaydop Error #3000 Fix 3A: Hybrid 1440p60 preroll is NOT misclassified as midroll after 1080p60 starts live', async () => {
    const masterHybrid = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/hybrid_1440.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/hybrid_1080.m3u8'
    ].join('\n');
    const clean1080 = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXT-X-MAP:URI="https://cdn.example/live_1080_init.mp4"',
        '#EXTINF:2.000,live',
        'https://cdn.example/live_1080_50.mp4'
    ].join('\n');
    const preroll1440WithTag = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:5',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cdn.example/ad_1440_init.mp4"',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_0.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_1.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_2.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_3.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_4.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_5.mp4'
    ].join('\n');
    const preroll1440Poll2NoTag = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:5',
        '#EXT-X-MEDIA-SEQUENCE:1',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cdn.example/ad_1440_init.mp4"',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_1.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_2.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_3.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_4.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_5.mp4',
        '#EXTINF:2.000,Amazon|pre', 'https://cdn.example/ad_1440_6.mp4'
    ].join('\n');

    let poll1440Count = 0;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(masterHybrid, { status: 200 });
        if (s.includes('hybrid_1080.m3u8')) return new Response(clean1080, { status: 200 });
        if (s.includes('hybrid_1440.m3u8')) {
            poll1440Count++;
            return new Response(poll1440Count === 1 ? preroll1440WithTag : preroll1440Poll2NoTag, { status: 200 });
        }
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 20;

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    // 1080p60 starts clean live -> streamInfo.hasStartedLive becomes true
    await (await w.workerFetch('https://weaver.example/hybrid_1080.m3u8')).text();
    assert.equal(w.StreamInfos.kaydop.hasStartedLive, true);

    // ABR upgrades to 1440p60 which serves a PREROLL
    const out1440Poll1 = await (await w.workerFetch('https://weaver.example/hybrid_1440.m3u8')).text();
    const vs1440 = w.StreamInfos.kaydop.variantStates.get('https://weaver.example/hybrid_1440.m3u8');
    assert.equal(vs1440.hasStartedLive, false, 'Newly polled 1440p60 variant must NOT inherit 1080p60 hasStartedLive');
    assert.equal(vs1440.isMidroll, false, 'X-TV-TWITCH-AD-ROLL-TYPE="PREROLL" must NEVER be classified as midroll');
    assert.equal(w.StreamInfos.kaydop.IsMidroll, false, 'streamInfo.IsMidroll must stay false for 1440p60 preroll');
    const poll1Urls = out1440Poll1.split('\n').filter(l => l.startsWith('https://'));
    assert.deepEqual(poll1Urls, ['https://cdn.example/ad_1440_4.mp4', 'https://cdn.example/ad_1440_5.mp4'],
        'Preroll trimming must keep only last 2 of 6 segments instead of full midroll window');
    assert.ok(out1440Poll1.includes('#EXT-X-MEDIA-SEQUENCE:4'));
    assert.ok(out1440Poll1.includes('#EXT-X-DISCONTINUITY-SEQUENCE:1'),
        'Removed leading native #EXT-X-DISCONTINUITY must increment #EXT-X-DISCONTINUITY-SEQUENCE');
    assert.equal(out1440Poll1.split('\n').includes('#EXT-X-DISCONTINUITY'), false,
        'Must NOT inject a duplicate #EXT-X-DISCONTINUITY onto kept preroll ad segment ad_1440_4');

    // Poll 2 (DATERANGE scrolled out, still all-ad preroll on 1440p60) -> STILL preroll, ad_1440_5 DSN unchanged!
    const out1440Poll2 = await (await w.workerFetch('https://weaver.example/hybrid_1440.m3u8')).text();
    assert.equal(vs1440.isMidroll, false, 'Poll 2 of 1440p60 preroll must remain preroll even without DATERANGE tag');
    const poll2Urls = out1440Poll2.split('\n').filter(l => l.startsWith('https://'));
    assert.deepEqual(poll2Urls, ['https://cdn.example/ad_1440_5.mp4', 'https://cdn.example/ad_1440_6.mp4']);
    assert.ok(out1440Poll2.includes('#EXT-X-MEDIA-SEQUENCE:5'));
    assert.ok(out1440Poll2.includes('#EXT-X-DISCONTINUITY-SEQUENCE:1'));
    assert.equal(out1440Poll2.split('\n').includes('#EXT-X-DISCONTINUITY'), false,
        'ad_1440_5 must NOT suddenly gain a spurious #EXT-X-DISCONTINUITY between Poll 1 and Poll 2');
});

test('Kaydop Error #3000 Fix 3B: RFC 8216 Discontinuity Sequence Number (DSN) remains invariant across preroll -> live -> post-ad live polls', () => {
    const stripFn = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const sandbox = {
        AdBlockEnabled: true,
        AdSegmentCache: new Map(),
        AdInitMapCache: new Set(),
        LiveInitMapCache: new Set(),
        AdSignifier: 'stitched',
        AllSegmentsAreAdSegments: false,
        URL, Map, Set, Date,
        postMessage: () => {},
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${stripFn}; this.stripAdSegments = stripAdSegments;`, sandbox);

    function computeDsnByUrl(playlist) {
        const lines = playlist.split('\n');
        let dsn = 0;
        const result = {};
        for (const l of lines) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) dsn = Number(l.split(':')[1]);
            else if (l === '#EXT-X-DISCONTINUITY') dsn++;
            else if (l.startsWith('https://')) result[l] = dsn;
        }
        return result;
    }

    const streamInfo = {};
    const url = 'https://weaver.example/kaydop_1440.m3u8';

    // Poll 1: 6 preroll ads with native leading #EXT-X-DISCONTINUITY (raw DSN=1 for all ads)
    const p1 = sandbox.stripAdSegments([
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad0.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad1.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad2.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad3.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad4.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad5.mp4'
    ].join('\n'), false, streamInfo, url);

    // Poll 2: window slides to [ad1..ad6]
    const p2 = sandbox.stripAdSegments([
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:1',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad1.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad2.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad3.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad4.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad5.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad6.mp4'
    ].join('\n'), false, streamInfo, url);

    // Poll 3: live arrives with native #EXT-X-DISCONTINUITY (raw DSN=2 for live7, live8)
    const p3 = sandbox.stripAdSegments([
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:3',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad3.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad4.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad5.mp4',
        '#EXTINF:2.0,Amazon|1', 'https://cdn.example/ad6.mp4',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live7.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live8.mp4'
    ].join('\n'), false, streamInfo, url);

    // Poll 4: ads slid out on Twitch server (DISCONTINUITY-SEQUENCE:1 + #EXT-X-DISCONTINUITY before live7)
    const p4 = sandbox.stripAdSegments([
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:7',
        '#EXT-X-DISCONTINUITY-SEQUENCE:1',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live7.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live8.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live9.mp4'
    ].join('\n'), false, streamInfo, url);

    // Poll 5: live7 slid out on Twitch server (DISCONTINUITY-SEQUENCE:2)
    const p5 = sandbox.stripAdSegments([
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:8',
        '#EXT-X-DISCONTINUITY-SEQUENCE:2', '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live8.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live9.mp4'
    ].join('\n'), false, streamInfo, url);

    assert.deepEqual(computeDsnByUrl(p1), { 'https://cdn.example/ad4.mp4': 1, 'https://cdn.example/ad5.mp4': 1 });
    assert.deepEqual(computeDsnByUrl(p2), { 'https://cdn.example/ad5.mp4': 1, 'https://cdn.example/ad6.mp4': 1 });
    assert.deepEqual(computeDsnByUrl(p3), { 'https://cdn.example/live7.mp4': 2, 'https://cdn.example/live8.mp4': 2 });
    assert.deepEqual(computeDsnByUrl(p4), { 'https://cdn.example/live7.mp4': 2, 'https://cdn.example/live8.mp4': 2, 'https://cdn.example/live9.mp4': 2 });
    assert.deepEqual(computeDsnByUrl(p5), { 'https://cdn.example/live8.mp4': 2, 'https://cdn.example/live9.mp4': 2 });
});

test('Kaydop Error #3000 Fix 2C: Concurrent in-flight live init + neutral ad race preserves neutral-init guard until live media recovers', async () => {
    const realHevcInit = makeMockLiveInit('hev1');
    const realHevcLive = makeMockLiveMedia(0x66);
    let releaseInitFetch;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('live_init.mp4')) {
            await new Promise((resolve) => { releaseInitFetch = resolve; });
            return new Response(realHevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_seg.mp4')) {
            return new Response(realHevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        return new Response('404', { status: 404 });
    });
    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const u of ['https://cdn.example/live_init.mp4', 'https://cdn.example/ad_seg.mp4', 'https://cdn.example/live_seg.mp4']) {
        w.SegmentCodecByUrl.set(u, codecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');
    w.AdSegmentCache.set('https://cdn.example/ad_seg.mp4', Date.now());

    // Start live init fetch (stays in-flight on network)
    const initPromise = w.workerFetch('https://cdn.example/live_init.mp4');
    // Immediately fetch ad segment concurrently BEFORE live init returns from network
    const adBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    const adBoxes = parseMp4Boxes(adBuf);
    assert.equal(adBoxes[0].type, 'ftyp', 'Concurrent ad segment must prepend neutral init while live init is in-flight');
    assert.ok(adBoxes.some(b => b.type === 'moof'), 'Concurrent ad segment must contain moof');

    // Now live init returns from network AFTER the neutral ad segment was generated
    releaseInitFetch();
    await (await initPromise).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // Because neutral init was emitted during the in-flight init fetch, the next real live media MUST STILL prepend cached real init!
    const liveBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/live_seg.mp4')).arrayBuffer());
    assert.equal(liveBuf.length, realHevcInit.length + realHevcLive.length,
        'Live media after concurrent init+neutral race must prepend cached real init');
    assert.deepEqual(liveBuf.subarray(0, realHevcInit.length), realHevcInit);
    assert.deepEqual(liveBuf.subarray(realHevcInit.length), realHevcLive);
});

test('Kaydop Error #3000 Fix 2D: Never appends 1 MHz cachedMedia onto 90 kHz neutral init without prepending cachedInit', async () => {
    const liveMediaOnly = makeMockLiveMedia(0x88);
    const w = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('live_seg_only.mp4')) return new Response(liveMediaOnly, { status: 200 });
        return new Response('404', { status: 404 });
    });
    const codecs = 'avc1.4D401F,mp4a.40.2';
    for (const u of ['https://cdn.example/ad_init.mp4', 'https://cdn.example/live_seg_only.mp4', 'https://cdn.example/ad_seg.mp4']) {
        w.SegmentCodecByUrl.set(u, codecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.AdInitMapCache.add('https://cdn.example/ad_init.mp4');
    w.AdSegmentCache.set('https://cdn.example/ad_seg.mp4', Date.now());

    // 1. Neutral init sets neutral-init active (no real init cached)
    await (await w.workerFetch('https://cdn.example/ad_init.mp4')).arrayBuffer();
    // 2. A live media segment arrives without any real cachedInit -> cached in lastValidMediaSegmentByKey, neutral flag stays active
    await (await w.workerFetch('https://cdn.example/live_seg_only.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // 3. Subsequent ad segment MUST NOT return 1 MHz liveMediaOnly onto 90 kHz neutral init; it must fall back to 90 kHz neutral media
    const adBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    assert.notEqual(adBuf.length, liveMediaOnly.length, 'Must not serve 1 MHz cachedMedia when SourceBuffer is at 90 kHz without cachedInit');
});

test('Kaydop Error #3000 Fix 1C & 2E: Same-channel Usher refresh preserves ActiveCodecs, isFmp4, and HEVC 11.11x neutral-init guard', async () => {
    const hevcInit = makeMockLiveInit('hev1');
    const hevcLive = makeMockLiveMedia(0x71);
    const m1 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://edge1.example/s1.m3u8';
    const m2 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://edge2.example/s2.m3u8';
    const pl1 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/init.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live0.mp4';

    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('kaydop.m3u8?r=2')) return new Response(m2, { status: 200 });
        if (s.includes('kaydop.m3u8')) return new Response(m1, { status: 200 });
        if (s.includes('s1.m3u8')) return new Response(pl1, { status: 200 });
        if (s.includes('init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('new_live.mp4')) return new Response(hevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 10;

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    await (await w.workerFetch('https://edge1.example/s1.m3u8')).text();
    await (await w.workerFetch('https://cdn.example/init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // Neutral fallback activates HEVC neutral-init guard
    w.AdSegmentCache.set('https://cdn.example/ad1.mp4', Date.now());
    w.SegmentCodecByUrl.set('https://cdn.example/ad1.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
    await (await w.workerFetch('https://cdn.example/ad1.mp4')).arrayBuffer();

    // Same-channel Usher session rotation refreshes StreamInfos.kaydop
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8?r=2')).text();
    assert.equal(w.StreamInfos.kaydop.ActiveCodecs, 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2', 'ActiveCodecs must survive same-channel Usher refresh');
    assert.equal(w.StreamInfos.kaydop.isFmp4, true, 'isFmp4 must survive same-channel Usher refresh');

    // Live HEVC segment arriving before next variant poll MUST still prepend cached real HEVC init
    const liveBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/new_live.mp4')).arrayBuffer());
    assert.equal(liveBuf.length, hevcInit.length + hevcLive.length, 'Live HEVC segment after same-channel Usher refresh must prepend cached HEVC init');
    assert.deepEqual(liveBuf.subarray(0, hevcInit.length), hevcInit);
    assert.deepEqual(liveBuf.subarray(hevcInit.length), hevcLive);
});

test('Kaydop Error #3000 Fix 2F: Opaque CloudFront live init race preserves neutral-init guard and AbortError is rethrown cleanly', async () => {
    const hevcInit = makeMockLiveInit('hev1');
    const hevcLive = makeMockLiveMedia(0x72);
    let releaseOpaqueInit;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('CpsOpaque.mp4')) {
            await new Promise(r => { releaseOpaqueInit = r; });
            return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_seg.mp4')) return new Response(hevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_abort.mp4')) {
            return {
                status: 200,
                headers: new Headers({ 'Content-Type': 'video/mp4' }),
                arrayBuffer: async () => { throw Object.assign(new Error('Aborted'), { name: 'AbortError' }); }
            };
        }
        return new Response('404', { status: 404 });
    });
    for (const u of ['https://cdn.example/v1/segment/CpsOpaque.mp4', 'https://cdn.example/ad_init.mp4', 'https://cdn.example/live_seg.mp4', 'https://cdn.example/live_abort.mp4']) {
        w.SegmentCodecByUrl.set(u, 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.AdInitMapCache.add('https://cdn.example/ad_init.mp4');

    // Start opaque live init (NOT in LiveInitMapCache, URL does not match isInitMapUrl)
    const pInit = w.workerFetch('https://cdn.example/v1/segment/CpsOpaque.mp4');
    // Neutral init fires while opaque live init is in-flight
    await (await w.workerFetch('https://cdn.example/ad_init.mp4')).arrayBuffer();
    // Late opaque live init resolves -> must NOT wipe neutral-init guard
    releaseOpaqueInit();
    await (await pInit).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // AbortError while reading neutral-active live media body MUST be rethrown (never return disturbed response)
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => w.workerFetch('https://cdn.example/live_abort.mp4', { signal: ac.signal }), { name: 'AbortError' });

    // Next real live segment MUST still prepend cached real HEVC init
    const liveBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/live_seg.mp4')).arrayBuffer());
    assert.equal(liveBuf.length, hevcInit.length + hevcLive.length, 'Opaque init race must preserve neutral-init guard');
    assert.deepEqual(liveBuf.subarray(0, hevcInit.length), hevcInit);
    assert.deepEqual(liveBuf.subarray(hevcInit.length), hevcLive);
});

test('Kaydop Error #3000 Fix 3C: processM3U8 preserves persistent synthetic #EXT-X-DISCONTINUITY-SEQUENCE across all subsequent clean live polls and keeps explicit PREROLL monotone', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://weaver.example/1440.m3u8';
    const polls = [
        // Poll 1: 6 preroll ads, NO native #EXT-X-DISCONTINUITY -> synthetic disc on ad4 (DSN=1)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"\n' +
            [0, 1, 2, 3, 4, 5].map(i => `#EXTINF:2.0,Amazon|1\nhttps://cdn.example/ad${i}.mp4`).join('\n'),
        // Poll 2: ad1..ad6 -> ad4 slides out -> slidOutSyntheticDiscOffset=1 (DSN=1)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"\n' +
            [1, 2, 3, 4, 5, 6].map(i => `#EXTINF:2.0,Amazon|1\nhttps://cdn.example/ad${i}.mp4`).join('\n'),
        // Poll 3: live7, live8 arrive with native #EXT-X-DISCONTINUITY -> DSN=2
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:3\n#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"\n' +
            [3, 4, 5, 6].map(i => `#EXTINF:2.0,Amazon|1\nhttps://cdn.example/ad${i}.mp4`).join('\n') +
            '\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live7.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live8.mp4',
        // Poll 4: clean live [live7..live9], raw DISCONTINUITY-SEQUENCE:0 + #EXT-X-DISCONTINUITY -> DSN=2
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [7, 8, 9].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 5: clean live [live8..live10], raw DISCONTINUITY-SEQUENCE:1 -> DSN=2 (discontinuitySegments empties)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:8\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [8, 9, 10].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 6: clean live [live9..live11], raw DISCONTINUITY-SEQUENCE:1 -> MUST stay DSN=2 (no backward drop to 1!)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:9\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [9, 10, 11].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 7: explicit PREROLL on already-started variant -> Poll 8 without DATERANGE must keep monotone MEDIA-SEQUENCE!
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DATERANGE:ID="p1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"\n' +
            [0, 1, 2, 3, 4, 5].map(i => `#EXTINF:2.0,Amazon|1\nhttps://cdn.example/p_ad${i}.mp4`).join('\n'),
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n' +
            [1, 2, 3, 4, 5, 6].map(i => `#EXTINF:2.0,Amazon|1\nhttps://cdn.example/p_ad${i}.mp4`).join('\n')
    ];
    let idx = 0;
    const w = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(polls[idx++], { status: 200 });
    });
    w.BackupSearchDurationMs = 10;

    function computeDsn(pl) {
        let d = 0; const m = {};
        for (const l of pl.split('\n')) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) d = Number(l.split(':')[1]);
            else if (l === '#EXT-X-DISCONTINUITY') d++;
            else if (l.startsWith('https://')) m[l.split('/').pop()] = d;
        }
        return m;
    }

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    const out = [];
    for (let i = 0; i < polls.length; i++) {
        out.push(await (await w.workerFetch('https://weaver.example/1440.m3u8')).text());
    }

    assert.deepEqual(computeDsn(out[0]), { 'ad4.mp4': 1, 'ad5.mp4': 1 });
    assert.deepEqual(computeDsn(out[1]), { 'ad5.mp4': 1, 'ad6.mp4': 1 });
    assert.deepEqual(computeDsn(out[2]), { 'live7.mp4': 2, 'live8.mp4': 2 });
    assert.deepEqual(computeDsn(out[3]), { 'live7.mp4': 2, 'live8.mp4': 2, 'live9.mp4': 2 });
    assert.deepEqual(computeDsn(out[4]), { 'live8.mp4': 2, 'live9.mp4': 2, 'live10.mp4': 2 });
    assert.deepEqual(computeDsn(out[5]), { 'live9.mp4': 2, 'live10.mp4': 2, 'live11.mp4': 2 },
        'Clean live Poll 6 must retain persistent synthetic discontinuity offset without dropping DSN backward');

    const p7Seq = Number(out[6].match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
    const p8Seq = Number(out[7].match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
    assert.equal(p7Seq, 4, 'Explicit PREROLL Poll 7 must trim 6 -> 2 segments');
    assert.equal(p8Seq, 5, 'Follow-up Poll 8 after DATERANGE scrolls out must stay preroll (monotone MEDIA-SEQUENCE 4 -> 5)');
});

test('Kaydop Error #3000 Fix 2G: Non-abort response.arrayBuffer() failure while neutral init is active returns 200 OK neutral fallback instead of disturbed response', async () => {
    const hevcInit = makeMockLiveInit('hev1');
    const hevcLive = makeMockLiveMedia(0x73);
    let streamErrCount = 0;
    let mockErrCount = 0;
    let abortErrCount = 0;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('live_init.mp4')) {
            return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_stream_err.mp4')) {
            streamErrCount++;
            const brokenStream = new ReadableStream({
                start(controller) {
                    controller.error(new TypeError('Mid-stream TCP reset'));
                }
            });
            return new Response(brokenStream, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('mock_err.mp4')) {
            return {
                status: 200,
                statusText: 'OK',
                headers: new Headers({ 'Content-Type': 'video/mp4' }),
                arrayBuffer: async () => {
                    mockErrCount++;
                    throw new TypeError('Mid-stream read error');
                }
            };
        }
        if (s.includes('live_abort_no_signal.mp4')) {
            return {
                status: 200,
                statusText: 'OK',
                headers: new Headers({ 'Content-Type': 'video/mp4' }),
                arrayBuffer: async () => {
                    abortErrCount++;
                    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
                }
            };
        }
        if (s.includes('live_ok.mp4')) {
            return new Response(hevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        return new Response('404', { status: 404 });
    });

    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const u of [
        'https://cdn.example/live_init.mp4',
        'https://cdn.example/ad_seg.mp4',
        'https://cdn.example/live_stream_err.mp4',
        'https://cdn.example/live_mock_err.mp4',
        'https://cdn.example/live_abort_no_signal.mp4',
        'https://cdn.example/live_ok.mp4'
    ]) {
        w.SegmentCodecByUrl.set(u, codecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');
    w.AdSegmentCache.set('https://cdn.example/ad_seg.mp4', Date.now());

    // 1. Cache real HEVC live init, then activate neutral init via preroll ad segment
    await (await w.workerFetch('https://cdn.example/live_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));
    await (await w.workerFetch('https://cdn.example/ad_seg.mp4')).arrayBuffer();

    // 2. Real Fetch Response failing mid-stream in arrayBuffer() -> must return clean 200 OK neutral fallback (not disturbed Response)
    const streamErrResp = await w.workerFetch('https://cdn.example/live_stream_err.mp4');
    assert.equal(streamErrResp.status, 200, 'Mid-stream ReadableStream error must resolve to 200 OK neutral fallback');
    const streamErrBytes = Buffer.from(await streamErrResp.arrayBuffer());
    const streamErrBoxes = parseMp4Boxes(streamErrBytes);
    assert.equal(streamErrBoxes[0].type, 'ftyp', 'Fallback with real init history must start with neutral ftyp');
    assert.ok(streamErrBoxes.some(b => b.type === 'moov'), 'Fallback must contain moov');
    assert.ok(streamErrBoxes.some(b => b.type === 'moof'), 'Fallback must contain moof');
    assert.ok(streamErrBoxes.some(b => b.type === 'mdat'), 'Fallback must contain mdat');
    assert.ok(streamErrBytes.includes(Buffer.from('hev1')), 'Fallback must match HEVC profile');

    // 3. Mock response (without bodyUsed) failing in arrayBuffer() -> bodyConsumed must still route to 200 OK neutral fallback
    const mockErrResp = await w.workerFetch('https://cdn.example/live_mock_err.mp4');
    assert.equal(mockErrResp.status, 200, 'Mid-stream mock arrayBuffer() error must resolve to 200 OK neutral fallback');
    const mockErrBytes = Buffer.from(await mockErrResp.arrayBuffer());
    const mockErrBoxes = parseMp4Boxes(mockErrBytes);
    assert.equal(mockErrBoxes[0].type, 'ftyp', 'Mock error fallback must be valid neutral MP4');
    assert.ok(mockErrBoxes.some(b => b.type === 'moof'), 'Mock error fallback must contain moof');

    // 4. AbortError thrown during arrayBuffer() (even without options.signal) must still propagate cleanly
    await assert.rejects(
        () => w.workerFetch('https://cdn.example/live_abort_no_signal.mp4'),
        { name: 'AbortError' },
        'AbortError during arrayBuffer() must still propagate instead of returning neutral fallback'
    );

    // 5. Next healthy live segment must still prepend cached real HEVC init (neutral-init guard intact)
    const okBytes = Buffer.from(await (await w.workerFetch('https://cdn.example/live_ok.mp4')).arrayBuffer());
    assert.equal(okBytes.length, hevcInit.length + hevcLive.length, 'Neutral-init guard must survive mid-stream read errors');
    assert.deepEqual(okBytes.subarray(0, hevcInit.length), hevcInit);
    assert.deepEqual(okBytes.subarray(hevcInit.length), hevcLive);

    // 6. Cold-start channel (no cached real init) mid-stream failure while neutral init active -> valid moof+mdat fallback
    w.SegmentCodecByUrl.set('https://cdn.example/cold_ad_init.mp4', 'avc1.4D401F,mp4a.40.2');
    w.SegmentChannelByUrl.set('https://cdn.example/cold_ad_init.mp4', 'cold_chan');
    w.SegmentCodecByUrl.set('https://cdn.example/cold_live_mock_err.mp4', 'avc1.4D401F,mp4a.40.2');
    w.SegmentChannelByUrl.set('https://cdn.example/cold_live_mock_err.mp4', 'cold_chan');
    w.AdInitMapCache.add('https://cdn.example/cold_ad_init.mp4');
    await (await w.workerFetch('https://cdn.example/cold_ad_init.mp4')).arrayBuffer();

    const coldErrResp = await w.workerFetch('https://cdn.example/cold_live_mock_err.mp4');
    assert.equal(coldErrResp.status, 200);
    const coldErrBoxes = parseMp4Boxes(Buffer.from(await coldErrResp.arrayBuffer()));
    assert.equal(coldErrBoxes[0].type, 'moof', 'Cold-start neutral-active fallback must start with moof');
    assert.ok(coldErrBoxes.some(b => b.type === 'mdat'), 'Cold-start neutral-active fallback must contain mdat');

    assert.equal(streamErrCount, 1, 'ReadableStream error path must have been exercised');
    assert.equal(mockErrCount, 2, 'Mock arrayBuffer() error path must have been exercised twice');
    assert.equal(abortErrCount, 1, 'AbortError arrayBuffer() path must have been exercised');
});

test('Kaydop Error #3000 Fix 3D: applyPersistentSyntheticDiscontinuity and stabilizeSourceBoundary never duplicate #EXT-X-DISCONTINUITY when #EXT-X-DATERANGE sits before #EXTINF', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://weaver.example/1440.m3u8';
    const cleanPollWithDaterange = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:7',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-DATERANGE:ID="twitch-session-7",CLASS="twitch-session",START-DATE="2026-11-02T02:58:07.198Z"',
        '#EXTINF:2.0,live',
        'https://cdn.example/live7.mp4',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-DATERANGE:ID="twitch-source-8",CLASS="twitch-stream-source",START-DATE="2026-11-02T02:58:09.198Z",X-TV-TWITCH-STREAM-SOURCE="live"',
        '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"',
        '#EXTINF:2.0,live',
        'https://cdn.example/live8.mp4',
        '#EXT-X-DATERANGE:ID="twitch-meta-9",CLASS="twitch-session",START-DATE="2026-11-02T02:58:11.198Z"',
        '#EXTINF:2.0,live',
        'https://cdn.example/live9.mp4'
    ].join('\n');

    const w = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(cleanPollWithDaterange, { status: 200 });
    });
    w.BackupSearchDurationMs = 10;

    // Seed streamInfo and variantState with syntheticDiscSeqs covering:
    // - seq 7: #EXT-X-DISCONTINUITY -> #EXT-X-DATERANGE -> #EXTINF (must NOT duplicate)
    // - seq 8: #EXT-X-DISCONTINUITY -> #EXT-X-DATERANGE -> #EXT-X-MAP -> #EXTINF (must NOT duplicate)
    // - seq 9: #EXT-X-DATERANGE -> #EXTINF with NO discontinuity (MUST insert exactly one)
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    const variantKey = 'https://weaver.example/1440.m3u8';
    w.StreamInfos.kaydop.variantStates = new Map([[variantKey, {
        lastLiveMapTag: null,
        nativeSourceMapTag: null,
        lastLiveKeyTag: null,
        activeBackupPlayerType: null,
        hasStartedLive: true,
        isMidroll: false,
        prerollOnlyPollCount: 0,
        lastRemovedLeadingCount: 0,
        lastSegmentType: 'live',
        syntheticDiscSeqs: new Set([7, 8, 9]),
        slidOutSyntheticDiscOffset: 0,
        lastOutMediaSeq: 7,
        hasObservedNativeDiscontinuity: false
    }]]);
    w.StreamInfos.kaydop.discontinuitySegments = new Set();

    const out = await (await w.workerFetch(variantKey)).text();
    const outLines = out.split('\n');
    const discCount = outLines.filter(l => l === '#EXT-X-DISCONTINUITY').length;
    assert.equal(discCount, 3, 'Must preserve single #EXT-X-DISCONTINUITY on seq 7 & 8 (no duplicates) and add one on seq 9');

    function computeDsn(pl) {
        let d = 0; const m = {};
        for (const l of pl.split('\n')) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) d = Number(l.split(':')[1]);
            else if (l === '#EXT-X-DISCONTINUITY') d++;
            else if (l.startsWith('https://')) m[l.split('/').pop()] = d;
        }
        return m;
    }
    assert.deepEqual(computeDsn(out), {
        'live7.mp4': 1,
        'live8.mp4': 2,
        'live9.mp4': 3
    }, 'DSN must increment exactly once per discontinuity with zero duplicates across #EXT-X-DATERANGE lines');

    // Also verify stabilizeSourceBoundary directly on sourceChanged=true when #EXT-X-DATERANGE separates #EXT-X-DISCONTINUITY and #EXTINF
    const stabilizeFn = extractFn(interceptorSource, 'stabilizeSourceBoundary', 'summarizePlaylistTimeline');
    const stabSandbox = {
        StreamInfos: {},
        StreamInfosByUrl: {},
        Date,
        URL,
        console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(stabSandbox);
    vm.runInContext(`${stabilizeFn}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, stabSandbox);

    const switchedPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:20',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-DATERANGE:ID="twitch-session-20",CLASS="twitch-session",START-DATE="2026-11-02T02:58:20.000Z"',
        '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"',
        '#EXTINF:2.0,live',
        'https://cdn.example/live20.mp4'
    ].join('\n');
    const stabilized = stabSandbox.stabilizeSourceBoundary(switchedPlaylist, 'https://weaver.example/1440.m3u8', { ActiveBackupPlayerType: null }, true);
    assert.equal(
        stabilized.split('\n').filter(l => l === '#EXT-X-DISCONTINUITY').length,
        1,
        'stabilizeSourceBoundary must not duplicate #EXT-X-DISCONTINUITY when #EXT-X-DATERANGE sits before #EXTINF'
    );
});

test('Kaydop Error #3000 Fix 2H: Request.signal custom abort reason propagates while neutral-active mid-stream error with both cachedInit and cachedMedia recovers with real init+media', async () => {
    const hevcInit = makeMockLiveInit('hev1');
    const hevcLive = makeMockLiveMedia(0x42);
    const ac = new AbortController();
    let releaseInit;
    const w = createFullWorkerSandbox(async (u) => {
        const s = typeof u === 'string' ? u : u.url;
        if (s.includes('live_init.mp4')) {
            await new Promise(r => { releaseInit = r; });
            return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_1.mp4')) {
            return new Response(hevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_req_abort.mp4')) {
            return {
                status: 200,
                statusText: 'OK',
                headers: new Headers({ 'Content-Type': 'video/mp4' }),
                arrayBuffer: async () => {
                    const reason = new Error('quality switch');
                    ac.abort(reason);
                    throw reason;
                }
            };
        }
        if (s.includes('live_both_cached_err.mp4')) {
            const broken = new ReadableStream({
                start(controller) {
                    controller.error(new TypeError('Mid-stream TCP reset'));
                }
            });
            return new Response(broken, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_2.mp4')) {
            return new Response(hevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        return new Response('404', { status: 404 });
    });

    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const u of [
        'https://cdn.example/live_init.mp4',
        'https://cdn.example/ad_init.mp4',
        'https://cdn.example/live_1.mp4',
        'https://cdn.example/live_req_abort.mp4',
        'https://cdn.example/live_both_cached_err.mp4',
        'https://cdn.example/live_2.mp4'
    ]) {
        w.SegmentCodecByUrl.set(u, codecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');
    w.AdInitMapCache.add('https://cdn.example/ad_init.mp4');

    // Race live_init against ad_init so BOTH cachedInit AND cachedMedia end up populated while isNeutralInitActive stays true
    const pInit = w.workerFetch('https://cdn.example/live_init.mp4');
    await (await w.workerFetch('https://cdn.example/ad_init.mp4')).arrayBuffer();
    await (await w.workerFetch('https://cdn.example/live_1.mp4')).arrayBuffer();
    releaseInit();
    await (await pInit).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // 1. Aborted Request object with custom non-AbortError reason (no options argument) must propagate rejection
    const abortedReq = new Request('https://cdn.example/live_req_abort.mp4', { signal: ac.signal });
    await assert.rejects(
        () => w.workerFetch(abortedReq),
        /quality switch/,
        'Request.signal custom abort reason must reject instead of returning neutral fallback'
    );

    // 2. Mid-stream ReadableStream failure with both cachedInit + cachedMedia while neutralInitActive is true
    // must return 200 OK starting with cached real HEVC init + advanced real media and clear neutralInitActive
    const fallbackResp = await w.workerFetch('https://cdn.example/live_both_cached_err.mp4');
    assert.equal(fallbackResp.status, 200, 'Mid-stream error must resolve to 200 OK fallback');
    const fallbackBytes = Buffer.from(await fallbackResp.arrayBuffer());
    const fallbackBoxes = parseMp4Boxes(fallbackBytes);
    assert.deepEqual(fallbackBoxes.map(b => b.type), ['ftyp', 'moov', 'moof', 'mdat']);
    assert.deepEqual(fallbackBytes.subarray(0, hevcInit.length), hevcInit, 'Fallback must prepend cached real HEVC init');

    // 3. Subsequent healthy live segment must pass through cleanly without redundantly prepending hevcInit again
    const live2Bytes = Buffer.from(await (await w.workerFetch('https://cdn.example/live_2.mp4')).arrayBuffer());
    assert.deepEqual(live2Bytes, hevcLive, 'Neutral-init guard must clear once real init was prepended in fallback');
});

test('Kaydop Error #3000 Fix 3E: No DSN double-increment when native #EXT-X-DISCONTINUITY replaces tracked synthetic seqs, and no duplicates across blank lines or HLS segment tags', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://weaver.example/1440.m3u8';
    function computeDsn(pl) {
        let d = 0; const m = {};
        for (const l of pl.split('\n')) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) d = Number(l.split(':')[1]);
            else if (l.trim() === '#EXT-X-DISCONTINUITY') d++;
            else if (l.startsWith('https://')) m[l.split('/').pop()] = d;
        }
        return m;
    }

    // Part A: Full stripAdSegments -> clean native #EXT-X-DISCONTINUITY + #EXT-X-DATERANGE -> slide-out sequence
    const pollsA = [
        // Poll 1: ads 3..6 + live 7..8 WITHOUT native #EXT-X-DISCONTINUITY -> synthetic disc on live7 (DSN=1)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:3\n#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"\n' +
            [3, 4, 5, 6].map(i => `#EXTINF:2.0,Amazon|1\nhttps://cdn.example/ad${i}.mp4`).join('\n') +
            '\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live7.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live8.mp4',
        // Poll 2: server catches up with native #EXT-X-DISCONTINUITY + #EXT-X-DATERANGE on seq 7 (DISCONTINUITY-SEQUENCE:0)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXT-X-DISCONTINUITY\n#EXT-X-DATERANGE:ID="twitch-session-7",CLASS="twitch-session",START-DATE="2026-11-02T02:58:07.198Z"\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [7, 8, 9].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 3: live7 slides out -> server bumps native DISCONTINUITY-SEQUENCE from 0 to 1 (DSN must stay 1, not jump to 2!)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:8\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [8, 9, 10].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 4: clean live via applyPersistentSyntheticDiscontinuity -> DSN must stay 1
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:9\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [9, 10, 11].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n')
    ];
    let idxA = 0;
    const wA = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(pollsA[idxA++], { status: 200 });
    });
    wA.BackupSearchDurationMs = 10;
    await (await wA.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    const outA = [];
    for (let i = 0; i < pollsA.length; i++) {
        outA.push(await (await wA.workerFetch('https://weaver.example/1440.m3u8')).text());
    }
    assert.deepEqual(computeDsn(outA[0]), { 'live7.mp4': 1, 'live8.mp4': 1 });
    assert.deepEqual(computeDsn(outA[1]), { 'live7.mp4': 1, 'live8.mp4': 1, 'live9.mp4': 1 });
    assert.deepEqual(computeDsn(outA[2]), { 'live8.mp4': 1, 'live9.mp4': 1, 'live10.mp4': 1 },
        'Slide-out after native #EXT-X-DISCONTINUITY must NOT double-increment DSN');
    assert.deepEqual(computeDsn(outA[3]), { 'live9.mp4': 1, 'live10.mp4': 1, 'live11.mp4': 1 });

    // Part B: applyPersistentSyntheticDiscontinuity with blank lines / #EXT-X-GAP / #EXT-X-BITRATE + slide-out accounting
    const pollsB = [
        [
            '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:7', '#EXT-X-DISCONTINUITY-SEQUENCE:0',
            '#EXT-X-DISCONTINUITY', '', '#EXT-X-DATERANGE:ID="s7",CLASS="twitch-session"', '#EXTINF:2.0,live', 'https://cdn.example/live7.mp4',
            '#EXT-X-DISCONTINUITY', '#EXT-X-GAP', '#EXT-X-BITRATE:6000', '#EXTINF:2.0,live', 'https://cdn.example/live8.mp4',
            '#EXT-X-DATERANGE:ID="s9",CLASS="twitch-session"', '#EXTINF:2.0,live', 'https://cdn.example/live9.mp4'
        ].join('\n'),
        // Seq 7, 8, 9 slide out: server increments native DISCONTINUITY-SEQUENCE by 2 (for 7 & 8); synthetic offset adds +1 (for 9) -> total 3!
        [
            '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:10', '#EXT-X-DISCONTINUITY-SEQUENCE:2',
            '#EXTINF:2.0,live', 'https://cdn.example/live10.mp4'
        ].join('\n')
    ];
    let idxB = 0;
    const wB = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(pollsB[idxB++], { status: 200 });
    });
    wB.BackupSearchDurationMs = 10;
    await (await wB.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    const variantKey = 'https://weaver.example/1440.m3u8';
    wB.StreamInfos.kaydop.variantStates = new Map([[variantKey, {
        lastLiveMapTag: null, nativeSourceMapTag: null, lastLiveKeyTag: null, activeBackupPlayerType: null,
        hasStartedLive: true, isMidroll: false, prerollOnlyPollCount: 0, lastRemovedLeadingCount: 0, lastSegmentType: 'live',
        syntheticDiscSeqs: new Set([7, 8, 9]), slidOutSyntheticDiscOffset: 0, lastOutMediaSeq: 7, hasObservedNativeDiscontinuity: false
    }]]);
    wB.StreamInfos.kaydop.discontinuitySegments = new Set();

    const outB1 = await (await wB.workerFetch(variantKey)).text();
    assert.equal(outB1.split('\n').filter(l => l.trim() === '#EXT-X-DISCONTINUITY').length, 3,
        'Must not duplicate #EXT-X-DISCONTINUITY across blank lines, #EXT-X-GAP, or #EXT-X-BITRATE');
    assert.deepEqual(computeDsn(outB1), { 'live7.mp4': 1, 'live8.mp4': 2, 'live9.mp4': 3 });

    const outB2 = await (await wB.workerFetch(variantKey)).text();
    assert.deepEqual(computeDsn(outB2), { 'live10.mp4': 3 },
        'Slide-out must only add +1 for truly synthetic seq 9 (2 native + 1 synthetic = 3, not 5)');

    // Part C: stabilizeSourceBoundary across #EXT-X-GAP / blank lines and native slide-out
    const stabilizeFn = extractFn(interceptorSource, 'stabilizeSourceBoundary', 'summarizePlaylistTimeline');
    const stabSandbox = { StreamInfos: {}, StreamInfosByUrl: {}, Date, URL, console: { log() {}, warn() {}, error() {} } };
    vm.createContext(stabSandbox);
    vm.runInContext(`${stabilizeFn}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, stabSandbox);

    const siC = { ActiveBackupPlayerType: null };
    const c1 = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:20\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXTINF:2.0,live\nhttps://cdn.example/live20.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live21.mp4';
    const c2 = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:20\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXT-X-DISCONTINUITY\n\n#EXT-X-GAP\n#EXTINF:2.0,live\nhttps://cdn.example/live20.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live21.mp4';
    const c3 = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:21\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXTINF:2.0,live\nhttps://cdn.example/live21.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live22.mp4';
    const s1 = stabSandbox.stabilizeSourceBoundary(c1, variantKey, siC, true);
    const s2 = stabSandbox.stabilizeSourceBoundary(c2, variantKey, siC, false);
    const s3 = stabSandbox.stabilizeSourceBoundary(c3, variantKey, siC, false);
    assert.deepEqual(computeDsn(s1), { 'live20.mp4': 1, 'live21.mp4': 1 });
    assert.equal(s2.split('\n').filter(l => l.trim() === '#EXT-X-DISCONTINUITY').length, 1);
    assert.deepEqual(computeDsn(s2), { 'live20.mp4': 1, 'live21.mp4': 1 });
    assert.deepEqual(computeDsn(s3), { 'live21.mp4': 1, 'live22.mp4': 1 });
});

test('Hardening Fix 4: #EXT-X-DISCONTINUITY-SEQUENCE remains strictly monotonic across preroll sequence rollbacks and multi-hop backup roundtrips', async () => {
    function parseHeaderDiscSeq(pl) {
        const m = pl.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/);
        return m ? Number(m[1]) : 0;
    }
    function computeDsn(pl) {
        let d = 0;
        const map = {};
        for (const l of pl.split('\n')) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) d = Number(l.split(':')[1]);
            else if (l.trim() === '#EXT-X-DISCONTINUITY') d++;
            else if (l.startsWith('https://')) map[l.split('/').pop()] = d;
        }
        return map;
    }

    // Part A: R1.2 preroll trim (MEDIA-SEQUENCE 9 -> out 13, DISCONTINUITY-SEQUENCE 1) followed by live rollback to MEDIA-SEQUENCE 10 (rawDiscSeq=0)
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://weaver.example/1440.m3u8';
    const rollbackPolls = [
        // Poll 1: preroll MEDIA-SEQUENCE:9 with native leading #EXT-X-DISCONTINUITY, 6 ads trimmed to [ad13, ad14] -> outMediaSeq=13, outDiscSeq=1
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:9\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"\n' +
            [9, 10, 11, 12, 13, 14].map(i => `#EXTINF:2.0,Amazon|pre\nhttps://cdn.example/ad${i}.mp4`).join('\n'),
        // Poll 2: live restarts at lower MEDIA-SEQUENCE:10 (< 13) with raw DISCONTINUITY-SEQUENCE:0
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [10, 11, 12].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 3: live advances to MEDIA-SEQUENCE:11, raw DISCONTINUITY-SEQUENCE:0
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:11\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n' +
            [11, 12, 13].map(i => `#EXTINF:2.0,live\nhttps://cdn.example/live${i}.mp4`).join('\n'),
        // Poll 4: another rollback inside stripAdSegments (explicit PREROLL restarting at MEDIA-SEQUENCE:0, rawDiscSeq=0)
        '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DATERANGE:ID="p2",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"\n' +
            [0, 1, 2, 3, 4, 5].map(i => `#EXTINF:2.0,Amazon|pre\nhttps://cdn.example/p2_ad${i}.mp4`).join('\n')
    ];
    let rIdx = 0;
    const wA = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(rollbackPolls[rIdx++], { status: 200 });
    });
    wA.BackupSearchDurationMs = 10;
    await (await wA.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/rollbackch.m3u8')).text();

    let prevDiscSeq = 0;
    for (let i = 0; i < rollbackPolls.length; i++) {
        const pl = await (await wA.workerFetch('https://weaver.example/1440.m3u8')).text();
        const curDiscSeq = parseHeaderDiscSeq(pl);
        assert.ok(curDiscSeq >= prevDiscSeq, `Rollback poll ${i + 1}: #EXT-X-DISCONTINUITY-SEQUENCE dropped from ${prevDiscSeq} to ${curDiscSeq}`);
        if (i === 0) assert.equal(curDiscSeq, 1, 'Preroll poll 1 should emit DISCONTINUITY-SEQUENCE:1');
        if (i === 1) assert.ok(curDiscSeq >= 1, 'Clean live rollback poll 2 must never drop below 1');
        if (i === 2) assert.ok(curDiscSeq >= 1, 'Subsequent clean live poll 3 must maintain monotonic DISCONTINUITY-SEQUENCE');
        prevDiscSeq = curDiscSeq;
    }

    // Part B: Multi-hop ad-gap -> backup1 -> original -> backup2 -> original (including sequence rollback after slide-out)
    const stripCode = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const processStart = interceptorSource.indexOf('async function processM3U8(');
    const processEnd = interceptorSource.indexOf('function parseAttributes(', processStart);
    const processCode = interceptorSource.slice(processStart, processEnd);
    const url = 'https://weaver.example/multi_1440.m3u8';
    const streamState = {
        ChannelName: 'multich',
        IsShowingAd: false,
        ActiveBackupPlayerType: null,
        RequestedAds: new Set()
    };
    let nextBackup = null;
    const ctxB = vm.createContext({
        URL, Map, Set, Date,
        AdBlockEnabled: true, AdSignifier: 'stitched', IsAdStrippingEnabled: true,
        AllSegmentsAreAdSegments: false, HasTriggeredPlayerReload: false, SimulatedAdsDepth: 0,
        AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(), SegmentChannelByUrl: new Map(),
        StreamInfosByUrl: { [url]: streamState },
        postMessage() {}, console: { log() {}, warn() {}, error() {} },
        fetchBackupPlaylist: async () => nextBackup
    });
    vm.runInContext(`${stripCode}\n${processCode}`, ctxB);

    const mkPl = (seq, discSeq, segs) => [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2',
        `#EXT-X-MEDIA-SEQUENCE:${seq}`,
        ...(discSeq > 0 ? [`#EXT-X-DISCONTINUITY-SEQUENCE:${discSeq}`] : []),
        ...segs
    ].join('\n');

    const steps = [
        // 1. Original preroll ad-gap -> synthetic disc on ad4 (DSN=1), then ad5 slides -> header DISCONTINUITY-SEQUENCE=1
        { backup: null, input: mkPl(0, 0, [0, 1, 2, 3, 4, 5].map(i => `#EXTINF:2.0,Amazon|pre\nhttps://cdn.example/o_ad${i}.mp4`)) },
        { backup: null, input: mkPl(1, 0, [1, 2, 3, 4, 5, 6].map(i => `#EXTINF:2.0,Amazon|pre\nhttps://cdn.example/o_ad${i}.mp4`)) },
        // 2. Switch to backup1 (rawDiscSeq=0): overlapping polls + slide-out
        { backup: { playerType: 'popout-anonymous', playlist: mkPl(500, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/b1_500.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/b1_501.mp4']) },
          input: mkPl(2, 0, ['#EXTINF:2.0,Amazon|mid\nhttps://cdn.example/o_ad2.mp4']) },
        { backup: { playerType: 'popout-anonymous', playlist: mkPl(500, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/b1_500.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/b1_501.mp4']) },
          input: mkPl(2, 0, ['#EXTINF:2.0,Amazon|mid\nhttps://cdn.example/o_ad2.mp4']) },
        { backup: { playerType: 'popout-anonymous', playlist: mkPl(501, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/b1_501.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/b1_502.mp4']) },
          input: mkPl(3, 0, ['#EXTINF:2.0,Amazon|mid\nhttps://cdn.example/o_ad3.mp4']) },
        // 3. Switch back to original (rawDiscSeq=0): overlapping polls + slide-out
        { backup: null, input: mkPl(120, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/o_live120.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/o_live121.mp4']) },
        { backup: null, input: mkPl(121, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/o_live121.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/o_live122.mp4']) },
        // 4. Original sequence rollback AFTER slide-out (121 -> 115, rawDiscSeq=0)
        { backup: null, input: mkPl(115, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/o_live115.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/o_live116.mp4']) },
        // 5. Switch to backup2 (rawDiscSeq=0) -> slide-out -> back to original (rawDiscSeq=0)
        { backup: { playerType: 'site-ps4-anonymous', playlist: mkPl(900, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/b2_900.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/b2_901.mp4']) },
          input: mkPl(116, 0, ['#EXTINF:2.0,Amazon|mid2\nhttps://cdn.example/o_ad116.mp4']) },
        { backup: { playerType: 'site-ps4-anonymous', playlist: mkPl(901, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/b2_901.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/b2_902.mp4']) },
          input: mkPl(117, 0, ['#EXTINF:2.0,Amazon|mid2\nhttps://cdn.example/o_ad117.mp4']) },
        { backup: null, input: mkPl(130, 0, ['#EXTINF:2.0,live\nhttps://cdn.example/o_live130.mp4', '#EXTINF:2.0,live\nhttps://cdn.example/o_live131.mp4']) }
    ];

    const outputs = [];
    let lastHeaderDisc = 0;
    for (let i = 0; i < steps.length; i++) {
        nextBackup = steps[i].backup;
        const out = await ctxB.processM3U8(url, steps[i].input, async () => {});
        const headerDisc = parseHeaderDiscSeq(out);
        assert.ok(headerDisc >= lastHeaderDisc, `Multi-hop step ${i + 1}: #EXT-X-DISCONTINUITY-SEQUENCE regressed from ${lastHeaderDisc} to ${headerDisc}\n${out}`);
        lastHeaderDisc = headerDisc;
        outputs.push(out);
    }

    // Verify DSN invariance for retained segments across overlapping polls & slide-outs
    assert.equal(outputs[3], outputs[2], 'Overlapping backup1 poll must be identical');
    assert.equal(computeDsn(outputs[4])['b1_501.mp4'], computeDsn(outputs[2])['b1_501.mp4'], 'b1_501.mp4 DSN must remain invariant across slide-out');
    assert.equal(computeDsn(outputs[6])['o_live121.mp4'], computeDsn(outputs[5])['o_live121.mp4'], 'o_live121.mp4 DSN must remain invariant across slide-out');
    assert.equal(computeDsn(outputs[9])['b2_901.mp4'], computeDsn(outputs[8])['b2_901.mp4'], 'b2_901.mp4 DSN must remain invariant across backup2 slide-out');
    assert.ok(computeDsn(outputs[2])['b1_500.mp4'] > computeDsn(outputs[1])['o_ad6.mp4'], 'backup1 must advance DSN epoch past original ad-gap');
    assert.ok(computeDsn(outputs[5])['o_live120.mp4'] > computeDsn(outputs[4])['b1_502.mp4'], 'return to original must advance DSN epoch past backup1');
    assert.ok(computeDsn(outputs[8])['b2_900.mp4'] > computeDsn(outputs[7])['o_live116.mp4'], 'backup2 must advance DSN epoch past original');
    assert.ok(computeDsn(outputs[10])['o_live130.mp4'] > computeDsn(outputs[9])['b2_902.mp4'], 'final return to original must advance DSN epoch past backup2');
});

test('Hardening Fix 5: inspectMp4Boxes unsigned 32-bit size parsing handles MSB-set and malformed box sizes cleanly', () => {
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    // Verify bitwise precedence fix is present via readUint32BE
    const inspectStart = hookCode.indexOf('function inspectMp4Boxes(');
    const inspectEnd = hookCode.indexOf('function parseMasterPlaylistVariants(', inspectStart);
    const inspectCode = hookCode.slice(inspectStart, inspectEnd);
    const readU32Start = hookCode.indexOf('function readUint32BE(');
    const readU32End = hookCode.indexOf('function cloneAndAdvanceFmp4(', readU32Start);
    const readU32Code = hookCode.slice(readU32Start, readU32End);

    const ctx = vm.createContext({ Uint8Array, Math });
    vm.runInContext(`${readU32Code}\n${inspectCode}\nthis.readUint32BE = readUint32BE; this.inspectMp4Boxes = inspectMp4Boxes;`, ctx);

    // High bit set (0x80000010 = 2147483664, must be unsigned positive, NOT -2147483632)
    const highBitBuf = new Uint8Array([0x80, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x6f, 0x6f, 0x76]);
    assert.equal(ctx.readUint32BE(highBitBuf, 0), 0x80000010, 'readUint32BE must return unsigned 32-bit integer when MSB is set');
    const highBitRes = ctx.inspectMp4Boxes(highBitBuf);
    assert.equal(highBitRes.hasFtyp, true);
    assert.equal(highBitRes.hasMoov, true, 'Must break cleanly on oversized unsigned box and detect moov via fallback scan');
    assert.equal(highBitRes.hasMoof, false);

    // Valid ftyp + moov init segment
    const validInit = new Uint8Array([
        0x00, 0x00, 0x00, 0x08, 0x66, 0x74, 0x79, 0x70,
        0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x76
    ]);
    assert.deepEqual({ ...ctx.inspectMp4Boxes(validInit) }, { hasFtyp: true, hasMoov: true, hasMoof: false });

    // Valid moof + mdat media fragment
    const validMedia = new Uint8Array([
        0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x66,
        0x00, 0x00, 0x00, 0x08, 0x6d, 0x64, 0x61, 0x74
    ]);
    assert.deepEqual({ ...ctx.inspectMp4Boxes(validMedia) }, { hasFtyp: false, hasMoov: false, hasMoof: true });

    // Malformed box with size=4 (< 8) must break cleanly without infinite loop or mis-stepping
    const malformed = new Uint8Array([
        0x00, 0x00, 0x00, 0x04, 0x66, 0x74, 0x79, 0x70,
        0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x66
    ]);
    const malformedRes = ctx.inspectMp4Boxes(malformed);
    assert.equal(malformedRes.hasFtyp, true);
    assert.equal(malformedRes.hasMoof, true);

    // ISO BMFF size=1 (64-bit largesize > 64KB fallback limit) followed by moov
    const largeBoxBuf = new Uint8Array(8 + 70000 + 8);
    largeBoxBuf.set([0x00, 0x00, 0x00, 0x08, 0x66, 0x74, 0x79, 0x70], 0);
    largeBoxBuf.set([0x00, 0x00, 0x00, 0x01, 0x66, 0x72, 0x65, 0x65, 0, 0, 0, 0, 0, 1, 0x11, 0x70], 8);
    largeBoxBuf.set([0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x76], 8 + 70000);
    assert.deepEqual({ ...ctx.inspectMp4Boxes(largeBoxBuf) }, { hasFtyp: true, hasMoov: true, hasMoof: false },
        '64-bit largesize box must step accurately to following moov past 64KB');

    // ISO BMFF size=0 (box extends to EOF)
    const eofBoxBuf = new Uint8Array([
        0x00, 0x00, 0x00, 0x08, 0x66, 0x74, 0x79, 0x70,
        0x00, 0x00, 0x00, 0x00, 0x6d, 0x6f, 0x6f, 0x76, 0x01, 0x02, 0x03, 0x04
    ]);
    assert.deepEqual({ ...ctx.inspectMp4Boxes(eofBoxBuf) }, { hasFtyp: true, hasMoov: true, hasMoof: false },
        'size=0 box extending to EOF must record moov and terminate cleanly');
});

test('Hardening Fix 4 (Adversarial Round): same-source rollback while state.added=true, stale lastSegmentType DSN invariance, and omitted MEDIA-SEQUENCE monotonicity', async () => {
    function computeDsn(pl) {
        let d = 0;
        const map = {};
        for (const l of pl.split('\n')) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) d = Number(l.split(':')[1]);
            else if (l.trim() === '#EXT-X-DISCONTINUITY') d++;
            else if (l.startsWith('https://')) map[l.split('/').pop()] = d;
        }
        return map;
    }

    // 1. stabilizeSourceBoundary rollback while state.added=true must fold offset so DSN never drops backward
    const stabilizeFn = extractFn(interceptorSource, 'stabilizeSourceBoundary', 'summarizePlaylistTimeline');
    const stabCtx = vm.createContext({ URL, Map, Set, Date, console: { log() {}, warn() {}, error() {} } });
    vm.runInContext(`${stabilizeFn}; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, stabCtx);
    const si = { ActiveBackupPlayerType: null };
    const url = 'https://weaver.example/adv4.m3u8';
    const s1 = stabCtx.stabilizeSourceBoundary('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DISCONTINUITY-SEQUENCE:2\n#EXTINF:2,live\nhttps://c/o100.mp4', url, si, false);
    si.ActiveBackupPlayerType = 'popout-anonymous';
    const s2 = stabCtx.stabilizeSourceBoundary('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:500\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXTINF:2,live\nhttps://c/b500.mp4\n#EXTINF:2,live\nhttps://c/b501.mp4', url, si, true);
    const s3 = stabCtx.stabilizeSourceBoundary('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:490\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXTINF:2,live\nhttps://c/b490.mp4\n#EXTINF:2,live\nhttps://c/b491.mp4', url, si, false);
    assert.equal(computeDsn(s1)['o100.mp4'], 2);
    assert.equal(computeDsn(s2)['b500.mp4'], 3);
    assert.equal(computeDsn(s3)['b490.mp4'], 3, 'Same-source rollback while state.added=true must never drop DSN below 3');

    // 2. Preroll (all ads) -> clean live -> later midroll must separate ad/live epochs and never mutate live segment DSN
    const stripCode = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const pStart = interceptorSource.indexOf('async function processM3U8(');
    const pEnd = interceptorSource.indexOf('function parseAttributes(', pStart);
    const processCode = interceptorSource.slice(pStart, pEnd);
    const si2 = { ChannelName: 'advch', IsShowingAd: false, ActiveBackupPlayerType: null, RequestedAds: new Set() };
    const ctx2 = vm.createContext({
        URL, Map, Set, Date, AdBlockEnabled: true, AdSignifier: 'stitched', IsAdStrippingEnabled: true,
        AllSegmentsAreAdSegments: false, HasTriggeredPlayerReload: false, SimulatedAdsDepth: 0,
        AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(), SegmentChannelByUrl: new Map(),
        StreamInfosByUrl: { [url]: si2 }, postMessage() {}, console: { log() {}, warn() {}, error() {} },
        fetchBackupPlaylist: async () => null
    });
    vm.runInContext(`${stripCode}\n${processCode}`, ctx2);

    const o1 = await ctx2.processM3U8(url, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DISCONTINUITY\n' +
        [0, 1, 2, 3, 4, 5].map(i => `#EXTINF:2.0,Amazon|pre\nhttps://c/ad${i}.mp4`).join('\n'), async () => {});
    const o2 = await ctx2.processM3U8(url, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n' +
        [10, 11, 12].map(i => `#EXTINF:2.0,live\nhttps://c/live${i}.mp4`).join('\n'), async () => {});
    const o3 = await ctx2.processM3U8(url, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:11\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n' +
        [11, 12, 13].map(i => `#EXTINF:2.0,live\nhttps://c/live${i}.mp4`).join('\n'), async () => {});
    assert.equal(si2.variantStates.get(url).lastSegmentType, 'live', 'Clean live polls must reset variantState.lastSegmentType to live');
    const o4 = await ctx2.processM3U8(url, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n' +
        '#EXTINF:2.0,live\nhttps://c/live12.mp4\n#EXTINF:2.0,live\nhttps://c/live13.mp4\n#EXT-X-DISCONTINUITY\n#EXTINF:2.0,Amazon|mid\nhttps://c/ad14.mp4', async () => {});
    assert.deepEqual(computeDsn(o1), { 'ad4.mp4': 1, 'ad5.mp4': 1 });
    assert.deepEqual(computeDsn(o2), { 'live10.mp4': 2, 'live11.mp4': 2, 'live12.mp4': 2 }, 'Clean live after all-ad preroll must advance DSN epoch past neutral ad');
    assert.deepEqual(computeDsn(o3), { 'live11.mp4': 2, 'live12.mp4': 2, 'live13.mp4': 2 }, 'Retained live segments must keep invariant DSN across slide-out');
    assert.deepEqual(computeDsn(o4), { 'live12.mp4': 2, 'live13.mp4': 2, 'ad14.mp4': 3 }, 'Midroll arrival must NOT inject spurious discontinuity before retained live12/live13');

    // 3. Clean playlist omitting #EXT-X-MEDIA-SEQUENCE (RFC 8216 implicit 0) must still preserve monotonic DISCONTINUITY-SEQUENCE
    const o5 = await ctx2.processM3U8(url, '#EXTM3U\n#EXTINF:2.0,live\nhttps://c/live_noseq0.mp4', async () => {});
    const o5DiscSeq = Number((o5.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [0, 0])[1]);
    assert.ok(o5DiscSeq >= 2, `Omitted MEDIA-SEQUENCE playlist must keep DISCONTINUITY-SEQUENCE >= 2 (got ${o5DiscSeq})`);
});




