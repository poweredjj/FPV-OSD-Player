import { createFile, MP4BoxBuffer, type ISOFile, type Movie, type Sample } from 'mp4box';
import type { FirmwareType, OsdFrame, OsdTimeline, SrtCue, SrtTimeline, VideoInfo } from '../types/osd';
import {
  parseFpvUuidBoxBytes,
  parseFpvUuidMetadataFromCachedBoxes,
} from './mp4MetadataEmbedder';
import { parseOsdBuffer } from './osdParser';
import { parseSrtTelemetryFields, parseSrtText } from './srtParser';

export interface Mp4InspectionResult {
  videoInfo: VideoInfo;
  embeddedOsd: OsdTimeline | null;
  embeddedSrt: SrtTimeline | null;
}

export interface Mp4BoxSpan {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

export interface PcmAudioChunkMeta {
  offset: number;
  size: number;
  ctsUs: number;
  durationUs: number;
}

export interface PcmAudioTrackInfo {
  trackId: number;
  codec: string;
  timescale: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  isSigned: boolean;
  isFloat: boolean;
  isLittleEndian: boolean;
  durationSec: number;
  chunks: PcmAudioChunkMeta[];
}

export const PCM_AUDIO_CODECS = new Set([
  'sowt',
  'twos',
  'raw ',
  'lpcm',
  'in24',
  'in32',
  'fl32',
  'fl64',
]);

interface DirectIsoBmffMetadata {
  width: number;
  height: number;
  fps: number;
  bitrateBps: number;
  durationSec: number;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
  brands: string[];
}

const GRID_WIDTH = 53;
const GRID_HEIGHT = 20;

const CONTAINER_BOX_TYPES = new Set([
  'moov',
  'trak',
  'mdia',
  'minf',
  'stbl',
  'dinf',
  'edts',
  'mvex',
  'moof',
  'traf',
  'udta',
  'meta',
]);

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0
  );
}

function readUint64BE(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 2 ** 32 + lo;
}

/**
 * Reads top-level ISO BMFF boxes using File.slice() without loading multi-GB files into RAM.
 */
export async function readTopLevelBoxes(file: File): Promise<Mp4BoxSpan[]> {
  const boxes: Mp4BoxSpan[] = [];
  let offset = 0;
  while (offset + 8 <= file.size) {
    const headerBuf = await file.slice(offset, Math.min(file.size, offset + 16)).arrayBuffer();
    if (headerBuf.byteLength < 8) break;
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
      size = readUint64BE(view, 8);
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

function findChildBoxes(
  bytes: Uint8Array,
  start: number,
  end: number
): Array<{ type: string; offset: number; dataStart: number; end: number }> {
  const out: Array<{ type: string; offset: number; dataStart: number; end: number }> = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readFourCC(bytes, pos + 4);
    let hdr = 8;
    if (size === 1 && pos + 16 <= end) {
      size = readUint64BE(view, pos + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    out.push({ type, offset: pos, dataStart: pos + hdr, end: pos + size });
    pos += size;
  }
  return out;
}

function findNestedBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  targetType: string
): { type: string; offset: number; dataStart: number; end: number } | null {
  for (const child of findChildBoxes(bytes, start, end)) {
    if (child.type === targetType) return child;
    if (CONTAINER_BOX_TYPES.has(child.type)) {
      const innerStart = child.type === 'meta' ? child.dataStart + 4 : child.dataStart;
      if (innerStart < child.end) {
        const found = findNestedBox(bytes, innerStart, child.end, targetType);
        if (found) return found;
      }
    }
  }
  return null;
}

/**
 * Extracts raw `avcC`/`hvcC`/`av1C`/`vpcC` payload bytes directly from a `moov` box.
 * Bypasses `mp4box` v2.6.0 `hvcC.write()` which corrupts byte 13 (`15 << 24` overflows uint16)
 * and `numTemporalLayers` (`& 13` instead of `& 56`).
 */
export function extractRawVideoDecoderDescription(
  moovBytes: Uint8Array | null,
  trackId: number
): Uint8Array | undefined {
  if (!moovBytes || moovBytes.byteLength < 16 || readFourCC(moovBytes, 4) !== 'moov') {
    return undefined;
  }
  try {
    const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
    for (const trak of findChildBoxes(moovBytes, 8, moovBytes.byteLength)) {
      if (trak.type !== 'trak') continue;
      const tkhd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'tkhd');
      if (!tkhd || tkhd.dataStart + 16 > tkhd.end) continue;
      const ver = moovBytes[tkhd.dataStart];
      const id =
        ver === 1 && tkhd.dataStart + 24 <= tkhd.end
          ? view.getUint32(tkhd.dataStart + 20, false)
          : view.getUint32(tkhd.dataStart + 12, false);
      if (id !== trackId) continue;

      const stsd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stsd');
      if (!stsd || stsd.dataStart + 16 > stsd.end) return undefined;
      const entryStart = stsd.dataStart + 8;
      const entrySize = view.getUint32(entryStart, false);
      const entryEnd = Math.min(stsd.end, entryStart + Math.max(8, entrySize));
      const extStart = entryStart + 86;
      if (extStart + 8 > entryEnd) return undefined;
      for (const sub of findChildBoxes(moovBytes, extStart, entryEnd)) {
        if (
          sub.type === 'avcC' ||
          sub.type === 'hvcC' ||
          sub.type === 'av1C' ||
          sub.type === 'vpcC'
        ) {
          return moovBytes.slice(sub.dataStart, sub.end);
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Clones a `moov` box buffer and zeroes `stsz`/`stz2` sample_count on uncompressed PCM or
 * high-sample-count audio tracks so `mp4box` does not allocate millions of per-sample JS objects
 * (which otherwise consumes >2 GB RAM per ISOFile and freezes the tab for many seconds).
 * Box sizes and offsets inside `moov` are completely unchanged.
 */
export function sanitizeMoovBufferForMp4Box(ab: ArrayBuffer): ArrayBuffer {
  const src = new Uint8Array(ab);
  if (src.byteLength < 16 || readFourCC(src, 4) !== 'moov') {
    return ab;
  }

  let copy: Uint8Array | null = null;
  let copyView: DataView | null = null;
  const srcView = new DataView(src.buffer, src.byteOffset, src.byteLength);

  for (const trak of findChildBoxes(src, 8, src.length)) {
    if (trak.type !== 'trak') continue;
    const hdlr = findNestedBox(src, trak.dataStart, trak.end, 'hdlr');
    const handlerType =
      hdlr && hdlr.dataStart + 12 <= hdlr.end
        ? readFourCC(src, hdlr.dataStart + 8)
        : '';

    const stsd = findNestedBox(src, trak.dataStart, trak.end, 'stsd');
    let firstEntryType = '';
    if (stsd && stsd.dataStart + 16 <= stsd.end) {
      firstEntryType = readFourCC(src, stsd.dataStart + 12);
    }

    const stsz =
      findNestedBox(src, trak.dataStart, trak.end, 'stsz') ??
      findNestedBox(src, trak.dataStart, trak.end, 'stz2');
    if (!stsz || stsz.dataStart + 12 > stsz.end) continue;

    const sampleCount = srcView.getUint32(stsz.dataStart + 8, false);
    const isPcmAudio =
      PCM_AUDIO_CODECS.has(firstEntryType) ||
      (handlerType === 'soun' && sampleCount > 500_000);

    if (isPcmAudio && sampleCount > 0) {
      if (!copy) {
        copy = new Uint8Array(ab.slice(0));
        copyView = new DataView(copy.buffer);
      }
      copyView!.setUint32(stsz.dataStart + 8, 0, false);
    }
  }

  const isPrintableFourCC = (bytes: Uint8Array, offset: number): boolean => {
    for (let k = 0; k < 4; k++) {
      const b = bytes[offset + k];
      if (b < 0x20 || b > 0x7e) return false;
    }
    return true;
  };

  const sanitizeInvalidBoxTypes = (start: number, end: number): void => {
    const bytes = copy ?? src;
    for (const child of findChildBoxes(bytes, start, end)) {
      if (!isPrintableFourCC(bytes, child.offset + 4)) {
        if (!copy) {
          copy = new Uint8Array(ab.slice(0));
          copyView = new DataView(copy.buffer);
        }
        // Rewrite QuickTime/vendor non-ASCII metadata box types (e.g. '©uid') to 'free'
        // so mp4box skips them cleanly without aborting moov parsing or shifting offsets.
        copy[child.offset + 4] = 0x66; // 'f'
        copy[child.offset + 5] = 0x72; // 'r'
        copy[child.offset + 6] = 0x65; // 'e'
        copy[child.offset + 7] = 0x65; // 'e'
      } else if (CONTAINER_BOX_TYPES.has(child.type) || child.type === 'ilst') {
        const isFullBoxMeta =
          child.type === 'meta' &&
          child.dataStart + 4 <= child.end &&
          bytes[child.dataStart] === 0 &&
          bytes[child.dataStart + 1] === 0 &&
          bytes[child.dataStart + 2] === 0 &&
          bytes[child.dataStart + 3] === 0;
        const innerStart = isFullBoxMeta ? child.dataStart + 4 : child.dataStart;
        if (innerStart < child.end) {
          sanitizeInvalidBoxTypes(innerStart, child.end);
        }
      }
    }
  };

  sanitizeInvalidBoxTypes(8, src.length);

  return copy ? (copy.buffer as ArrayBuffer) : ab;
}

/**
 * Directly parses chunk-level PCM audio metadata and file offsets from a raw `moov` box
 * (`sowt`, `twos`, `raw `, `lpcm`, `in24`, `in32`, `fl32`, `fl64`) without creating millions
 * of per-sample objects.
 */
export function parsePcmAudioTrackFromMoov(moovBytes: Uint8Array): PcmAudioTrackInfo | null {
  if (moovBytes.byteLength < 16 || readFourCC(moovBytes, 4) !== 'moov') {
    return null;
  }

  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);

  for (const trak of findChildBoxes(moovBytes, 8, moovBytes.length)) {
    if (trak.type !== 'trak') continue;

    const hdlr = findNestedBox(moovBytes, trak.dataStart, trak.end, 'hdlr');
    const handlerType =
      hdlr && hdlr.dataStart + 12 <= hdlr.end
        ? readFourCC(moovBytes, hdlr.dataStart + 8)
        : '';

    const stsd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stsd');
    if (!stsd || stsd.dataStart + 36 > stsd.end) continue;

    const entryStart = stsd.dataStart + 8;
    const entrySize = view.getUint32(entryStart, false);
    const entryEnd = Math.min(stsd.end, entryStart + Math.max(8, entrySize));
    const codec = readFourCC(moovBytes, entryStart + 4);

    if (!PCM_AUDIO_CODECS.has(codec)) continue;
    if (handlerType && handlerType !== 'soun') continue;

    let trackId = 0;
    const tkhd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'tkhd');
    if (tkhd && tkhd.dataStart + 16 <= tkhd.end) {
      const ver = moovBytes[tkhd.dataStart];
      trackId =
        ver === 1 && tkhd.dataStart + 24 <= tkhd.end
          ? view.getUint32(tkhd.dataStart + 20, false)
          : view.getUint32(tkhd.dataStart + 12, false);
    }

    let timescale = 0;
    let mdhdDuration = 0;
    const mdhd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'mdhd');
    if (mdhd && mdhd.dataStart + 20 <= mdhd.end) {
      const ver = moovBytes[mdhd.dataStart];
      if (ver === 1 && mdhd.dataStart + 28 <= mdhd.end) {
        timescale = view.getUint32(mdhd.dataStart + 20, false);
        mdhdDuration = readUint64BE(view, mdhd.dataStart + 24);
      } else {
        timescale = view.getUint32(mdhd.dataStart + 12, false);
        mdhdDuration = view.getUint32(mdhd.dataStart + 16, false);
      }
    }

    const sdVersion = view.getUint16(entryStart + 16, false);
    let channels = entryStart + 26 <= entryEnd ? view.getUint16(entryStart + 24, false) : 1;
    let bitsPerSample = entryStart + 28 <= entryEnd ? view.getUint16(entryStart + 26, false) : 16;
    let sampleRate =
      entryStart + 36 <= entryEnd
        ? Math.round(view.getUint32(entryStart + 32, false) / 65536)
        : 0;
    let lpcmFlags = 0;

    if (sdVersion === 1 && entryStart + 52 <= entryEnd) {
      const bytesPerSampleV1 = view.getUint32(entryStart + 48, false);
      if (bytesPerSampleV1 > 0 && bytesPerSampleV1 <= 8) {
        bitsPerSample = bytesPerSampleV1 * 8;
      }
    } else if (sdVersion === 2 && entryStart + 72 <= entryEnd) {
      sampleRate = Math.round(view.getFloat64(entryStart + 40, false)) || sampleRate;
      channels = view.getUint32(entryStart + 48, false) || channels;
      bitsPerSample = view.getUint32(entryStart + 56, false) || bitsPerSample;
      lpcmFlags = view.getUint32(entryStart + 60, false);
    }

    if (channels <= 0) channels = 1;
    if (sampleRate <= 0) sampleRate = timescale || 44100;
    if (timescale <= 0) timescale = sampleRate;

    // Look for optional `enda` box inside SoundSampleEntry or its `wave` child
    let endaLittleEndian: boolean | null = null;
    const extStart =
      sdVersion === 2 ? entryStart + 72 : sdVersion === 1 ? entryStart + 52 : entryStart + 36;
    if (extStart + 8 <= entryEnd) {
      for (const sub of findChildBoxes(moovBytes, extStart, entryEnd)) {
        if (sub.type === 'enda' && sub.dataStart + 2 <= sub.end) {
          endaLittleEndian = view.getUint16(sub.dataStart, false) === 1;
        } else if (sub.type === 'wave') {
          for (const wsub of findChildBoxes(moovBytes, sub.dataStart, sub.end)) {
            if (wsub.type === 'enda' && wsub.dataStart + 2 <= wsub.end) {
              endaLittleEndian = view.getUint16(wsub.dataStart, false) === 1;
            }
          }
        }
      }
    }

    let isSigned = true;
    let isFloat = false;
    let isLittleEndian = true;

    if (codec === 'sowt') {
      isSigned = true;
      isFloat = false;
      isLittleEndian = true;
      if (bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) {
        bitsPerSample = 16;
      }
    } else if (codec === 'twos') {
      isSigned = true;
      isFloat = false;
      isLittleEndian = false;
      if (bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) {
        bitsPerSample = 16;
      }
    } else if (codec === 'raw ') {
      isSigned = false;
      isFloat = false;
      isLittleEndian = true;
      if (bitsPerSample <= 0) bitsPerSample = 8;
    } else if (codec === 'in24') {
      isSigned = true;
      isFloat = false;
      isLittleEndian = endaLittleEndian ?? false;
      bitsPerSample = 24;
    } else if (codec === 'in32') {
      isSigned = true;
      isFloat = false;
      isLittleEndian = endaLittleEndian ?? false;
      bitsPerSample = 32;
    } else if (codec === 'fl32') {
      isSigned = true;
      isFloat = true;
      isLittleEndian = endaLittleEndian ?? false;
      bitsPerSample = 32;
    } else if (codec === 'fl64') {
      isSigned = true;
      isFloat = true;
      isLittleEndian = endaLittleEndian ?? false;
      bitsPerSample = 64;
    } else if (codec === 'lpcm') {
      isFloat = (lpcmFlags & 1) !== 0;
      isLittleEndian = endaLittleEndian ?? (lpcmFlags & 2) === 0;
      isSigned = (lpcmFlags & 4) !== 0;
      if (bitsPerSample <= 0) bitsPerSample = 16;
    }

    const bytesPerSample = Math.max(1, Math.ceil(bitsPerSample / 8));
    const bytesPerFrame = channels * bytesPerSample;

    // Parse chunk offsets (`stco` or `co64`)
    const stco = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stco');
    const co64 = findNestedBox(moovBytes, trak.dataStart, trak.end, 'co64');
    let chunkOffsets: Float64Array | null = null;
    if (stco && stco.dataStart + 8 <= stco.end) {
      const count = Math.min(
        view.getUint32(stco.dataStart + 4, false),
        Math.floor((stco.end - (stco.dataStart + 8)) / 4)
      );
      chunkOffsets = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        chunkOffsets[i] = view.getUint32(stco.dataStart + 8 + i * 4, false);
      }
    } else if (co64 && co64.dataStart + 8 <= co64.end) {
      const count = Math.min(
        view.getUint32(co64.dataStart + 4, false),
        Math.floor((co64.end - (co64.dataStart + 8)) / 8)
      );
      chunkOffsets = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        chunkOffsets[i] = readUint64BE(view, co64.dataStart + 8 + i * 8);
      }
    }
    if (!chunkOffsets || chunkOffsets.length === 0) continue;

    // Parse `stsc` (sample-to-chunk runs)
    const stsc = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stsc');
    const stscRuns: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
    if (stsc && stsc.dataStart + 8 <= stsc.end) {
      const count = Math.min(
        view.getUint32(stsc.dataStart + 4, false),
        Math.floor((stsc.end - (stsc.dataStart + 8)) / 12)
      );
      for (let i = 0; i < count; i++) {
        const p = stsc.dataStart + 8 + i * 12;
        stscRuns.push({
          firstChunk: view.getUint32(p, false),
          samplesPerChunk: view.getUint32(p + 4, false),
        });
      }
    }
    if (stscRuns.length === 0) continue;

    // Parse `stsz`
    const stsz = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stsz');
    if (!stsz || stsz.dataStart + 12 > stsz.end) continue;
    const uniformSize = view.getUint32(stsz.dataStart + 4, false);
    const stszSampleCount = view.getUint32(stsz.dataStart + 8, false);
    const stszTableStart = stsz.dataStart + 12;

    // Parse `stts`
    const stts = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stts');
    const sttsRuns: Array<{ count: number; delta: number }> = [];
    let sttsTotalDuration = 0;
    if (stts && stts.dataStart + 8 <= stts.end) {
      const count = Math.min(
        view.getUint32(stts.dataStart + 4, false),
        Math.floor((stts.end - (stts.dataStart + 8)) / 8)
      );
      for (let i = 0; i < count; i++) {
        const p = stts.dataStart + 8 + i * 8;
        const c = view.getUint32(p, false);
        const d = view.getUint32(p + 4, false);
        sttsRuns.push({ count: c, delta: d });
        sttsTotalDuration += c * d;
      }
    }

    const totalTicks = mdhdDuration > 0 ? mdhdDuration : sttsTotalDuration;
    const durationSec = timescale > 0 && totalTicks > 0 ? totalTicks / timescale : 0;

    // Handle QuickTime muxers that write uniformSize = 1 when bytesPerFrame > 1
    let effectiveUniformSize = uniformSize;
    if (uniformSize === 1 && bytesPerFrame > 1 && durationSec > 0) {
      const rawTotal = stszSampleCount * uniformSize;
      const expectedTotal = durationSec * sampleRate * bytesPerFrame;
      if (rawTotal * bytesPerFrame >= expectedTotal * 0.9 && rawTotal * bytesPerFrame <= expectedTotal * 1.1) {
        effectiveUniformSize = bytesPerFrame;
      }
    }

    let sttsIdx = 0;
    let sttsRem = sttsRuns[0]?.count ?? 0;
    const consumeSttsTicks = (sampleCount: number): number => {
      let rem = sampleCount;
      let ticks = 0;
      while (rem > 0 && sttsIdx < sttsRuns.length) {
        const run = sttsRuns[sttsIdx];
        const take = Math.min(rem, sttsRem);
        ticks += take * run.delta;
        rem -= take;
        sttsRem -= take;
        if (sttsRem === 0) {
          sttsIdx++;
          sttsRem = sttsRuns[sttsIdx]?.count ?? 0;
        }
      }
      return ticks;
    };

    const chunks: PcmAudioChunkMeta[] = [];
    const maxSubChunkBytes = Math.max(bytesPerFrame, Math.floor(16384 / bytesPerFrame) * bytesPerFrame);
    let stscIdx = 0;
    let sampleCursor = 0;
    let tickCursor = 0;

    for (let c = 0; c < chunkOffsets.length; c++) {
      const chunkNum1 = c + 1;
      while (stscIdx + 1 < stscRuns.length && chunkNum1 >= stscRuns[stscIdx + 1].firstChunk) {
        stscIdx++;
      }
      const samplesInChunk = stscRuns[stscIdx].samplesPerChunk;
      if (samplesInChunk <= 0) continue;

      let chunkByteSize = 0;
      if (effectiveUniformSize > 0) {
        chunkByteSize = samplesInChunk * effectiveUniformSize;
      } else {
        for (let s = 0; s < samplesInChunk; s++) {
          const idx = sampleCursor + s;
          if (idx >= stszSampleCount) break;
          const p = stszTableStart + idx * 4;
          if (p + 4 > stsz.end) break;
          chunkByteSize += view.getUint32(p, false);
        }
      }

      const chunkTicks =
        sttsRuns.length > 0
          ? consumeSttsTicks(samplesInChunk)
          : Math.round((chunkByteSize / bytesPerFrame / sampleRate) * timescale);

      const chunkStartUs = Math.round((tickCursor / timescale) * 1_000_000);
      const chunkDurUs = Math.max(1, Math.round((chunkTicks / timescale) * 1_000_000));

      if (chunkByteSize > 0) {
        if (chunkByteSize <= maxSubChunkBytes * 2) {
          chunks.push({
            offset: chunkOffsets[c],
            size: chunkByteSize,
            ctsUs: chunkStartUs,
            durationUs: chunkDurUs,
          });
        } else {
          let subOffset = 0;
          while (subOffset < chunkByteSize) {
            const partSize = Math.min(maxSubChunkBytes, chunkByteSize - subOffset);
            const fracStart = subOffset / chunkByteSize;
            const fracDur = partSize / chunkByteSize;
            chunks.push({
              offset: chunkOffsets[c] + subOffset,
              size: partSize,
              ctsUs: Math.round(chunkStartUs + chunkDurUs * fracStart),
              durationUs: Math.max(1, Math.round(chunkDurUs * fracDur)),
            });
            subOffset += partSize;
          }
        }
      }

      sampleCursor += samplesInChunk;
      tickCursor += chunkTicks;
    }

    if (chunks.length === 0) continue;

    return {
      trackId,
      codec,
      timescale,
      sampleRate,
      channels,
      bitsPerSample,
      isSigned,
      isFloat,
      isLittleEndian,
      durationSec,
      chunks,
    };
  }

  return null;
}

function parseDirectMoovMetadata(
  ftypBytes: Uint8Array | null,
  moovBytes: Uint8Array | null,
  moofSpans: Uint8Array[],
  mdatTotalBytes: number,
  fileSize: number
): DirectIsoBmffMetadata {
  const meta: DirectIsoBmffMetadata = {
    width: 0,
    height: 0,
    fps: 0,
    bitrateBps: 0,
    durationSec: 0,
    videoCodec: null,
    audioCodec: null,
    hasAudio: false,
    brands: [],
  };

  if (ftypBytes && ftypBytes.length >= 16) {
    const major = readFourCC(ftypBytes, 8).trim();
    if (major) meta.brands.push(major);
    for (let p = 16; p + 4 <= ftypBytes.length; p += 4) {
      const compat = readFourCC(ftypBytes, p).trim();
      if (compat && !meta.brands.includes(compat)) meta.brands.push(compat);
    }
  }

  if (!moovBytes || moovBytes.length < 16) return meta;
  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
  const moovChildren = findChildBoxes(moovBytes, 8, moovBytes.length);

  let mvhdTimescale = 0;
  let mvhdDuration = 0;
  let mehdDuration = 0;

  const mvhd = moovChildren.find((b) => b.type === 'mvhd');
  if (mvhd && mvhd.dataStart + 24 <= mvhd.end) {
    const version = moovBytes[mvhd.dataStart];
    if (version === 1 && mvhd.dataStart + 32 <= mvhd.end) {
      mvhdTimescale = view.getUint32(mvhd.dataStart + 20, false);
      mvhdDuration = readUint64BE(view, mvhd.dataStart + 24);
    } else {
      mvhdTimescale = view.getUint32(mvhd.dataStart + 12, false);
      mvhdDuration = view.getUint32(mvhd.dataStart + 16, false);
    }
  }

  const mvex = moovChildren.find((b) => b.type === 'mvex');
  if (mvex) {
    const mehd = findNestedBox(moovBytes, mvex.dataStart, mvex.end, 'mehd');
    if (mehd && mehd.dataStart + 8 <= mehd.end) {
      const ver = moovBytes[mehd.dataStart];
      mehdDuration =
        ver === 1 && mehd.dataStart + 12 <= mehd.end
          ? readUint64BE(view, mehd.dataStart + 4)
          : view.getUint32(mehd.dataStart + 4, false);
    }
  }

  let videoTimescale = 0;
  let videoDuration = 0;
  let videoSampleCount = 0;
  let videoDataBytes = 0;
  let defaultSampleDuration = 0;

  if (mvex) {
    for (const child of findChildBoxes(moovBytes, mvex.dataStart, mvex.end)) {
      if (child.type === 'trex' && child.dataStart + 24 <= child.end) {
        const defDur = view.getUint32(child.dataStart + 12, false);
        if (defDur > 0 && defaultSampleDuration === 0) {
          defaultSampleDuration = defDur;
        }
      }
    }
  }

  for (const trak of moovChildren.filter((b) => b.type === 'trak')) {
    const hdlr = findNestedBox(moovBytes, trak.dataStart, trak.end, 'hdlr');
    let handlerType = '';
    if (hdlr && hdlr.dataStart + 12 <= hdlr.end) {
      handlerType = readFourCC(moovBytes, hdlr.dataStart + 8);
    }

    const stsd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stsd');
    let firstEntryType = '';
    let stsdWidth = 0;
    let stsdHeight = 0;
    let detailedVideoCodec: string | null = null;

    if (stsd && stsd.dataStart + 16 <= stsd.end) {
      const entryStart = stsd.dataStart + 8;
      const entrySize = view.getUint32(entryStart, false);
      firstEntryType = readFourCC(moovBytes, entryStart + 4);
      const entryEnd = Math.min(stsd.end, entryStart + Math.max(8, entrySize));

      if (
        (handlerType === 'vide' ||
          firstEntryType === 'avc1' ||
          firstEntryType === 'hvc1' ||
          firstEntryType === 'hev1' ||
          firstEntryType === 'mp4v' ||
          firstEntryType === 'av01') &&
        entryStart + 36 <= entryEnd
      ) {
        stsdWidth = view.getUint16(entryStart + 32, false);
        stsdHeight = view.getUint16(entryStart + 34, false);

        // Parse avcC / hvcC inside VisualSampleEntry (starts after 86 bytes from entryStart)
        if (entryStart + 86 < entryEnd) {
          for (const sub of findChildBoxes(moovBytes, entryStart + 86, entryEnd)) {
            if (sub.type === 'avcC' && sub.dataStart + 4 <= sub.end) {
              const prof = moovBytes[sub.dataStart + 1] ?? 0x64;
              const compat = moovBytes[sub.dataStart + 2] ?? 0x00;
              const lvl = moovBytes[sub.dataStart + 3] ?? 0x2a;
              detailedVideoCodec = `${firstEntryType}.${prof.toString(16).padStart(2, '0')}${compat
                .toString(16)
                .padStart(2, '0')}${lvl.toString(16).padStart(2, '0')}`;
            } else if (sub.type === 'hvcC' && sub.dataStart + 13 <= sub.end) {
              const b1 = moovBytes[sub.dataStart + 1] ?? 0;
              const profileSpace = (b1 >> 6) & 0x03;
              const tierFlag = (b1 >> 5) & 0x01;
              const profileIdc = b1 & 0x1f;
              const rawCompat = view.getUint32(sub.dataStart + 2, false);
              let revCompat = 0;
              for (let k = 0; k < 32; k++) {
                revCompat = (revCompat << 1) | ((rawCompat >>> k) & 1);
              }
              const compatHex = (revCompat >>> 0).toString(16).toUpperCase();
              const levelIdc = moovBytes[sub.dataStart + 12] ?? 120;
              const spacePrefix = ['', 'A', 'B', 'C'][profileSpace] ?? '';
              detailedVideoCodec = `${firstEntryType}.${spacePrefix}${profileIdc}.${compatHex}.${
                tierFlag ? 'H' : 'L'
              }${levelIdc}.B0`;
            }
          }
        }
      }
    }

    const isVideo =
      handlerType === 'vide' ||
      firstEntryType === 'avc1' ||
      firstEntryType === 'hvc1' ||
      firstEntryType === 'hev1' ||
      firstEntryType === 'av01';
    const isAudio =
      handlerType === 'soun' ||
      firstEntryType === 'mp4a' ||
      firstEntryType === 'Opus' ||
      firstEntryType === 'ac-3';

    if (isAudio) {
      meta.hasAudio = true;
      if (!meta.audioCodec && firstEntryType) {
        meta.audioCodec = firstEntryType === 'mp4a' ? 'mp4a.40.2' : firstEntryType;
      }
    }

    if (isVideo && meta.width === 0) {
      let tkhdWidth = 0;
      let tkhdHeight = 0;
      const tkhd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'tkhd');
      if (tkhd && tkhd.dataStart + 8 <= tkhd.end) {
        const ver = moovBytes[tkhd.dataStart];
        const wOff = ver === 1 ? tkhd.dataStart + 88 : tkhd.dataStart + 76;
        if (wOff + 8 <= tkhd.end) {
          tkhdWidth = view.getUint16(wOff, false);
          tkhdHeight = view.getUint16(wOff + 4, false);
        }
      }

      meta.width = stsdWidth || tkhdWidth;
      meta.height = stsdHeight || tkhdHeight;
      meta.videoCodec = detailedVideoCodec ?? (firstEntryType || null);

      const mdhd = findNestedBox(moovBytes, trak.dataStart, trak.end, 'mdhd');
      if (mdhd && mdhd.dataStart + 20 <= mdhd.end) {
        const ver = moovBytes[mdhd.dataStart];
        if (ver === 1 && mdhd.dataStart + 28 <= mdhd.end) {
          videoTimescale = view.getUint32(mdhd.dataStart + 20, false);
          videoDuration = readUint64BE(view, mdhd.dataStart + 24);
        } else if (mdhd.dataStart + 20 <= mdhd.end) {
          videoTimescale = view.getUint32(mdhd.dataStart + 12, false);
          videoDuration = view.getUint32(mdhd.dataStart + 16, false);
        }
      }

      // Compute sample count and frame timing from stts & stsz
      const stts = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stts');
      let sttsTotalSamples = 0;
      let sttsTotalDelta = 0;
      if (stts && stts.dataStart + 8 <= stts.end) {
        const entryCount = view.getUint32(stts.dataStart + 4, false);
        let p = stts.dataStart + 8;
        for (let i = 0; i < entryCount && p + 8 <= stts.end; i++) {
          const count = view.getUint32(p, false);
          const delta = view.getUint32(p + 4, false);
          sttsTotalSamples += count;
          sttsTotalDelta += count * delta;
          p += 8;
        }
      }

      const stsz = findNestedBox(moovBytes, trak.dataStart, trak.end, 'stsz');
      let stszCount = 0;
      if (stsz && stsz.dataStart + 12 <= stsz.end) {
        const uniformSize = view.getUint32(stsz.dataStart + 4, false);
        stszCount = view.getUint32(stsz.dataStart + 8, false);
        if (uniformSize > 0) {
          videoDataBytes = uniformSize * stszCount;
        } else {
          let p = stsz.dataStart + 12;
          for (let i = 0; i < stszCount && p + 4 <= stsz.end; i++) {
            videoDataBytes += view.getUint32(p, false);
            p += 4;
          }
        }
      }

      videoSampleCount = Math.max(sttsTotalSamples, stszCount);
      if (videoDuration === 0 && sttsTotalDelta > 0) {
        videoDuration = sttsTotalDelta;
      }
    }
  }

  // Fragmented MP4 fallback (if moof boxes carry samples)
  let moofSamples = 0;
  let moofDelta = 0;
  for (const moof of moofSpans) {
    const mv = new DataView(moof.buffer, moof.byteOffset, moof.byteLength);
    for (const traf of findChildBoxes(moof, 8, moof.length).filter((b) => b.type === 'traf')) {
      let trafDefDur = defaultSampleDuration;
      const tfhd = findNestedBox(moof, traf.dataStart, traf.end, 'tfhd');
      if (tfhd && tfhd.dataStart + 8 <= tfhd.end) {
        const flags =
          (moof[tfhd.dataStart + 1] << 16) |
          (moof[tfhd.dataStart + 2] << 8) |
          moof[tfhd.dataStart + 3];
        let p = tfhd.dataStart + 8;
        if (flags & 0x000001) p += 8;
        if (flags & 0x000002) p += 4;
        if (flags & 0x000008 && p + 4 <= tfhd.end) {
          trafDefDur = mv.getUint32(p, false);
        }
      }
      for (const trun of findChildBoxes(moof, traf.dataStart, traf.end).filter(
        (b) => b.type === 'trun'
      )) {
        if (trun.dataStart + 8 > trun.end) continue;
        const flags =
          (moof[trun.dataStart + 1] << 16) |
          (moof[trun.dataStart + 2] << 8) |
          moof[trun.dataStart + 3];
        const count = mv.getUint32(trun.dataStart + 4, false);
        moofSamples += count;
        let p = trun.dataStart + 8;
        if (flags & 0x000001) p += 4;
        if (flags & 0x000004) p += 4;
        const hasDur = Boolean(flags & 0x000100);
        const hasSize = Boolean(flags & 0x000200);
        const hasFlags = Boolean(flags & 0x000400);
        const hasCts = Boolean(flags & 0x000800);
        for (let i = 0; i < count && p <= trun.end; i++) {
          if (hasDur && p + 4 <= trun.end) {
            moofDelta += mv.getUint32(p, false);
            p += 4;
          } else {
            moofDelta += trafDefDur;
          }
          if (hasSize && p + 4 <= trun.end) p += 4;
          if (hasFlags && p + 4 <= trun.end) p += 4;
          if (hasCts && p + 4 <= trun.end) p += 4;
        }
      }
    }
  }

  if (videoTimescale > 0 && videoDuration > 0 && Number.isFinite(videoDuration / videoTimescale)) {
    meta.durationSec = videoDuration / videoTimescale;
  } else if (mvhdTimescale > 0 && mvhdDuration > 0 && Number.isFinite(mvhdDuration / mvhdTimescale)) {
    meta.durationSec = mvhdDuration / mvhdTimescale;
  } else if (mvhdTimescale > 0 && mehdDuration > 0) {
    meta.durationSec = mehdDuration / mvhdTimescale;
  } else if (videoTimescale > 0 && moofDelta > 0) {
    meta.durationSec = moofDelta / videoTimescale;
  }

  const effectiveSamples = videoSampleCount > 0 ? videoSampleCount : moofSamples;
  if (meta.durationSec > 0 && effectiveSamples > 0) {
    meta.fps = Math.round((effectiveSamples / meta.durationSec) * 100) / 100;
  }

  if (meta.durationSec > 0) {
    const payloadBytes =
      videoDataBytes > 0 ? videoDataBytes : mdatTotalBytes > 0 ? mdatTotalBytes : fileSize;
    meta.bitrateBps = Math.round((payloadBytes * 8) / meta.durationSec);
  }

  return meta;
}

/**
 * Feeds `moov`, `ftyp`, `udta`, `meta` boxes into MP4Box using File.slice()
 * (contiguously mapped so >64MB VTX/Goggles files never stall waiting for skipped `mdat` gaps),
 * then inspects auxiliary tracks, H.264/H.265 SEI User Data Unregistered payloads (BetaFPV P1 / ArtLynk),
 * and custom boxes.
 */
export async function inspectMp4File(file: File): Promise<Mp4InspectionResult> {
  const topBoxes = await readTopLevelBoxes(file);
  const mp4file: ISOFile = createFile(true, undefined, { allowInvalidBoxTypes: true });

  let movieInfo: Movie | null = null;
  let readyTimer: number | null = null;

  const readyPromise = new Promise<Movie | null>((resolve) => {
    mp4file.onReady = (info: Movie) => {
      movieInfo = info;
      if (readyTimer !== null) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      resolve(info);
    };
    readyTimer = window.setTimeout(() => {
      readyTimer = null;
      resolve(movieInfo);
    }, 4000);
  });

  let ftypBytes: Uint8Array | null = null;
  let moovBytes: Uint8Array | null = null;
  const moofBytesList: Uint8Array[] = [];
  let mdatTotalBytes = 0;

  for (const box of topBoxes) {
    if (box.type === 'mdat') {
      mdatTotalBytes += Math.max(0, box.size - box.headerSize);
    }
  }

  let directMeta: ReturnType<typeof parseDirectMoovMetadata>;
  let info: Movie | null = null;
  let uuidMetaOsd: OsdTimeline | null = null;
  let uuidMetaSrt: SrtTimeline | null = null;
  const uuidBoxBuffers: Array<{ box: Mp4BoxSpan; bytes: Uint8Array }> = [];

  try {
    // Feed ONLY non-`mdat` metadata boxes to MP4Box using File.slice() so multi-MB/multi-GB video
    // payloads are never duplicated in RAM during inspection, and sanitize huge PCM audio `stsz`
    // tables inside `moov` before `mp4box` expands them into millions of JS objects.
    const metadataBoxes = topBoxes.filter(
      (b) => b.type !== 'mdat' && b.size <= 64 * 1024 * 1024
    );
    let virtualCursor = 0;
    for (let i = 0; i < metadataBoxes.length; i++) {
      const box = metadataBoxes[i];
      const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
      const u8 = new Uint8Array(ab);
      if (box.type === 'ftyp' && !ftypBytes) ftypBytes = u8;
      else if (box.type === 'moov' && !moovBytes) moovBytes = u8;
      else if (box.type === 'moof' && moofBytesList.length < 32 && box.size <= 4 * 1024 * 1024) {
        moofBytesList.push(u8);
      } else if (box.type === 'uuid') {
        uuidBoxBuffers.push({ box, bytes: u8 });
      }

      const safeAb = box.type === 'moov' ? sanitizeMoovBufferForMp4Box(ab) : ab;
      const buf = MP4BoxBuffer.fromArrayBuffer(safeAb, virtualCursor);
      virtualCursor += safeAb.byteLength;
      mp4file.appendBuffer(buf, i === metadataBoxes.length - 1);
    }
    mp4file.flush();

    // 0. Check open ISO BMFF uuid metadata boxes (`FPVSRT01` / `FPVOSD01`) first
    //    so user-embedded metadata takes priority over older baked-in SEI/tracks.
    const uuidMeta = parseFpvUuidMetadataFromCachedBoxes(file.name, uuidBoxBuffers, moovBytes);
    uuidMetaOsd = uuidMeta.osd;
    uuidMetaSrt = uuidMeta.srt;

    directMeta = parseDirectMoovMetadata(
      ftypBytes,
      moovBytes,
      moofBytesList,
      mdatTotalBytes,
      file.size
    );
    ftypBytes = null;
    moovBytes = null;
    moofBytesList.length = 0;

    info = await readyPromise;
  } finally {
    ftypBytes = null;
    moovBytes = null;
    moofBytesList.length = 0;
    uuidBoxBuffers.length = 0;
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
  }

  const videoInfo = buildVideoInfo(file, info, directMeta);

  let embeddedOsd: OsdTimeline | null = uuidMetaOsd;
  let embeddedSrt: SrtTimeline | null = uuidMetaSrt;

  // 1. Check extracted MP4 subtitle / metadata / other tracks via targeted File.slice() reads
  if (info && (!embeddedOsd || !embeddedSrt)) {
    const auxTracks = [...info.subtitleTracks, ...info.metadataTracks, ...info.otherTracks];
    for (const track of auxTracks) {
      if (track.nb_samples <= 0) continue;
      const samples = await extractTrackSamplesBySlice(file, mp4file, track.id);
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
    embeddedOsd = await extractArtlynkSeiOsdFromVideoTrack(file, mp4file, info);
  }

  // 3. Scan udta / free / skip / meta / uuid / custom boxes for embedded OSD or SRT payloads
  if (!embeddedOsd || !embeddedSrt) {
    const customBoxSearch = await scanCustomBoxesForEmbeddedOsd(file, topBoxes);
    if (customBoxSearch.osd && !embeddedOsd) embeddedOsd = customBoxSearch.osd;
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
  info: Movie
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

  let windowStart = 0;
  let windowBytes: Uint8Array | null = null;
  const readSliceWindowed = async (offset: number, size: number): Promise<Uint8Array> => {
    if (size <= 0 || offset < 0 || offset + size > file.size) return new Uint8Array(0);
    if (
      windowBytes &&
      offset >= windowStart &&
      offset + size <= windowStart + windowBytes.byteLength
    ) {
      const rel = offset - windowStart;
      return windowBytes.subarray(rel, rel + size);
    }
    const readEnd = Math.min(file.size, offset + Math.max(size, 4 * 1024 * 1024));
    const ab = await file.slice(offset, readEnd).arrayBuffer();
    windowStart = offset;
    windowBytes = new Uint8Array(ab);
    const rel = offset - windowStart;
    return windowBytes.subarray(rel, Math.min(windowBytes.byteLength, rel + size));
  };

  const parseSampleForSei = async (
    sample: RawSampleRef,
    useWindowedReader: boolean
  ): Promise<OsdFrame | null> => {
    if (!sample || sample.size <= 8 || sample.offset + sample.size > file.size) return null;

    // SEI NALUs sit at the beginning of a video sample; read first 8KB (or full sample if small)
    const probeLen = Math.min(sample.size, 8192);
    let bytes: Uint8Array;
    if (useWindowedReader) {
      bytes = await readSliceWindowed(sample.offset, probeLen);
    } else {
      const ab = await file.slice(sample.offset, sample.offset + probeLen).arrayBuffer();
      bytes = new Uint8Array(ab);
    }

    const seiPayloads = await collectSeiUserDataPayloads(
      file,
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
    const batchResults = await Promise.all(slice.map((s) => parseSampleForSei(s, false)));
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

  // Phase 2: Sequential scan of remaining video samples via bounded 4MB rolling slice window
  for (let i = probeCount; i < samples.length; i++) {
    const f = await parseSampleForSei(samples[i], true);
    if (f) frames.push(f);
    if ((i & 255) === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  windowBytes = null;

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
 * Exact TypeScript translation of `parse_msp_payload` in `ksielick/walksnail-osd-tool/backend/src/osd/artlynk.rs`.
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

function buildVideoInfo(
  file: File,
  info: Movie | null,
  directMeta: DirectIsoBmffMetadata
): VideoInfo {
  const vTrack = info?.videoTracks?.[0];
  const aTrack = info?.audioTracks?.[0];

  let durationSec = 0;
  if (vTrack && vTrack.timescale > 0 && vTrack.duration > 0) {
    durationSec = vTrack.duration / vTrack.timescale;
  } else if (info && info.timescale > 0 && info.duration > 0) {
    durationSec = info.duration / info.timescale;
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    durationSec = directMeta.durationSec;
  }

  let fps = 0;
  if (vTrack && durationSec > 0 && vTrack.nb_samples > 0) {
    fps = Math.round((vTrack.nb_samples / durationSec) * 100) / 100;
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    fps = directMeta.fps;
  }

  const bitrateBps =
    vTrack?.bitrate && vTrack.bitrate > 0
      ? vTrack.bitrate
      : directMeta.bitrateBps > 0
        ? directMeta.bitrateBps
        : durationSec > 0
          ? Math.round((file.size * 8) / durationSec)
          : 0;

  const width = vTrack?.video?.width || vTrack?.track_width || directMeta.width || 0;
  const height = vTrack?.video?.height || vTrack?.track_height || directMeta.height || 0;

  return {
    fileName: file.name,
    fileSize: file.size,
    width,
    height,
    fps,
    bitrateBps,
    durationSec,
    videoCodec: vTrack?.codec || directMeta.videoCodec || 'Unknown',
    audioCodec: aTrack?.codec || directMeta.audioCodec || null,
    hasAudio: Boolean(aTrack) || directMeta.hasAudio,
    containerFormat: info?.brands?.join(', ') || directMeta.brands.join(', ') || 'MP4',
  };
}

async function extractTrackSamplesBySlice(
  file: File,
  mp4file: ISOFile,
  trackId: number
): Promise<Sample[]> {
  try {
    const trak = mp4file.getTrackById(trackId);
    const samples = (
      trak as unknown as {
        samples?: Array<{
          offset: number;
          size: number;
          cts: number;
          duration: number;
          timescale: number;
        }>;
      }
    )?.samples;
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
  let foundOsd: OsdTimeline | null = null;
  let foundSrt: SrtTimeline | null = null;

  for (const box of candidateBoxes) {
    const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
    const bytes = new Uint8Array(ab);

    if (box.type === 'uuid') {
      const parsedUuid = parseFpvUuidBoxBytes(bytes, file.name);
      if (parsedUuid) {
        if (parsedUuid.osd && !foundOsd) foundOsd = parsedUuid.osd;
        if (parsedUuid.srt && !foundSrt) foundSrt = parsedUuid.srt;
        if (foundOsd && foundSrt) break;
        continue;
      }
    }

    if (!foundOsd) {
      for (const sig of signatures) {
        const sigBytes = Array.from(sig).map((ch) => ch.charCodeAt(0));
        const idx = findSubarray(bytes, sigBytes);
        if (idx !== -1) {
          try {
            const sliced = bytes.slice(idx);
            foundOsd = parseOsdBuffer(
              sliced.buffer,
              `${file.name} (${box.type} Embedded OSD)`,
              'embedded-mp4'
            );
            break;
          } catch {
            // continue scanning
          }
        }
      }
    }

    if (foundOsd && foundSrt) break;
  }

  return { osd: foundOsd, srt: foundSrt };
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
