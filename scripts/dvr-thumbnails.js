// DVR Thumbnail Previews - Storyboard sprites (RECORDED) + Live HLS WebCodecs Keyframe previews (RECORDING)
(function () {
    'use strict';

    if (typeof window !== 'undefined' && window.__twitchDvrThumbnails) return;

    const DEFAULT_DISPLAY_WIDTH = 180;
    const DEFAULT_DISPLAY_HEIGHT = 101;
    const QUALITY_PROBE_ORDER = ['160p30', '360p30', '480p30', '720p30', '720p60', 'chunked'];

    function toHex2(n) {
        return (n & 0xff).toString(16).padStart(2, '0');
    }

    function readUint16BE(bytes, offset) {
        return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
    }

    function readUint32BE(bytes, offset) {
        return (
            ((bytes[offset] << 24) |
                (bytes[offset + 1] << 16) |
                (bytes[offset + 2] << 8) |
                bytes[offset + 3]) >>>
            0
        );
    }

    function readInt32BE(bytes, offset) {
        return (
            (bytes[offset] << 24) |
            (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) |
            bytes[offset + 3]
        );
    }

    function readUint64BE(bytes, offset) {
        return readUint32BE(bytes, offset) * 4294967296 + readUint32BE(bytes, offset + 4);
    }

    function reverseBits32(v) {
        let out = 0;
        for (let i = 0; i < 32; i++) {
            out = (out << 1) | ((v >>> i) & 1);
        }
        return out >>> 0;
    }

    function parseStoryboardSpec(specList, baseUrl) {
        if (!Array.isArray(specList) || specList.length === 0) return null;

        const valid = specList.filter((entry) => {
            if (!entry || typeof entry !== 'object') return false;
            return (
                Number(entry.width) > 0 &&
                Number(entry.height) > 0 &&
                Number(entry.rows) > 0 &&
                Number(entry.cols) > 0 &&
                Number(entry.interval) > 0 &&
                Array.isArray(entry.images) &&
                entry.images.length > 0
            );
        });

        if (valid.length === 0) return null;

        const highEntry = valid.find((e) => String(e.quality || '').toLowerCase() === 'high');
        const chosen =
            highEntry ||
            valid.reduce((best, cur) => (Number(cur.width) > Number(best.width) ? cur : best), valid[0]);

        const images = [];
        for (const img of chosen.images) {
            if (typeof img !== 'string' || !img) continue;
            try {
                images.push(baseUrl ? new URL(img, baseUrl).href : new URL(img).href);
            } catch (e) {
                // Ignore invalid URLs
            }
        }

        if (images.length === 0) return null;

        const rows = Number(chosen.rows);
        const cols = Number(chosen.cols);
        const count = Number(chosen.count) > 0 ? Number(chosen.count) : rows * cols * images.length;

        return {
            count,
            width: Number(chosen.width),
            height: Number(chosen.height),
            rows,
            cols,
            interval: Number(chosen.interval),
            quality: chosen.quality || '',
            images
        };
    }

    function computeStoryboardFrame(
        spec,
        timeSeconds,
        displayWidth = DEFAULT_DISPLAY_WIDTH,
        displayHeight = DEFAULT_DISPLAY_HEIGHT
    ) {
        if (
            !spec ||
            !Array.isArray(spec.images) ||
            spec.images.length === 0 ||
            !(spec.interval > 0) ||
            !(spec.rows > 0) ||
            !(spec.cols > 0) ||
            !(spec.count > 0)
        ) {
            return null;
        }

        const time = Math.max(0, Number(timeSeconds) || 0);
        const frameIndex = Math.max(0, Math.min(spec.count - 1, Math.floor(time / spec.interval)));
        const perSheet = spec.rows * spec.cols;
        const sheetIndex = Math.min(spec.images.length - 1, Math.floor(frameIndex / perSheet));
        const localIndex = frameIndex % perSheet;
        const col = localIndex % spec.cols;
        const row = Math.floor(localIndex / spec.cols);

        return {
            type: 'storyboard',
            url: spec.images[sheetIndex],
            bgPosX: -(col * displayWidth),
            bgPosY: -(row * displayHeight),
            bgWidth: spec.cols * displayWidth,
            bgHeight: spec.rows * displayHeight,
            displayWidth,
            displayHeight
        };
    }

    function parseHlsMediaPlaylist(m3u8Text, baseUrl) {
        const segments = [];
        if (typeof m3u8Text !== 'string' || !m3u8Text) {
            return { segments, totalDuration: 0 };
        }

        const lines = m3u8Text.split(/\r?\n/);
        let currentMapUrl = null;
        let pendingDuration = 0;
        let start = 0;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;

            if (line.startsWith('#EXT-X-MAP:')) {
                const match = line.match(/URI="([^"]+)"/) || line.match(/URI=([^,\s]+)/);
                if (match && match[1]) {
                    try {
                        currentMapUrl = baseUrl ? new URL(match[1], baseUrl).href : new URL(match[1]).href;
                    } catch (e) {
                        currentMapUrl = null;
                    }
                }
                continue;
            }

            if (line.startsWith('#EXTINF:')) {
                const dur = parseFloat(line.slice(8));
                pendingDuration = Number.isFinite(dur) && dur >= 0 ? dur : 0;
                continue;
            }

            if (line.startsWith('#')) {
                continue;
            }

            let url = null;
            try {
                url = baseUrl ? new URL(line, baseUrl).href : new URL(line).href;
            } catch (e) {
                pendingDuration = 0;
                continue;
            }

            const duration = pendingDuration;
            segments.push({
                index: segments.length,
                start,
                duration,
                end: start + duration,
                url,
                mapUrl: currentMapUrl
            });
            start += duration;
            pendingDuration = 0;
        }

        return { segments, totalDuration: start };
    }

    function findSegmentForTime(segments, timeSeconds) {
        if (!Array.isArray(segments) || segments.length === 0) return null;

        const t = Number(timeSeconds);
        if (!Number.isFinite(t) || t <= segments[0].start) {
            return segments[0];
        }

        const last = segments[segments.length - 1];
        if (t >= last.end) {
            return last;
        }

        let lo = 0;
        let hi = segments.length - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const seg = segments[mid];
            if (t < seg.start) {
                hi = mid - 1;
            } else if (t >= seg.end) {
                lo = mid + 1;
            } else {
                return seg;
            }
        }

        const clamped = Math.max(0, Math.min(segments.length - 1, lo));
        return segments[clamped];
    }

    function concatUint8Arrays(arrays) {
        let total = 0;
        for (let i = 0; i < arrays.length; i++) {
            total += arrays[i].length;
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (let i = 0; i < arrays.length; i++) {
            out.set(arrays[i], offset);
            offset += arrays[i].length;
        }
        return out;
    }

    function findAnnexBNalUnits(pes) {
        const starts = [];
        for (let i = 0; i + 3 < pes.length; i++) {
            if (pes[i] === 0 && pes[i + 1] === 0) {
                if (pes[i + 2] === 1) {
                    starts.push({ startCodeOffset: i, headerOffset: i + 3 });
                    i += 2;
                } else if (i + 4 < pes.length && pes[i + 2] === 0 && pes[i + 3] === 1) {
                    starts.push({ startCodeOffset: i, headerOffset: i + 4 });
                    i += 3;
                }
            }
        }
        const units = [];
        for (let i = 0; i < starts.length; i++) {
            const cur = starts[i];
            const endOffset = i + 1 < starts.length ? starts[i + 1].startCodeOffset : pes.length;
            if (cur.headerOffset < endOffset) {
                units.push({
                    startCodeOffset: cur.startCodeOffset,
                    headerOffset: cur.headerOffset,
                    endOffset
                });
            }
        }
        return units;
    }

    function tryFinalizeTsPes(chunks, streamType, cached) {
        if (!chunks || chunks.length === 0) return { complete: false };

        const pes = chunks.length === 1 ? chunks[0] : concatUint8Arrays(chunks);
        const units = findAnnexBNalUnits(pes);
        if (units.length === 0) return { complete: false };

        let hasIdr = false;
        let hasSps = false;
        let hasPps = false;
        let hasVps = false;

        if (streamType === 0x1b) {
            for (const u of units) {
                const nalType = pes[u.headerOffset] & 0x1f;
                if (nalType === 7) {
                    cached.sps = pes.slice(u.startCodeOffset, u.endOffset);
                    hasSps = true;
                } else if (nalType === 8) {
                    cached.pps = pes.slice(u.startCodeOffset, u.endOffset);
                    hasPps = true;
                } else if (nalType === 5) {
                    hasIdr = true;
                }
            }

            if (!hasIdr || !cached.sps || cached.sps.length < 7) {
                return { complete: false };
            }

            // Locate SPS NAL header offset inside cached.sps (after 3- or 4-byte start code)
            const spsHdrOff = cached.sps[2] === 1 ? 3 : 4;
            if (spsHdrOff + 3 >= cached.sps.length) {
                return { complete: false };
            }

            const codec =
                'avc1.' +
                toHex2(cached.sps[spsHdrOff + 1]) +
                toHex2(cached.sps[spsHdrOff + 2]) +
                toHex2(cached.sps[spsHdrOff + 3]);

            const parts = [];
            if (!hasSps) parts.push(cached.sps);
            if (!hasPps && cached.pps) parts.push(cached.pps);
            parts.push(pes);

            const data = parts.length === 1 ? pes.slice() : concatUint8Arrays(parts);
            return { complete: true, codec, data };
        }

        if (streamType === 0x24) {
            for (const u of units) {
                const nalType = (pes[u.headerOffset] >> 1) & 0x3f;
                if (nalType === 32) {
                    cached.vps = pes.slice(u.startCodeOffset, u.endOffset);
                    hasVps = true;
                } else if (nalType === 33) {
                    cached.sps = pes.slice(u.startCodeOffset, u.endOffset);
                    hasSps = true;
                } else if (nalType === 34) {
                    cached.pps = pes.slice(u.startCodeOffset, u.endOffset);
                    hasPps = true;
                } else if (nalType === 19 || nalType === 20 || nalType === 21) {
                    hasIdr = true;
                }
            }

            if (!hasIdr) {
                return { complete: false };
            }

            const parts = [];
            if (!hasVps && cached.vps) parts.push(cached.vps);
            if (!hasSps && cached.sps) parts.push(cached.sps);
            if (!hasPps && cached.pps) parts.push(cached.pps);
            parts.push(pes);

            const data = parts.length === 1 ? pes.slice() : concatUint8Arrays(parts);
            return { complete: true, codec: 'hvc1.1.6.L93.B0', data };
        }

        return { complete: false };
    }

    function extractTsKeyframe(bytes, isFinal = false) {
        if (!bytes || bytes.length < 188) return { complete: false };

        let syncOff = -1;
        const maxScan = Math.min(188, bytes.length);
        for (let i = 0; i < maxScan; i++) {
            if (bytes[i] === 0x47 && (i + 188 >= bytes.length || bytes[i + 188] === 0x47)) {
                syncOff = i;
                break;
            }
        }
        if (syncOff === -1) return { complete: false };

        let pmtPid = -1;
        let videoPid = -1;
        let streamType = -1;
        let currentPesChunks = [];
        const cached = { vps: null, sps: null, pps: null };

        for (let off = syncOff; off + 188 <= bytes.length; off += 188) {
            if (bytes[off] !== 0x47) break;

            const pktEnd = off + 188;
            const pusi = (bytes[off + 1] & 0x40) !== 0;
            const pid = ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
            const afc = (bytes[off + 3] >> 4) & 3;

            if (afc === 0 || afc === 2) continue;

            let p = off + 4;
            if (afc === 3) {
                p += 1 + bytes[p];
            }
            if (p >= pktEnd) continue;

            if (pid === 0 && pusi && pmtPid === -1) {
                p += 1 + bytes[p];
                if (p + 8 <= pktEnd && bytes[p] === 0x00) {
                    const secLen = ((bytes[p + 1] & 0x0f) << 8) | bytes[p + 2];
                    const secEnd = Math.min(pktEnd, p + 3 + secLen - 4);
                    for (let q = p + 8; q + 4 <= secEnd; q += 4) {
                        const progNum = readUint16BE(bytes, q);
                        const candPid = ((bytes[q + 2] & 0x1f) << 8) | bytes[q + 3];
                        if (progNum !== 0) {
                            pmtPid = candPid;
                            break;
                        }
                    }
                }
            } else if (pid === pmtPid && pusi && videoPid === -1) {
                p += 1 + bytes[p];
                if (p + 12 <= pktEnd && bytes[p] === 0x02) {
                    const secLen = ((bytes[p + 1] & 0x0f) << 8) | bytes[p + 2];
                    const secEnd = Math.min(pktEnd, p + 3 + secLen - 4);
                    const progInfoLen = ((bytes[p + 10] & 0x0f) << 8) | bytes[p + 11];
                    let q = p + 12 + progInfoLen;
                    while (q + 5 <= secEnd) {
                        const st = bytes[q];
                        const ep = ((bytes[q + 1] & 0x1f) << 8) | bytes[q + 2];
                        const esLen = ((bytes[q + 3] & 0x0f) << 8) | bytes[q + 4];
                        if (st === 0x1b || st === 0x24) {
                            videoPid = ep;
                            streamType = st;
                            break;
                        }
                        q += 5 + esLen;
                    }
                }
            } else if (pid === videoPid) {
                if (pusi && currentPesChunks.length > 0) {
                    const res = tryFinalizeTsPes(currentPesChunks, streamType, cached);
                    if (res.complete) return res;
                    currentPesChunks = [];
                }

                let ps = p;
                if (pusi && p + 9 <= pktEnd && bytes[p] === 0 && bytes[p + 1] === 0 && bytes[p + 2] === 1) {
                    ps = p + 9 + bytes[p + 8];
                }
                if (ps < pktEnd) {
                    currentPesChunks.push(bytes.subarray(ps, pktEnd));
                }
            }
        }

        if (isFinal && currentPesChunks.length > 0) {
            const res = tryFinalizeTsPes(currentPesChunks, streamType, cached);
            if (res.complete) return res;
        }

        return { complete: false };
    }

    function readIsoBoxes(bytes, start = 0, end = bytes.length) {
        const boxes = [];
        if (!bytes) return boxes;
        const limit = Math.min(bytes.length, end);

        let o = start;
        while (o + 8 <= limit) {
            const size32 = readUint32BE(bytes, o);
            const type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);

            let headerSize = 8;
            let size = size32;

            if (size32 === 1) {
                if (o + 16 > limit) break;
                headerSize = 16;
                size = readUint64BE(bytes, o + 8);
            } else if (size32 === 0) {
                size = limit - o;
            }

            if (size < headerSize || o + size > limit) break;

            boxes.push({ type, off: o, headerSize, sz: size, end: o + size });
            o += size;
        }

        return boxes;
    }

    function buildHevcCodecString(entryType, desc) {
        if (!desc || desc.length < 13) return 'hvc1.1.6.L93.B0';
        const b1 = desc[1];
        const profileSpace = (b1 >> 6) & 0x03;
        const tierFlag = (b1 >> 5) & 0x01;
        const profileIdc = b1 & 0x1f;
        const spaceStr = profileSpace === 0 ? '' : ['A', 'B', 'C'][profileSpace - 1] || '';
        const tierStr = tierFlag ? 'H' : 'L';
        const compatReversed = reverseBits32(readUint32BE(desc, 2)).toString(16);
        const levelIdc = desc[12];

        const constraints = [];
        for (let i = 6; i < 12; i++) {
            constraints.push(desc[i].toString(16).toUpperCase());
        }
        while (constraints.length > 1 && constraints[constraints.length - 1] === '0') {
            constraints.pop();
        }
        const prefix = entryType === 'hev1' ? 'hev1' : 'hvc1';
        return `${prefix}.${spaceStr}${profileIdc}.${compatReversed}.${tierStr}${levelIdc}.${constraints.join('.')}`;
    }

    function buildAv1CodecString(desc) {
        if (!desc || desc.length < 4) return 'av01.0.04M.08';
        const profile = (desc[1] >> 5) & 0x07;
        const level = desc[1] & 0x1f;
        const tier = (desc[2] >> 7) & 0x01 ? 'H' : 'M';
        const highBitDepth = (desc[2] >> 6) & 0x01;
        const twelveBit = (desc[2] >> 5) & 0x01;
        const bitDepth = highBitDepth ? (twelveBit ? 12 : 10) : 8;
        return `av01.${profile}.${String(level).padStart(2, '0')}${tier}.${String(bitDepth).padStart(2, '0')}`;
    }

    function parseFmp4InitSegment(bytes) {
        if (!bytes || bytes.length < 16) return null;

        const topBoxes = readIsoBoxes(bytes, 0, bytes.length);
        const moov = topBoxes.find((b) => b.type === 'moov');
        if (!moov) return null;

        const moovChildren = readIsoBoxes(bytes, moov.off + moov.headerSize, moov.end);
        for (const trak of moovChildren) {
            if (trak.type !== 'trak') continue;

            const tc = readIsoBoxes(bytes, trak.off + trak.headerSize, trak.end);
            const tkhd = tc.find((b) => b.type === 'tkhd');
            const mdia = tc.find((b) => b.type === 'mdia');
            if (!tkhd || !mdia) continue;

            const tkhdVer = bytes[tkhd.off + tkhd.headerSize];
            const trackIdOffset = tkhdVer === 1 ? tkhd.off + tkhd.headerSize + 20 : tkhd.off + tkhd.headerSize + 12;
            if (trackIdOffset + 4 > tkhd.end) continue;
            const trackId = readUint32BE(bytes, trackIdOffset);

            const mc = readIsoBoxes(bytes, mdia.off + mdia.headerSize, mdia.end);
            const hdlr = mc.find((b) => b.type === 'hdlr');
            const minf = mc.find((b) => b.type === 'minf');
            if (!hdlr || !minf || hdlr.off + 20 > hdlr.end) continue;

            const handler = String.fromCharCode(
                bytes[hdlr.off + 16],
                bytes[hdlr.off + 17],
                bytes[hdlr.off + 18],
                bytes[hdlr.off + 19]
            );
            if (handler !== 'vide') continue;

            const stbl = readIsoBoxes(bytes, minf.off + minf.headerSize, minf.end).find((b) => b.type === 'stbl');
            if (!stbl) continue;

            const stsd = readIsoBoxes(bytes, stbl.off + stbl.headerSize, stbl.end).find((b) => b.type === 'stsd');
            if (!stsd || stsd.off + 16 > stsd.end) continue;

            const entry = readIsoBoxes(bytes, stsd.off + 16, stsd.end)[0];
            if (!entry || entry.off + 86 > entry.end) continue;

            const width = readUint16BE(bytes, entry.off + 32);
            const height = readUint16BE(bytes, entry.off + 34);
            const subBoxes = readIsoBoxes(bytes, entry.off + 86, entry.end);
            const cfg = subBoxes.find((b) => b.type === 'avcC' || b.type === 'hvcC' || b.type === 'av1C');
            if (!cfg) continue;

            const description = bytes.slice(cfg.off + cfg.headerSize, cfg.end);
            let codec = entry.type;

            if (cfg.type === 'avcC' && description.length >= 4) {
                codec = 'avc1.' + toHex2(description[1]) + toHex2(description[2]) + toHex2(description[3]);
            } else if (cfg.type === 'hvcC') {
                codec = buildHevcCodecString(entry.type, description);
            } else if (cfg.type === 'av1C') {
                codec = buildAv1CodecString(description);
            }

            return { trackId, codec, description, width, height };
        }

        return null;
    }

    function extractFmp4Keyframe(bytes, videoTrackId) {
        if (!bytes || bytes.length < 16) return { complete: false };

        const topBoxes = readIsoBoxes(bytes, 0, bytes.length);
        const moof = topBoxes.find((b) => b.type === 'moof');
        if (!moof) return { complete: false };

        const moofChildren = readIsoBoxes(bytes, moof.off + moof.headerSize, moof.end);
        for (const traf of moofChildren) {
            if (traf.type !== 'traf') continue;

            const tc = readIsoBoxes(bytes, traf.off + traf.headerSize, traf.end);
            const tfhd = tc.find((b) => b.type === 'tfhd');
            const trun = tc.find((b) => b.type === 'trun');
            if (!tfhd || !trun || tfhd.sz < 16 || trun.sz < 16) continue;

            const trackId = readUint32BE(bytes, tfhd.off + 12);
            if (trackId !== videoTrackId) continue;

            const tfhdFlags = ((bytes[tfhd.off + 9] << 16) | (bytes[tfhd.off + 10] << 8) | bytes[tfhd.off + 11]) >>> 0;
            let tfhdPos = tfhd.off + 16;
            let baseDataOffset = moof.off;

            if (tfhdFlags & 0x01) {
                if (tfhdPos + 8 > tfhd.end) continue;
                baseDataOffset = readUint64BE(bytes, tfhdPos);
                tfhdPos += 8;
            }
            if (tfhdFlags & 0x02) tfhdPos += 4;
            if (tfhdFlags & 0x08) tfhdPos += 4;

            let defaultSampleSize = 0;
            if (tfhdFlags & 0x10 && tfhdPos + 4 <= tfhd.end) {
                defaultSampleSize = readUint32BE(bytes, tfhdPos);
            }

            const trunFlags = ((bytes[trun.off + 9] << 16) | (bytes[trun.off + 10] << 8) | bytes[trun.off + 11]) >>> 0;
            const sampleCount = readUint32BE(bytes, trun.off + 12);
            if (sampleCount === 0) continue;

            let trunPos = trun.off + 16;
            let dataOffset = 0;
            if (trunFlags & 0x001) {
                if (trunPos + 4 > trun.end) continue;
                dataOffset = readInt32BE(bytes, trunPos);
                trunPos += 4;
            }
            if (trunFlags & 0x004) trunPos += 4;
            if (trunFlags & 0x100) trunPos += 4;

            let sampleSize = defaultSampleSize;
            if (trunFlags & 0x200) {
                if (trunPos + 4 > trun.end) continue;
                sampleSize = readUint32BE(bytes, trunPos);
            }

            if (!(sampleSize > 0)) continue;

            const sampleStart = baseDataOffset + dataOffset;
            const sampleEnd = sampleStart + sampleSize;

            if (sampleStart >= 0 && sampleEnd <= bytes.length) {
                return { complete: true, data: bytes.slice(sampleStart, sampleEnd) };
            }

            return { complete: false, neededBytes: sampleEnd };
        }

        return { complete: false };
    }

    function clampTooltipLeft(percent, containerWidth, tooltipWidth) {
        const p = Math.max(0, Math.min(1, Number(percent) || 0));
        if (!(containerWidth > 0)) {
            return { unit: '%', value: p * 100 };
        }
        if (!(tooltipWidth > 0) || tooltipWidth >= containerWidth) {
            return { unit: 'px', value: containerWidth / 2 };
        }
        const half = tooltipWidth / 2;
        const center = Math.max(half, Math.min(containerWidth - half, p * containerWidth));
        return { unit: 'px', value: center };
    }

    let sharedCanvas = null;
    let sharedCtx = null;
    const configSupportCache = new Map();

    async function checkVideoDecoderConfig(config) {
        const descLen = config.description ? config.description.length : 0;
        const descPreview = descLen > 0 ? toHex2(config.description[0]) + toHex2(config.description[1] || 0) : '';
        const cacheKey = `${config.codec}:${config.codedWidth || 0}x${config.codedHeight || 0}:${descLen}:${descPreview}`;
        if (configSupportCache.has(cacheKey)) {
            return configSupportCache.get(cacheKey);
        }
        try {
            const support = await VideoDecoder.isConfigSupported(config);
            const ok = Boolean(support && support.supported);
            configSupportCache.set(cacheKey, ok);
            return ok;
        } catch (e) {
            configSupportCache.set(cacheKey, false);
            return false;
        }
    }

    async function decodeKeyframeToDataUrl({ data, codec, description, width, height, displayWidth, displayHeight }) {
        if (
            typeof VideoDecoder !== 'function' ||
            typeof EncodedVideoChunk !== 'function' ||
            typeof document === 'undefined'
        ) {
            throw new Error('WebCodecs unavailable');
        }

        const outW = displayWidth || DEFAULT_DISPLAY_WIDTH;
        const outH = displayHeight || DEFAULT_DISPLAY_HEIGHT;

        const config = { codec };
        if (description && description.length > 0) config.description = description;
        if (width > 0 && height > 0) {
            config.codedWidth = width;
            config.codedHeight = height;
        }

        const supported = await checkVideoDecoderConfig(config);
        if (!supported) {
            throw new Error(`Unsupported codec: ${codec}`);
        }

        if (!sharedCanvas) {
            sharedCanvas = document.createElement('canvas');
            sharedCanvas.width = outW;
            sharedCanvas.height = outH;
            sharedCtx = sharedCanvas.getContext('2d');
        } else if (sharedCanvas.width !== outW || sharedCanvas.height !== outH) {
            sharedCanvas.width = outW;
            sharedCanvas.height = outH;
        }

        if (!sharedCtx) {
            throw new Error('Canvas 2D context unavailable');
        }

        return new Promise((resolve, reject) => {
            let settled = false;
            let decoder = null;
            const timeout = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    try {
                        if (decoder && decoder.state !== 'closed') decoder.close();
                    } catch (e) {}
                    reject(new Error('Decode timeout'));
                }
            }, 2500);

            const finish = (fn, val) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                try {
                    if (decoder && decoder.state !== 'closed') decoder.close();
                } catch (e) {}
                fn(val);
            };

            try {
                decoder = new VideoDecoder({
                    output: (frame) => {
                        let dataUrl = null;
                        try {
                            sharedCtx.drawImage(frame, 0, 0, outW, outH);
                            dataUrl = sharedCanvas.toDataURL('image/jpeg', 0.8);
                        } finally {
                            try {
                                frame.close();
                            } catch (e) {}
                        }
                        if (dataUrl) finish(resolve, dataUrl);
                        else finish(reject, new Error('Failed to render frame'));
                    },
                    error: (err) => {
                        finish(reject, err instanceof Error ? err : new Error('VideoDecoder error'));
                    }
                });

                decoder.configure(config);
                decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data }));
                decoder.flush().then(() => {
                    if (!settled) finish(reject, new Error('No frame decoded'));
                }).catch((err) => {
                    finish(reject, err);
                });
            } catch (err) {
                finish(reject, err);
            }
        });
    }

    class DvrThumbnailProvider {
        constructor(options = {}) {
            this.fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
            this.hasCustomDecoder = typeof options.decodeFrameImpl === 'function';
            this.decodeFrameImpl = options.decodeFrameImpl || decodeKeyframeToDataUrl;
            this.displayWidth = options.displayWidth || DEFAULT_DISPLAY_WIDTH;
            this.displayHeight = options.displayHeight || DEFAULT_DISPLAY_HEIGHT;
            this.debounceMs = typeof options.debounceMs === 'number' ? options.debounceMs : 90;
            this.maxCacheSize = options.maxCacheSize || 80;
            this.playlistRefreshMs = typeof options.playlistRefreshMs === 'number' ? options.playlistRefreshMs : 30000;

            this.generation = 0;
            this.hoverToken = 0;
            this.debounceTimer = null;
            this.activeFetchController = null;
            this.initAbortController = null;

            this.frameCache = new Map();
            this.failedSegments = new Set();
            this.initCache = new Map();

            this.vodMeta = null;
            this.mode = null; // null | 'storyboard' | 'hls-keyframe' | 'none'
            this.storyboardSpec = null;
            this.hlsSegments = null;
            this.hlsTotalDuration = 0;
            this.selectedQualityUrl = null;
            this.selectedQuality = null;
            this.playlistFetchedAt = 0;
            this.readyPromise = null;
            this.refreshPromise = null;
        }

        configure(vodMeta) {
            this.reset();
            this.vodMeta = vodMeta ? { ...vodMeta } : null;
        }

        reset() {
            this.generation++;
            this.hoverToken++;

            if (this.debounceTimer) {
                clearTimeout(this.debounceTimer);
                this.debounceTimer = null;
            }
            if (this.activeFetchController) {
                try {
                    this.activeFetchController.abort();
                } catch (e) {}
                this.activeFetchController = null;
            }
            if (this.initAbortController) {
                try {
                    this.initAbortController.abort();
                } catch (e) {}
                this.initAbortController = null;
            }

            this.frameCache.clear();
            this.failedSegments.clear();
            this.initCache.clear();
            this.vodMeta = null;
            this.mode = null;
            this.storyboardSpec = null;
            this.hlsSegments = null;
            this.hlsTotalDuration = 0;
            this.selectedQualityUrl = null;
            this.selectedQuality = null;
            this.playlistFetchedAt = 0;
            this.readyPromise = null;
            this.refreshPromise = null;
        }

        cancelPending() {
            this.hoverToken++;
            if (this.debounceTimer) {
                clearTimeout(this.debounceTimer);
                this.debounceTimer = null;
            }
            if (this.activeFetchController) {
                try {
                    this.activeFetchController.abort();
                } catch (e) {}
                this.activeFetchController = null;
            }
        }

        isWebCodecsAvailable() {
            return (
                this.hasCustomDecoder ||
                (typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function')
            );
        }

        async ensureReady() {
            if (this.mode !== null) return this.mode;
            if (!this.vodMeta) {
                this.mode = 'none';
                return 'none';
            }
            if (this.readyPromise) return this.readyPromise;

            const gen = this.generation;
            this.initAbortController = typeof AbortController === 'function' ? new AbortController() : null;
            const signal = this.initAbortController ? this.initAbortController.signal : undefined;

            this.readyPromise = (async () => {
                const { seekPreviewsURL, domain, vodSpecialID, broadcastType, status, vodId } = this.vodMeta;

                // 1. Try storyboard sprite sheets when VOD is recorded (or status unknown)
                if (seekPreviewsURL && status !== 'RECORDING') {
                    try {
                        const resp = await this.fetchImpl(seekPreviewsURL, signal ? { signal } : undefined);
                        if (gen !== this.generation) return 'none';
                        if (resp && resp.ok) {
                            const json = await resp.json();
                            if (gen !== this.generation) return 'none';
                            const spec = parseStoryboardSpec(json, seekPreviewsURL);
                            if (spec) {
                                this.storyboardSpec = spec;
                                this.mode = 'storyboard';
                                return 'storyboard';
                            }
                        }
                    } catch (e) {
                        if (gen !== this.generation) return 'none';
                    }
                }

                // 2. Live / fallback: HLS keyframe preview via WebCodecs
                if (!this.isWebCodecsAvailable() || !domain || !vodSpecialID) {
                    this.mode = 'none';
                    return 'none';
                }

                const isHighlight = String(broadcastType || '').toLowerCase() === 'highlight';
                const playlistFile = isHighlight && vodId ? `highlight-${vodId}.m3u8` : 'index-dvr.m3u8';

                for (const quality of QUALITY_PROBE_ORDER) {
                    if (gen !== this.generation) return 'none';
                    const playlistUrl = `https://${domain}/${vodSpecialID}/${quality}/${playlistFile}`;
                    try {
                        const resp = await this.fetchImpl(playlistUrl, signal ? { signal } : undefined);
                        if (gen !== this.generation) return 'none';
                        if (!resp || !resp.ok) continue;

                        const text = await resp.text();
                        if (gen !== this.generation) return 'none';

                        const parsed = parseHlsMediaPlaylist(text, playlistUrl);
                        if (parsed.segments.length > 0) {
                            this.selectedQuality = quality;
                            this.selectedQualityUrl = playlistUrl;
                            this.hlsSegments = parsed.segments;
                            this.hlsTotalDuration = parsed.totalDuration;
                            this.playlistFetchedAt = Date.now();
                            this.mode = 'hls-keyframe';
                            return 'hls-keyframe';
                        }
                    } catch (e) {
                        if (gen !== this.generation) return 'none';
                    }
                }

                this.mode = 'none';
                return 'none';
            })().finally(() => {
                if (gen === this.generation) {
                    this.readyPromise = null;
                }
            });

            return this.readyPromise;
        }

        async maybeRefreshPlaylist() {
            if (!this.selectedQualityUrl) return;
            if (Date.now() - this.playlistFetchedAt < this.playlistRefreshMs) return;
            if (this.refreshPromise) return this.refreshPromise;

            const gen = this.generation;
            const url = this.selectedQualityUrl;

            this.refreshPromise = (async () => {
                try {
                    const resp = await this.fetchImpl(url);
                    if (gen !== this.generation || !resp || !resp.ok) return;
                    const text = await resp.text();
                    if (gen !== this.generation) return;
                    const parsed = parseHlsMediaPlaylist(text, url);
                    if (parsed.segments.length > 0) {
                        this.hlsSegments = parsed.segments;
                        this.hlsTotalDuration = parsed.totalDuration;
                        this.playlistFetchedAt = Date.now();
                    }
                } catch (e) {
                    // Keep existing playlist on refresh error
                }
            })().finally(() => {
                if (gen === this.generation) {
                    this.refreshPromise = null;
                }
            });

            return this.refreshPromise;
        }

        async streamExtractKeyframe(url, parentController, extractorFn, maxBytes) {
            const streamController = typeof AbortController === 'function' ? new AbortController() : null;
            const onParentAbort = () => {
                if (streamController) {
                    try {
                        streamController.abort();
                    } catch (e) {}
                }
            };
            if (parentController && parentController.signal && streamController) {
                if (parentController.signal.aborted) {
                    onParentAbort();
                } else {
                    parentController.signal.addEventListener('abort', onParentAbort, { once: true });
                }
            }

            try {
                const signal = streamController ? streamController.signal : undefined;
                const resp = await this.fetchImpl(url, signal ? { signal } : undefined);
                if (!resp || !resp.ok) {
                    throw new Error(`HTTP ${resp ? resp.status : 'error'}`);
                }

                if (resp.body && typeof resp.body.getReader === 'function') {
                    const reader = resp.body.getReader();
                    let capacity = 32768;
                    let buffer = new Uint8Array(capacity);
                    let length = 0;

                    try {
                        while (true) {
                            const { done, value } = await reader.read();
                            if (done) {
                                return extractorFn(buffer.subarray(0, length), true);
                            }
                            if (value && value.length > 0) {
                                const needed = length + value.length;
                                if (needed > capacity) {
                                    while (capacity < needed) capacity *= 2;
                                    const next = new Uint8Array(capacity);
                                    next.set(buffer.subarray(0, length), 0);
                                    buffer = next;
                                }
                                buffer.set(value, length);
                                length += value.length;

                                const partial = extractorFn(buffer.subarray(0, length), false);
                                if (partial && partial.complete) {
                                    try {
                                        reader.cancel().catch(() => {});
                                    } catch (e) {}
                                    if (streamController) {
                                        try {
                                            streamController.abort();
                                        } catch (e) {}
                                    }
                                    return partial;
                                }

                                if (length >= maxBytes) {
                                    try {
                                        reader.cancel().catch(() => {});
                                    } catch (e) {}
                                    if (streamController) {
                                        try {
                                            streamController.abort();
                                        } catch (e) {}
                                    }
                                    return extractorFn(buffer.subarray(0, length), true);
                                }
                            }
                        }
                    } finally {
                        try {
                            reader.releaseLock();
                        } catch (e) {}
                    }
                }

                const buf = new Uint8Array(await resp.arrayBuffer());
                return extractorFn(buf, true);
            } finally {
                if (parentController && parentController.signal && typeof parentController.signal.removeEventListener === 'function') {
                    parentController.signal.removeEventListener('abort', onParentAbort);
                }
            }
        }

        cacheFrame(segUrl, dataUrl) {
            if (this.frameCache.has(segUrl)) {
                this.frameCache.delete(segUrl);
            }
            this.frameCache.set(segUrl, dataUrl);
            while (this.frameCache.size > this.maxCacheSize) {
                const oldestKey = this.frameCache.keys().next().value;
                this.frameCache.delete(oldestKey);
            }
        }

        markFailed(segUrl) {
            this.failedSegments.add(segUrl);
            if (this.failedSegments.size > 200) {
                const oldest = this.failedSegments.values().next().value;
                this.failedSegments.delete(oldest);
            }
        }

        requestPreview(timeSeconds, onResult) {
            if (typeof onResult !== 'function') return;

            const token = ++this.hoverToken;
            const gen = this.generation;

            if (this.debounceTimer) {
                clearTimeout(this.debounceTimer);
                this.debounceTimer = null;
            }
            if (this.activeFetchController) {
                try {
                    this.activeFetchController.abort();
                } catch (e) {}
                this.activeFetchController = null;
            }

            if (this.mode === 'none') {
                onResult(null);
                return;
            }

            if (this.mode === 'storyboard') {
                onResult(computeStoryboardFrame(this.storyboardSpec, timeSeconds, this.displayWidth, this.displayHeight));
                return;
            }

            if (this.mode === 'hls-keyframe' && this.hlsSegments) {
                const seg = findSegmentForTime(this.hlsSegments, timeSeconds);
                if (seg && this.frameCache.has(seg.url)) {
                    const cachedUrl = this.frameCache.get(seg.url);
                    this.cacheFrame(seg.url, cachedUrl);
                    onResult({
                        type: 'image',
                        src: cachedUrl,
                        width: this.displayWidth,
                        height: this.displayHeight
                    });
                    return;
                }
                if (seg && this.failedSegments.has(seg.url) && timeSeconds <= this.hlsTotalDuration - 10) {
                    onResult({ type: 'unavailable' });
                    return;
                }
            }

            onResult({ type: 'loading' });

            this.debounceTimer = setTimeout(async () => {
                this.debounceTimer = null;
                if (token !== this.hoverToken || gen !== this.generation) return;

                const mode = await this.ensureReady();
                if (token !== this.hoverToken || gen !== this.generation) return;

                if (mode === 'none') {
                    onResult(null);
                    return;
                }

                if (mode === 'storyboard') {
                    onResult(computeStoryboardFrame(this.storyboardSpec, timeSeconds, this.displayWidth, this.displayHeight));
                    return;
                }

                if (timeSeconds > this.hlsTotalDuration - 10) {
                    await this.maybeRefreshPlaylist();
                    if (token !== this.hoverToken || gen !== this.generation) return;
                }

                const seg = findSegmentForTime(this.hlsSegments, timeSeconds);
                if (!seg) {
                    onResult({ type: 'unavailable' });
                    return;
                }

                if (this.frameCache.has(seg.url)) {
                    const cachedUrl = this.frameCache.get(seg.url);
                    this.cacheFrame(seg.url, cachedUrl);
                    onResult({
                        type: 'image',
                        src: cachedUrl,
                        width: this.displayWidth,
                        height: this.displayHeight
                    });
                    return;
                }

                if (this.failedSegments.has(seg.url)) {
                    onResult({ type: 'unavailable' });
                    return;
                }

                const controller = typeof AbortController === 'function' ? new AbortController() : null;
                this.activeFetchController = controller;
                const maxBytes = this.selectedQuality === 'chunked' ? 1572864 : 262144;

                try {
                    let decodePayload = null;

                    if (seg.mapUrl) {
                        let initInfo = this.initCache.get(seg.mapUrl);
                        if (!initInfo) {
                            const initResp = await this.fetchImpl(
                                seg.mapUrl,
                                controller ? { signal: controller.signal } : undefined
                            );
                            if (token !== this.hoverToken || gen !== this.generation) return;
                            if (!initResp || !initResp.ok) {
                                throw new Error('Init segment fetch failed');
                            }
                            const initBytes = new Uint8Array(await initResp.arrayBuffer());
                            if (token !== this.hoverToken || gen !== this.generation) return;
                            initInfo = parseFmp4InitSegment(initBytes);
                            if (!initInfo) {
                                throw new Error('Invalid fMP4 init segment');
                            }
                            this.initCache.set(seg.mapUrl, initInfo);
                        }

                        const extracted = await this.streamExtractKeyframe(
                            seg.url,
                            controller,
                            (buf) => extractFmp4Keyframe(buf, initInfo.trackId),
                            maxBytes
                        );
                        if (token !== this.hoverToken || gen !== this.generation) return;
                        if (!extracted || !extracted.complete) {
                            throw new Error('fMP4 keyframe incomplete');
                        }

                        decodePayload = {
                            data: extracted.data,
                            codec: initInfo.codec,
                            description: initInfo.description,
                            width: initInfo.width,
                            height: initInfo.height,
                            displayWidth: this.displayWidth,
                            displayHeight: this.displayHeight
                        };
                    } else {
                        const extracted = await this.streamExtractKeyframe(
                            seg.url,
                            controller,
                            (buf, isFinal) => extractTsKeyframe(buf, isFinal),
                            maxBytes
                        );
                        if (token !== this.hoverToken || gen !== this.generation) return;
                        if (!extracted || !extracted.complete) {
                            throw new Error('TS keyframe incomplete');
                        }

                        decodePayload = {
                            data: extracted.data,
                            codec: extracted.codec,
                            displayWidth: this.displayWidth,
                            displayHeight: this.displayHeight
                        };
                    }

                    const dataUrl = await this.decodeFrameImpl(decodePayload);
                    if (gen !== this.generation) return;

                    if (dataUrl) {
                        this.cacheFrame(seg.url, dataUrl);
                        if (token === this.hoverToken) {
                            onResult({
                                type: 'image',
                                src: dataUrl,
                                width: this.displayWidth,
                                height: this.displayHeight
                            });
                        }
                    }
                } catch (err) {
                    const aborted =
                        (controller && controller.signal && controller.signal.aborted) ||
                        (err && err.name === 'AbortError');
                    if (!aborted) {
                        this.markFailed(seg.url);
                        if (token === this.hoverToken && gen === this.generation) {
                            onResult({ type: 'unavailable' });
                        }
                    }
                } finally {
                    if (this.activeFetchController === controller) {
                        this.activeFetchController = null;
                    }
                }
            }, this.debounceMs);
        }
    }

    if (typeof window !== 'undefined') {
        window.__twitchDvrThumbnails = {
            parseStoryboardSpec,
            computeStoryboardFrame,
            parseHlsMediaPlaylist,
            findSegmentForTime,
            extractTsKeyframe,
            readIsoBoxes,
            parseFmp4InitSegment,
            extractFmp4Keyframe,
            clampTooltipLeft,
            DvrThumbnailProvider
        };
    }
})();
