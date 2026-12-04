import { createFile, MP4BoxBuffer, type ISOFile, type Movie, type Sample } from 'mp4box';
import type { FirmwareType, OsdFrame, OsdTimeline, SrtCue, SrtTimeline, VideoInfo } from '../types/osd';
import { parseOsdBuffer } from './osdParser';
import { parseSrtTelemetryFields, parseSrtText } from './srtParser';

export interface Mp4InspectionResult {
  videoInfo: VideoInfo;
  embeddedOsd: OsdTimeline | null;
  embeddedSrt: SrtTimeline | null;
}

interface Mp4BoxSpan {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

const GRID_WIDTH = 53;
const GRID_HEIGHT = 20;

/**
 * Reads top-level ISO BMFF boxes using File.slice() without loading multi-GB files into RAM.
 */
async function readTopLevelBoxes(file: File): Promise<Mp4BoxSpan[]> {
  const boxes: Mp4BoxSpan[] = [];
  let offset = 0;
  while (offset + 8 <= file.size) {
    const headerBuf = await file.slice(offset, offset + 16).arrayBuffer();
    const view = new DataView(headerBuf);
    let size = view.getUint32(0, false);
    const type = String.fromCharCode(
      view.getUint8(4),
      view.getUint8(5),
      view.getUint8(6),
      view.getUint8(7)
    );
    let headerSize = 8;
    if (size === 1 && headerBuf.byteLength >= 16) {
      const hi = view.getUint32(8, false);
      const lo = view.getUint32(12, false);
      size = hi * 2 ** 32 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = file.size - offset;
    }
    if (size < headerSize || offset + size > file.size) break;
    boxes.push({ type, offset, size, headerSize });
    offset += size;
  }
  return boxes;
}

/**
 * Feeds `moov`, `ftyp`, `free`, `udta`, `meta` boxes into MP4Box using File.slice()
 * (fast, low-RAM even for multi-GB 4K DVR files), then inspects auxiliary tracks,
 * H.264/H.265 SEI User Data Unregistered payloads (BetaFPV P1 / ArtLynk), and custom boxes.
 */
export async function inspectMp4File(file: File): Promise<Mp4InspectionResult> {
  const topBoxes = await readTopLevelBoxes(file);
  const mp4file: ISOFile = createFile();

  let movieInfo: Movie | null = null;
  const trackSamples = new Map<number, Sample[]>();

  const readyPromise = new Promise<Movie | null>((resolve) => {
    mp4file.onReady = (info: Movie) => {
      movieInfo = info;
      for (const track of [...info.subtitleTracks, ...info.metadataTracks, ...info.otherTracks]) {
        mp4file.setExtractionOptions(track.id, null, { nbSamples: 50000 });
      }
      mp4file.start();
      resolve(info);
    };
    mp4file.onSamples = (id: number, _user: unknown, samples: Sample[]) => {
      const list = trackSamples.get(id) ?? [];
      list.push(...samples);
      trackSamples.set(id, list);
    };
    setTimeout(() => resolve(movieInfo), 4000);
  });

  const nonMdatBoxes = topBoxes.filter((b) => b.type !== 'mdat');
  const shouldReadWholeFile = file.size <= 64 * 1024 * 1024;
  let wholeFileBytes: Uint8Array | null = null;

  if (shouldReadWholeFile) {
    const ab = await file.arrayBuffer();
    wholeFileBytes = new Uint8Array(ab);
    const buf = MP4BoxBuffer.fromArrayBuffer(ab, 0);
    mp4file.appendBuffer(buf, true);
    mp4file.flush();
  } else {
    for (const box of nonMdatBoxes) {
      if (box.size <= 64 * 1024 * 1024) {
        const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
        const buf = MP4BoxBuffer.fromArrayBuffer(ab, box.offset);
        mp4file.appendBuffer(buf);
      }
    }
    mp4file.flush();
  }

  const info = await readyPromise;
  await new Promise((r) => setTimeout(r, 40));

  const videoInfo = buildVideoInfo(file, info);

  let embeddedOsd: OsdTimeline | null = null;
  let embeddedSrt: SrtTimeline | null = null;

  // 1. Check extracted MP4 subtitle / metadata / other tracks
  if (info) {
    const auxTracks = [...info.subtitleTracks, ...info.metadataTracks, ...info.otherTracks];
    for (const track of auxTracks) {
      let samples = trackSamples.get(track.id) ?? [];

      if (samples.length === 0 && track.nb_samples > 0 && !shouldReadWholeFile) {
        samples = await extractTrackSamplesBySlice(file, mp4file, track.id);
      }

      if (samples.length === 0) continue;

      const codecLower = (track.codec || '').toLowerCase();
      const nameLower = (track.name || '').toLowerCase();

      const parsedFromTrack = tryParseTrackSamples(
        samples,
        track.timescale || 1000,
        file.name,
        codecLower,
        nameLower
      );
      if (parsedFromTrack.osd && !embeddedOsd) {
        embeddedOsd = parsedFromTrack.osd;
      }
      if (parsedFromTrack.srt && !embeddedSrt) {
        embeddedSrt = parsedFromTrack.srt;
      }
    }
  }

  // 2. BetaFPV P1 / ArtLynk SEI User Data Unregistered extraction (ported from ksielick/walksnail-osd-tool artlynk.rs)
  if (!embeddedOsd && info?.videoTracks?.[0]) {
    embeddedOsd = await extractArtlynkSeiOsdFromVideoTrack(
      file,
      mp4file,
      info,
      wholeFileBytes
    );
  }

  // 3. Scan udta / free / skip / meta / custom boxes for embedded OSD payloads
  if (!embeddedOsd) {
    const customBoxSearch = await scanCustomBoxesForEmbeddedOsd(file, topBoxes);
    if (customBoxSearch.osd) embeddedOsd = customBoxSearch.osd;
    if (customBoxSearch.srt && !embeddedSrt) embeddedSrt = customBoxSearch.srt;
  }

  return {
    videoInfo,
    embeddedOsd,
    embeddedSrt,
  };
}

interface RawSampleRef {
  offset: number;
  size: number;
  cts: number;
  dts?: number;
  timescale: number;
}

function getVideoNaluLengthSize(mp4file: ISOFile, trackId: number): number {
  try {
    const trak = mp4file.getTrackById(trackId) as unknown as {
      mdia?: {
        minf?: {
          stbl?: {
            stsd?: {
              entries?: Array<{
                avcC?: { lengthSizeMinusOne?: number };
                hvcC?: { lengthSizeMinusOne?: number };
              }>;
            };
          };
        };
      };
    };
    const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
    const minusOne = entry?.avcC?.lengthSizeMinusOne ?? entry?.hvcC?.lengthSizeMinusOne;
    if (typeof minusOne === 'number') {
      const len = (minusOne & 0x03) + 1;
      if (len >= 1 && len <= 4) return len;
    }
  } catch {
    // ignore
  }
  return 4;
}

/**
 * Extracts BetaFPV P1 / ArtLynk Betaflight OSD embedded inside H.264/H.265 SEI
 * User Data Unregistered NAL units (`sei_type = 5`) inside the MP4 video track.
 * Ported directly from `ksielick/walksnail-osd-tool/backend/src/osd/artlynk.rs`.
 */
async function extractArtlynkSeiOsdFromVideoTrack(
  file: File,
  mp4file: ISOFile,
  info: Movie,
  wholeFileBytes: Uint8Array | null
): Promise<OsdTimeline | null> {
  const vTrack = info.videoTracks[0];
  if (!vTrack) return null;

  const trak = mp4file.getTrackById(vTrack.id) as unknown as {
    samples?: RawSampleRef[];
  };
  const samples = trak?.samples;
  if (!samples || samples.length === 0) return null;

  const codecLower = (vTrack.codec || '').toLowerCase();
  const isHevc =
    codecLower.startsWith('hvc') ||
    codecLower.startsWith('hev') ||
    codecLower.includes('265');
  const naluLenSize = getVideoNaluLengthSize(mp4file, vTrack.id);
  const trackTimescale = vTrack.timescale || 1000;

  const parseSampleForSei = async (sample: RawSampleRef): Promise<OsdFrame | null> => {
    if (!sample || sample.size <= 8 || sample.offset + sample.size > file.size) return null;

    // SEI NALUs sit at the beginning of a video sample; read first 8KB (or full sample if small)
    const probeLen = Math.min(sample.size, 8192);
    let bytes: Uint8Array;
    if (wholeFileBytes) {
      bytes = wholeFileBytes.subarray(sample.offset, sample.offset + probeLen);
    } else {
      const ab = await file.slice(sample.offset, sample.offset + probeLen).arrayBuffer();
      bytes = new Uint8Array(ab);
    }

    const seiPayloads = await collectSeiUserDataPayloads(
      file,
      wholeFileBytes,
      sample.offset,
      sample.size,
      bytes,
      naluLenSize,
      isHevc
    );

    if (seiPayloads.length === 0) return null;

    const cells = new Uint16Array(GRID_WIDTH * GRID_HEIGHT);
    let hasAnyGlyph = false;

    for (const userData of seiPayloads) {
      const parsed = parseArtlynkMspPayload(userData);
      if (!parsed) continue;
      for (const { row, col, code } of parsed) {
        if (col < GRID_WIDTH && row < GRID_HEIGHT && code !== 0x00 && code !== 0x20) {
          cells[row * GRID_WIDTH + col] = code;
          hasAnyGlyph = true;
        }
      }
    }

    if (!hasAnyGlyph) return null;

    const rawCts = Number.isFinite(sample.cts) ? sample.cts : (sample.dts ?? 0);
    const tsScale = sample.timescale || trackTimescale || 1000;
    const timestampMs = Math.max(0, Math.round((rawCts / tsScale) * 1000));

    return {
      timestampMs,
      cols: GRID_WIDTH,
      rows: GRID_HEIGHT,
      cells,
    };
  };

  // Phase 1: Quick probe across first ~120 video frames (~2–4 seconds), matching artlynk.rs
  const probeCount = Math.min(samples.length, 120);
  const frames: OsdFrame[] = [];
  let foundInProbe = false;

  const PROBE_BATCH = 32;
  for (let start = 0; start < probeCount; start += PROBE_BATCH) {
    const slice = samples.slice(start, Math.min(start + PROBE_BATCH, probeCount));
    const batchResults = await Promise.all(slice.map((s) => parseSampleForSei(s)));
    for (const f of batchResults) {
      if (f) {
        frames.push(f);
        foundInProbe = true;
      }
    }
  }

  if (!foundInProbe) {
    return null;
  }

  // Phase 2: Full scan of remaining video samples using concurrent File.slice() batches
  const FULL_BATCH = 64;
  for (let start = probeCount; start < samples.length; start += FULL_BATCH) {
    const slice = samples.slice(start, Math.min(start + FULL_BATCH, samples.length));
    const batchResults = await Promise.all(slice.map((s) => parseSampleForSei(s)));
    for (const f of batchResults) {
      if (f) frames.push(f);
    }
  }

  if (frames.length === 0) return null;

  frames.sort((a, b) => a.timestampMs - b.timestampMs);
  const detectedFirmware = detectFirmwareFromOsdFrames(frames) ?? 'betaflight';

  return {
    source: 'embedded-mp4',
    fileName: `${file.name} (Embedded P1/ArtLynk SEI)`,
    cols: GRID_WIDTH,
    rows: GRID_HEIGHT,
    detectedFirmware,
    formatLabel: 'BetaFPV P1 / ArtLynk SEI OSD',
    frames,
    durationMs: frames[frames.length - 1].timestampMs,
  };
}

async function collectSeiUserDataPayloads(
  file: File,
  wholeFileBytes: Uint8Array | null,
  sampleOffset: number,
  sampleSize: number,
  prefixBytes: Uint8Array,
  naluLenSize: number,
  isHevc: boolean
): Promise<Uint8Array[]> {
  const results: Uint8Array[] = [];
  let pos = 0;
  let parsedAnyAvccNal = false;

  // Try ISO BMFF length-prefixed NALUs first
  while (pos + naluLenSize + 2 <= prefixBytes.length && pos + naluLenSize <= sampleSize) {
    let nalSize = 0;
    for (let k = 0; k < naluLenSize; k++) {
      nalSize = nalSize * 256 + prefixBytes[pos + k];
    }
    if (nalSize <= 1 || pos + naluLenSize + nalSize > sampleSize) {
      break;
    }

    parsedAnyAvccNal = true;
    const nalStartInPrefix = pos + naluLenSize;
    const headerByte = prefixBytes[nalStartInPrefix];
    const nalType = isHevc ? (headerByte >> 1) & 0x3f : headerByte & 0x1f;
    const isSei = isHevc ? nalType === 39 || nalType === 40 : nalType === 6;
    const nalHeaderLen = isHevc ? 2 : 1;

    if (isSei && nalSize > nalHeaderLen + 2) {
      let nalBytes: Uint8Array;
      if (nalStartInPrefix + nalSize <= prefixBytes.length) {
        nalBytes = prefixBytes.subarray(nalStartInPrefix + nalHeaderLen, nalStartInPrefix + nalSize);
      } else if (wholeFileBytes) {
        const absStart = sampleOffset + nalStartInPrefix + nalHeaderLen;
        nalBytes = wholeFileBytes.subarray(absStart, absStart + nalSize - nalHeaderLen);
      } else {
        const absStart = sampleOffset + nalStartInPrefix + nalHeaderLen;
        const ab = await file.slice(absStart, absStart + nalSize - nalHeaderLen).arrayBuffer();
        nalBytes = new Uint8Array(ab);
      }
      extractUserDataFromSeiNal(nalBytes, results);
    }

    pos += naluLenSize + nalSize;
  }

  // Defensive fallback: Annex-B start codes (`00 00 01` or `00 00 00 01`) if not length-prefixed
  if (!parsedAnyAvccNal) {
    const startOffsets: number[] = [];
    for (let i = 0; i + 4 < prefixBytes.length; i++) {
      if (prefixBytes[i] === 0 && prefixBytes[i + 1] === 0 && prefixBytes[i + 2] === 1) {
        startOffsets.push(i + 3);
        i += 2;
      }
    }
    for (let s = 0; s < startOffsets.length; s++) {
      const start = startOffsets[s];
      let end = s + 1 < startOffsets.length ? startOffsets[s + 1] - 3 : prefixBytes.length;
      if (end > start && prefixBytes[end - 1] === 0) end--;
      if (start + 2 >= end) continue;
      const headerByte = prefixBytes[start];
      const nalType = isHevc ? (headerByte >> 1) & 0x3f : headerByte & 0x1f;
      const isSei = isHevc ? nalType === 39 || nalType === 40 : nalType === 6;
      const nalHeaderLen = isHevc ? 2 : 1;
      if (isSei && end - start > nalHeaderLen + 2) {
        extractUserDataFromSeiNal(prefixBytes.subarray(start + nalHeaderLen, end), results);
      }
    }
  }

  return results;
}

/**
 * Strips H.264/H.265 RBSP emulation prevention bytes (`00 00 03` -> `00 00`)
 * and extracts `sei_type === 5` (user_data_unregistered) payloads after the 16-byte UUID.
 */
function extractUserDataFromSeiNal(nalPayload: Uint8Array, out: Uint8Array[]): void {
  const rbsp = removeEmulationPrevention(nalPayload);
  let i = 0;

  while (i < rbsp.length) {
    // Trailing RBSP stop bit (0x80 followed by zeros)
    if (rbsp[i] === 0x80 && i + 1 >= rbsp.length) break;

    let payloadType = 0;
    while (i < rbsp.length && rbsp[i] === 0xff) {
      payloadType += 255;
      i++;
    }
    if (i >= rbsp.length) break;
    payloadType += rbsp[i++];

    let payloadSize = 0;
    while (i < rbsp.length && rbsp[i] === 0xff) {
      payloadSize += 255;
      i++;
    }
    if (i >= rbsp.length) break;
    payloadSize += rbsp[i++];

    if (payloadSize <= 0 || i + payloadSize > rbsp.length) break;

    if (payloadType === 5 && payloadSize > 16) {
      // Skip 16-byte UUID (AV_UUID_LEN = 16 in FFmpeg vf_showinfo.c)
      out.push(rbsp.subarray(i + 16, i + payloadSize));
    }

    i += payloadSize;
  }
}

function removeEmulationPrevention(src: Uint8Array): Uint8Array {
  // Fast path if no `00 00 03` sequence exists
  let hasEp = false;
  for (let i = 0; i + 2 < src.length; i++) {
    if (src[i] === 0x00 && src[i + 1] === 0x00 && src[i + 2] === 0x03) {
      hasEp = true;
      break;
    }
  }
  if (!hasEp) return src;

  const out = new Uint8Array(src.length);
  let outLen = 0;
  let zeroCount = 0;
  for (let i = 0; i < src.length; i++) {
    const b = src[i];
    if (zeroCount === 2 && b === 0x03) {
      zeroCount = 0;
      continue;
    }
    out[outLen++] = b;
    zeroCount = b === 0x00 ? Math.min(2, zeroCount + 1) : 0;
  }
  return out.subarray(0, outLen);
}

/**
 * Parses an ArtLynk SEI User Data payload into `(row, col, code)` tuples.
 * Exact TypeScript translation of `parse_msp_payload` in `ksielick/walksnail-osd-tool/backend/src/osd/artlynk.rs`:
 * 1. Structural removal: strip every 3rd byte (0xFF filler byte every 2 data bytes).
 * 2. Locate all `0xB6 0x03` (`MSP_DISPLAYPORT`, `WRITE_STRING`) command headers: `[0xB6, 0x03, row, col, attr]`.
 * 3. Combine 2-bit page attribute + 8-bit glyph byte: `((attr & 0x03) << 8) | glyphByte`.
 */
function parseArtlynkMspPayload(
  rawBytes: Uint8Array
): Array<{ row: number; col: number; code: number }> | null {
  if (rawBytes.length < 10) return null;

  const tryDecodeData = (data: Uint8Array): Array<{ row: number; col: number; code: number }> | null => {
    if (data.length < 10) return null;
    const commandOffsets: number[] = [];
    for (let i = 0; i < data.length - 1; i++) {
      if (data[i] === 0xb6 && data[i + 1] === 0x03) {
        commandOffsets.push(i);
      }
    }
    if (commandOffsets.length === 0) return null;

    const glyphs: Array<{ row: number; col: number; code: number }> = [];
    for (let i = 0; i < commandOffsets.length; i++) {
      const startOffset = commandOffsets[i];
      if (startOffset + 5 > data.length) continue;

      const row = data[startOffset + 2];
      const col = data[startOffset + 3];
      const attribute = data[startOffset + 4];
      const glyphStart = startOffset + 5;
      const glyphEnd = i + 1 < commandOffsets.length ? commandOffsets[i + 1] - 1 : data.length;

      if (glyphStart < glyphEnd) {
        const numGlyphs = glyphEnd - glyphStart;
        for (let j = 0; j < numGlyphs; j++) {
          if (glyphStart + j >= data.length) break;
          const glyphByte = data[glyphStart + j];
          const code = ((attribute & 0x03) << 8) | glyphByte;
          glyphs.push({
            row,
            col: Math.min(255, col + j),
            code,
          });
        }
      }
    }

    return glyphs.length > 0 ? glyphs : null;
  };

  // Standard ArtLynk format: 2 data bytes + 1 filler byte (0xFF)
  const stripped = new Uint8Array(Math.ceil((rawBytes.length * 2) / 3));
  let sLen = 0;
  for (let i = 0; i < rawBytes.length; i++) {
    if ((i + 1) % 3 !== 0) {
      stripped[sLen++] = rawBytes[i];
    }
  }

  return tryDecodeData(stripped.subarray(0, sLen)) ?? tryDecodeData(rawBytes);
}

function detectFirmwareFromOsdFrames(frames: OsdFrame[]): FirmwareType | undefined {
  const sampleLimit = Math.min(frames.length, 30);
  for (let f = 0; f < sampleLimit; f++) {
    const cells = frames[f].cells;
    let text = '';
    for (let i = 0; i < cells.length; i++) {
      const code = cells[i] & 0xff;
      text += code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : ' ';
    }
    if (text.includes('INAV')) return 'inav';
    if (text.includes('Ardu') || text.includes('ARDU')) return 'ardupilot';
    if (text.includes('BTFL')) return 'betaflight';
  }
  return undefined;
}

function buildVideoInfo(file: File, info: Movie | null): VideoInfo {
  const vTrack = info?.videoTracks?.[0];
  const aTrack = info?.audioTracks?.[0];

  let durationSec = 0;
  if (vTrack && vTrack.timescale > 0 && vTrack.duration > 0) {
    durationSec = vTrack.duration / vTrack.timescale;
  } else if (info && info.timescale > 0 && info.duration > 0) {
    durationSec = info.duration / info.timescale;
  }

  let fps = 0;
  if (vTrack && durationSec > 0 && vTrack.nb_samples > 0) {
    fps = Math.round((vTrack.nb_samples / durationSec) * 100) / 100;
  }

  const bitrateBps =
    vTrack?.bitrate && vTrack.bitrate > 0
      ? vTrack.bitrate
      : durationSec > 0
        ? Math.round((file.size * 8) / durationSec)
        : 0;

  return {
    fileName: file.name,
    fileSize: file.size,
    width: vTrack?.video?.width || vTrack?.track_width || 0,
    height: vTrack?.video?.height || vTrack?.track_height || 0,
    fps,
    bitrateBps,
    durationSec,
    videoCodec: vTrack?.codec || 'Unknown',
    audioCodec: aTrack?.codec || null,
    hasAudio: Boolean(aTrack),
    containerFormat: info?.brands?.join(', ') || 'MP4',
  };
}

async function extractTrackSamplesBySlice(
  file: File,
  mp4file: ISOFile,
  trackId: number
): Promise<Sample[]> {
  try {
    const trak = mp4file.getTrackById(trackId);
    const samples = (trak as unknown as { samples?: Array<{ offset: number; size: number; cts: number; duration: number; timescale: number }> })?.samples;
    if (!samples || samples.length === 0) return [];
    const out: Sample[] = [];
    const count = Math.min(samples.length, 30000);
    for (let i = 0; i < count; i++) {
      const s = samples[i];
      if (s.size <= 0 || s.offset + s.size > file.size) continue;
      const ab = await file.slice(s.offset, s.offset + s.size).arrayBuffer();
      out.push({
        ...(s as unknown as Sample),
        data: new Uint8Array(ab),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function tryParseTrackSamples(
  samples: Sample[],
  timescale: number,
  fileName: string,
  codecLower: string,
  nameLower: string
): { osd: OsdTimeline | null; srt: SrtTimeline | null } {
  const decoder = new TextDecoder('utf-8', { fatal: false });

  let totalBytes = 0;
  for (const s of samples) {
    if (s.data) totalBytes += s.data.byteLength;
  }
  if (totalBytes === 0) return { osd: null, srt: null };

  const firstSample = samples.find((s) => s.data && s.data.byteLength > 0);
  if (!firstSample?.data) return { osd: null, srt: null };

  const sampleText = decoder.decode(firstSample.data).replace(/\0/g, '').trim();

  if (
    sampleText.includes('Signal:') ||
    sampleText.includes('Bitrate:') ||
    sampleText.includes('Delay:') ||
    sampleText.includes('SBat:') ||
    codecLower.includes('tx3g') ||
    codecLower.includes('text')
  ) {
    if (sampleText.includes('-->')) {
      try {
        return { osd: null, srt: parseSrtText(sampleText, fileName, 'embedded-mp4') };
      } catch {
        // continue
      }
    }

    const cues: SrtCue[] = [];
    const discovered = new Set<string>();
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (!s.data || s.data.byteLength === 0) continue;
      let payload = s.data;
      if (payload.byteLength > 2 && codecLower.includes('tx3g')) {
        const len = (payload[0] << 8) | payload[1];
        if (len > 0 && len + 2 <= payload.byteLength) {
          payload = payload.subarray(2, 2 + len);
        }
      }
      const txt = decoder.decode(payload).replace(/\0/g, ' ').trim();
      if (!txt) continue;

      const startMs = Math.round((s.cts / (s.timescale || timescale)) * 1000);
      const durMs = Math.max(100, Math.round((s.duration / (s.timescale || timescale)) * 1000));
      const { fields, fieldOrder } = parseSrtTelemetryFields(txt);
      fieldOrder.forEach((f) => discovered.add(f));
      cues.push({
        index: i + 1,
        startMs,
        endMs: startMs + durMs,
        rawText: txt,
        fields,
        fieldOrder,
      });
    }

    if (cues.length > 0 && (discovered.size > 0 || nameLower.includes('srt'))) {
      return {
        osd: null,
        srt: {
          source: 'embedded-mp4',
          fileName: `${fileName} (Embedded Track)`,
          cues,
          availableFields: Array.from(discovered),
        },
      };
    }
  }

  const merged = new Uint8Array(totalBytes);
  let ptr = 0;
  for (const s of samples) {
    if (s.data) {
      merged.set(s.data, ptr);
      ptr += s.data.byteLength;
    }
  }

  try {
    const osd = parseOsdBuffer(merged.buffer, `${fileName} (Embedded OSD)`, 'embedded-mp4');
    return { osd, srt: null };
  } catch {
    const frames: OsdFrame[] = [];
    const cols = GRID_WIDTH;
    const rows = GRID_HEIGHT;
    const expectedBytes = cols * rows * 2;
    for (const s of samples) {
      if (!s.data) continue;
      if (s.data.byteLength === expectedBytes || s.data.byteLength === expectedBytes + 8) {
        const start = s.data.byteLength === expectedBytes + 8 ? 8 : 0;
        const view = new DataView(s.data.buffer, s.data.byteOffset + start, expectedBytes);
        const cells = new Uint16Array(cols * rows);
        for (let k = 0; k < cols * rows; k++) {
          cells[k] = view.getUint16(k * 2, true);
        }
        const timestampMs = Math.round((s.cts / (s.timescale || timescale)) * 1000);
        frames.push({ timestampMs, cols, rows, cells });
      }
    }
    if (frames.length > 0) {
      return {
        osd: {
          source: 'embedded-mp4',
          fileName: `${fileName} (Embedded Track)`,
          cols,
          rows,
          formatLabel: 'Embedded MP4 OSD Track',
          frames,
          durationMs: frames[frames.length - 1].timestampMs,
        },
        srt: null,
      };
    }
  }

  return { osd: null, srt: null };
}

async function scanCustomBoxesForEmbeddedOsd(
  file: File,
  topBoxes: Mp4BoxSpan[]
): Promise<{ osd: OsdTimeline | null; srt: SrtTimeline | null }> {
  const candidateBoxes = topBoxes.filter(
    (b) => b.type !== 'mdat' && b.type !== 'ftyp' && b.size <= 32 * 1024 * 1024
  );

  const signatures = ['MSPOSD', 'BTFL', 'INAV', 'ARDU', 'KISS', 'QUIC', '$M>', '$X>'];

  for (const box of candidateBoxes) {
    const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
    const bytes = new Uint8Array(ab);

    for (const sig of signatures) {
      const sigBytes = Array.from(sig).map((ch) => ch.charCodeAt(0));
      const idx = findSubarray(bytes, sigBytes);
      if (idx !== -1) {
        try {
          const sliced = bytes.slice(idx);
          const osd = parseOsdBuffer(
            sliced.buffer,
            `${file.name} (${box.type} Embedded OSD)`,
            'embedded-mp4'
          );
          return { osd, srt: null };
        } catch {
          // continue scanning
        }
      }
    }
  }

  return { osd: null, srt: null };
}

function findSubarray(haystack: Uint8Array, needle: number[]): number {
  const limit = haystack.length - needle.length;
  for (let i = 0; i <= limit; i++) {
    let matched = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}
