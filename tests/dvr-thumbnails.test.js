const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'dvr-thumbnails.js'), 'utf8');

function createThumbContext(extra = {}) {
    const windowObj = { ...(extra.window || {}) };
    const ctx = vm.createContext({
        window: windowObj,
        URL,
        Uint8Array,
        DataView,
        Map,
        Set,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        console,
        ...extra
    });
    ctx.window = windowObj;
    vm.runInContext(source, ctx);
    return { ctx, api: ctx.window.__twitchDvrThumbnails };
}

// Helper to build a 188-byte MPEG-TS packet
function makeTsPacket(pid, pusi, payload) {
    const pkt = new Uint8Array(188);
    pkt.fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = (pusi ? 0x40 : 0x00) | ((pid >> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    pkt[3] = 0x10; // payload only
    pkt.set(payload.subarray(0, Math.min(payload.length, 184)), 4);
    return pkt;
}

// Helper to build synthetic MPEG-TS segment with PAT -> PMT -> AVC IDR PES -> next PES
function buildSyntheticTsSegment({ includeSpsPpsInFirst = true } = {}) {
    // PAT: pointer=0, table_id=0, prog=1 -> pmtPid=0x1000
    const patPayload = new Uint8Array([
        0x00, // pointer_field
        0x00, 0xb0, 0x0d, // table_id=0, section_length=13
        0x00, 0x01, 0xc1, 0x00, 0x00,
        0x00, 0x01, 0xf0, 0x00, // program 1 -> PID 0x1000
        0x00, 0x00, 0x00, 0x00
    ]);
    const pat = makeTsPacket(0x0000, true, patPayload);

    // PMT: pointer=0, table_id=2, stream_type=0x1b on PID 0x0100
    const pmtPayload = new Uint8Array([
        0x00, // pointer_field
        0x02, 0xb0, 0x12, // table_id=2, section_length=18
        0x00, 0x01, 0xc1, 0x00, 0x00,
        0xe1, 0x00, 0xf0, 0x00, // PCR_PID=0x0100, program_info_length=0
        0x1b, 0xe1, 0x00, 0xf0, 0x00, // AVC stream on PID 0x0100
        0x00, 0x00, 0x00, 0x00
    ]);
    const pmt = makeTsPacket(0x1000, true, pmtPayload);

    const pesHeader = [0x00, 0x00, 0x01, 0xe0, 0x00, 0x00, 0x80, 0x00, 0x00];
    const aud = [0x00, 0x00, 0x00, 0x01, 0x09, 0xf0];
    const sps = [0x00, 0x00, 0x00, 0x01, 0x67, 0x4d, 0x40, 0x0c, 0xaa, 0xbb];
    const pps = [0x00, 0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80];
    const idr = new Array(220).fill(0x11);
    idr[0] = 0x00; idr[1] = 0x00; idr[2] = 0x00; idr[3] = 0x01; idr[4] = 0x65;

    const es1 = new Uint8Array(
        includeSpsPpsInFirst
            ? [...pesHeader, ...aud, ...sps, ...pps, ...idr]
            : [...pesHeader, ...aud, ...idr]
    );

    const pes1Pkt1 = makeTsPacket(0x0100, true, es1.subarray(0, 184));
    const pes1Pkt2 = makeTsPacket(0x0100, false, es1.subarray(184));

    const es2 = new Uint8Array([...pesHeader, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x01]);
    const pes2Pkt = makeTsPacket(0x0100, true, es2);

    const combined = new Uint8Array(188 * 5);
    combined.set(pat, 0);
    combined.set(pmt, 188);
    combined.set(pes1Pkt1, 376);
    combined.set(pes1Pkt2, 564);
    combined.set(pes2Pkt, 752);

    return {
        full: combined,
        withoutSecondPusi: combined.subarray(0, 752),
        spsBytes: new Uint8Array(sps),
        ppsBytes: new Uint8Array(pps),
        idrBytes: new Uint8Array(idr)
    };
}

// Helpers to build ISO BMFF boxes cleanly
function makeBox(type, ...parts) {
    let bodyLen = 0;
    for (const p of parts) bodyLen += p.length;
    const out = new Uint8Array(8 + bodyLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let off = 8;
    for (const p of parts) {
        out.set(p, off);
        off += p.length;
    }
    return out;
}

function buildSyntheticFmp4() {
    function makeTkhd(trackId) {
        const body = new Uint8Array(84); // version 0
        const dv = new DataView(body.buffer);
        dv.setUint32(12, trackId); // offset 8+12 = 20
        return makeBox('tkhd', body);
    }
    function makeHdlr(handler) {
        const body = new Uint8Array(24);
        for (let i = 0; i < 4; i++) body[8 + i] = handler.charCodeAt(i); // offset 8+8 = 16
        return makeBox('hdlr', body);
    }

    // Audio track (trackId 1)
    const audioTrak = makeBox('trak', makeTkhd(1), makeBox('mdia', makeHdlr('soun')));

    // Video track (trackId 2)
    const avcCPayload = new Uint8Array([0x01, 0x4d, 0x40, 0x0c, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x4d, 0x40, 0x0c]);
    const avcCBox = makeBox('avcC', avcCPayload);
    const visualBody = new Uint8Array(78); // entry.off + 8 + 78 = entry.off + 86
    const vdv = new DataView(visualBody.buffer);
    vdv.setUint16(24, 284); // offset 8+24 = 32
    vdv.setUint16(26, 160); // offset 8+26 = 34
    const avc1Box = makeBox('avc1', visualBody, avcCBox);
    const stsdBody = new Uint8Array(8);
    new DataView(stsdBody.buffer).setUint32(4, 1);
    const stsdBox = makeBox('stsd', stsdBody, avc1Box);
    const videoTrak = makeBox(
        'trak',
        makeTkhd(2),
        makeBox('mdia', makeHdlr('vide'), makeBox('minf', makeBox('stbl', stsdBox)))
    );

    const ftyp = makeBox('ftyp', new Uint8Array(12));
    const moov = makeBox('moov', audioTrak, videoTrak);
    const initSegment = new Uint8Array(ftyp.length + moov.length);
    initSegment.set(ftyp, 0);
    initSegment.set(moov, ftyp.length);

    // Media fragment: emsg + moof(mfhd + audio traf(id=1) + video traf(id=2)) + mdat
    const emsg = makeBox('emsg', new Uint8Array(32));
    const audioSample = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
    const videoSample = new Uint8Array([0x00, 0x00, 0x00, 0x06, 0x65, 0x88, 0x84, 0x21, 0xff, 0xee]);

    function makeTraf(trackId, dataOffsetPlaceholder, sampleSize) {
        const tfhdBody = new Uint8Array(8);
        new DataView(tfhdBody.buffer).setUint32(4, trackId);
        const tfhd = makeBox('tfhd', tfhdBody);

        const trunBody = new Uint8Array(16); // flags=0x201 (data_offset + sample_size)
        const tdv = new DataView(trunBody.buffer);
        tdv.setUint32(0, 0x000201);
        tdv.setUint32(4, 1); // sample_count
        tdv.setInt32(8, dataOffsetPlaceholder);
        tdv.setUint32(12, sampleSize);
        const trun = makeBox('trun', trunBody);
        return makeBox('traf', tfhd, trun);
    }

    const mfhd = makeBox('mfhd', new Uint8Array(8));
    const tempMoof = makeBox(
        'moof',
        mfhd,
        makeTraf(1, 0, audioSample.length),
        makeTraf(2, 0, videoSample.length)
    );
    const audioOffsetFromMoof = tempMoof.length + 8;
    const videoOffsetFromMoof = audioOffsetFromMoof + audioSample.length;

    const moof = makeBox(
        'moof',
        mfhd,
        makeTraf(1, audioOffsetFromMoof, audioSample.length),
        makeTraf(2, videoOffsetFromMoof, videoSample.length)
    );
    const mdat = makeBox('mdat', audioSample, videoSample);

    const mediaSegment = new Uint8Array(emsg.length + moof.length + mdat.length);
    mediaSegment.set(emsg, 0);
    mediaSegment.set(moof, emsg.length);
    mediaSegment.set(mdat, emsg.length + moof.length);

    return { initSegment, mediaSegment, avcCPayload, videoSample };
}

test('parseStoryboardSpec prefers high quality, resolves relative URLs, and handles invalid input', () => {
    const { api } = createThumbContext();
    const baseUrl = 'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/2956082200-info.json';
    const raw = [
        { count: 200, width: 160, rows: 40, cols: 5, height: 90, interval: 155, quality: 'low', images: ['2956082200-low-0.jpg'] },
        {
            count: 200,
            width: 220,
            rows: 10,
            cols: 5,
            height: 124,
            interval: 155,
            quality: 'high',
            images: ['2956082200-high-0.jpg', '2956082200-high-1.jpg', '2956082200-high-2.jpg', '2956082200-high-3.jpg']
        }
    ];

    const spec = api.parseStoryboardSpec(raw, baseUrl);
    assert.ok(spec);
    assert.equal(spec.quality, 'high');
    assert.equal(spec.width, 220);
    assert.equal(spec.cols, 5);
    assert.equal(spec.rows, 10);
    assert.equal(
        spec.images[2],
        'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/2956082200-high-2.jpg'
    );

    assert.equal(api.parseStoryboardSpec([], baseUrl), null);
    assert.equal(api.parseStoryboardSpec([{ width: 0, height: 90, rows: 1, cols: 1, interval: 10, images: ['a.jpg'] }], baseUrl), null);
});

test('computeStoryboardFrame calculates sheet index, row, col, and clamps out-of-range times', () => {
    const { api } = createThumbContext();
    const spec = api.parseStoryboardSpec(
        [
            {
                count: 100,
                width: 220,
                height: 124,
                rows: 10,
                cols: 5,
                interval: 10,
                quality: 'high',
                images: ['high-0.jpg', 'high-1.jpg']
            }
        ],
        'https://cdn.example/storyboards/info.json'
    );

    // Frame 0 -> sheet 0, row 0, col 0
    const f0 = api.computeStoryboardFrame(spec, -5, 180, 101);
    assert.equal(f0.url, 'https://cdn.example/storyboards/high-0.jpg');
    assert.equal(f0.bgPosX, -0);
    assert.equal(f0.bgPosY, -0);
    assert.equal(f0.bgWidth, 900);
    assert.equal(f0.bgHeight, 1010);

    // Frame 57 (570s) -> sheet 1, local 7 -> row 1, col 2
    const f57 = api.computeStoryboardFrame(spec, 575, 180, 101);
    assert.equal(f57.url, 'https://cdn.example/storyboards/high-1.jpg');
    assert.equal(f57.bgPosX, -360);
    assert.equal(f57.bgPosY, -101);

    // Past end -> clamped to frame 99 (sheet 1, local 49 -> row 9, col 4)
    const fEnd = api.computeStoryboardFrame(spec, 99999, 180, 101);
    assert.equal(fEnd.url, 'https://cdn.example/storyboards/high-1.jpg');
    assert.equal(fEnd.bgPosX, -720);
    assert.equal(fEnd.bgPosY, -909);
});

test('parseHlsMediaPlaylist and findSegmentForTime handle variable durations and EXT-X-MAP changes', () => {
    const { api } = createThumbContext();
    const playlist = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-MAP:URI="init-0.mp4"',
        '#EXTINF:10.000,',
        '0.mp4',
        '#EXTINF:8.500,',
        '1.mp4',
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-MAP:URI="init-2.mp4"',
        '#EXTINF:10.000,',
        '2.mp4'
    ].join('\n');

    const parsed = api.parseHlsMediaPlaylist(playlist, 'https://cdn.example/abc/160p30/index-dvr.m3u8');
    assert.equal(parsed.segments.length, 3);
    assert.equal(parsed.totalDuration, 28.5);
    assert.equal(parsed.segments[0].mapUrl, 'https://cdn.example/abc/160p30/init-0.mp4');
    assert.equal(parsed.segments[2].mapUrl, 'https://cdn.example/abc/160p30/init-2.mp4');

    assert.equal(api.findSegmentForTime(parsed.segments, -1).index, 0);
    assert.equal(api.findSegmentForTime(parsed.segments, 9.9).index, 0);
    assert.equal(api.findSegmentForTime(parsed.segments, 10.0).index, 1);
    assert.equal(api.findSegmentForTime(parsed.segments, 18.5).index, 2);
    assert.equal(api.findSegmentForTime(parsed.segments, 500).index, 2);
    assert.equal(api.findSegmentForTime([], 10), null);
});

test('extractTsKeyframe extracts AVC SPS+PPS+IDR on next PUSI or isFinal=true', () => {
    const { api } = createThumbContext();
    const { full, withoutSecondPusi } = buildSyntheticTsSegment({ includeSpsPpsInFirst: true });

    const partial = api.extractTsKeyframe(withoutSecondPusi, false);
    assert.equal(partial.complete, false);

    const flushed = api.extractTsKeyframe(withoutSecondPusi, true);
    assert.equal(flushed.complete, true);
    assert.equal(flushed.codec, 'avc1.4d400c');
    assert.ok(flushed.data.length > 200);

    const viaNextPusi = api.extractTsKeyframe(full, false);
    assert.equal(viaNextPusi.complete, true);
    assert.equal(viaNextPusi.codec, 'avc1.4d400c');
});

test('parseFmp4InitSegment and extractFmp4Keyframe locate video track, codec description, and keyframe slice', () => {
    const { api } = createThumbContext();
    const { initSegment, mediaSegment, avcCPayload, videoSample } = buildSyntheticFmp4();

    const initInfo = api.parseFmp4InitSegment(initSegment);
    assert.ok(initInfo);
    assert.equal(initInfo.trackId, 2);
    assert.equal(initInfo.width, 284);
    assert.equal(initInfo.height, 160);
    assert.equal(initInfo.codec, 'avc1.4d400c');
    assert.deepEqual(initInfo.description, avcCPayload);

    // Truncated media segment should report incomplete with neededBytes
    const truncated = mediaSegment.subarray(0, mediaSegment.length - 3);
    const inc = api.extractFmp4Keyframe(truncated, initInfo.trackId);
    assert.equal(inc.complete, false);
    assert.equal(inc.neededBytes, mediaSegment.length);

    const extracted = api.extractFmp4Keyframe(mediaSegment, initInfo.trackId);
    assert.equal(extracted.complete, true);
    assert.deepEqual(extracted.data, videoSample);
});

test('clampTooltipLeft clamps tooltip within bar bounds', () => {
    const { api } = createThumbContext();
    assert.deepEqual({ ...api.clampTooltipLeft(0, 500, 180) }, { unit: 'px', value: 90 });
    assert.deepEqual({ ...api.clampTooltipLeft(1, 500, 180) }, { unit: 'px', value: 410 });
    assert.deepEqual({ ...api.clampTooltipLeft(0.5, 500, 180) }, { unit: 'px', value: 250 });
    assert.deepEqual({ ...api.clampTooltipLeft(0.1, 100, 180) }, { unit: 'px', value: 50 });
    assert.deepEqual({ ...api.clampTooltipLeft(0.25, 0, 180) }, { unit: '%', value: 25 });
});

test('DvrThumbnailProvider uses storyboards on RECORDED VODs lazily and synchronously after init', async () => {
    const { api } = createThumbContext();
    const fetches = [];
    const provider = new api.DvrThumbnailProvider({
        debounceMs: 5,
        fetchImpl: async (url) => {
            fetches.push(url);
            return {
                ok: true,
                status: 200,
                json: async () => [
                    { count: 10, width: 220, height: 124, rows: 2, cols: 5, interval: 10, quality: 'high', images: ['hi-0.jpg'] }
                ]
            };
        }
    });

    provider.configure({
        vodId: '123',
        seekPreviewsURL: 'https://cdn.example/xyz/storyboards/123-info.json',
        domain: 'cdn.example',
        vodSpecialID: 'xyz',
        broadcastType: 'archive',
        status: 'RECORDED'
    });
    assert.equal(fetches.length, 0, 'configure() must not fetch eagerly');

    const results = [];
    provider.requestPreview(25, (r) => results.push(r));
    assert.equal(results[0].type, 'loading');

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(fetches.length, 1);
    assert.equal(results[1].type, 'storyboard');
    assert.equal(results[1].url, 'https://cdn.example/xyz/storyboards/hi-0.jpg');

    // Subsequent hover must resolve synchronously without further network calls
    const syncResults = [];
    provider.requestPreview(35, (r) => syncResults.push(r));
    assert.equal(syncResults.length, 1);
    assert.equal(syncResults[0].type, 'storyboard');
    assert.equal(fetches.length, 1);
});

test('DvrThumbnailProvider streams HLS keyframes on RECORDING streams without hitting 403 storyboards', async () => {
    const { api } = createThumbContext();
    const tsSeg = buildSyntheticTsSegment({ includeSpsPpsInFirst: true }).full;
    const fetches = [];
    let streamCanceled = false;

    const provider = new api.DvrThumbnailProvider({
        debounceMs: 5,
        decodeFrameImpl: async ({ codec, data }) => `data:image/jpeg;base64,${codec}:${data.length}`,
        fetchImpl: async (url) => {
            fetches.push(url);
            if (url.endsWith('160p30/index-dvr.m3u8')) {
                return {
                    ok: true,
                    status: 200,
                    text: async () => '#EXTM3U\n#EXTINF:10.0,\n0.ts\n#EXTINF:10.0,\n1.ts\n'
                };
            }
            if (url.endsWith('/0.ts')) {
                let sent = false;
                return {
                    ok: true,
                    status: 200,
                    body: {
                        getReader: () => ({
                            read: async () => {
                                if (!sent) {
                                    sent = true;
                                    return { done: false, value: tsSeg };
                                }
                                return { done: true };
                            },
                            cancel: async () => {
                                streamCanceled = true;
                            },
                            releaseLock: () => {}
                        })
                    }
                };
            }
            return { ok: false, status: 404 };
        }
    });

    provider.configure({
        vodId: '456',
        seekPreviewsURL: 'https://cdn.example/live/storyboards/456-info.json',
        domain: 'cdn.example',
        vodSpecialID: 'live',
        broadcastType: 'archive',
        status: 'RECORDING'
    });

    const events = [];
    provider.requestPreview(3, (r) => events.push(r));
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(fetches.some((u) => u.includes('-info.json')), false, 'RECORDING must skip 403 storyboard info.json');
    assert.equal(streamCanceled, true, 'Stream reader must cancel early once keyframe extracted');
    assert.equal(events.at(-1).type, 'image');
    assert.match(events.at(-1).src, /^data:image\/jpeg;base64,avc1\.4d400c:/);

    // Cached segment hover must return synchronously without extra fetch
    const fetchCountBefore = fetches.length;
    const cachedEvents = [];
    provider.requestPreview(5, (r) => cachedEvents.push(r));
    assert.equal(cachedEvents.length, 1);
    assert.equal(cachedEvents[0].type, 'image');
    assert.equal(fetches.length, fetchCountBefore);
});

test('DvrThumbnailProvider falls back to HLS on 403 storyboard when status is unknown, and reset() aborts work', async () => {
    const { api } = createThumbContext();
    const { initSegment, mediaSegment } = buildSyntheticFmp4();
    let aborted = false;

    const provider = new api.DvrThumbnailProvider({
        debounceMs: 5,
        decodeFrameImpl: async ({ codec }) => `data:image/jpeg;base64,${codec}`,
        fetchImpl: async (url, opts) => {
            if (url.includes('-info.json')) {
                return { ok: false, status: 403 };
            }
            if (url.endsWith('160p30/index-dvr.m3u8')) {
                return {
                    ok: true,
                    status: 200,
                    text: async () => '#EXTM3U\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:10,\n0.mp4\n'
                };
            }
            if (url.endsWith('init-0.mp4')) {
                return { ok: true, status: 200, arrayBuffer: async () => initSegment.buffer.slice(0) };
            }
            if (url.endsWith('0.mp4')) {
                if (opts?.signal) {
                    opts.signal.addEventListener('abort', () => { aborted = true; });
                }
                return { ok: true, status: 200, arrayBuffer: async () => mediaSegment.buffer.slice(0) };
            }
            return { ok: false, status: 404 };
        }
    });

    provider.configure({
        vodId: '789',
        seekPreviewsURL: 'https://cdn.example/s/storyboards/789-info.json',
        domain: 'cdn.example',
        vodSpecialID: 's',
        broadcastType: 'archive',
        status: null
    });

    const out = [];
    provider.requestPreview(2, (r) => out.push(r));
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(out.at(-1).type, 'image');
    assert.equal(out.at(-1).src, 'data:image/jpeg;base64,avc1.4d400c');

    // Reset clears cache and mode cleanly
    provider.reset();
    assert.equal(provider.frameCache.size, 0);
    assert.equal(provider.mode, null);
    assert.equal(aborted, false);
});

test('DvrThumbnailProvider.reset() aborts in-flight segment fetch and suppresses stale callback', async () => {
    const { api } = createThumbContext();
    let aborted = false;

    const provider = new api.DvrThumbnailProvider({
        debounceMs: 5,
        decodeFrameImpl: async () => 'data:image/jpeg;base64,ok',
        fetchImpl: async (url, opts) => {
            if (url.endsWith('160p30/index-dvr.m3u8')) {
                return {
                    ok: true,
                    status: 200,
                    text: async () => '#EXTM3U\n#EXTINF:10,\n0.ts\n'
                };
            }
            if (url.endsWith('/0.ts')) {
                return new Promise((_, reject) => {
                    opts.signal.addEventListener('abort', () => {
                        aborted = true;
                        const err = new Error('Aborted');
                        err.name = 'AbortError';
                        reject(err);
                    });
                });
            }
            return { ok: false, status: 404 };
        }
    });

    provider.configure({
        vodId: '999',
        domain: 'cdn.example',
        vodSpecialID: 's',
        broadcastType: 'archive',
        status: 'RECORDING'
    });

    const events = [];
    provider.requestPreview(2, (r) => events.push(r));
    await new Promise((r) => setTimeout(r, 20));
    provider.reset();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(aborted, true, 'reset() must abort in-flight segment fetch');
    assert.equal(events.some((e) => e && e.type === 'image'), false);
    assert.equal(events.some((e) => e && e.type === 'unavailable'), false);
});

test('dvr-thumbnails is idempotent and safe when localStorage throws SecurityError', () => {
    const windowObj = {};
    const ctx = vm.createContext({
        window: windowObj,
        URL,
        Uint8Array,
        DataView,
        Map,
        Set,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        console
    });
    Object.defineProperty(ctx, 'localStorage', {
        get() {
            const err = new Error('Access denied');
            err.name = 'SecurityError';
            throw err;
        }
    });
    assert.doesNotThrow(() => {
        vm.runInContext(source, ctx);
        vm.runInContext(source, ctx);
    });
    assert.ok(ctx.window.__twitchDvrThumbnails);
});
