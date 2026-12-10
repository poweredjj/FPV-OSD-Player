import type { FirmwareType, OsdFrame, OsdTimeline } from '../types/osd';

const DEFAULT_COLS = 53;
const DEFAULT_ROWS = 20;

const FC_SIGNATURE_MAP: Record<string, FirmwareType> = {
  BTFL: 'betaflight',
  INAV: 'inav',
  ARDU: 'ardupilot',
  KISS: 'kiss',
  QUIC: 'quicksilver',
};

const MSPOSD_VARIANT_MAP: Record<number, FirmwareType> = {
  0: 'betaflight',
  1: 'inav',
  2: 'ardupilot',
  3: 'kiss',
  4: 'quicksilver',
};

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    if (offset + i >= view.byteLength) break;
    const code = view.getUint8(offset + i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function detectFirmwareFromTag(tag: string): FirmwareType | undefined {
  const upper = tag.trim().toUpperCase().slice(0, 4);
  return FC_SIGNATURE_MAP[upper];
}

/**
 * Binary search for the active OSD frame at `timeMs`.
 */
export function findOsdFrameAtTime(timeline: OsdTimeline | null, timeMs: number): OsdFrame | null {
  if (!timeline || timeline.frames.length === 0) return null;
  const frames = timeline.frames;
  if (timeMs < frames[0].timestampMs) {
    // Show first frame if within initial 500ms lead-in, otherwise wait until first timestamp
    return frames[0].timestampMs <= 500 ? frames[0] : null;
  }
  let lo = 0;
  let hi = frames.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (frames[mid].timestampMs <= timeMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return frames[Math.max(0, hi)] ?? null;
}

/**
 * Parses Walksnail Avatar / OpenIPC MSPOSD / BetaFPV P1 / ArtLynk / Ascent .osd binary streams.
 * Translates the proven parsing rules from avsaase/walksnail-osd-tool and community forks.
 */
export function parseOsdBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  source: 'external-osd' | 'embedded-mp4' = 'external-osd'
): OsdTimeline {
  const timeline = parseOsdBufferInternal(buffer, fileName, source);
  if (source === 'external-osd' || buffer.byteLength <= 16 * 1024 * 1024) {
    return {
      ...timeline,
      rawBytes: new Uint8Array(buffer.slice(0)),
    };
  }
  return timeline;
}

function parseOsdBufferInternal(
  buffer: ArrayBuffer,
  fileName: string,
  source: 'external-osd' | 'embedded-mp4'
): OsdTimeline {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  if (bytes.byteLength < 8) {
    throw new Error('OSD data is empty or too short to be valid.');
  }

  // 1. Check for OpenIPC / Walksnail "MSPOSD\0" header
  const magic7 = readAscii(view, 0, 7);
  if (magic7 === 'MSPOSD') {
    return parseMspOsdFormat(view, bytes, fileName, source);
  }

  // 2. Check for raw MSP DisplayPort stream ($M> / $X>)
  if (
    (bytes[0] === 0x24 && (bytes[1] === 0x4d || bytes[1] === 0x58) && bytes[2] === 0x3e) ||
    containsMspDisplayPortSync(bytes)
  ) {
    const mspTimeline = parseRawMspStream(bytes, fileName, source);
    if (mspTimeline.frames.length > 0) {
      return mspTimeline;
    }
  }

  // 3. Walksnail Avatar / Caddx Ascent / BetaFPV P1 40-byte header format
  if (bytes.byteLength >= 40) {
    const fcTag = readAscii(view, 0, 4);
    const detectedFirmware = detectFirmwareFromTag(fcTag);

    // Check Walksnail native 40-byte header layouts:
    // Header variants seen across Walksnail Avatar, Ascent, and ArtLynk:
    // Variant 3A: [4B FC tag][32B config/zeros][u16 cols][u16 rows] or [u8 cols][u8 rows] at offset 36..39
    // Variant 3B: [4B FC tag or 0x00][u16 version][u16 cols][u16 rows]...
    let cols = DEFAULT_COLS;
    let rows = DEFAULT_ROWS;

    const c36 = view.getUint16(36, true);
    const r38 = view.getUint16(38, true);
    const c4 = view.getUint16(4, true);
    const r6 = view.getUint16(6, true);

    if (c36 >= 20 && c36 <= 80 && r38 >= 10 && r38 <= 40) {
      cols = c36;
      rows = r38;
    } else if (c4 >= 20 && c4 <= 80 && r6 >= 10 && r6 <= 40) {
      cols = c4;
      rows = r6;
    } else if (bytes[36] >= 20 && bytes[36] <= 80 && bytes[37] >= 10 && bytes[37] <= 40) {
      cols = bytes[36];
      rows = bytes[37];
    }

    const framesFrom40 = parseWalksnailFrameStream(view, 40, cols, rows);
    if (framesFrom40.length > 0) {
      return {
        source,
        fileName,
        cols,
        rows,
        detectedFirmware,
        formatLabel: detectedFirmware
          ? `Walksnail OSD (${fcTag})`
          : 'Walksnail / Ascent OSD',
        frames: framesFrom40,
        durationMs: framesFrom40[framesFrom40.length - 1].timestampMs,
      };
    }
  }

  // 4. Fallback: try parsing frame stream from byte offset 0 or 4
  for (const startOffset of [0, 4, 8, 16]) {
    if (bytes.byteLength > startOffset + 12) {
      const frames = parseWalksnailFrameStream(view, startOffset, DEFAULT_COLS, DEFAULT_ROWS);
      if (frames.length > 0) {
        return {
          source,
          fileName,
          cols: DEFAULT_COLS,
          rows: DEFAULT_ROWS,
          formatLabel: 'MSP-OSD Frame Stream',
          frames,
          durationMs: frames[frames.length - 1].timestampMs,
        };
      }
    }
  }

  throw new Error('Unsupported or unrecognized OSD binary stream format.');
}

function parseMspOsdFormat(
  view: DataView,
  bytes: Uint8Array,
  fileName: string,
  source: 'external-osd' | 'embedded-mp4'
): OsdTimeline {
  // MSPOSD header:
  // 0..6: "MSPOSD\0" (7 bytes)
  // 7..8: version (u16 LE)
  // 9: char_width (cols)
  // 10: char_height (rows)
  // 11: font_width
  // 12: font_height
  // 13..14: x_offset
  // 15..16: y_offset
  // 17: font_variant
  // Total common header lengths in msposd: 18..40 bytes depending on version
  const version = view.byteLength >= 9 ? view.getUint16(7, true) : 1;
  let cols = DEFAULT_COLS;
  let rows = DEFAULT_ROWS;
  let detectedFirmware: FirmwareType | undefined;
  let headerSize = 40;

  if (view.byteLength >= 18) {
    const c = view.getUint8(9);
    const r = view.getUint8(10);
    if (c >= 20 && c <= 80 && r >= 10 && r <= 40) {
      cols = c;
      rows = r;
    }
    const variantByte = view.getUint8(17);
    if (variantByte in MSPOSD_VARIANT_MAP) {
      detectedFirmware = MSPOSD_VARIANT_MAP[variantByte];
    }
    if (version === 1) {
      headerSize = 18;
    } else if (view.byteLength >= 40) {
      // Check whether frames start cleanly at 40 or 18 or 20
      const test40 = parseMspOsdFrames(view, 40, cols, rows);
      const test18 = parseMspOsdFrames(view, 18, cols, rows);
      const test20 = parseMspOsdFrames(view, 20, cols, rows);
      if (test40.length >= test18.length && test40.length >= test20.length && test40.length > 0) {
        return {
          source,
          fileName,
          cols,
          rows,
          detectedFirmware,
          formatLabel: `MSPOSD v${version}`,
          frames: test40,
          durationMs: test40[test40.length - 1].timestampMs,
        };
      }
      if (test20.length >= test18.length && test20.length > 0) {
        return {
          source,
          fileName,
          cols,
          rows,
          detectedFirmware,
          formatLabel: `MSPOSD v${version}`,
          frames: test20,
          durationMs: test20[test20.length - 1].timestampMs,
        };
      }
      if (test18.length > 0) {
        return {
          source,
          fileName,
          cols,
          rows,
          detectedFirmware,
          formatLabel: `MSPOSD v${version}`,
          frames: test18,
          durationMs: test18[test18.length - 1].timestampMs,
        };
      }
    }
  }

  const frames = parseMspOsdFrames(view, Math.min(headerSize, bytes.byteLength), cols, rows);
  if (frames.length === 0) {
    throw new Error('MSPOSD header detected, but no valid OSD frames were found.');
  }

  return {
    source,
    fileName,
    cols,
    rows,
    detectedFirmware,
    formatLabel: `MSPOSD v${version}`,
    frames,
    durationMs: frames[frames.length - 1].timestampMs,
  };
}

function parseMspOsdFrames(view: DataView, startOffset: number, cols: number, rows: number): OsdFrame[] {
  const frames: OsdFrame[] = [];
  const totalCells = cols * rows;
  let offset = startOffset;
  let prevTimestamp = -1;

  // Try Pattern A: [u32 timestampMs][u32 cellCount][u16 * cellCount] (standard Walksnail / msposd dump)
  while (offset + 8 <= view.byteLength) {
    const ts = view.getUint32(offset, true);
    const sizeOrCount = view.getUint32(offset + 4, true);

    // Sanity check timestamp monotonic and size plausible
    if (
      ts < prevTimestamp ||
      ts > 24 * 3600 * 1000 ||
      sizeOrCount === 0 ||
      sizeOrCount > totalCells * 2 ||
      offset + 8 + sizeOrCount * 2 > view.byteLength
    ) {
      break;
    }

    const cells = new Uint16Array(totalCells);
    const count = Math.min(sizeOrCount, totalCells);
    for (let i = 0; i < count; i++) {
      cells[i] = view.getUint16(offset + 8 + i * 2, true);
    }

    frames.push({ timestampMs: ts, cols, rows, cells });
    prevTimestamp = ts;
    offset += 8 + sizeOrCount * 2;
  }

  if (frames.length > 0 && offset >= view.byteLength * 0.65) {
    return frames;
  }

  // Try Pattern B: Fixed-grid [u32 timestampMs][u16 * totalCells]
  const fixedFrames: OsdFrame[] = [];
  offset = startOffset;
  prevTimestamp = -1;
  const fixedStride = 4 + totalCells * 2;
  while (offset + fixedStride <= view.byteLength) {
    const ts = view.getUint32(offset, true);
    if (ts < prevTimestamp || ts > 24 * 3600 * 1000) {
      break;
    }
    const cells = new Uint16Array(totalCells);
    for (let i = 0; i < totalCells; i++) {
      cells[i] = view.getUint16(offset + 4 + i * 2, true);
    }
    fixedFrames.push({ timestampMs: ts, cols, rows, cells });
    prevTimestamp = ts;
    offset += fixedStride;
  }

  return fixedFrames.length > frames.length ? fixedFrames : frames;
}

function parseWalksnailFrameStream(
  view: DataView,
  startOffset: number,
  cols: number,
  rows: number
): OsdFrame[] {
  const totalCells = cols * rows;

  // Attempt 1: [u32 frameTimeMs][u32 charCount][u16 * charCount] or byte-length [u32 frameTimeMs][u32 byteLen]
  const framesCounted: OsdFrame[] = [];
  let offset = startOffset;
  let prevTs = -1;

  while (offset + 8 <= view.byteLength) {
    const ts = view.getUint32(offset, true);
    const len = view.getUint32(offset + 4, true);
    if (ts < prevTs || ts > 24 * 3600 * 1000 || len === 0) break;

    // Interpret `len` as u16 count if equal to totalCells or <= totalCells
    if (len <= totalCells && offset + 8 + len * 2 <= view.byteLength) {
      const cells = new Uint16Array(totalCells);
      for (let i = 0; i < len; i++) {
        cells[i] = view.getUint16(offset + 8 + i * 2, true);
      }
      framesCounted.push({ timestampMs: ts, cols, rows, cells });
      prevTs = ts;
      offset += 8 + len * 2;
    } else if (len === totalCells * 2 && offset + 8 + len <= view.byteLength) {
      const cells = new Uint16Array(totalCells);
      for (let i = 0; i < totalCells; i++) {
        cells[i] = view.getUint16(offset + 8 + i * 2, true);
      }
      framesCounted.push({ timestampMs: ts, cols, rows, cells });
      prevTs = ts;
      offset += 8 + len;
    } else {
      break;
    }
  }

  if (framesCounted.length > 0 && offset >= view.byteLength * 0.65) {
    return framesCounted;
  }

  // Attempt 2: Walksnail sparse cell updates:
  // [u32 timestampMs][u16 entryCount] followed by entryCount * [u8 row, u8 col, u16 glyph]
  const sparseFrames: OsdFrame[] = [];
  offset = startOffset;
  prevTs = -1;
  const activeBuffer = new Uint16Array(totalCells);

  while (offset + 6 <= view.byteLength) {
    const ts = view.getUint32(offset, true);
    const count = view.getUint16(offset + 4, true);
    if (ts < prevTs || ts > 24 * 3600 * 1000 || count > totalCells || offset + 6 + count * 4 > view.byteLength) {
      break;
    }
    let ptr = offset + 6;
    let validCoords = true;
    for (let i = 0; i < count; i++) {
      const r = view.getUint8(ptr);
      const c = view.getUint8(ptr + 1);
      const glyph = view.getUint16(ptr + 2, true);
      if (r >= rows || c >= cols) {
        validCoords = false;
        break;
      }
      activeBuffer[r * cols + c] = glyph;
      ptr += 4;
    }
    if (!validCoords) break;
    sparseFrames.push({
      timestampMs: ts,
      cols,
      rows,
      cells: new Uint16Array(activeBuffer),
    });
    prevTs = ts;
    offset = ptr;
  }

  if (sparseFrames.length > framesCounted.length && offset >= view.byteLength * 0.65) {
    return sparseFrames;
  }

  // Attempt 3: Fixed-size frame buffer [u32 timestampMs][u16 * totalCells]
  const fixedFrames = parseMspOsdFrames(view, startOffset, cols, rows);
  if (fixedFrames.length > Math.max(framesCounted.length, sparseFrames.length)) {
    return fixedFrames;
  }

  return framesCounted.length >= sparseFrames.length ? framesCounted : sparseFrames;
}

function containsMspDisplayPortSync(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length - 6, 4096);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x24 && (bytes[i + 1] === 0x4d || bytes[i + 1] === 0x58) && bytes[i + 2] === 0x3e) {
      return true;
    }
  }
  return false;
}

/**
 * Parses raw MSP v1 / v2 DisplayPort packet dumps (used by BetaFPV ArtLynk / P1 / Ascent embedded streams).
 */
function parseRawMspStream(
  bytes: Uint8Array,
  fileName: string,
  source: 'external-osd' | 'embedded-mp4'
): OsdTimeline {
  let cols = DEFAULT_COLS;
  let rows = DEFAULT_ROWS;
  let buffer = new Uint16Array(cols * rows);
  const frames: OsdFrame[] = [];
  let syntheticTimeMs = 0;

  let i = 0;
  while (i < bytes.length - 6) {
    if (bytes[i] !== 0x24 || (bytes[i + 1] !== 0x4d && bytes[i + 1] !== 0x58) || bytes[i + 2] !== 0x3e) {
      i++;
      continue;
    }

    const isV2 = bytes[i + 1] === 0x58;
    if (!isV2) {
      const size = bytes[i + 3];
      const cmd = bytes[i + 4];
      const payloadStart = i + 5;
      if (payloadStart + size + 1 > bytes.length) break;

      if (cmd === 182 && size >= 1) {
        const subCmd = bytes[payloadStart];
        if (subCmd === 2) {
          // Clear screen
          buffer.fill(0);
        } else if (subCmd === 3 && size >= 4) {
          // Write string: [subCmd=3, row, col, attr, ...chars]
          const row = bytes[payloadStart + 1];
          const col = bytes[payloadStart + 2];
          const attr = bytes[payloadStart + 3];
          const pageOffset = (attr & 0x01) * 256;
          if (row < rows) {
            for (let k = 4; k < size; k++) {
              const targetCol = col + (k - 4);
              if (targetCol < cols) {
                buffer[row * cols + targetCol] = bytes[payloadStart + k] + pageOffset;
              }
            }
          }
        } else if (subCmd === 4) {
          // Draw screen
          frames.push({
            timestampMs: syntheticTimeMs,
            cols,
            rows,
            cells: new Uint16Array(buffer),
          });
          syntheticTimeMs += 33.333; // ~30Hz MSP update cadence when un-timestamped
        } else if (subCmd === 5 && size >= 3) {
          // Canvas config
          const newCols = bytes[payloadStart + 1];
          const newRows = bytes[payloadStart + 2];
          if (newCols >= 20 && newCols <= 80 && newRows >= 10 && newRows <= 40) {
            cols = newCols;
            rows = newRows;
            buffer = new Uint16Array(cols * rows);
          }
        }
      }
      i = payloadStart + size + 1;
    } else {
      // MSP v2: '$X>' [flag:1][cmd:u16LE][size:u16LE][payload][crc]
      if (i + 9 >= bytes.length) break;
      const cmd = bytes[i + 4] | (bytes[i + 5] << 8);
      const size = bytes[i + 6] | (bytes[i + 7] << 8);
      const payloadStart = i + 8;
      if (payloadStart + size + 1 > bytes.length) break;
      if (cmd === 182 && size >= 1) {
        const subCmd = bytes[payloadStart];
        if (subCmd === 2) buffer.fill(0);
        else if (subCmd === 3 && size >= 4) {
          const row = bytes[payloadStart + 1];
          const col = bytes[payloadStart + 2];
          const attr = bytes[payloadStart + 3];
          const pageOffset = (attr & 0x01) * 256;
          if (row < rows) {
            for (let k = 4; k < size; k++) {
              const targetCol = col + (k - 4);
              if (targetCol < cols) {
                buffer[row * cols + targetCol] = bytes[payloadStart + k] + pageOffset;
              }
            }
          }
        } else if (subCmd === 4) {
          frames.push({
            timestampMs: syntheticTimeMs,
            cols,
            rows,
            cells: new Uint16Array(buffer),
          });
          syntheticTimeMs += 33.333;
        }
      }
      i = payloadStart + size + 1;
    }
  }

  return {
    source,
    fileName,
    cols,
    rows,
    formatLabel: 'MSP DisplayPort Stream',
    frames,
    durationMs: frames.length > 0 ? frames[frames.length - 1].timestampMs : 0,
  };
}
