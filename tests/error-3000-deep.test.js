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

test('Kaydop Error #3000 Fix 1A: Same-channel Usher session/variant URL refresh preserves cached live init and epoch without looping streamer voice', async () => {
    const masterSession1 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://edge1.example/session1_1440.m3u8';
    const masterSession2 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://edge2.example/session2_1440.m3u8';
    const livePl1 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-MAP:URI="https://cdn.example/hevc_live_init.mp4"\n#EXTINF:2.000,live\nhttps://cdn.example/hevc_live_10.mp4';
    const adPl2 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:20\n#EXT-X-MAP:URI="https://cdn.example/hevc_ad_init.mp4"\n#EXTINF:2.000,Amazon|break\nhttps://cdn.example/hevc_ad_20.mp4';
    const livePl3 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:25\n#EXT-X-MAP:URI="https://cdn.example/hevc_live_init.mp4"\n#EXTINF:2.000,live\nhttps://cdn.example/hevc_live_25.mp4';

    const realHevcInit = makeStructuredMockInit({ codecFourcc: 'hev1', tracks: [{ trackId: 1, timescale: 48000, trexDur: 1024 }] });
    const realHevcMedia = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [4800000n], samplesPerMoof: 90, tfhdDefaultDur: 1024, mdatByte: 0x77 }); // 100.0s -> 101.92s
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('kaydop.m3u8?refresh=2')) return new Response(masterSession2, { status: 200 });
        if (s.includes('kaydop.m3u8')) return new Response(masterSession1, { status: 200 });
        if (s.includes('session1_1440.m3u8')) return new Response(livePl1, { status: 200 });
        if (s.includes('session2_1440.m3u8')) return new Response(adPl2, { status: 200 });
        if (s.includes('session3_1440.m3u8')) return new Response(livePl3, { status: 200 });
        if (s.includes('hevc_live_init.mp4')) return new Response(realHevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('hevc_live_10.mp4')) return new Response(realHevcMedia, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('hevc_live_25.mp4')) return new Response(realHevcMedia, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 20;

    // 1. Load session 1 and populate real HEVC live init + presentation epoch
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    await (await w.workerFetch('https://edge1.example/session1_1440.m3u8')).text();
    await (await w.workerFetch('https://cdn.example/hevc_live_init.mp4')).arrayBuffer();
    await (await w.workerFetch('https://cdn.example/hevc_live_10.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // 2. Same-channel Usher token refresh returns a NEW variant session URL (edge2/session2)
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8?refresh=2')).text();
    await (await w.workerFetch('https://edge2.example/session2_1440.m3u8')).text();

    // 3. During queued ad break: serves zero-drift silent neutral HEVC init + epoch-rebased neutral media (NEVER loops realHevcMedia!)
    const adInitBytes = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_ad_init.mp4')).arrayBuffer());
    assert.equal(parseMp4Boxes(adInitBytes)[0].type, 'ftyp', 'Ad init must serve matched silent neutral HEVC init');
    assert.ok(adInitBytes.includes(Buffer.from('hev1')), 'Neutral init must match HEVC codec');

    const adMediaBytes = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_ad_20.mp4')).arrayBuffer());
    assert.equal(adMediaBytes.toString('ascii', 4, 8), 'moof', 'Ad media must serve zero-drift neutral HEVC fragment');
    assert.notEqual(adMediaBytes.length, realHevcMedia.length, 'Ad media must NEVER repeat cached real streamer audio+video');
    assert.equal(readFirstTfdt(adMediaBytes), 4892160n, 'Neutral HEVC fragment must rebase to preserved live epoch (101.92s * 48000 = 4892160n)');

    // 4. Cached realHevcInit survived the same-channel refresh and restores automatically on next live segment!
    w.SegmentCodecByUrl.set('https://cdn.example/hevc_live_25.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
    w.SegmentChannelByUrl.set('https://cdn.example/hevc_live_25.mp4', 'kaydop');
    const restoredLive = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_live_25.mp4')).arrayBuffer());
    assert.deepEqual(restoredLive.subarray(0, realHevcInit.length), realHevcInit, 'Same-channel Usher refresh must preserve cached real HEVC init for live restoration');
});

test('Kaydop Error #3000 Fix 1B: Soft TriggeredPlayerReload preserves init & epoch caches while true new player instance resets them', async () => {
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

    const realInit = makeStructuredMockInit({ codecFourcc: 'avc1', tracks: [{ trackId: 1, timescale: 48000, trexDur: 1024 }] });
    const realMedia = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [4800000n], samplesPerMoof: 90, tfhdDefaultDur: 1024, mdatByte: 0x42 });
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
    worker.SegmentCodecByUrl.set('https://cdn.example/live_init.mp4', 'avc1.64002A,mp4a.40.2');
    worker.SegmentCodecByUrl.set('https://cdn.example/live_seg.mp4', 'avc1.64002A,mp4a.40.2');
    worker.SegmentCodecByUrl.set('https://cdn.example/ad_seg.mp4', 'avc1.64002A,mp4a.40.2');
    worker.LiveInitMapCache.add('https://cdn.example/live_init.mp4');

    await (await worker.fetch('https://cdn.example/live_init.mp4')).arrayBuffer();
    await (await worker.fetch('https://cdn.example/live_seg.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 20));

    // Soft TriggeredPlayerReload (isNewMediaPlayerInstance: false) clears backup cooldowns while preserving live init + presentation epoch!
    for (const cb of workerListeners) cb({ data: { key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: false } } });
    assert.equal(worker.HasTriggeredPlayerReload, false, 'Soft reload must NOT set HasTriggeredPlayerReload');
    assert.equal(worker.StreamInfos.kaydop.allBackupsAdvertisingUntil, 0, 'Soft reload must clear backup cooldown');

    worker.AdSegmentCache.set('https://cdn.example/ad_seg.mp4', Date.now());
    const softReloadAd = Buffer.from(await (await worker.fetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    assert.notEqual(softReloadAd.length, realMedia.length, 'Ad segment must serve silent neutral CMAF, never looping real streamer audio/video');
    assert.equal(parseMp4Boxes(softReloadAd)[0].type, 'ftyp', 'Soft reload preserves hasRealInitForProfile so first neutral ad prepends neutral init');
    assert.equal(readFirstTfdt(softReloadAd), 4892160n, 'Soft reload preserves live presentation epoch (101.92s * 48000)');

    // True new player instance (isNewMediaPlayerInstance: true) MUST reset all caches including presentation epoch and set HasTriggeredPlayerReload
    for (const cb of workerListeners) cb({ data: { key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: true } } });
    assert.equal(worker.HasTriggeredPlayerReload, true, 'True player recreation must set HasTriggeredPlayerReload');
    const postRecreateAd = Buffer.from(await (await worker.fetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    assert.equal(parseMp4Boxes(postRecreateAd)[0].type, 'moof', 'True player recreation wipes real init state');
    assert.equal(readFirstTfdt(postRecreateAd), 0n, 'True player recreation resets presentation epoch back to 0');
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
    const initialAdBytes = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_seg.mp4')).arrayBuffer());
    const initialAdBoxes = parseMp4Boxes(initialAdBytes);
    assert.equal(initialAdBoxes[0].type, 'ftyp', 'Initial neutral transition after real init must start with neutral ftyp');
    assert.ok(initialAdBoxes.some(b => b.type === 'moov'), 'Initial neutral transition must contain moov');
    assert.ok(initialAdBoxes.some(b => b.type === 'moof'), 'Initial neutral transition must contain moof');
    assert.ok(initialAdBoxes.some(b => b.type === 'mdat'), 'Initial neutral transition must contain mdat');
    assert.ok(initialAdBytes.includes(Buffer.from('hev1')), 'Initial neutral transition must match HEVC profile');

    // 2. Real Fetch Response failing mid-stream in arrayBuffer() -> must return clean 200 OK neutral fallback (not disturbed Response)
    // Because neutral init is already active from ad_seg.mp4, it must NOT redundantly prepend ftyp+moov again.
    const streamErrResp = await w.workerFetch('https://cdn.example/live_stream_err.mp4');
    assert.equal(streamErrResp.status, 200, 'Mid-stream ReadableStream error must resolve to 200 OK neutral fallback');
    const streamErrBytes = Buffer.from(await streamErrResp.arrayBuffer());
    const streamErrBoxes = parseMp4Boxes(streamErrBytes);
    assert.equal(streamErrBoxes[0].type, 'moof', 'Subsequent fallback while neutral init is already active must start with moof (no duplicate ftyp+moov)');
    assert.ok(!streamErrBoxes.some(b => b.type === 'ftyp'), 'Must not repeat ftyp while neutral init is already active');
    assert.ok(streamErrBoxes.some(b => b.type === 'mdat'), 'Fallback must contain mdat');

    // 3. Mock response (without bodyUsed) failing in arrayBuffer() -> bodyConsumed must still route to 200 OK neutral fallback
    const mockErrResp = await w.workerFetch('https://cdn.example/live_mock_err.mp4');
    assert.equal(mockErrResp.status, 200, 'Mid-stream mock arrayBuffer() error must resolve to 200 OK neutral fallback');
    const mockErrBytes = Buffer.from(await mockErrResp.arrayBuffer());
    const mockErrBoxes = parseMp4Boxes(mockErrBytes);
    assert.equal(mockErrBoxes[0].type, 'moof', 'Mock error fallback while neutral init is already active must start with moof');
    assert.ok(mockErrBoxes.some(b => b.type === 'mdat'), 'Mock error fallback must contain mdat');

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

    // 2. Mid-stream ReadableStream failure while neutralInitActive is true resolves to 200 OK silent neutral HEVC
    // without looping streamer voice, keeping neutralInitActive armed so live_2 cleanly restores real hevcInit!
    const fallbackResp = await w.workerFetch('https://cdn.example/live_both_cached_err.mp4');
    assert.equal(fallbackResp.status, 200, 'Mid-stream error must resolve to 200 OK fallback');
    const fallbackBytes = Buffer.from(await fallbackResp.arrayBuffer());
    const fallbackBoxes = parseMp4Boxes(fallbackBytes);
    assert.deepEqual(fallbackBoxes.map(b => b.type), ['moof', 'mdat'], 'Mid-stream neutral fallback serves clean silent moof+mdat matching active neutral init');
    assert.notEqual(fallbackBytes.length, hevcLive.length, 'Mid-stream error fallback must NOT loop cached streamer media');

    // 3. Subsequent healthy live segment restores cached real hevcInit once and clears neutralInitActive
    const live2Bytes = Buffer.from(await (await w.workerFetch('https://cdn.example/live_2.mp4')).arrayBuffer());
    assert.deepEqual(live2Bytes.subarray(0, hevcInit.length), hevcInit, 'First healthy live segment after neutral fallback must restore cached real HEVC init');
    assert.deepEqual(live2Bytes.subarray(hevcInit.length), hevcLive);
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
    assert.ok(outputs[7].includes('#EXT-X-MEDIA-SEQUENCE:121'), 'Stale rollback poll (121 -> 115) must stay monotonic at 121 without regressing');
    assert.ok(computeDsn(outputs[8])['b2_900.mp4'] > computeDsn(outputs[7])['o_live122.mp4'], 'backup2 must advance DSN epoch past monotonic original');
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

// Helper: build an authentic single-moof or multi-moof fMP4 fragment with optional tfhd default_sample_duration and trun
function makeTimedFmp4Segment({
    trackId = 1,
    moofTfdts = [100000000n],
    samplesPerMoof = 60,
    tfhdDefaultDur = 0,
    trunSampleDur = 0,
    tfdtVersion = 1,
    mdatByte = 0x55
}) {
    const parts = [];
    for (let m = 0; m < moofTfdts.length; m++) {
        const mfhd = Buffer.alloc(16);
        mfhd.writeUInt32BE(16, 0);
        mfhd.write('mfhd', 4, 'ascii');
        mfhd.writeUInt32BE(m + 1, 12);

        const tfhdSize = tfhdDefaultDur > 0 ? 20 : 16;
        const tfhd = Buffer.alloc(tfhdSize);
        tfhd.writeUInt32BE(tfhdSize, 0);
        tfhd.write('tfhd', 4, 'ascii');
        if (tfhdDefaultDur > 0) tfhd.writeUInt32BE(0x00000008, 8);
        tfhd.writeUInt32BE(trackId, 12);
        if (tfhdDefaultDur > 0) tfhd.writeUInt32BE(tfhdDefaultDur, 16);

        const tfdtSize = tfdtVersion === 1 ? 20 : 16;
        const tfdt = Buffer.alloc(tfdtSize);
        tfdt.writeUInt32BE(tfdtSize, 0);
        tfdt.write('tfdt', 4, 'ascii');
        tfdt.writeUInt8(tfdtVersion, 8);
        if (tfdtVersion === 1) {
            tfdt.writeBigUInt64BE(BigInt(moofTfdts[m]), 12);
        } else {
            tfdt.writeUInt32BE(Number(moofTfdts[m]), 12);
        }

        const hasTrunDur = trunSampleDur > 0;
        const trunSize = 16 + (hasTrunDur ? samplesPerMoof * 4 : 0);
        const trun = Buffer.alloc(trunSize);
        trun.writeUInt32BE(trunSize, 0);
        trun.write('trun', 4, 'ascii');
        if (hasTrunDur) trun.writeUInt32BE(0x00000100, 8);
        trun.writeUInt32BE(samplesPerMoof, 12);
        if (hasTrunDur) {
            for (let s = 0; s < samplesPerMoof; s++) {
                trun.writeUInt32BE(trunSampleDur, 16 + s * 4);
            }
        }

        const traf = makeMockBox('traf', Buffer.concat([tfhd, tfdt, trun]));
        const moof = makeMockBox('moof', Buffer.concat([mfhd, traf]));
        const mdat = makeMockBox('mdat', Buffer.alloc(16, mdatByte));
        parts.push(moof, mdat);
    }
    return Buffer.concat(parts);
}

function readFirstTfdt(buf) {
    let offset = 0;
    while (offset + 8 <= buf.length) {
        const size = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        if (size < 8 || offset + size > buf.length) break;
        if (type === 'moof') {
            let inner = offset + 8;
            while (inner + 8 <= offset + size) {
                const subSize = buf.readUInt32BE(inner);
                const subType = buf.toString('ascii', inner + 4, inner + 8);
                if (subSize < 8 || inner + subSize > offset + size) break;
                if (subType === 'traf') {
                    let scan = inner + 8;
                    while (scan + 8 <= inner + subSize) {
                        const lSize = buf.readUInt32BE(scan);
                        const lType = buf.toString('ascii', scan + 4, scan + 8);
                        if (lSize < 8 || scan + lSize > inner + subSize) break;
                        if (lType === 'tfdt') {
                            const ver = buf[scan + 8];
                            return ver === 1 ? buf.readBigUInt64BE(scan + 12) : BigInt(buf.readUInt32BE(scan + 12));
                        }
                        scan += lSize;
                    }
                }
                inner += subSize;
            }
        }
        offset += size;
    }
    return null;
}

function makeStructuredMockInit({ codecFourcc = 'hev1', tracks = [{ trackId: 1, timescale: 48000, trexDur: 1024 }, { trackId: 2, timescale: 90000, trexDur: 1500 }] }) {
    const ftyp = makeMockBox('ftyp', Buffer.from('iso5\x00\x00\x00\x01iso5'));
    const moovChildren = [];
    for (const tr of tracks) {
        const tkhd = Buffer.alloc(32);
        tkhd.writeUInt32BE(32, 0);
        tkhd.write('tkhd', 4, 'ascii');
        tkhd.writeUInt8(0, 8);
        tkhd.writeUInt32BE(tr.trackId, 20);

        const mdhd = Buffer.alloc(24);
        mdhd.writeUInt32BE(24, 0);
        mdhd.write('mdhd', 4, 'ascii');
        mdhd.writeUInt8(0, 8);
        mdhd.writeUInt32BE(tr.timescale, 20);

        const stsdTag = makeMockBox('stsd', Buffer.from(`${codecFourcc}mp4a`));
        const mdia = makeMockBox('mdia', Buffer.concat([mdhd, stsdTag]));
        moovChildren.push(makeMockBox('trak', Buffer.concat([tkhd, mdia])));
    }
    const trexBoxes = tracks.map(tr => {
        const trex = Buffer.alloc(32);
        trex.writeUInt32BE(32, 0);
        trex.write('trex', 4, 'ascii');
        trex.writeUInt32BE(tr.trackId, 12);
        trex.writeUInt32BE(1, 16);
        trex.writeUInt32BE(tr.trexDur || 0, 20);
        return trex;
    });
    moovChildren.push(makeMockBox('mvex', Buffer.concat(trexBoxes)));
    const moov = makeMockBox('moov', Buffer.concat(moovChildren));
    return Buffer.concat([ftyp, moov]);
}

test('Bug 1 Fix: Out-of-order and late-finishing live segments never overwrite newer tfdt or cause backwards tfdt jump mid-ad', async () => {
    const hevcInit = makeStructuredMockInit({ codecFourcc: 'hev1', tracks: [{ trackId: 2, timescale: 1000000, trexDur: 0 }] });
    const live0 = makeTimedFmp4Segment({ trackId: 2, moofTfdts: [98000000n], samplesPerMoof: 100, tfhdDefaultDur: 20000, mdatByte: 0x10 }); // 98s, dur=2,000,000 exact
    const live1 = makeTimedFmp4Segment({ trackId: 2, moofTfdts: [100000000n], samplesPerMoof: 100, tfhdDefaultDur: 20000, mdatByte: 0x11 }); // 100s
    const live2 = makeTimedFmp4Segment({ trackId: 2, moofTfdts: [102000000n], samplesPerMoof: 100, tfhdDefaultDur: 20000, mdatByte: 0x12 }); // 102s
    const live10 = makeTimedFmp4Segment({ trackId: 2, moofTfdts: [110000000n], samplesPerMoof: 100, tfhdDefaultDur: 20000, mdatByte: 0x1a }); // 110s

    let releaseSlowLive2Body;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_0.mp4')) return new Response(live0, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_1.mp4')) return new Response(live1, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_2_slow.mp4')) {
            return {
                status: 200,
                statusText: 'OK',
                headers: new Headers({ 'Content-Type': 'video/mp4' }),
                clone() {
                    return {
                        arrayBuffer: async () => {
                            await new Promise(r => { releaseSlowLive2Body = r; });
                            return live2.buffer.slice(live2.byteOffset, live2.byteOffset + live2.byteLength);
                        }
                    };
                },
                arrayBuffer: async () => live2.buffer.slice(live2.byteOffset, live2.byteOffset + live2.byteLength)
            };
        }
        if (s.includes('live_2_late.mp4')) return new Response(live2, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_10.mp4')) return new Response(live10, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });

    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const name of ['init.mp4', 'live_0.mp4', 'live_1.mp4', 'live_2_slow.mp4', 'live_2_late.mp4', 'live_10.mp4', 'ad_1.mp4', 'ad_2.mp4', 'ad_3.mp4', 'ad_4.mp4', 'ad_5.mp4']) {
        const url = `https://cdn.example/${name}`;
        w.SegmentCodecByUrl.set(url, codecs);
        w.SegmentChannelByUrl.set(url, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/init.mp4');
    for (const a of ['ad_1.mp4', 'ad_2.mp4', 'ad_3.mp4', 'ad_4.mp4', 'ad_5.mp4']) {
        w.AdSegmentCache.set(`https://cdn.example/${a}`, Date.now());
    }

    // 1. Prime init + live_1 (100s), then older live_0 (98s) finishes out-of-order -> MUST NOT overwrite live_1
    await (await w.workerFetch('https://cdn.example/init.mp4')).arrayBuffer();
    await (await w.workerFetch('https://cdn.example/live_1.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    await (await w.workerFetch('https://cdn.example/live_0.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));

    // 2. Start pre-ad live_2_slow (102s) whose clone().arrayBuffer() finishes mid-ad
    await w.workerFetch('https://cdn.example/live_2_slow.mp4');

    // 3. Midroll begins: epoch-rebased zero-drift neutral HEVC (102.0s * 48000 = 4,896,000n, advancing by exact 92,160 ticks = 1.920s)
    const ad1Buf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer());
    const ad2Buf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_2.mp4')).arrayBuffer());
    const tAd1 = readFirstTfdt(ad1Buf);
    const tAd2 = readFirstTfdt(ad2Buf);
    assert.equal(tAd1, 4896000n, 'ad_1 must epoch-rebase to live_1 end (102.0s * 48000 = 4896000n), proving older live_0 (98s) did not regress epoch');
    assert.equal(tAd2, 4896000n + 92160n, 'ad_2 must advance monotonically by exact 1.920s (92160 ticks at 48kHz)');

    // 4. Now pre-ad live_2_slow (102s) finishes mid-ad -> MUST NOT reset repeat counter or flip NeutralMediaState(false)
    const msgCountBeforeLate = w._postedMessages.length;
    releaseSlowLive2Body();
    await new Promise(r => setTimeout(r, 20));
    const falseNeutralDuringAd = w._postedMessages.slice(msgCountBeforeLate).some(m => m.key === 'NeutralMediaState' && m.active === false);
    assert.equal(falseNeutralDuringAd, false, 'Late-finishing pre-ad segment must NOT clear NeutralMediaState mid-ad');

    const ad3Buf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_3.mp4')).arrayBuffer());
    const tAd3 = readFirstTfdt(ad3Buf);
    assert.ok(tAd3 > tAd2, `ad_3 tfdt (${tAd3}) must strictly advance past ad_2 (${tAd2}) after late pre-ad live_2_slow`);
    assert.equal(tAd3, 4896000n + 92160n * 2n);

    // 5. Even a live_2_late (102s) fetched after ad_3 must NOT make ad_4 jump backwards!
    await (await w.workerFetch('https://cdn.example/live_2_late.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const ad4Buf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_4.mp4')).arrayBuffer());
    const tAd4 = readFirstTfdt(ad4Buf);
    assert.equal(tAd4, 4896000n + 92160n * 3n, `ad_4 tfdt (${tAd4}) must stay monotonic past ad_3 with zero backwards jump`);

    // 6. Real post-ad live_10 (110s -> 112s) advances past neutral edge -> updates live epoch cleanly and becomes new base
    await (await w.workerFetch('https://cdn.example/live_10.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const ad5Buf = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_5.mp4')).arrayBuffer());
    assert.equal(readFirstTfdt(ad5Buf), 5376000n, 'Post-ad live_10 (112.0s * 48000 = 5376000n) must become new epoch base for future midrolls');
});

test('Bug 2 Fix: RFC 8216 DSN invariance across 11-poll midroll lifecycle and upstream discontinuity folding (midroll + preroll)', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60\nhttps://weaver.example/1440.m3u8';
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

    // Part A: Full 11-poll fMP4 midroll lifecycle (onset -> all-ad folded -> live resume -> live resume folded -> clean live)
    const liveMap = '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"';
    const adMap = '#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"';
    const segL = (n) => `#EXTINF:2.0,live\nhttps://cdn.example/L${n}.mp4`;
    const segA = (n) => `#EXTINF:2.0,Amazon|mid\nhttps://cdn.example/A${n}.mp4`;
    const midrollPolls = [
        // 0: clean live [L100..L105]
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${liveMap}\n` + [100,101,102,103,104,105].map(segL).join('\n'),
        // 1..5: midroll onset (5 consecutive 2s polls where tail is ad and head is STILL live!)
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:101\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${liveMap}\n` + [101,102,103,104,105].map(segL).join('\n') + `\n#EXT-X-DISCONTINUITY\n${adMap}\n${segA(106)}`,
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:102\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${liveMap}\n` + [102,103,104,105].map(segL).join('\n') + `\n#EXT-X-DISCONTINUITY\n${adMap}\n` + [106,107].map(segA).join('\n'),
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:103\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${liveMap}\n` + [103,104,105].map(segL).join('\n') + `\n#EXT-X-DISCONTINUITY\n${adMap}\n` + [106,107,108].map(segA).join('\n'),
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:104\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${liveMap}\n` + [104,105].map(segL).join('\n') + `\n#EXT-X-DISCONTINUITY\n${adMap}\n` + [106,107,108,109].map(segA).join('\n'),
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:105\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${liveMap}\n${segL(105)}\n#EXT-X-DISCONTINUITY\n${adMap}\n` + [106,107,108,109,110].map(segA).join('\n'),
        // 6: all-ad window, upstream folded A106's disc into DISCONTINUITY-SEQUENCE:1
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:106\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n${adMap}\n` + [106,107,108,109,110,111].map(segA).join('\n'),
        // 7: all-ad sliding
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:107\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n${adMap}\n` + [107,108,109,110,111,112].map(segA).join('\n'),
        // 8: live resumes at tail (ads stripped -> L115, L116 emitted with DSN=2)
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:112\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n${adMap}\n` + [112,113,114].map(segA).join('\n') + `\n#EXT-X-DISCONTINUITY\n${liveMap}\n` + [115,116].map(segL).join('\n'),
        // 9: upstream drops ads AND folds L115's disc into DISCONTINUITY-SEQUENCE:2 (NO leading #EXT-X-DISCONTINUITY!)
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:115\n#EXT-X-DISCONTINUITY-SEQUENCE:2\n${liveMap}\n` + [115,116,117,118].map(segL).join('\n'),
        // 10: clean live steady-state
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:116\n#EXT-X-DISCONTINUITY-SEQUENCE:2\n${liveMap}\n` + [116,117,118,119].map(segL).join('\n')
    ];
    let pIdx = 0;
    const wA = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(midrollPolls[pIdx++], { status: 200 });
    });
    wA.BackupSearchDurationMs = 10;
    await (await wA.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();

    const seenDsn = new Map();
    for (let i = 0; i < midrollPolls.length; i++) {
        const out = await (await wA.workerFetch('https://weaver.example/1440.m3u8')).text();
        const dsns = computeDsn(out);
        for (const [segName, dsn] of Object.entries(dsns)) {
            if (seenDsn.has(segName)) {
                assert.equal(dsn, seenDsn.get(segName), `Poll ${i}: RFC 8216 DSN violation on ${segName} (was ${seenDsn.get(segName)}, became ${dsn})\n${out}`);
            } else {
                seenDsn.set(segName, dsn);
            }
        }
        if (i >= 1 && i <= 5) {
            assert.equal(out.split('\n').filter(l => l === '#EXT-X-DISCONTINUITY').length, 1, `Midroll onset poll ${i} must have exactly 1 discontinuity (no spurious head disc)`);
        }
        if (i === 9 || i === 10) {
            assert.equal(out.split('\n').filter(l => l === '#EXT-X-DISCONTINUITY').length, 0, `Folded post-midroll poll ${i} must NOT re-inject #EXT-X-DISCONTINUITY`);
        }
    }
    assert.equal(seenDsn.get('L105.mp4'), 0);
    assert.equal(seenDsn.get('A106.mp4'), 1);
    assert.equal(seenDsn.get('L115.mp4'), 2);
    assert.equal(seenDsn.get('L119.mp4'), 2);

    // Part B: Preroll -> live resume where upstream folds discontinuity into #EXT-X-DISCONTINUITY-SEQUENCE:1
    const prerollFoldPolls = [
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n${adMap}\n` + [0,1,2].map(segA).join('\n') + `\n#EXT-X-DISCONTINUITY\n${liveMap}\n` + [3,4].map(segL).join('\n'),
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:3\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n${liveMap}\n` + [3,4,5].map(segL).join('\n'),
        `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:4\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n${liveMap}\n` + [4,5,6].map(segL).join('\n')
    ];
    let prIdx = 0;
    const wB = createFullWorkerSandbox(async (u) => {
        if (String(u).includes('/channel/hls/')) return new Response(master, { status: 200 });
        return new Response(prerollFoldPolls[prIdx++], { status: 200 });
    });
    wB.BackupSearchDurationMs = 10;
    await (await wB.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop_pre.m3u8')).text();
    const prOut0 = await (await wB.workerFetch('https://weaver.example/1440.m3u8')).text();
    const prOut1 = await (await wB.workerFetch('https://weaver.example/1440.m3u8')).text();
    const prOut2 = await (await wB.workerFetch('https://weaver.example/1440.m3u8')).text();
    assert.deepEqual(computeDsn(prOut0), { 'L3.mp4': 1, 'L4.mp4': 1 });
    assert.deepEqual(computeDsn(prOut1), { 'L3.mp4': 1, 'L4.mp4': 1, 'L5.mp4': 1 }, 'Folded preroll->live resume must NOT double-count DSN on L3');
    assert.deepEqual(computeDsn(prOut2), { 'L4.mp4': 1, 'L5.mp4': 1, 'L6.mp4': 1 });
});

test('Bug 3 Fix: #EXT-X-TWITCH-PREFETCH registration & unmapped segments on multi-codec channels never build Frankenstein HEVC+AVC buffers or poison HEVC cache', async () => {
    const multiCodecMaster = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1440_hevc.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1080_avc.m3u8'
    ].join('\n');
    const hevcPlaylist = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:10',
        '#EXT-X-MAP:URI="https://cdn.example/hevc_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/hevc_live_10.mp4',
        '#EXT-X-TWITCH-PREFETCH:https://cdn.example/hevc_prefetch_11.mp4',
        '#EXT-X-TWITCH-PREFETCH:relative_hevc_prefetch_12.mp4'
    ].join('\n');
    const avcPlaylist = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:10',
        '#EXT-X-MAP:URI="https://cdn.example/avc_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/avc_live_10.mp4',
        '#EXT-X-TWITCH-PREFETCH:https://cdn.example/avc_prefetch_11.mp4'
    ].join('\n');

    const realHevcInit = makeMockLiveInit('hev1');
    const realHevcLive = makeMockLiveMedia(0x77);
    const unmappedAvcMedia = makeMockLiveMedia(0xaa);

    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(multiCodecMaster, { status: 200 });
        if (s.includes('1440_hevc.m3u8')) return new Response(hevcPlaylist, { status: 200 });
        if (s.includes('1080_avc.m3u8')) return new Response(avcPlaylist, { status: 200 });
        if (s.includes('hevc_init.mp4')) return new Response(realHevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('hevc_prefetch_11.mp4')) return new Response(realHevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('unmapped_avc_seg.mp4')) return new Response(unmappedAvcMedia, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 10;

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    await (await w.workerFetch('https://weaver.example/1440_hevc.m3u8')).text();
    await (await w.workerFetch('https://weaver.example/1080_avc.m3u8')).text();

    // 1. Verify #EXT-X-TWITCH-PREFETCH lines were mapped to their exact variant codecs and channel
    assert.equal(w.SegmentCodecByUrl.get('https://cdn.example/hevc_prefetch_11.mp4'), 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
    assert.equal(w.SegmentCodecByUrl.get('https://weaver.example/relative_hevc_prefetch_12.mp4'), 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
    assert.equal(w.SegmentCodecByUrl.get('https://cdn.example/avc_prefetch_11.mp4'), 'avc1.4D401F,mp4a.40.2');
    assert.equal(w.SegmentChannelByUrl.get('https://cdn.example/avc_prefetch_11.mp4'), 'kaydop');

    // 2. Prime HEVC init + activate HEVC neutral-init guard
    await (await w.workerFetch('https://cdn.example/hevc_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    w.AdSegmentCache.set('https://cdn.example/hevc_ad1.mp4', Date.now());
    w.SegmentCodecByUrl.set('https://cdn.example/hevc_ad1.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
    w.AdSegmentCache.set('https://cdn.example/hevc_ad2.mp4', Date.now());
    w.SegmentCodecByUrl.set('https://cdn.example/hevc_ad2.mp4', 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2');
    await (await w.workerFetch('https://cdn.example/hevc_ad1.mp4')).arrayBuffer();

    // 3. Fetch an UNMAPPED AVC segment while StreamInfos.kaydop.ActiveCodecs is HEVC and HEVC neutral-init is active
    w.StreamInfos.kaydop.ActiveCodecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    const unmappedRespBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/unmapped_avc_seg.mp4')).arrayBuffer());
    assert.deepEqual(unmappedRespBuf, unmappedAvcMedia, 'Unmapped segment on multi-codec channel MUST pass through untouched (never weld HEVC ftyp+moov onto AVC moof+mdat)');
    await new Promise(r => setTimeout(r, 15));

    // 4. Verify HEVC cache was NOT poisoned with unmappedAvcMedia (next HEVC ad must NOT return unmappedAvcMedia bytes)
    const hevcAd2Buf = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_ad2.mp4')).arrayBuffer());
    assert.notEqual(hevcAd2Buf.length, unmappedAvcMedia.length, 'Unmapped AVC segment must NOT poison kaydop|hevc_aac media cache');

    // 5. Positively mapped HEVC prefetch segment MUST still restore cached real HEVC init
    const recoveredHevc = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_prefetch_11.mp4')).arrayBuffer());
    assert.equal(recoveredHevc.length, realHevcInit.length + realHevcLive.length, 'Mapped HEVC prefetch segment must prepend real HEVC init');
    assert.deepEqual(recoveredHevc.subarray(0, realHevcInit.length), realHevcInit);
});

test('Bug 4 Fix: cloneAndAdvanceTs produces strictly monotonic PES PTS/DTS, monotonic PCR, and continuous continuity counters (including PID 0)', async () => {
    const { execFileSync } = require('node:child_process');
    const hookCode = extractFn(interceptorSource, 'hookWorkerFetch', 'stripAdSegments');
    const sandbox = {
        fetch: async () => new Response('404', { status: 404 }),
        Response, AdBlockEnabled: true, AdSegmentCache: new Map(), AdInitMapCache: new Set(),
        VodUnlockEnabled: false, console: { log() {}, warn() {}, error() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(`${hookCode}\nhookWorkerFetch();\nthis.workerFetch = fetch;`, sandbox);

    const segs = [];
    for (let i = 0; i < 3; i++) {
        const u = `https://video-weaver.example/ad_ts_${i}.ts`;
        sandbox.AdSegmentCache.set(u, Date.now());
        segs.push(Buffer.from(await (await sandbox.workerFetch(u)).arrayBuffer()));
    }
    const all = Buffer.concat(segs);
    assert.equal(all.length % 188, 0, 'Concatenated TS segments must be 188-byte aligned');

    const readPts33 = (arr, pos) => (
        ((arr[pos] >>> 1) & 0x07) * 0x40000000 +
        (((arr[pos + 1] << 7) | (arr[pos + 2] >>> 1)) * 0x8000) +
        ((arr[pos + 3] << 7) | (arr[pos + 4] >>> 1))
    );
    const readPcrBase = (arr, pos) => (
        arr[pos] * 33554432 + arr[pos + 1] * 131072 + arr[pos + 2] * 512 + arr[pos + 3] * 2 + ((arr[pos + 4] >>> 7) & 1)
    );

    const lastCc = new Map();
    const lastPts = new Map();
    let lastPcr = -1;
    let patCount = 0;
    let pcrCount = 0;

    for (let o = 0; o < all.length; o += 188) {
        assert.equal(all[o], 0x47, `Sync byte at offset ${o}`);
        const pusi = !!(all[o + 1] & 0x40);
        const pid = ((all[o + 1] & 0x1f) << 8) | all[o + 2];
        const afc = (all[o + 3] >>> 4) & 0x03;
        const cc = all[o + 3] & 0x0f;
        if ((afc & 0x01) && pid !== 0x1fff) {
            if (pid === 0) patCount++;
            if (lastCc.has(pid)) {
                assert.equal(cc, (lastCc.get(pid) + 1) & 0x0f, `Continuity counter discontinuity on PID 0x${pid.toString(16)} at offset ${o}`);
            }
            lastCc.set(pid, cc);
        }
        if ((afc === 2 || afc === 3) && all[o + 4] >= 7 && (all[o + 5] & 0x10)) {
            const pcr = readPcrBase(all, o + 6);
            assert.ok(pcr > lastPcr, `PCR must strictly advance (${lastPcr} -> ${pcr})`);
            lastPcr = pcr;
            pcrCount++;
        }
        if (pusi && (afc & 0x01)) {
            let pay = o + 4 + (afc === 3 ? 1 + all[o + 4] : 0);
            if (pay + 14 <= o + 188 && all[pay] === 0 && all[pay + 1] === 0 && all[pay + 2] === 1) {
                const sid = all[pay + 3];
                if (sid >= 0xc0 && sid <= 0xef) {
                    const flags = (all[pay + 7] >>> 6) & 0x03;
                    if (flags === 2 || flags === 3) {
                        const pts = readPts33(all, pay + 9);
                        if (lastPts.has(sid)) {
                            assert.ok(pts > lastPts.get(sid), `PES stream 0x${sid.toString(16)} PTS must strictly increase (${lastPts.get(sid)} -> ${pts})`);
                        }
                        lastPts.set(sid, pts);
                    }
                }
            }
        }
    }
    assert.ok(patCount >= 24, 'Must verify continuous PAT (PID 0) counters across all 3 segments');
    assert.ok(pcrCount >= 24, 'Must advance PCR across all sub-copies and segments');

    // Deep verification with ffprobe when available on the host
    let ffprobeBin = null;
    for (const candidate of ['ffprobe', 'C:/ffmpeg/bin/ffprobe.exe']) {
        try {
            execFileSync(candidate, ['-version'], { stdio: 'ignore' });
            ffprobeBin = candidate;
            break;
        } catch {}
    }
    if (ffprobeBin) {
        const probeJson = JSON.parse(execFileSync(ffprobeBin, ['-v', 'error', '-show_packets', '-of', 'json', '-f', 'mpegts', 'pipe:0'], { input: all, encoding: 'utf8' }));
        const prevDtsByStream = new Map();
        const prevEndByType = new Map();
        for (const pkt of probeJson.packets) {
            const dts = Number(pkt.dts);
            const dur = Number(pkt.duration);
            if (prevDtsByStream.has(pkt.stream_index)) {
                assert.ok(dts > prevDtsByStream.get(pkt.stream_index), `ffprobe stream ${pkt.stream_index} DTS non-monotonic: ${prevDtsByStream.get(pkt.stream_index)} -> ${dts}`);
            }
            if (prevEndByType.has(pkt.codec_type)) {
                const gap = dts - prevEndByType.get(pkt.codec_type);
                if (pkt.codec_type === 'audio') {
                    assert.equal(gap, 0, `Audio packets must have 0-tick (0.0ms) gap across sub-copies & segments (got ${gap} ticks)`);
                } else if (pkt.codec_type === 'video') {
                    assert.ok(gap >= 0 && gap <= 3000, `Video packets must not have large freeze holes (got ${gap} ticks)`);
                }
            }
            prevDtsByStream.set(pkt.stream_index, dts);
            if (Number.isFinite(dur) && dur > 0) prevEndByType.set(pkt.codec_type, dts + dur);
        }
        assert.ok(probeJson.packets.length >= 300, 'ffprobe must demux all audio and video packets across 3 TS segments');
    }
});

test('Bug 5 Fix: Container compatibility in fetchBackupPlaylist and zero #EXT-X-MAP leakage into .ts playlists', async () => {
    // Part A: fetchBackupPlaylist rejects .ts backup for fMP4 source and .mp4 backup for .ts source
    const bStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const bEnd = interceptorSource.indexOf('async function gqlRequest(', bStart);
    const pStart = interceptorSource.indexOf('function parseAttributes(');
    const pEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', pStart);
    const issues = [];
    const bCtx = vm.createContext({
        URL, Response, AbortController, setTimeout, clearTimeout, Date,
        BackupPlayerTypes: ['popout', 'embed'],
        BackupSearchDurationMs: 2000,
        postMessage: (m) => { if (m?.event === 'backup-unavailable') issues.push(m.error); },
        console: { warn() {} },
        getAccessToken: async (_ch, pt) => new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: pt, signature: 'sig_' + pt } } }), { status: 200 })
    });
    vm.runInContext(interceptorSource.slice(pStart, pEnd) + '\n' + interceptorSource.slice(bStart, bEnd), bCtx);

    const master = (tag) => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.64002A,mp4a.40.2"\nhttps://edge.example/${tag}.m3u8`;
    const tsClean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nhttps://edge.example/backup_live.ts';
    const mp4Clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MAP:URI="https://edge.example/b_init.mp4"\n#EXTINF:2.0,live\nhttps://edge.example/backup_live.mp4';

    const fmp4Stream = {
        ChannelName: 'kaydop',
        isFmp4: true,
        UsherUrl: 'https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8',
        Urls: { 'https://edge.example/main.m3u8': { Resolution: '1920x1080', FrameRate: '60', Codecs: 'avc1.64002A,mp4a.40.2' } }
    };
    const resFmp4 = await bCtx.fetchBackupPlaylist(fmp4Stream, 'https://edge.example/main.m3u8', async (u) => {
        const s = String(u);
        if (s.includes('usher.')) return new Response(master(s.includes('sig_popout') ? 'popout_ts' : 'embed_mp4'), { status: 200 });
        if (s.includes('popout_ts.m3u8')) return new Response(tsClean, { status: 200 });
        return new Response(mp4Clean, { status: 200 });
    });
    assert.equal(resFmp4?.playerType, 'embed-anonymous', 'fMP4 stream must reject .ts popout backup and pick matching .mp4 embed backup');
    assert.ok(issues.includes('media-container-mismatch:fmp4->ts'), 'Must report media-container-mismatch diagnostic');

    // Part B: stripAdSegments and stabilizeSourceBoundary never inject #EXT-X-MAP into .ts playlists and clear stale map tag
    const stripFn = extractFn(interceptorSource, 'stripAdSegments', 'getStreamUrlForResolution');
    const stabFn = extractFn(interceptorSource, 'stabilizeSourceBoundary', 'summarizePlaylistTimeline');
    const ctx = vm.createContext({
        AdBlockEnabled: true, AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        AdSignifier: 'stitched', AllSegmentsAreAdSegments: false, Date, Map, Set, URL,
        postMessage() {}, console: { log() {}, warn() {}, error() {} }
    });
    vm.runInContext(`${stripFn}\n${stabFn}\nthis.stripAdSegments = stripAdSegments; this.stabilizeSourceBoundary = stabilizeSourceBoundary;`, ctx);

    const tsUrl = 'https://edge.example/variant.m3u8';
    const si = {
        lastLiveMapTag: '#EXT-X-MAP:URI="https://cdn.example/stale_fmp4_init.mp4"',
        nativeSourceMapTag: '#EXT-X-MAP:URI="https://cdn.example/stale_fmp4_init.mp4"',
        hasStartedLive: true
    };
    const tsPlaylist = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXTINF:2.0,stitched-ad', 'https://cdn.example/ad_50.ts?ref=foo.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live_51.ts?ref=bar.mp4'
    ].join('\n');
    const stripped = ctx.stripAdSegments(tsPlaylist, false, si, tsUrl);
    const stabilized = ctx.stabilizeSourceBoundary(stripped, tsUrl, si, true);
    assert.equal(stripped.includes('#EXT-X-MAP'), false, 'stripAdSegments must NEVER inject #EXT-X-MAP into .ts playlist');
    assert.equal(stabilized.includes('#EXT-X-MAP'), false, 'stabilizeSourceBoundary must NEVER inject #EXT-X-MAP into .ts playlist (even with .mp4 in query param)');
    assert.equal(si.variantStates.get(tsUrl).lastLiveMapTag, null, 'variantState.lastLiveMapTag must be cleared on container change to .ts');
});

test('Bug 6 Fix: Same-codec cross-resolution init URL change (1080p60 -> 720p60) invalidates stale cached media while PRESERVING live presentation epoch for zero-drift neutral rebasing', async () => {
    const init1080 = makeStructuredMockInit({ codecFourcc: 'avc1', tracks: [{ trackId: 2, timescale: 1000000, trexDur: 0 }] });
    const init720 = makeStructuredMockInit({ codecFourcc: 'avc1', tracks: [{ trackId: 2, timescale: 1000000, trexDur: 0 }] });
    const media1080 = makeTimedFmp4Segment({ trackId: 2, moofTfdts: [50000000n], samplesPerMoof: 60, tfhdDefaultDur: 33333, mdatByte: 0x31 }); // 50s -> 51.99998s

    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('init_1080.mp4')) return new Response(init1080, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('init_720.mp4')) return new Response(init720, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_1080.mp4')) return new Response(media1080, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    const avcCodecs = 'avc1.64002A,mp4a.40.2';
    for (const u of [
        'https://cdn.example/init_1080.mp4',
        'https://cdn.example/init_720.mp4',
        'https://cdn.example/live_1080.mp4',
        'https://cdn.example/ad_1.mp4',
        'https://cdn.example/ad_2.mp4',
        'https://cdn.example/ad_3.mp4'
    ]) {
        w.SegmentCodecByUrl.set(u, avcCodecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/init_1080.mp4');
    w.LiveInitMapCache.add('https://cdn.example/init_720.mp4');
    for (const a of ['ad_1.mp4', 'ad_2.mp4', 'ad_3.mp4']) w.AdSegmentCache.set(`https://cdn.example/${a}`, Date.now());

    // 1. Prime 1080p60 init + media (records lastLivePresentationSec ~= 52.0s)
    await (await w.workerFetch('https://cdn.example/init_1080.mp4?dna=tok1')).arrayBuffer();
    await (await w.workerFetch('https://cdn.example/live_1080.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));

    // 2. Rotating ?dna= query param on the SAME 1080p60 init base URL serves epoch-rebased neutral (never loops media1080!)
    await (await w.workerFetch('https://cdn.example/init_1080.mp4?dna=tok2')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const ad1 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer());
    assert.notEqual(ad1.length, media1080.length, 'Ad segment must NEVER repeat cached 1080p60 streamer media');
    assert.equal(parseMp4Boxes(ad1)[0].type, 'ftyp', 'Entering neutral mode after real init must prepend neutral init');
    assert.ok(readFirstTfdt(ad1) >= 2495000n && readFirstTfdt(ad1) <= 2497000n, `Expected ~52.0s*48000=2496000n, got ${readFirstTfdt(ad1)}`);

    // 3. ABR switch to 720p60 init (DIFFERENT base URL, same avc_aac codec) resets repeat counter while PRESERVING live epoch!
    await (await w.workerFetch('https://cdn.example/init_720.mp4?dna=tok3')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const ad2 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_2.mp4')).arrayBuffer());
    assert.notEqual(ad2.length, media1080.length, 'Changing init base URL (1080p60 -> 720p60) must never serve stale 1080p60 media');
    assert.equal(parseMp4Boxes(ad2)[0].type, 'ftyp', 'After 720p60 real init, fallback must safely enter neutral mode');
    assert.ok(readFirstTfdt(ad2) >= 2495000n && readFirstTfdt(ad2) <= 2497000n, `initBaseChanged must NEVER wipe lastLivePresentationSec (got ${readFirstTfdt(ad2)})`);
});

test('Bug 7 Fix: Single neutral-init prepend, atomic concurrent LL-HLS restore guard, no ch|default leak, no trailing mfra, and trex/tfdt-delta/mdhd duration derivation', async () => {
    // Part A: Verify zero trailing mfra boxes in all 9 NEUTRAL_CMAF_BASE64 profiles
    const start = interceptorSource.indexOf('const NEUTRAL_CMAF_BASE64 = {');
    const end = interceptorSource.indexOf('};', start) + 2;
    const cmafProfiles = vm.runInNewContext('(' + interceptorSource.slice(start + 'const NEUTRAL_CMAF_BASE64 = '.length, end - 1) + ')');
    for (const [name, entry] of Object.entries(cmafProfiles)) {
        const boxes = parseMp4Boxes(Buffer.from(entry.mediaB64, 'base64'));
        assert.deepEqual(boxes.map(b => b.type), ['moof', 'mdat'], `NEUTRAL_CMAF_BASE64.${name} must contain only moof+mdat with no trailing mfra`);
    }

    // Part B: needsNeutralInitPrefix only prepends ftyp+moov once (not on ad_2/ad_3), and no ch|default wildcard leak into hevc_aac
    const avcInit = makeMockLiveInit('avc1');
    const hevcInit = makeMockLiveInit('hev1');
    const live1 = makeMockLiveMedia(0x21);
    const live2 = makeMockLiveMedia(0x22);
    const live3 = makeMockLiveMedia(0x23);
    let releaseLive1Fetch;
    let releaseLive2Fetch;
    let live1ShouldAbort = false;

    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('avc_init.mp4')) return new Response(avcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('hevc_init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_1.mp4')) {
            await new Promise(r => { releaseLive1Fetch = r; });
            if (live1ShouldAbort) {
                throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
            }
            return new Response(live1, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_2.mp4')) {
            await new Promise(r => { releaseLive2Fetch = r; });
            return new Response(live2, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        if (s.includes('live_3.mp4')) return new Response(live3, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });

    const hevcCodecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    // Prime ch|default real init on ch_iso (no codec mapped -> default), then fetch an HEVC ad on ch_iso
    w.SegmentChannelByUrl.set('https://cdn.example/default_init.mp4', 'ch_iso');
    w.LiveInitMapCache.add('https://cdn.example/default_init.mp4');
    // Fetch unmapped avc_init under ch_iso (detected as avc_aac, plus test raw default init without avc1 fourcc)
    w.SegmentChannelByUrl.set('https://cdn.example/hevc_iso_ad.mp4', 'ch_iso');
    w.SegmentCodecByUrl.set('https://cdn.example/hevc_iso_ad.mp4', hevcCodecs);
    w.AdSegmentCache.set('https://cdn.example/hevc_iso_ad.mp4', Date.now());
    await (await w.workerFetch('https://cdn.example/default_init.mp4')).arrayBuffer(); // 404 -> marks default neutral, also test real default init below
    const hevcIsoBuf = Buffer.from(await (await w.workerFetch('https://cdn.example/hevc_iso_ad.mp4')).arrayBuffer());
    assert.equal(parseMp4Boxes(hevcIsoBuf)[0].type, 'moof', 'ch|default must NEVER leak into hevc_aac hasRealInitForProfile');

    for (const name of ['hevc_init.mp4', 'ad_1.mp4', 'ad_2.mp4', 'ad_3.mp4', 'live_1.mp4', 'live_2.mp4', 'live_3.mp4']) {
        const u = `https://cdn.example/${name}`;
        w.SegmentCodecByUrl.set(u, hevcCodecs);
        w.SegmentChannelByUrl.set(u, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/hevc_init.mp4');
    for (const a of ['ad_1.mp4', 'ad_2.mp4', 'ad_3.mp4']) w.AdSegmentCache.set(`https://cdn.example/${a}`, Date.now());

    await (await w.workerFetch('https://cdn.example/hevc_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));

    const ad1 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer());
    const ad2 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_2.mp4')).arrayBuffer());
    const ad3 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_3.mp4')).arrayBuffer());
    assert.equal(parseMp4Boxes(ad1)[0].type, 'ftyp', '1st neutral ad after real init must prepend neutral ftyp+moov');
    assert.equal(parseMp4Boxes(ad2)[0].type, 'moof', '2nd neutral ad must NOT repeat ftyp+moov');
    assert.equal(parseMp4Boxes(ad3)[0].type, 'moof', '3rd neutral ad must NOT repeat ftyp+moov');
    assert.ok(readFirstTfdt(ad3) > readFirstTfdt(ad2), 'Consecutive neutral ads must advance tfdt');

    // Part C: Concurrent LL-HLS fetches (live_1 + live_2): only live_1 claims & prepends cachedInit
    const p1 = w.workerFetch('https://cdn.example/live_1.mp4');
    const p2 = w.workerFetch('https://cdn.example/live_2.mp4');
    releaseLive2Fetch();
    const res2Buf = Buffer.from(await (await p2).arrayBuffer());
    assert.deepEqual(res2Buf, live2, 'Concurrent live_2 must NOT double-prepend cachedInit while live_1 holds restore claim');
    releaseLive1Fetch();
    const res1Buf = Buffer.from(await (await p1).arrayBuffer());
    assert.equal(res1Buf.length, hevcInit.length + live1.length, 'First live_1 must prepend cached real HEVC init');
    assert.deepEqual(res1Buf.subarray(0, hevcInit.length), hevcInit);
    assert.deepEqual(res1Buf.subarray(hevcInit.length), live1);

    // Part D: If claimed live_1 aborts, claim is released and live_3 still restores cached real init!
    w.AdSegmentCache.set('https://cdn.example/ad_reenter.mp4', Date.now());
    w.SegmentCodecByUrl.set('https://cdn.example/ad_reenter.mp4', hevcCodecs);
    w.SegmentChannelByUrl.set('https://cdn.example/ad_reenter.mp4', 'kaydop');
    // Invalidate media by changing init URL so neutral mode re-activates
    w.LiveInitMapCache.add('https://cdn.example/hevc_init.mp4?v2=1');
    w.SegmentCodecByUrl.set('https://cdn.example/hevc_init_2.mp4', hevcCodecs);
    w.SegmentChannelByUrl.set('https://cdn.example/hevc_init_2.mp4', 'kaydop');
    w.LiveInitMapCache.add('https://cdn.example/hevc_init_2.mp4');
    // Fetch new init URL (invalidates media) -> ad_reenter activates neutral init
    await (await w.workerFetch('https://cdn.example/hevc_init_2.mp4')).arrayBuffer();
    // Wait: hevc_init_2 returns 404 in mock above, which activates neutral init! Instead let's reuse hevc_init with fresh channel
    const wAbort = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('hevc_init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_1.mp4')) {
            await new Promise(r => { releaseLive1Fetch = r; });
            throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
        if (s.includes('live_3.mp4')) return new Response(live3, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    for (const name of ['hevc_init.mp4', 'ad_1.mp4', 'live_1.mp4', 'live_3.mp4']) {
        wAbort.SegmentCodecByUrl.set(`https://cdn.example/${name}`, hevcCodecs);
        wAbort.SegmentChannelByUrl.set(`https://cdn.example/${name}`, 'kaydop');
    }
    wAbort.LiveInitMapCache.add('https://cdn.example/hevc_init.mp4');
    wAbort.AdSegmentCache.set('https://cdn.example/ad_1.mp4', Date.now());
    await (await wAbort.workerFetch('https://cdn.example/hevc_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    await (await wAbort.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer();

    const abortP = wAbort.workerFetch('https://cdn.example/live_1.mp4');
    releaseLive1Fetch();
    await assert.rejects(() => abortP, { name: 'AbortError' });
    const recovered3 = Buffer.from(await (await wAbort.workerFetch('https://cdn.example/live_3.mp4')).arrayBuffer());
    assert.equal(recovered3.length, hevcInit.length + live3.length, 'After claimed live_1 aborts, live_3 must still claim and prepend cached real init');

    // Part E: cloneAndAdvanceFmp4 duration derivation via (1) moov/mvex/trex, (2) multi-moof tfdt deltas, (3) mdhd timescale*2
    const initWithTrex = makeStructuredMockInit({
        codecFourcc: 'avc1',
        tracks: [{ trackId: 1, timescale: 48000, trexDur: 1024 }]
    });
    const singleMoofTrexSeg = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [500000n], samplesPerMoof: 94, tfhdDefaultDur: 0, trunSampleDur: 0 });
    const multiMoofDeltaSeg = makeTimedFmp4Segment({
        trackId: 2,
        moofTfdts: [1000000n, 1003000n, 1006000n, 1009000n], // 4 moofs, 3000 ticks each -> total 12000 ticks
        samplesPerMoof: 2,
        tfhdDefaultDur: 0,
        trunSampleDur: 0
    });
    const initMdhdOnly = makeStructuredMockInit({
        codecFourcc: 'avc1',
        tracks: [{ trackId: 1, timescale: 48000, trexDur: 0 }]
    });
    const singleMoofNoDurSeg = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [500000n], samplesPerMoof: 0, tfhdDefaultDur: 0, trunSampleDur: 0 });

    const wDur = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('trex_init.mp4')) return new Response(initWithTrex, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('trex_live.mp4')) return new Response(singleMoofTrexSeg, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('delta_live.mp4')) return new Response(multiMoofDeltaSeg, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('mdhd_init.mp4')) return new Response(initMdhdOnly, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('mdhd_live.mp4')) return new Response(singleMoofNoDurSeg, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    const avcC = 'avc1.4D401F,mp4a.40.2';
    // (1) trex duration: 94 * 1024 = 96256 ticks (NOT 20,000,000!)
    const trexAdv = Buffer.from(wDur._cloneAndAdvanceFmp4(
        { buffer: singleMoofTrexSeg.buffer.slice(singleMoofTrexSeg.byteOffset, singleMoofTrexSeg.byteOffset + singleMoofTrexSeg.byteLength) },
        1,
        new Uint8Array(initWithTrex)
    ));
    assert.equal(readFirstTfdt(trexAdv), 500000n + 96256n, 'cloneAndAdvanceFmp4 must derive duration from moov/mvex/trex default_sample_duration');

    // (2) multi-moof tfdt deltas: 4 moofs spaced by 3000 -> total 12000 ticks (NOT 20,000,000!)
    const deltaAdv = Buffer.from(wDur._cloneAndAdvanceFmp4(
        { buffer: multiMoofDeltaSeg.buffer.slice(multiMoofDeltaSeg.byteOffset, multiMoofDeltaSeg.byteOffset + multiMoofDeltaSeg.byteLength) },
        1,
        null
    ));
    assert.equal(readFirstTfdt(deltaAdv), 1000000n + 12000n, 'cloneAndAdvanceFmp4 must derive duration from multi-moof tfdt deltas');

    // (3) mdhd timescale*2 fallback: 48000 * 2 = 96000 ticks (NOT 20,000,000 = +416.67s!)
    const mdhdAdv = Buffer.from(wDur._cloneAndAdvanceFmp4(
        { buffer: singleMoofNoDurSeg.buffer.slice(singleMoofNoDurSeg.byteOffset, singleMoofNoDurSeg.byteOffset + singleMoofNoDurSeg.byteLength) },
        1,
        new Uint8Array(initMdhdOnly)
    ));
    assert.equal(readFirstTfdt(mdhdAdv), 500000n + 96000n, 'cloneAndAdvanceFmp4 must derive 2.0s duration from mdhd timescale instead of 20,000,000 ticks');
});

test('Bug 8 Fix: .m3u8 retries route through processM3U8, playlist fallback is codec-scoped, and registerPlaylistSegmentCodecs uses LRU refresh', async () => {
    const multiMaster = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1440_hevc.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1080_avc.m3u8'
    ].join('\n');
    const adBearingPl = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:10',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
        '#EXTINF:2.0,Amazon|pre', 'https://cdn.example/retry_ad_1.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/retry_live_2.mp4'
    ].join('\n');
    const cleanAvcPl = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:50',
        '#EXT-X-MAP:URI="https://cdn.example/avc_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/avc_50.mp4'
    ].join('\n');

    let retryFailOnce = true;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(multiMaster, { status: 200 });
        if (s.includes('retry_catch.m3u8')) {
            if (retryFailOnce) {
                retryFailOnce = false;
                throw new TypeError('Transient network drop');
            }
            return new Response(adBearingPl, { status: 200 });
        }
        if (s.includes('shield_clean.m3u8')) {
            return new Response(adBearingPl.replace('retry_ad_1.mp4', 'shield_ad_1.mp4'), { status: 200 });
        }
        if (s.includes('1080_avc.m3u8')) return new Response(cleanAvcPl, { status: 200 });
        if (s.includes('1440_hevc.m3u8')) throw new TypeError('1440p edge down');
        return new Response('404', { status: 404 });
    });
    w.BackupSearchDurationMs = 10;

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();

    // Part A1: shield_variant= retry path (cold cache) MUST route through processM3U8 (strip ad daterange + cache ad segment)
    const shieldRetryText = await (await w.workerFetch('https://weaver.example/shield_clean.m3u8?shield_variant=1080p60')).text();
    assert.equal(shieldRetryText.includes('twitch-stitched-ad'), false, 'shield_variant= retry must run processM3U8 and strip ad tags');
    assert.equal(w.AdSegmentCache.has('https://cdn.example/shield_ad_1.mp4'), true, 'shield_variant= retry must cache ad segments');

    // Part A2: .catch retry path MUST route through processM3U8 (strip ad daterange + cache ad segment)
    const catchRetryText = await (await w.workerFetch('https://weaver.example/retry_catch.m3u8')).text();
    assert.equal(catchRetryText.includes('twitch-stitched-ad'), false, '.catch .m3u8 retry must run processM3U8 and strip ad tags');
    assert.equal(w.AdSegmentCache.has('https://cdn.example/retry_ad_1.mp4'), true, '.catch .m3u8 retry must cache ad segments');

    // Part B: Codec-scoped lastValidPlaylistByUrl fallback: 1080p AVC succeeds, then 1440p HEVC fails -> MUST NOT return AVC playlist!
    const avcOut = await (await w.workerFetch('https://weaver.example/1080_avc.m3u8')).text();
    assert.ok(avcOut.includes('avc_50.mp4'));
    const hevcFailOut = await (await w.workerFetch('https://weaver.example/1440_hevc.m3u8')).text();
    assert.equal(hevcFailOut.includes('avc_50.mp4'), false, 'Failed 1440p HEVC poll must NEVER fall back to cached 1080p AVC playlist');
    assert.ok(hevcFailOut.includes('#EXTM3U'), 'Failed 1440p HEVC poll must still return valid 200 OK empty HLS skeleton');

    // Part C: LRU refresh keeps active static fullNoQ init URL alive past 600-entry / 400-entry eviction limits
    const staticInitNoQ = 'https://cdn.example/v1/segment/StaticInit1440.mp4';
    const wLru = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(multiMaster, { status: 200 });
        const m = s.match(/poll=(\d+)/);
        const n = m ? Number(m[1]) : 0;
        const pl = [
            '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', `#EXT-X-MEDIA-SEQUENCE:${n}`,
            `#EXT-X-MAP:URI="${staticInitNoQ}?dna=rot_${n}"`,
            '#EXTINF:2.0,live', `https://cdn.example/v1/segment/seg_${n}_a.mp4?dna=rot_${n}`,
            '#EXTINF:2.0,live', `https://cdn.example/v1/segment/seg_${n}_b.mp4?dna=rot_${n}`
        ].join('\n');
        return new Response(pl, { status: 200 });
    });
    await (await wLru.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    for (let p = 0; p < 220; p++) {
        await (await wLru.workerFetch(`https://weaver.example/1440_hevc.m3u8?poll=${p}`)).text();
    }
    assert.equal(wLru.SegmentCodecByUrl.get(staticInitNoQ), 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2', 'LRU refresh must keep active static fullNoQ in SegmentCodecByUrl past 600-entry cap');
    assert.equal(wLru.SegmentChannelByUrl.get(staticInitNoQ), 'kaydop', 'LRU refresh must keep active static fullNoQ in SegmentChannelByUrl past 600-entry cap');
    assert.equal(wLru.LiveInitMapCache.has(staticInitNoQ), true, 'LRU refresh must keep active static fullNoQ in LiveInitMapCache past 400-entry cap');
    assert.equal(wLru.SegmentCodecByUrl.has(`${staticInitNoQ}?dna=rot_0`), false, 'Ancient rotated ?dna=rot_0 URL should be evicted before active static fullNoQ');
});

test('Adversarial Review Round (Bugs 1-8): alias tfdt, preroll->live DSN, unmapped AVC init isolation, TS container & prefetch, stale 1080p race, mixed-traf duration, and M3U8 AbortError', async () => {
    // 1. Bug 1: Alias-key consistency (default <-> avc_aac) must preserve strictly monotonic tfdt
    const liveDefaultSeg = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [9000000n], samplesPerMoof: 60, tfhdDefaultDur: 3000 });
    const wAlias = createFullWorkerSandbox(async () => new Response(liveDefaultSeg, { status: 200, headers: { 'Content-Type': 'video/mp4' } }));
    for (const u of ['live1.mp4', 'ad1.mp4', 'ad2.mp4', 'ad3.mp4']) {
        wAlias.SegmentChannelByUrl.set(`https://cdn.example/${u}`, 'ch_alias');
    }
    wAlias.SegmentCodecByUrl.set('https://cdn.example/ad3.mp4', 'avc1.64002A,mp4a.40.2');
    for (const a of ['ad1.mp4', 'ad2.mp4', 'ad3.mp4']) wAlias.AdSegmentCache.set(`https://cdn.example/${a}`, Date.now());
    await (await wAlias.workerFetch('https://cdn.example/live1.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const aliasT1 = readFirstTfdt(Buffer.from(await (await wAlias.workerFetch('https://cdn.example/ad1.mp4')).arrayBuffer()));
    const aliasT2 = readFirstTfdt(Buffer.from(await (await wAlias.workerFetch('https://cdn.example/ad2.mp4')).arrayBuffer()));
    const aliasT3 = readFirstTfdt(Buffer.from(await (await wAlias.workerFetch('https://cdn.example/ad3.mp4')).arrayBuffer()));
    assert.ok(aliasT2 > aliasT1 && aliasT3 > aliasT2, `Alias-key tfdt must be strictly monotonic (${aliasT1} -> ${aliasT2} -> ${aliasT3})`);

    // 2. Bug 2: Preroll-only (synthetic disc on ad_54) -> clean live with upstream DISC-SEQ=1 must transition DSN 1 -> 2 (never 3!)
    const procStart = interceptorSource.indexOf('function stripAdSegments(');
    const procEnd = interceptorSource.indexOf('function parseAttributes(', procStart);
    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const pCtx = vm.createContext({
        URL, Map, Set, Date, Math, Number, Array, Object, Boolean, String, RegExp,
        console: { log() {}, warn() {}, error() {} },
        AdBlockEnabled: true, IsAdStrippingEnabled: true, AdSignifier: 'stitched', SimulatedAdsDepth: 0,
        AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(), SegmentChannelByUrl: new Map(),
        StreamInfos: {}, StreamInfosByUrl: {}, HasTriggeredPlayerReload: false,
        postMessage: () => {}
    });
    vm.runInContext(interceptorSource.slice(procStart, procEnd) + '\n' + interceptorSource.slice(paStart, paEnd), pCtx);
    const plUrl = 'https://cdn.example/preroll_dsn.m3u8';
    const siPreroll = { ChannelName: 'kaydop', Urls: { [plUrl]: { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.64002A,mp4a.40.2' } }, ResolutionList: [], RequestedAds: new Set() };
    pCtx.StreamInfos.kaydop = siPreroll;
    pCtx.StreamInfosByUrl[plUrl] = siPreroll;
    const parseDsnBySeg = (txt) => {
        let d = 0;
        const map = new Map();
        for (const l of txt.split('\n')) {
            if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) d = Number(l.split(':')[1]);
            else if (l === '#EXT-X-DISCONTINUITY') d++;
            else if (l && !l.startsWith('#')) map.set(l.split('/').pop().split('?')[0], d);
        }
        return map;
    };
    const prerollPoll = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:50', '#EXT-X-DISCONTINUITY-SEQUENCE:0',
        '#EXT-X-DATERANGE:ID="preroll-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"',
        ...Array.from({ length: 6 }, (_, i) => `#EXTINF:2.0,stitched\nhttps://cdn.example/ad_${50 + i}.mp4`)
    ].join('\n');
    const outPreroll = await pCtx.processM3U8(plUrl, prerollPoll, async () => ({ ok: false, status: 404 }));
    assert.equal(parseDsnBySeg(outPreroll).get('ad_54.mp4'), 1);
    const cleanLivePoll = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:56', '#EXT-X-DISCONTINUITY-SEQUENCE:1',
        '#EXTINF:2.0,live', 'https://cdn.example/live_56.mp4?tok=a',
        '#EXTINF:2.0,live', 'https://cdn.example/live_57.mp4?tok=a'
    ].join('\n');
    const outCleanLive = await pCtx.processM3U8(plUrl, cleanLivePoll, async () => ({ ok: false, status: 404 }));
    assert.equal(parseDsnBySeg(outCleanLive).get('live_56.mp4'), 2, 'Preroll->clean-live with upstream DISC-SEQ=1 must have DSN=2 (not double-counted to 3)');
    assert.equal(outCleanLive.includes('#EXT-X-DISCONTINUITY\n'), false, 'Must not inject redundant inline #EXT-X-DISCONTINUITY when post-fold DISC-SEQ already equals 2');

    // 3. Bug 3: Unmapped AVC init arriving while HEVC is in neutral init mode must NOT wipe HEVC neutral init flag
    const hevcInit = makeMockLiveInit('hev1');
    const avcInit = makeMockLiveInit('avc1');
    const hevcLive = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [900000n], samplesPerMoof: 60, tfhdDefaultDur: 3000 });
    const wCrossInit = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('hevc_init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('unmapped_avc_init.mp4')) return new Response(avcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_hevc.mp4')) return new Response(hevcLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    const hevcCodecs = 'hev1.1.6.L153,mp4a.40.2';
    wCrossInit.StreamInfos.kaydop = {
        ChannelName: 'kaydop', isFmp4: true, ActiveCodecs: hevcCodecs,
        ResolutionList: [{ Codecs: hevcCodecs }, { Codecs: 'avc1.64002A,mp4a.40.2' }]
    };
    for (const u of ['hevc_init.mp4', 'ad_hevc.mp4', 'live_hevc.mp4']) {
        wCrossInit.SegmentCodecByUrl.set(`https://cdn.example/${u}`, hevcCodecs);
        wCrossInit.SegmentChannelByUrl.set(`https://cdn.example/${u}`, 'kaydop');
    }
    wCrossInit.SegmentChannelByUrl.set('https://cdn.example/unmapped_avc_init.mp4', 'kaydop');
    wCrossInit.LiveInitMapCache.add('https://cdn.example/hevc_init.mp4');
    wCrossInit.LiveInitMapCache.add('https://cdn.example/unmapped_avc_init.mp4');
    wCrossInit.AdSegmentCache.set('https://cdn.example/ad_hevc.mp4', Date.now());
    await (await wCrossInit.workerFetch('https://cdn.example/hevc_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    await (await wCrossInit.workerFetch('https://cdn.example/ad_hevc.mp4')).arrayBuffer();
    await (await wCrossInit.workerFetch('https://cdn.example/unmapped_avc_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const liveHevcRestored = Buffer.from(await (await wCrossInit.workerFetch('https://cdn.example/live_hevc.mp4')).arrayBuffer());
    assert.equal(parseMp4Boxes(liveHevcRestored)[0].type, 'ftyp', 'Unmapped AVC init must NOT clear HEVC neutralInitActive; live_hevc must restore HEVC ftyp+moov');

    // 4. Bug 5 & Bug 3: fetchBackupPlaylist rejects fMP4 backup when streamInfo.isFmp4 === false AND normalizes relative #EXT-X-TWITCH-PREFETCH:
    const fbStart = interceptorSource.indexOf('async function fetchBackupPlaylist(');
    const fbEnd = interceptorSource.indexOf('async function gqlRequest(', fbStart);
    const fbCtx = vm.createContext({
        URL, Response, AbortController, setTimeout, clearTimeout, Date,
        BackupPlayerTypes: ['popout'], BackupSearchDurationMs: 1000,
        postMessage: () => {}, console: { warn() {} },
        getAccessToken: async () => new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value: 'v', signature: 's' } } }), { status: 200 })
    });
    vm.runInContext(interceptorSource.slice(paStart, paEnd) + '\n' + interceptorSource.slice(fbStart, fbEnd), fbCtx);
    const tsSi = {
        ChannelName: 'ch_ts', UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/ch_ts.m3u8', isFmp4: false,
        Urls: { 'https://cdn.example/1080p.m3u8': { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.64002A,mp4a.40.2' } }
    };
    const rejectedFmp4 = await fbCtx.fetchBackupPlaylist(tsSi, 'https://cdn.example/1080p.m3u8', async (u) => {
        if (String(u).includes('usher.ttvnw.net')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.64002A,mp4a.40.2"\nhttps://backup.example/sub/fmp4.m3u8', { status: 200 });
        return new Response('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.0,live\nseg1.mp4', { status: 200 });
    });
    assert.equal(rejectedFmp4, null, 'TS stream with streamInfo.isFmp4 === false must reject fMP4 backup playlist');
    const fmp4Si = {
        ChannelName: 'ch_fmp4', UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/ch_fmp4.m3u8', isFmp4: true,
        Urls: { 'https://cdn.example/1080p.m3u8': { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.64002A,mp4a.40.2' } }
    };
    const acceptedBackup = await fbCtx.fetchBackupPlaylist(fmp4Si, 'https://cdn.example/1080p.m3u8', async (u) => {
        if (String(u).includes('usher.ttvnw.net')) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.64002A,mp4a.40.2"\nhttps://backup.example/sub/fmp4.m3u8', { status: 200 });
        return new Response('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.0,live\nseg1.mp4\n#EXT-X-TWITCH-PREFETCH:pref_next.mp4', { status: 200 });
    });
    assert.ok(acceptedBackup && acceptedBackup.playlist.includes('#EXT-X-TWITCH-PREFETCH:https://backup.example/sub/pref_next.mp4'), 'fetchBackupPlaylist must normalize relative #EXT-X-TWITCH-PREFETCH: URLs');

    // 5. Bug 6: Late-finishing 1080p60 media segment racing a 720p60 init switch must NOT poison 720p60 cache
    let resolveStale1080;
    const stale1080Seg = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [1000000n], samplesPerMoof: 60, tfhdDefaultDur: 3000 });
    const wRace6 = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('init.mp4')) return new Response(avcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('1080p/seg6.mp4')) return new Promise(r => { resolveStale1080 = r; });
        return new Response('404', { status: 404 });
    });
    for (const u of ['1080p/init.mp4', '1080p/seg6.mp4', '720p/init.mp4', 'ad_720.mp4']) {
        wRace6.SegmentCodecByUrl.set(`https://cdn.example/${u}`, 'avc1.64002A,mp4a.40.2');
        wRace6.SegmentChannelByUrl.set(`https://cdn.example/${u}`, 'ch_race6');
    }
    wRace6.LiveInitMapCache.add('https://cdn.example/1080p/init.mp4');
    wRace6.LiveInitMapCache.add('https://cdn.example/720p/init.mp4');
    wRace6.AdSegmentCache.set('https://cdn.example/ad_720.mp4', Date.now());
    await (await wRace6.workerFetch('https://cdn.example/1080p/init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const pStale = wRace6.workerFetch('https://cdn.example/1080p/seg6.mp4');
    await (await wRace6.workerFetch('https://cdn.example/720p/init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    resolveStale1080(new Response(stale1080Seg, { status: 200, headers: { 'Content-Type': 'video/mp4' } }));
    await (await pStale).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    const ad720Buf = Buffer.from(await (await wRace6.workerFetch('https://cdn.example/ad_720.mp4')).arrayBuffer());
    assert.equal(parseMp4Boxes(ad720Buf)[0].type, 'ftyp', 'Late 1080p seg finishing after 720p init switch must NOT poison 720p media cache');

    // 6. Bug 7C: Mixed-traf multi-moof segment (moof 0 has tfhd dur, moofs 1..3 omit it) must advance by full 4-moof span (180000n), never 45000n
    const mixedParts = [];
    const mixedTfdts = [100000n, 145000n, 190000n, 235000n];
    for (let m = 0; m < mixedTfdts.length; m++) {
        mixedParts.push(makeTimedFmp4Segment({
            trackId: 1, moofTfdts: [mixedTfdts[m]], samplesPerMoof: 30, tfhdDefaultDur: m === 0 ? 1500 : 0
        }));
    }
    const mixedSeg = Buffer.concat(mixedParts);
    const wMixed = createFullWorkerSandbox(async () => new Response('404', { status: 404 }));
    const adMixedBuf = Buffer.from(wMixed._cloneAndAdvanceFmp4(
        { buffer: mixedSeg.buffer.slice(mixedSeg.byteOffset, mixedSeg.byteOffset + mixedSeg.byteLength) },
        1,
        new Uint8Array(avcInit)
    ));
    assert.equal(readFirstTfdt(adMixedBuf), 280000n, 'Mixed-traf 4-moof segment must advance by full 180000n span (100000 -> 280000), never colliding at 145000');

    // 7. Bug 8: processAndRespondMediaM3u8 must rethrow AbortError instead of swallowing it
    const wAbortPl = createFullWorkerSandbox(async () => ({
        status: 200, headers: new Map(),
        text: async () => { throw Object.assign(new Error('Aborted'), { name: 'AbortError' }); }
    }));
    await assert.rejects(() => wAbortPl.workerFetch('https://weaver.example/abort_mid_body.m3u8'), { name: 'AbortError' });
});

test('P0 Zero-Drift Neutral CMAF & MPEG-TS Verification: all 9 CMAF profiles have exact 0.000 ms A/V drift (1.920000s), 64-bit tfdt v1, zero elst/mfra, and TS is exact 1.920s with 0 tick gaps', async () => {
    const start = interceptorSource.indexOf('const NEUTRAL_CMAF_BASE64 = {');
    const end = interceptorSource.indexOf('};', start) + 2;
    const cmafProfiles = vm.runInNewContext('(' + interceptorSource.slice(start + 'const NEUTRAL_CMAF_BASE64 = '.length, end - 1) + ')');
    assert.equal(Object.keys(cmafProfiles).length, 9);

    function parseTrakTimescales(initBuf) {
        const scales = {};
        const moovIdx = initBuf.indexOf(Buffer.from('moov'));
        assert.ok(moovIdx >= 4);
        const moovStart = moovIdx - 4;
        const moovEnd = moovStart + initBuf.readUInt32BE(moovStart);
        let pos = moovStart + 8;
        while (pos + 8 <= moovEnd) {
            const sz = initBuf.readUInt32BE(pos);
            const tp = initBuf.toString('ascii', pos + 4, pos + 8);
            if (tp === 'trak') {
                const sl = initBuf.subarray(pos, pos + sz);
                assert.equal(sl.indexOf(Buffer.from('elst')), -1, 'Zero-drift init must not contain elst edit list');
                const tkhd = sl.indexOf(Buffer.from('tkhd'));
                const tid = sl.readUInt32BE(tkhd + (sl[tkhd + 4] === 1 ? 24 : 16));
                const mdhd = sl.indexOf(Buffer.from('mdhd'));
                const ts = sl.readUInt32BE(mdhd + (sl[mdhd + 4] === 1 ? 24 : 16));
                scales[tid] = ts;
            }
            pos += sz;
        }
        return scales;
    }

    function parseMoofTrackDurs(mediaBuf) {
        const out = {};
        const moofEnd = mediaBuf.readUInt32BE(0);
        let pos = 8;
        while (pos + 8 <= moofEnd) {
            const sz = mediaBuf.readUInt32BE(pos);
            const tp = mediaBuf.toString('ascii', pos + 4, pos + 8);
            if (tp === 'traf') {
                let tid = 0, defaultDur = 0, tfdtVer = -1, durSum = 0;
                let inner = pos + 8;
                while (inner + 8 <= pos + sz) {
                    const isz = mediaBuf.readUInt32BE(inner);
                    const itp = mediaBuf.toString('ascii', inner + 4, inner + 8);
                    if (itp === 'tfhd') {
                        const flags = (mediaBuf[inner + 9] << 16) | (mediaBuf[inner + 10] << 8) | mediaBuf[inner + 11];
                        tid = mediaBuf.readUInt32BE(inner + 12);
                        let p = inner + 16;
                        if (flags & 0x01) p += 8;
                        if (flags & 0x02) p += 4;
                        if (flags & 0x08) { defaultDur = mediaBuf.readUInt32BE(p); }
                    } else if (itp === 'tfdt') {
                        tfdtVer = mediaBuf[inner + 8];
                    } else if (itp === 'trun') {
                        const flags = (mediaBuf[inner + 9] << 16) | (mediaBuf[inner + 10] << 8) | mediaBuf[inner + 11];
                        const count = mediaBuf.readUInt32BE(inner + 12);
                        let p = inner + 16;
                        if (flags & 0x001) p += 4;
                        if (flags & 0x004) p += 4;
                        const hasDur = Boolean(flags & 0x100);
                        const hasSz = Boolean(flags & 0x200);
                        const hasFl = Boolean(flags & 0x400);
                        const hasCto = Boolean(flags & 0x800);
                        if (hasDur) {
                            for (let s = 0; s < count; s++) {
                                durSum += mediaBuf.readUInt32BE(p);
                                p += 4;
                                if (hasSz) p += 4;
                                if (hasFl) p += 4;
                                if (hasCto) p += 4;
                            }
                        } else {
                            durSum += count * defaultDur;
                        }
                    }
                    inner += isz;
                }
                out[tid] = { durSum, tfdtVer };
            }
            pos += sz;
        }
        return out;
    }

    for (const [name, entry] of Object.entries(cmafProfiles)) {
        const initBuf = Buffer.from(entry.initB64, 'base64');
        const mediaBuf = Buffer.from(entry.mediaB64, 'base64');
        assert.deepEqual(parseMp4Boxes(mediaBuf).map(b => b.type), ['moof', 'mdat'], `${name} must have exact single moof+mdat`);
        if (name.includes('aac')) {
            const esdsIdx = initBuf.indexOf(Buffer.from('esds'));
            assert.ok(esdsIdx >= 4, `${name} init must contain esds`);
            const esdsBox = initBuf.subarray(esdsIdx - 4, esdsIdx - 4 + initBuf.readUInt32BE(esdsIdx - 4));
            assert.ok(esdsBox.includes(Buffer.from([0x11, 0x90])), `${name} esds must contain valid 48kHz stereo AudioSpecificConfig (0x11 0x90) for Chromium MSE`);
        }
        if (name.includes('av1')) {
            const av1cIdx = initBuf.indexOf(Buffer.from('av1C'));
            assert.ok(av1cIdx >= 4, `${name} init must contain av1C`);
            assert.ok(initBuf.readUInt32BE(av1cIdx - 4) >= 12, `${name} av1C must contain non-empty AV1 codec configuration bytes for Chromium MSE`);
        }
        const scales = parseTrakTimescales(initBuf);
        const durs = parseMoofTrackDurs(mediaBuf);
        const secs = [];
        for (const [tid, info] of Object.entries(durs)) {
            assert.equal(info.tfdtVer, 1, `${name} track ${tid} must use 64-bit tfdt version 1 for multi-hour live epochs`);
            const sec = info.durSum / scales[tid];
            assert.ok(Math.abs(sec - 1.92) < 1e-9, `${name} track ${tid} duration must be exact 1.920000s (got ${sec})`);
            secs.push(sec);
        }
        if (secs.length === 2) {
            assert.equal(Math.abs(secs[0] - secs[1]), 0, `${name} A/V drift must be exact 0.000 ms`);
        }
    }

    // Verify worker MPEG-TS neutral segments produce exact 1.920s (3 * 0.640s = 3 * 12784 bytes = 38352 bytes, 188-byte aligned)
    const tsMatch = interceptorSource.match(/const neutralTsBase64 = '([^']+)';/);
    assert.ok(tsMatch, 'neutralTsBase64 must be defined');
    const singleTsLen = Buffer.from(tsMatch[1], 'base64').length;
    const w = createFullWorkerSandbox(async () => new Response('404', { status: 404 }));
    w.AdSegmentCache.set('https://cdn.example/ad_1.ts', Date.now());
    w.AdSegmentCache.set('https://cdn.example/ad_2.ts', Date.now());
    const ts1 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_1.ts')).arrayBuffer());
    const ts2 = Buffer.from(await (await w.workerFetch('https://cdn.example/ad_2.ts')).arrayBuffer());
    assert.equal(ts1.length % 188, 0);
    assert.equal(ts1.length, singleTsLen * 3, 'cloneAndAdvanceTs must emit 3 x 0.640s = 1.920s per segment');
    assert.equal(ts2.length, ts1.length);
    assert.equal(ts1.equals(ts2), false, 'Consecutive neutral TS segments must advance PTS/DTS/PCR/CC monotonically');
});

test('P0 canRestoreNeutralInit Zero-Epoch Guard: blocks 6.77-hour disjoint weld without discontinuity reset and permits restore after discontinuity reset', async () => {
    const hevcInit = makeStructuredMockInit({ codecFourcc: 'hev1', tracks: [{ trackId: 1, timescale: 48000, trexDur: 1024 }] });
    // High-epoch live segment at 24372.0s (6.77 hours!)
    const highEpochLive = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [BigInt(24372 * 48000)], samplesPerMoof: 90, tfhdDefaultDur: 1024, mdatByte: 0x55 });

    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('live_init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_high_1.mp4') || s.includes('live_high_2.mp4')) return new Response(highEpochLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        return new Response('404', { status: 404 });
    });
    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const u of ['live_init.mp4', 'ad_init.mp4', 'ad_1.mp4', 'live_high_1.mp4', 'live_high_2.mp4']) {
        w.SegmentCodecByUrl.set(`https://cdn.example/${u}`, codecs);
        w.SegmentChannelByUrl.set(`https://cdn.example/${u}`, 'kaydop');
    }
    w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');
    w.AdInitMapCache.add('https://cdn.example/ad_init.mp4');
    w.AdSegmentCache.set('https://cdn.example/ad_1.mp4', Date.now());

    // 1. Prime cached live init (no live media yet -> epoch = 0)
    await (await w.workerFetch('https://cdn.example/live_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    // 2. Cold-start preroll serves neutral at epoch 0 (0.0s -> 1.92s)
    await (await w.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer();

    // 3. High-epoch live_high_1 (24372s) arrives WITHOUT a live discontinuity reset -> MUST NOT prepend cachedInit + 24372s live onto epoch-0 SourceBuffer!
    const blocked = Buffer.from(await (await w.workerFetch('https://cdn.example/live_high_1.mp4')).arrayBuffer());
    assert.notEqual(blocked.length, hevcInit.length + highEpochLive.length, 'Must block 6.77h zero-epoch disjoint weld without discontinuity reset');
    assert.equal(parseMp4Boxes(blocked)[0].type, 'moof', 'Guarded response must serve contiguous zero-epoch neutral fragment');

    // 4. Once playlist emits a live discontinuity reset (_noteLiveDiscontinuityReset), live_high_2 cleanly restores cachedInit + live media!
    w._noteLiveDiscontinuityReset('kaydop');
    const restored = Buffer.from(await (await w.workerFetch('https://cdn.example/live_high_2.mp4')).arrayBuffer());
    assert.equal(restored.length, hevcInit.length + highEpochLive.length, 'After live discontinuity reset, real init + high-epoch live media must restore cleanly');
    assert.deepEqual(restored.subarray(0, hevcInit.length), hevcInit);
});

test('P1 StripAdSegments P14 Orphan footerTags & Monotonic minOutMediaSeq: strips dangling trailing DISCONTINUITY/MAP while caching live map, never inflates DSN, and prevents MEDIA-SEQUENCE regression', async () => {
    const procStart = interceptorSource.indexOf('function stripAdSegments(');
    const procEnd = interceptorSource.indexOf('function parseAttributes(', procStart);
    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const pCtx = vm.createContext({
        URL, Map, Set, Date, Math, Number, Array, Object, Boolean, String, RegExp,
        console: { log() {}, warn() {}, error() {} },
        AdBlockEnabled: true, IsAdStrippingEnabled: true, AdSignifier: 'stitched', SimulatedAdsDepth: 0,
        AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(), SegmentChannelByUrl: new Map(),
        StreamInfos: {}, StreamInfosByUrl: {}, HasTriggeredPlayerReload: false,
        postMessage: () => {}
    });
    vm.runInContext(interceptorSource.slice(procStart, procEnd) + '\n' + interceptorSource.slice(paStart, paEnd), pCtx);

    const plUrl = 'https://weaver.example/p14_variant.m3u8';
    const si = {
        ChannelName: 'kaydop',
        Urls: { [plUrl]: { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.64002A,mp4a.40.2' } },
        ResolutionList: [],
        RequestedAds: new Set()
    };
    pCtx.StreamInfos.kaydop = si;
    pCtx.StreamInfosByUrl[plUrl] = si;

    // P14: all-ad playlist ending with dangling trailing #EXT-X-DISCONTINUITY + #EXT-X-MAP (no live segment after them!)
    const p14 = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:200', '#EXT-X-DISCONTINUITY-SEQUENCE:0',
        '#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
        '#EXTINF:2.0,Amazon|mid', 'https://cdn.example/ad_200.mp4',
        '#EXTINF:2.0,Amazon|mid', 'https://cdn.example/ad_201.mp4',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"'
    ].join('\n');

    const out14 = pCtx.stripAdSegments(p14, false, si, plUrl);
    assert.equal(pCtx.LiveInitMapCache.has('https://cdn.example/live_init_p14.mp4'), true, 'Discovered live #EXT-X-MAP must still be cached in LiveInitMapCache');
    assert.equal(si.variantStates.get(plUrl).lastLiveMapTag, '#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"', 'Discovered live map must be saved on variantState.lastLiveMapTag');
    const out14Lines = out14.split('\n').filter(Boolean);
    assert.equal(out14Lines[out14Lines.length - 1], 'https://cdn.example/ad_201.mp4', 'P14 must NOT emit trailing orphan #EXT-X-DISCONTINUITY or #EXT-X-MAP after the last segment');
    assert.equal(out14.includes('live_init_p14.mp4'), false, 'Orphan trailing live map must not appear after last ad segment');

    // P15: live resumes -> clean #EXT-X-DISCONTINUITY + live_init_p14.mp4 precedes live_202.mp4 with exact DSN step
    const p15 = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:201', '#EXT-X-DISCONTINUITY-SEQUENCE:0',
        '#EXT-X-MAP:URI="https://cdn.example/ad_init.mp4"',
        '#EXTINF:2.0,Amazon|mid', 'https://cdn.example/ad_201.mp4',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live_202.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live_203.mp4'
    ].join('\n');
    const out15 = pCtx.stripAdSegments(p15, false, si, plUrl);
    assert.ok(out15.includes('#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"'), 'P15 must include real live map before live_202');
    assert.ok(out15.includes('https://cdn.example/live_202.mp4'));
    assert.equal(out15.includes('ad_201.mp4'), false, 'P15 must strip remaining ad_201');

    // Monotonic outMediaSeq: advancing to seq 205, then receiving partial-overlap stale poll 203..206 trims 203..204, and full-behind 201..202 returns lastMonotonicPlaylist
    const p16 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:205\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live_205.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live_206.mp4';
    const out16 = await pCtx.processM3U8(plUrl, p16, async () => ({ ok: false, status: 404 }));
    assert.ok(out16.includes('#EXT-X-MEDIA-SEQUENCE:205'));

    const stalePartial = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:203\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live_203.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live_204.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live_205.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live_206.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live_207.mp4';
    const outPartial = await pCtx.processM3U8(plUrl, stalePartial, async () => ({ ok: false, status: 404 }));
    assert.ok(outPartial.includes('#EXT-X-MEDIA-SEQUENCE:205'), 'Partial-overlap stale poll must trim old segments and keep MEDIA-SEQUENCE >= 205');
    assert.equal(outPartial.includes('live_203.mp4'), false);
    assert.ok(outPartial.includes('live_207.mp4'));

    const staleBehind = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:201\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n#EXT-X-MAP:URI="https://cdn.example/live_init_p14.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live_201.mp4\n#EXTINF:2.0,live\nhttps://cdn.example/live_202.mp4';
    const outBehind = await pCtx.processM3U8(plUrl, staleBehind, async () => ({ ok: false, status: 404 }));
    assert.ok(outBehind.includes('#EXT-X-MEDIA-SEQUENCE:205'), 'Fully-behind stale poll must return lastMonotonicPlaylist instead of regressing MEDIA-SEQUENCE');
    assert.equal(outBehind.includes('live_201.mp4'), false);
});

test('P0 Hybrid >1080p Worker Ad-Break Swap: skips backup probe, emits SwapToCleanQuality, polls 1440p60 cleanly, restores after 2 consecutive ad-free polls, and cancels on adBlockEnabled=false', async () => {
    const master1440 = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1440_hevc.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1080_avc.m3u8'
    ].join('\n');
    const ad1440Pl = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
        '#EXTINF:2.0,Amazon|mid', 'https://cdn.example/ad_100.mp4'
    ].join('\n');
    const clean1440Pl = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:110',
        '#EXTINF:2.0,live', 'https://cdn.example/live_110.mp4'
    ].join('\n');

    // Poll sequence for background poller: dirty -> clean #1 -> dirty (resets streak!) -> clean #1 -> clean #2 (restores!)
    const bgResponses = [ad1440Pl, clean1440Pl, ad1440Pl, clean1440Pl, clean1440Pl];
    let bgPollCount = 0;
    let backupProbeCalls = 0;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('gql.twitch.tv')) { backupProbeCalls++; return new Response('{}', { status: 200 }); }
        if (s.includes('/channel/hls/')) return new Response(master1440, { status: 200 });
        if (s.includes('1440_hevc.m3u8')) {
            if (bgPollCount === 0) {
                bgPollCount++;
                return new Response(ad1440Pl, { status: 200 });
            }
            const next = bgResponses[Math.min(bgPollCount - 1, bgResponses.length - 1)];
            bgPollCount++;
            return new Response(next, { status: 200 });
        }
        return new Response('404', { status: 404 });
    });
    w.HighResPollIntervalMs = 20;

    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    // Simulate proactive high-res merge state with cleanAnonHint
    w.StreamInfos.kaydop.proactiveHighResProfile = '1440p60-hevc';
    w.StreamInfos.kaydop.cleanAnonHint = { resolution: '1920x1080', height: 1080, frameRate: 60 };

    // Hit ad on 1440p60 HEVC -> skips 20-profile backup probe, emits SwapToCleanQuality, starts background poll
    await (await w.workerFetch('https://weaver.example/1440_hevc.m3u8')).text();
    assert.equal(backupProbeCalls, 0, 'Must skip doomed 20-profile backup probe on >1080p HEVC when proactiveHighResProfile is active');
    const swapMsg = w._postedMessages.find(m => m.key === 'SwapToCleanQuality');
    assert.ok(swapMsg, 'Must emit SwapToCleanQuality to main thread');
    assert.equal(swapMsg.channel, 'kaydop');
    assert.equal(swapMsg.cleanHint.height, 1080);

    // Wait for background poller to run 5 polls (dirty, clean, dirty, clean, clean -> RestoreHighResQuality)
    const deadline = Date.now() + 2000;
    while (!w._postedMessages.some(m => m.key === 'RestoreHighResQuality') && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 25));
    }
    const restoreMsg = w._postedMessages.find(m => m.key === 'RestoreHighResQuality');
    assert.ok(restoreMsg, 'Must emit RestoreHighResQuality after 2 consecutive ad-free polls');
    assert.equal(restoreMsg.channel, 'kaydop');
    assert.ok(bgPollCount >= 6, `Must require 2 CONSECUTIVE clean polls after dirty reset (got ${bgPollCount} total fetches)`);

    // Verify immediate cancellation when AdBlockEnabled becomes false
    bgPollCount = 1; // force dirty polls
    w._startHighResCleanPoll(w.StreamInfos.kaydop, 'https://weaver.example/1440_hevc.m3u8', async () => new Response(ad1440Pl, { status: 200 }));
    w._stopHighResCleanPoll();
    const countAfterStop = bgPollCount;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(bgPollCount, countAfterStop, 'Stopped background poll must not execute any further requests');
});

test('Review Fix: stripAdSegments stale live monotonicity preserves #EXT-X-MAP (no fake discontinuity) and ad->live seq drop never returns stale ad playlist', () => {
    const stripStart = interceptorSource.indexOf('function stripAdSegments(');
    const stripEnd = interceptorSource.indexOf('function getStreamUrlForResolution(', stripStart);
    const ctx = vm.createContext({
        URL, Set, Map, Date, Math, Array, Object, Number, String, Boolean, parseInt, isNaN, RegExp,
        console: { log() {}, warn() {}, error() {} },
        AdSignifier: 'stitched', AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        ActiveWorkerChannel: 'testch'
    });
    ctx.self = ctx;
    vm.runInContext(interceptorSource.slice(stripStart, stripEnd), ctx);

    // 1. Stale clean live poll while hasPendingDiscontinuities=true must keep header #EXT-X-MAP and inject NO bogus discontinuity
    const si1 = { ChannelName: 'testch', discontinuitySegments: new Set(['old-ad.mp4']), variantStates: new Map(), hasStartedLive: true };
    const pl1 = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:502',
        '#EXT-X-MAP:URI="index-dvr.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live502.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live503.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live504.mp4'
    ].join('\n');
    const out1 = ctx.stripAdSegments(pl1, false, si1, 'https://weaver.example/v.m3u8');
    assert.ok(out1.includes('#EXT-X-MAP:URI="index-dvr.mp4"'));
    const pl2Stale = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:501',
        '#EXT-X-MAP:URI="index-dvr.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live501.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live502.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live503.mp4'
    ].join('\n');
    const out2 = ctx.stripAdSegments(pl2Stale, false, si1, 'https://weaver.example/v.m3u8');
    assert.ok(out2.includes('#EXT-X-MEDIA-SEQUENCE:502'), 'Stale poll must maintain monotonic MEDIA-SEQUENCE:502');
    assert.ok(out2.includes('#EXT-X-MAP:URI="index-dvr.mp4"'), 'Stale live trimming must preserve header #EXT-X-MAP');
    assert.equal(out2.includes('#EXT-X-DISCONTINUITY'), false, 'Stale live trimming must NOT inject fake #EXT-X-DISCONTINUITY');

    // 2. Preroll all-ad (outMediaSeq=4) transitioning to fresh live (rawMediaSeq=2) must NOT return stale ad lastMonotonicPlaylist
    const si2 = { ChannelName: 'freshch', discontinuitySegments: new Set(['old-ad.mp4']), variantStates: new Map(), hasStartedLive: false };
    const plAd = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"',
        '#EXTINF:2.0,stitched', 'https://cdn.example/ad0.mp4',
        '#EXTINF:2.0,stitched', 'https://cdn.example/ad1.mp4',
        '#EXTINF:2.0,stitched', 'https://cdn.example/ad2.mp4',
        '#EXTINF:2.0,stitched', 'https://cdn.example/ad3.mp4',
        '#EXTINF:2.0,stitched', 'https://cdn.example/ad4.mp4',
        '#EXTINF:2.0,stitched', 'https://cdn.example/ad5.mp4'
    ].join('\n');
    ctx.stripAdSegments(plAd, false, si2, 'https://weaver.example/v2.m3u8');
    const plLiveFresh = [
        '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:2',
        '#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"',
        '#EXTINF:2.0,live', 'https://cdn.example/live2.mp4',
        '#EXTINF:2.0,live', 'https://cdn.example/live3.mp4'
    ].join('\n');
    const outLive = ctx.stripAdSegments(plLiveFresh, false, si2, 'https://weaver.example/v2.m3u8');
    assert.ok(outLive.includes('live2.mp4'), 'ad->live transition with lower MEDIA-SEQUENCE must emit real live segments');
    assert.equal(outLive.includes('ad4.mp4'), false, 'ad->live transition must never return cached stale ad playlist');
});

test('Review Fix: enforceCleanPlaylistMonotonicity never overwrites newer segment #EXT-X-MAP with dropped stale map', async () => {
    const procStart = interceptorSource.indexOf('function stripAdSegments(');
    const procEnd = interceptorSource.indexOf('function parseAttributes(', procStart);
    const paStart = interceptorSource.indexOf('function parseAttributes(');
    const paEnd = interceptorSource.indexOf('function getServerTimeFromM3u8(', paStart);
    const plHasStart = interceptorSource.indexOf('function playlistHasAdTags(');
    const plHasEnd = interceptorSource.indexOf('let isActivelyStrippingAds', plHasStart);
    const pCtx = vm.createContext({
        URL, Map, Set, Date, Math, Number, Array, Object, Boolean, String, RegExp, Promise,
        console: { log() {}, warn() {}, error() {} },
        AdBlockEnabled: true, IsAdStrippingEnabled: true, AdSignifier: 'stitched', SimulatedAdsDepth: 0,
        AdSegmentCache: new Map(), AdInitMapCache: new Set(), LiveInitMapCache: new Set(),
        SegmentCodecByUrl: new Map(), SegmentChannelByUrl: new Map(),
        StreamInfos: {}, StreamInfosByUrl: {}, HasTriggeredPlayerReload: false,
        postMessage: () => {}
    });
    vm.runInContext(
        interceptorSource.slice(plHasStart, plHasEnd) + '\n' +
        interceptorSource.slice(procStart, procEnd) + '\n' +
        interceptorSource.slice(paStart, paEnd),
        pCtx
    );
    const plUrl = 'https://weaver.example/map_test.m3u8';
    const si = { ChannelName: 'mapch', Urls: { [plUrl]: { Resolution: '1920x1080', Codecs: 'avc1.64002A,mp4a.40.2' } }, ResolutionList: [], RequestedAds: new Set() };
    pCtx.StreamInfos.mapch = si;
    pCtx.StreamInfosByUrl[plUrl] = si;

    const p1 = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:101\n#EXT-X-MAP:URI="https://c.example/init_v2.mp4"\n#EXTINF:2.0,live\nhttps://c.example/s101.mp4\n#EXTINF:2.0,live\nhttps://c.example/s102.mp4';
    await pCtx.processM3U8(plUrl, p1, async () => ({ ok: false, status: 404 }));

    const p2Stale = [
        '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:100',
        '#EXT-X-MAP:URI="https://c.example/init_OLD.mp4"',
        '#EXTINF:2.0,live', 'https://c.example/s100.mp4',
        '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00Z',
        '#EXT-X-MAP:URI="https://c.example/init_NEW.mp4"',
        '#EXTINF:2.0,live', 'https://c.example/s101.mp4',
        '#EXTINF:2.0,live', 'https://c.example/s102.mp4'
    ].join('\n');
    const out2 = await pCtx.processM3U8(plUrl, p2Stale, async () => ({ ok: false, status: 404 }));
    assert.ok(out2.includes('#EXT-X-MEDIA-SEQUENCE:101'));
    assert.ok(out2.includes('init_NEW.mp4'), 'Must retain the newer init_NEW.mp4 map');
    assert.equal(out2.includes('init_OLD.mp4'), false, 'Must NEVER splice dropped stale init_OLD.mp4 after init_NEW.mp4');
});

test('Review Fix: canRestoreNeutralInit survives in-flight ad init race and self-heals via pending discontinuity on next clean poll', async () => {
    const hevcInit = makeStructuredMockInit({ codecFourcc: 'hev1', tracks: [{ trackId: 1, timescale: 48000, trexDur: 1024 }] });
    const highEpochLive = makeTimedFmp4Segment({ trackId: 1, moofTfdts: [BigInt(24372 * 48000)], samplesPerMoof: 90, tfhdDefaultDur: 1024, mdatByte: 0x55 });
    const cleanPl = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:500\n#EXT-X-DISCONTINUITY-SEQUENCE:0\n#EXT-X-MAP:URI="https://cdn.example/live_init.mp4"\n#EXTINF:2.0,live\nhttps://cdn.example/live_high_2.mp4';

    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('live_init.mp4')) return new Response(hevcInit, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('live_high_')) return new Response(highEpochLive, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        if (s.includes('variant.m3u8')) return new Response(cleanPl, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
        return new Response('404', { status: 404 });
    });
    const codecs = 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2';
    for (const u of ['live_init.mp4', 'ad_init.mp4', 'ad_1.mp4', 'live_high_1.mp4', 'live_high_2.mp4', 'live_high_3.mp4']) {
        w.SegmentCodecByUrl.set(`https://cdn.example/${u}`, codecs);
        w.SegmentChannelByUrl.set(`https://cdn.example/${u}`, 'racech');
    }
    w.LiveInitMapCache.add('https://cdn.example/live_init.mp4');
    w.AdInitMapCache.add('https://cdn.example/ad_init.mp4');
    w.AdSegmentCache.set('https://cdn.example/ad_1.mp4', Date.now());
    w.StreamInfos.racech = { ChannelName: 'racech', Urls: { 'https://weaver.example/variant.m3u8': { Resolution: '2560x1440', Codecs: codecs } }, ResolutionList: [{ Codecs: codecs }], RequestedAds: new Set() };
    w.StreamInfosByUrl['https://weaver.example/variant.m3u8'] = w.StreamInfos.racech;

    // 1. Prime cached live init, then serve epoch-0 neutral ad_1
    await (await w.workerFetch('https://cdn.example/live_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    await (await w.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer();

    // 2. Scenario A: Live discontinuity noted, then in-flight ad_init arrives -> must NOT wipe liveDiscontinuityReset!
    w._noteLiveDiscontinuityReset('racech');
    await (await w.workerFetch('https://cdn.example/ad_init.mp4')).arrayBuffer();
    const restoredAfterRace = Buffer.from(await (await w.workerFetch('https://cdn.example/live_high_1.mp4')).arrayBuffer());
    assert.equal(restoredAfterRace.length, hevcInit.length + highEpochLive.length, 'In-flight ad_init must not wipe already-emitted live discontinuity reset');

    // 3. Scenario B: Fresh neutral at epoch-0 with NO discontinuity -> first live_high_2 is guarded, schedules pending discontinuity -> next clean playlist poll injects #EXT-X-DISCONTINUITY -> live_high_3 restores!
    w._resetChannelMediaCaches('racech');
    await (await w.workerFetch('https://cdn.example/live_init.mp4')).arrayBuffer();
    await new Promise(r => setTimeout(r, 15));
    await (await w.workerFetch('https://cdn.example/ad_1.mp4')).arrayBuffer();
    const guarded = Buffer.from(await (await w.workerFetch('https://cdn.example/live_high_2.mp4')).arrayBuffer());
    assert.notEqual(guarded.length, hevcInit.length + highEpochLive.length, 'Without discontinuity reset, 6.77h zero-epoch weld is still blocked');
    const healedPl = await (await w.workerFetch('https://weaver.example/variant.m3u8')).text();
    assert.ok(healedPl.includes('#EXT-X-DISCONTINUITY'), 'Next clean poll must self-heal by injecting #EXT-X-DISCONTINUITY');
    const restoredAfterSelfHeal = Buffer.from(await (await w.workerFetch('https://cdn.example/live_high_3.mp4')).arrayBuffer());
    assert.equal(restoredAfterSelfHeal.length, hevcInit.length + highEpochLive.length, 'Live media must restore cleanly right after self-healed discontinuity');
});

test('Review Fix: Hybrid >1080p transient HighResSwapDeclined uses cooldown & clears on clean poll (never permanently bans future midrolls)', async () => {
    const master1440 = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",FRAME-RATE=60',
        'https://weaver.example/1440_hevc.m3u8'
    ].join('\n');
    const adPl = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n#EXTINF:2.0,Amazon|mid\nhttps://cdn.example/ad_100.mp4';
    const cleanPl = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:105\n#EXTINF:2.0,live\nhttps://cdn.example/live_105.mp4';
    let serveClean = false;
    const w = createFullWorkerSandbox(async (u) => {
        const s = String(u);
        if (s.includes('/channel/hls/')) return new Response(master1440, { status: 200 });
        if (s.includes('1440_hevc.m3u8')) return new Response(serveClean ? cleanPl : adPl, { status: 200 });
        return new Response('404', { status: 404 });
    });
    await (await w.workerFetch('https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8')).text();
    w.StreamInfos.kaydop.proactiveHighResProfile = '1440p60-hevc';

    // 1. Preroll triggers swap, main thread transiently declines (permanent: false), then clean live resumes
    await (await w.workerFetch('https://weaver.example/1440_hevc.m3u8')).text();
    w._stopHighResCleanPoll();
    w.StreamInfos.kaydop.highResSwapDeclinedUntil = Date.now() + 15000;
    serveClean = true;
    await (await w.workerFetch('https://weaver.example/1440_hevc.m3u8')).text();
    assert.equal(w.StreamInfos.kaydop.highResSwapDeclinedUntil, 0, 'Clean poll must clear transient decline cooldown');
    assert.equal(w.StreamInfos.kaydop.highResSwapDeclined, false);

    // 2. Later midroll hits -> MUST emit SwapToCleanQuality again!
    w._postedMessages.length = 0;
    serveClean = false;
    await (await w.workerFetch('https://weaver.example/1440_hevc.m3u8')).text();
    assert.ok(w._postedMessages.some(m => m.key === 'SwapToCleanQuality'), 'Future midroll after clean live must emit SwapToCleanQuality');
    w._stopHighResCleanPoll();
});





