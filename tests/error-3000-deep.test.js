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



