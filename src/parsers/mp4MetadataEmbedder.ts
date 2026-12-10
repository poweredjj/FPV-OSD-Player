import type { FirmwareType, OsdTimeline, SrtTimeline } from '../types/osd';
import type { Mp4BoxSpan } from './mp4Parser';
import { parseOsdBuffer } from './osdParser';
import { parseSrtText } from './srtParser';

/**
 * Open ISO BMFF UUID Metadata Embedding Standard for FPV Telemetry (`fpv-srt-uuid-v1` & `fpv-osd-uuid-v1`)
 *
 * Designed for 100% lossless, zero-reencode embedding of DJI/Walksnail/OpenIPC `.srt` telemetry subtitles
 * and MSPOSD/Walksnail `.osd` binary streams inside standard `.mp4`/`.mov`/`.m4v` containers.
 *
 * Container placement:
 * - Standard ISO/IEC 14496-12 `uuid` box placed at MP4 top-level (typically after `mdat`/`moov` so existing
 *   sample chunk offsets `stco`/`co64` remain completely unmodified). Compliant readers SHOULD also accept
 *   the same `uuid` boxes nested directly under `moov` or `moov/udta`.
 *
 * Binary layout of `uuid` box:
 * - `[0..3]`   `uint32 BE` total box size (or `1` + 8-byte `largesize` if `>= 4 GiB`)
 * - `[4..7]`   `4 ASCII` box type `'uuid'` (`0x75756964`)
 * - `[8..23]`  `16 bytes` fixed UUID (`usertype`):
 *     - SRT Metadata Standard (`FPV_SRT_UUID`): `6670762d-7372-7431-0000-000000000001` (`"fpv-srt1" + 7*0x00 + 0x01`)
 *     - OSD Metadata Standard (`FPV_OSD_UUID`): `6670762d-6f73-6431-0000-000000000001` (`"fpv-osd1" + 7*0x00 + 0x01`)
 * - Payload (starting immediately after the 16-byte UUID):
 *     - `[0..7]`    `8 ASCII` magic header: `'FPVSRT01'` (SRT) or `'FPVOSD01'` (OSD)
 *     - `[8..9]`    `uint16 BE` format version (`1`)
 *     - `[10..11]`  `uint16 BE` flags (`0` = uncompressed UTF-8 / raw binary)
 *     - `[12..15]`  `uint32 BE` `metaJsonByteLength`
 *     - `[next]`    UTF-8 JSON descriptor object (`standard`, `version`, `originalFileName`, counts, etc.)
 *     - `[next 4B]` `uint32 BE` `payloadByteLength`
 *     - `[rest]`    For `FPVSRT01`: UTF-8 standard `.srt` subtitle file text.
 *                   For `FPVOSD01`: Raw `.osd` or `MSPOSD\0` binary frame stream.
 */

export const FPV_SRT_UUID_BYTES = new Uint8Array([
  0x66, 0x70, 0x76, 0x2d, 0x73, 0x72, 0x74, 0x31,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
]);

export const FPV_OSD_UUID_BYTES = new Uint8Array([
  0x66, 0x70, 0x76, 0x2d, 0x6f, 0x73, 0x64, 0x31,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
]);

const FPV_SRT_MAGIC = 'FPVSRT01';
const FPV_OSD_MAGIC = 'FPVOSD01';
const FPV_META_FORMAT_VERSION = 1;
const MAX_METADATA_BOX_BYTES = 64 * 1024 * 1024;

interface FpvSrtMetaDescriptor {
  standard?: string;
  version?: number;
  originalFileName?: string;
  cueCount?: number;
  fields?: string[];
}

interface FpvOsdMetaDescriptor {
  standard?: string;
  version?: number;
  originalFileName?: string;
  formatLabel?: string;
  detectedFirmware?: FirmwareType;
  cols?: number;
  rows?: number;
  frameCount?: number;
}

const FIRMWARE_TO_MSPOSD_VARIANT: Record<FirmwareType, number> = {
  betaflight: 0,
  inav: 1,
  ardupilot: 2,
  kiss: 3,
  quicksilver: 4,
};

function bytesEqualAt(haystack: Uint8Array, offset: number, expected: Uint8Array): boolean {
  if (offset < 0 || offset + expected.byteLength > haystack.byteLength) return false;
  for (let i = 0; i < expected.byteLength; i++) {
    if (haystack[offset + i] !== expected[i]) return false;
  }
  return true;
}

function readAsciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < bytes.byteLength; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  return (
    `${String(hours).padStart(2, '0')}:` +
    `${String(minutes).padStart(2, '0')}:` +
    `${String(seconds).padStart(2, '0')},` +
    `${String(millis).padStart(3, '0')}`
  );
}

/**
 * Serializes a parsed `SrtTimeline` back into canonical UTF-8 `.srt` subtitle text.
 */
export function serializeSrtTimeline(timeline: SrtTimeline): string {
  if (timeline.rawText && timeline.rawText.trim().length > 0) {
    return timeline.rawText;
  }
  if (timeline.cues.length === 0) return '';

  const blocks: string[] = [];
  for (let i = 0; i < timeline.cues.length; i++) {
    const cue = timeline.cues[i];
    const idx = Number.isFinite(cue.index) && cue.index > 0 ? cue.index : i + 1;
    const startStr = formatSrtTimestamp(cue.startMs);
    const endStr = formatSrtTimestamp(Math.max(cue.endMs, cue.startMs + 100));
    blocks.push(`${idx}\n${startStr} --> ${endStr}\n${cue.rawText}`);
  }
  return `${blocks.join('\n\n')}\n`;
}

/**
 * Serializes an `OsdTimeline` into standard MSPOSD v1 binary bytes when original raw bytes
 * are unavailable. Preserves exact original `.osd` buffer whenever `timeline.rawBytes` exists.
 */
export function serializeOsdTimelineToMspOsd(
  timeline: OsdTimeline,
  firmwareOverride?: FirmwareType
): Uint8Array {
  if (timeline.rawBytes && timeline.rawBytes.byteLength >= 8) {
    return timeline.rawBytes;
  }

  const cols = Math.max(1, Math.min(255, Math.round(timeline.cols || 53)));
  const rows = Math.max(1, Math.min(255, Math.round(timeline.rows || 20)));
  const totalCells = cols * rows;
  const frames = timeline.frames;
  const headerSize = 18;
  const perFrameBytes = 8 + totalCells * 2;
  const out = new Uint8Array(headerSize + frames.length * perFrameBytes);
  const view = new DataView(out.buffer);

  // "MSPOSD\0" (7 bytes)
  const sig = 'MSPOSD';
  for (let i = 0; i < sig.length; i++) {
    out[i] = sig.charCodeAt(i);
  }
  out[6] = 0;
  view.setUint16(7, 1, true); // version = 1 (18-byte header)
  out[9] = cols;
  out[10] = rows;
  out[11] = 24; // char pixel width hint
  out[12] = 36; // char pixel height hint
  view.setUint16(13, 0, true);
  view.setUint16(15, 0, true);
  const fw = timeline.detectedFirmware ?? firmwareOverride ?? 'betaflight';
  out[17] = FIRMWARE_TO_MSPOSD_VARIANT[fw] ?? 0;

  let offset = headerSize;
  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    const tsMs = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(frame.timestampMs)));
    view.setUint32(offset, tsMs, true);
    view.setUint32(offset + 4, totalCells, true);
    const copyLen = Math.min(totalCells, frame.cells.length);
    for (let c = 0; c < copyLen; c++) {
      view.setUint16(offset + 8 + c * 2, frame.cells[c], true);
    }
    offset += perFrameBytes;
  }

  return out;
}

function buildFpvUuidBoxBytes(
  uuidBytes: Uint8Array,
  magic: string,
  metaDescriptor: object,
  payloadBytes: Uint8Array
): Uint8Array {
  const encoder = new TextEncoder();
  const metaJsonBytes = encoder.encode(JSON.stringify(metaDescriptor));
  // 8 (box hdr) + 16 (uuid) + 8 (magic) + 2 (ver) + 2 (flags) + 4 (metaLen) + metaJson + 4 (dataLen) + data
  const bodySize = 16 + 8 + 2 + 2 + 4 + metaJsonBytes.byteLength + 4 + payloadBytes.byteLength;
  const totalSize = 8 + bodySize;
  if (totalSize > 0xffffffff) {
    throw new Error('Metadata payload is too large for a single MP4 uuid box.');
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, totalSize, false);
  // 'uuid'
  out[4] = 0x75;
  out[5] = 0x75;
  out[6] = 0x69;
  out[7] = 0x64;
  out.set(uuidBytes, 8);

  let pos = 24;
  for (let i = 0; i < 8; i++) {
    out[pos + i] = magic.charCodeAt(i);
  }
  pos += 8;

  view.setUint16(pos, FPV_META_FORMAT_VERSION, false);
  view.setUint16(pos + 2, 0, false); // flags = 0
  view.setUint32(pos + 4, metaJsonBytes.byteLength, false);
  pos += 8;

  out.set(metaJsonBytes, pos);
  pos += metaJsonBytes.byteLength;

  view.setUint32(pos, payloadBytes.byteLength, false);
  pos += 4;

  out.set(payloadBytes, pos);
  return out;
}

/**
 * Parses a single raw ISO BMFF `uuid` box (either top-level or nested inside `moov`/`udta`)
 * conforming to `fpv-srt-uuid-v1` or `fpv-osd-uuid-v1`.
 */
export function parseFpvUuidBoxBytes(
  boxBytes: Uint8Array,
  sourceVideoName: string
): { osd: OsdTimeline | null; srt: SrtTimeline | null } | null {
  if (boxBytes.byteLength < 8 + 16 + 16) return null;
  const view = new DataView(boxBytes.buffer, boxBytes.byteOffset, boxBytes.byteLength);
  const rawSize = view.getUint32(0, false);
  const type = readAsciiAt(boxBytes, 4, 4);
  if (type !== 'uuid') return null;

  const headerSize = rawSize === 1 ? 16 : 8;
  const uuidOffset = headerSize;
  const payloadOffset = uuidOffset + 16;
  if (payloadOffset + 16 > boxBytes.byteLength) return null;

  const isSrt = bytesEqualAt(boxBytes, uuidOffset, FPV_SRT_UUID_BYTES);
  const isOsd = !isSrt && bytesEqualAt(boxBytes, uuidOffset, FPV_OSD_UUID_BYTES);
  if (!isSrt && !isOsd) return null;

  const expectedMagic = isSrt ? FPV_SRT_MAGIC : FPV_OSD_MAGIC;
  const magic = readAsciiAt(boxBytes, payloadOffset, 8);
  if (magic !== expectedMagic) return null;

  const version = view.getUint16(payloadOffset + 8, false);
  if (version === 0 || version > FPV_META_FORMAT_VERSION) return null;

  const metaJsonLength = view.getUint32(payloadOffset + 12, false);
  const metaJsonStart = payloadOffset + 16;
  const metaJsonEnd = metaJsonStart + metaJsonLength;
  if (metaJsonEnd + 4 > boxBytes.byteLength) return null;

  const decoder = new TextDecoder('utf-8', { fatal: false });
  let metaJson: Record<string, unknown> = {};
  if (metaJsonLength > 0) {
    try {
      metaJson = JSON.parse(decoder.decode(boxBytes.subarray(metaJsonStart, metaJsonEnd))) as Record<
        string,
        unknown
      >;
    } catch {
      metaJson = {};
    }
  }

  const dataLen = view.getUint32(metaJsonEnd, false);
  const dataStart = metaJsonEnd + 4;
  const dataEnd = dataStart + dataLen;
  if (dataLen === 0 || dataEnd > boxBytes.byteLength) return null;

  if (isSrt) {
    const desc = metaJson as FpvSrtMetaDescriptor;
    const rawCopy = new Uint8Array(dataLen);
    rawCopy.set(boxBytes.subarray(dataStart, dataEnd));
    const srtText = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(rawCopy);
    const displayName =
      typeof desc.originalFileName === 'string' && desc.originalFileName.trim()
        ? desc.originalFileName.trim()
        : `${sourceVideoName} (Embedded SRT Metadata)`;
    const timeline = parseSrtText(srtText, displayName, 'embedded-mp4', rawCopy);
    if (timeline.cues.length === 0) return null;
    return {
      osd: null,
      srt: timeline,
    };
  }

  const desc = metaJson as FpvOsdMetaDescriptor;
  const rawCopy = new Uint8Array(dataLen);
  rawCopy.set(boxBytes.subarray(dataStart, dataEnd));
  const displayName =
    typeof desc.originalFileName === 'string' && desc.originalFileName.trim()
      ? desc.originalFileName.trim()
      : `${sourceVideoName} (Embedded OSD Metadata)`;
  const parsedOsd = parseOsdBuffer(rawCopy.buffer, displayName, 'embedded-mp4');
  return {
    osd: {
      ...parsedOsd,
      detectedFirmware: parsedOsd.detectedFirmware ?? desc.detectedFirmware,
      rawBytes: rawCopy,
    },
    srt: null,
  };
}

function readUint64BE(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 2 ** 32 + lo;
}

function findNestedUuidBoxSpans(
  bytes: Uint8Array,
  start: number,
  end: number,
  out: Array<{ offset: number; end: number }>
): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readAsciiAt(bytes, pos + 4, 4);
    let hdr = 8;
    if (size === 1 && pos + 16 <= end) {
      size = readUint64BE(view, pos + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    const boxEnd = pos + size;
    if (type === 'uuid') {
      out.push({ offset: pos, end: boxEnd });
    } else if (type === 'udta') {
      findNestedUuidBoxSpans(bytes, pos + hdr, boxEnd, out);
    } else if (type === 'meta' && pos + hdr + 4 < boxEnd) {
      findNestedUuidBoxSpans(bytes, pos + hdr + 4, boxEnd, out);
    }
    pos = boxEnd;
  }
}

/**
 * Scans top-level `uuid` boxes (and optional `moov`/`udta` child `uuid` boxes) for embedded
 * `fpv-srt-uuid-v1` and `fpv-osd-uuid-v1` metadata.
 */
export function parseFpvUuidMetadataFromCachedBoxes(
  sourceVideoName: string,
  topUuidBoxes: Array<{ box: Mp4BoxSpan; bytes: Uint8Array }>,
  moovBytes?: Uint8Array | null
): { osd: OsdTimeline | null; srt: SrtTimeline | null } {
  let osd: OsdTimeline | null = null;
  let srt: SrtTimeline | null = null;

  for (const { bytes } of topUuidBoxes) {
    const parsed = parseFpvUuidBoxBytes(bytes, sourceVideoName);
    if (!parsed) continue;
    if (parsed.osd && !osd) osd = parsed.osd;
    if (parsed.srt && !srt) srt = parsed.srt;
    if (osd && srt) return { osd, srt };
  }

  if (moovBytes && moovBytes.byteLength >= 16) {
    const nestedSpans: Array<{ offset: number; end: number }> = [];
    findNestedUuidBoxSpans(moovBytes, 8, moovBytes.byteLength, nestedSpans);
    for (const span of nestedSpans) {
      const parsed = parseFpvUuidBoxBytes(moovBytes.subarray(span.offset, span.end), sourceVideoName);
      if (!parsed) continue;
      if (parsed.osd && !osd) osd = parsed.osd;
      if (parsed.srt && !srt) srt = parsed.srt;
      if (osd && srt) break;
    }
  }

  return { osd, srt };
}

async function isOurMetadataUuidBox(file: File, box: Mp4BoxSpan): Promise<boolean> {
  if (box.type !== 'uuid' || box.size < 40 || box.size > MAX_METADATA_BOX_BYTES) {
    return false;
  }
  const probeEnd = Math.min(file.size, box.offset + box.headerSize + 16);
  if (probeEnd - (box.offset + box.headerSize) < 16) return false;
  const ab = await file.slice(box.offset + box.headerSize, probeEnd).arrayBuffer();
  const uuid = new Uint8Array(ab);
  return (
    bytesEqualAt(uuid, 0, FPV_SRT_UUID_BYTES) || bytesEqualAt(uuid, 0, FPV_OSD_UUID_BYTES)
  );
}

export function buildMetadataCopyFileName(originalName: string): string {
  const dotIdx = originalName.lastIndexOf('.');
  if (dotIdx > 0) {
    const stem = originalName.slice(0, dotIdx);
    const ext = originalName.slice(dotIdx);
    const nextStem = stem.endsWith('_metadata_added') ? stem : `${stem}_metadata_added`;
    return `${nextStem}${ext}`;
  }
  const nextBase = originalName.endsWith('_metadata_added')
    ? originalName
    : `${originalName}_metadata_added`;
  return `${nextBase}.mp4`;
}

export interface BuildEmbeddedMetadataCopyParams {
  videoFile: File;
  topBoxes: Mp4BoxSpan[];
  osdTimeline: OsdTimeline | null;
  srtTimeline: SrtTimeline | null;
  firmware?: FirmwareType;
}

/**
 * Produces a 100% lossless MP4/MOV copy containing `FPVOSD01` and/or `FPVSRT01` ISO BMFF `uuid`
 * metadata boxes without modifying any video or audio samples (`mdat` stays slice-copied directly).
 */
export async function buildMp4CopyWithEmbeddedMetadata({
  videoFile,
  topBoxes,
  osdTimeline,
  srtTimeline,
  firmware,
}: BuildEmbeddedMetadataCopyParams): Promise<{ blob: Blob; fileName: string }> {
  if (topBoxes.length === 0) {
    throw new Error('Selected video is not a valid ISO BMFF / MP4 container.');
  }

  const newBoxes: Uint8Array[] = [];

  if (osdTimeline && (osdTimeline.rawBytes?.byteLength || osdTimeline.frames.length > 0)) {
    // Only embed/replace FPVOSD01 when OSD comes from an attached .osd file or an earlier FPVOSD01 box.
    // Native SEI / auxiliary OSD tracks inside the original video stream are already preserved in place.
    const shouldEmbedOsdBox =
      osdTimeline.source === 'external-osd' || Boolean(osdTimeline.rawBytes?.byteLength);
    if (shouldEmbedOsdBox) {
      const osdBytes = serializeOsdTimelineToMspOsd(osdTimeline, firmware);
      if (osdBytes.byteLength >= 8) {
        const osdDescriptor: FpvOsdMetaDescriptor = {
          standard: 'fpv-osd-uuid-v1',
          version: FPV_META_FORMAT_VERSION,
          originalFileName: osdTimeline.fileName,
          formatLabel: osdTimeline.formatLabel,
          detectedFirmware: osdTimeline.detectedFirmware ?? firmware,
          cols: osdTimeline.cols,
          rows: osdTimeline.rows,
          frameCount: osdTimeline.frames.length,
        };
        newBoxes.push(buildFpvUuidBoxBytes(FPV_OSD_UUID_BYTES, FPV_OSD_MAGIC, osdDescriptor, osdBytes));
      }
    }
  }

  if (srtTimeline && (srtTimeline.rawBytes?.byteLength || srtTimeline.rawText?.trim() || srtTimeline.cues.length > 0)) {
    const hasRawSrtBytes = Boolean(srtTimeline.rawBytes && srtTimeline.rawBytes.byteLength > 0);
    const srtText = serializeSrtTimeline(srtTimeline);
    if (hasRawSrtBytes || srtText.trim().length > 0) {
      const srtBytes = hasRawSrtBytes
        ? srtTimeline.rawBytes!
        : new TextEncoder().encode(srtText);
      const srtDescriptor: FpvSrtMetaDescriptor = {
        standard: 'fpv-srt-uuid-v1',
        version: FPV_META_FORMAT_VERSION,
        originalFileName: srtTimeline.fileName,
        cueCount: srtTimeline.cues.length,
        fields: srtTimeline.availableFields,
      };
      newBoxes.push(buildFpvUuidBoxBytes(FPV_SRT_UUID_BYTES, FPV_SRT_MAGIC, srtDescriptor, srtBytes));
    }
  }

  if (newBoxes.length === 0 && osdTimeline && osdTimeline.frames.length > 0) {
    const osdBytes = serializeOsdTimelineToMspOsd(osdTimeline, firmware);
    if (osdBytes.byteLength >= 8) {
      const osdDescriptor: FpvOsdMetaDescriptor = {
        standard: 'fpv-osd-uuid-v1',
        version: FPV_META_FORMAT_VERSION,
        originalFileName: osdTimeline.fileName,
        formatLabel: osdTimeline.formatLabel,
        detectedFirmware: osdTimeline.detectedFirmware ?? firmware,
        cols: osdTimeline.cols,
        rows: osdTimeline.rows,
        frameCount: osdTimeline.frames.length,
      };
      newBoxes.push(buildFpvUuidBoxBytes(FPV_OSD_UUID_BYTES, FPV_OSD_MAGIC, osdDescriptor, osdBytes));
    }
  }

  if (newBoxes.length === 0) {
    throw new Error('No OSD or SRT data is attached to embed into metadata.');
  }

  // Strip any trailing previously embedded FPV UUID boxes at EOF without shifting offsets of moov/mdat.
  const isOurBoxFlags = await Promise.all(topBoxes.map((b) => isOurMetadataUuidBox(videoFile, b)));
  let keepCount = topBoxes.length;
  while (keepCount > 0 && isOurBoxFlags[keepCount - 1]) {
    keepCount--;
  }
  if (keepCount === 0) {
    throw new Error('Could not locate media boxes in the source MP4 file.');
  }

  const parts: BlobPart[] = [];
  let cursor = 0;

  for (let i = 0; i < keepCount; i++) {
    const box = topBoxes[i];
    const isLastKept = i === keepCount - 1;
    const isMidOurUuid = isOurBoxFlags[i];

    // If an old our-uuid box sits BEFORE moov/mdat, neutralize its 4CC to 'free' with identical byte size
    // so zero stco/co64 chunk offsets are altered.
    if (isMidOurUuid) {
      if (box.offset > cursor) {
        parts.push(videoFile.slice(cursor, box.offset));
      }
      const hdrSlice = new Uint8Array(await videoFile.slice(box.offset, box.offset + 8).arrayBuffer());
      hdrSlice[4] = 0x66; // 'f'
      hdrSlice[5] = 0x72; // 'r'
      hdrSlice[6] = 0x65; // 'e'
      hdrSlice[7] = 0x65; // 'e'
      parts.push(hdrSlice);
      parts.push(videoFile.slice(box.offset + 8, box.offset + box.size));
      cursor = box.offset + box.size;
      continue;
    }

    if (isLastKept) {
      // Check if the last kept box uses ISO BMFF raw size === 0 ("extends to EOF");
      // if so, patch its size header before appending trailing uuid boxes.
      const rawHdrBuf = await videoFile.slice(box.offset, box.offset + 4).arrayBuffer();
      const rawSize = new DataView(rawHdrBuf).getUint32(0, false);
      if (rawSize === 0) {
        if (box.size > 0xffffffff) {
          throw new Error(
            'Cannot append metadata after an open-ended >4GB MP4 box without re-muxing.'
          );
        }
        if (box.offset > cursor) {
          parts.push(videoFile.slice(cursor, box.offset));
        }
        const patchedSize = new Uint8Array(4);
        new DataView(patchedSize.buffer).setUint32(0, box.size, false);
        parts.push(patchedSize);
        parts.push(videoFile.slice(box.offset + 4, box.offset + box.size));
        cursor = box.offset + box.size;
      }
    }
  }

  const keepEndOffset = topBoxes[keepCount - 1].offset + topBoxes[keepCount - 1].size;
  if (keepEndOffset > cursor) {
    parts.push(videoFile.slice(cursor, keepEndOffset));
  }

  for (const newBox of newBoxes) {
    parts.push(newBox.buffer as ArrayBuffer);
  }

  const blob = new Blob(parts, { type: videoFile.type || 'video/mp4' });
  return {
    blob,
    fileName: buildMetadataCopyFileName(videoFile.name),
  };
}
