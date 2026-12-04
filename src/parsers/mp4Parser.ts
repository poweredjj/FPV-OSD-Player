import { createFile, MP4BoxBuffer, type ISOFile, type Movie, type Sample } from 'mp4box';
import type { OsdFrame, OsdTimeline, SrtCue, SrtTimeline, VideoInfo } from '../types/osd';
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

/**
 * Reads top-level or nested ISO BMFF boxes using File.slice() without loading huge files into RAM.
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
 * (fast, low-RAM even for multi-GB 4K DVR files).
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
    // Safety timeout in case moov is malformed
    setTimeout(() => resolve(movieInfo), 4000);
  });

  // Append metadata-bearing boxes first (ftyp + moov + any small non-mdat boxes)
  // For embedded subtitle/metadata samples located inside mdat, we read targeted chunks if needed.
  const nonMdatBoxes = topBoxes.filter((b) => b.type !== 'mdat');
  const shouldReadWholeFile = file.size <= 64 * 1024 * 1024;

  if (shouldReadWholeFile) {
    const ab = await file.arrayBuffer();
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
  // Let sample callbacks settle briefly
  await new Promise((r) => setTimeout(r, 40));

  const videoInfo = buildVideoInfo(file, info);

  let embeddedOsd: OsdTimeline | null = null;
  let embeddedSrt: SrtTimeline | null = null;

  // 1. Check extracted MP4 subtitle / metadata / other tracks (BetaFPV P1 / ArtLynk / Ascent / Walksnail)
  if (info) {
    const auxTracks = [...info.subtitleTracks, ...info.metadataTracks, ...info.otherTracks];
    for (const track of auxTracks) {
      let samples = trackSamples.get(track.id) ?? [];

      // If large file (>64MB) skipped mdat initially, fetch only those sample byte spans via File.slice()!
      if (samples.length === 0 && track.nb_samples > 0 && !shouldReadWholeFile) {
        samples = await extractTrackSamplesBySlice(file, mp4file, track.id);
      }

      if (samples.length === 0) continue;

      const codecLower = (track.codec || '').toLowerCase();
      const nameLower = (track.name || '').toLowerCase();

      // Check if samples represent SRT/text telemetry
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

  // 2. Scan udta / free / skip / meta / custom boxes for embedded OSD or SRT payloads (BetaFPV P1 / ArtLynk)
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
    // Limit to reasonable auxiliary track sample count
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

  // Combine sample bytes to see if it's a single contiguous OSD blob or timed samples
  let totalBytes = 0;
  for (const s of samples) {
    if (s.data) totalBytes += s.data.byteLength;
  }
  if (totalBytes === 0) return { osd: null, srt: null };

  // Check first sample for text SRT telemetry vs binary OSD
  const firstSample = samples.find((s) => s.data && s.data.byteLength > 0);
  if (!firstSample?.data) return { osd: null, srt: null };

  const sampleText = decoder.decode(firstSample.data).replace(/\0/g, '').trim();

  // Case A: Timed SRT / Walksnail telemetry text samples (e.g. tx3g / text / txts)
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
      // tx3g samples often have a 2-byte big-endian text length prefix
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

  // Case B: Binary OSD stream split across MP4 metadata/subtitle samples (BetaFPV P1 / ArtLynk / Ascent)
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
    // Also check if each sample represents one timestamped OSD grid or MSP packet chunk
    const frames: OsdFrame[] = [];
    const cols = 53;
    const rows = 20;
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
  // Scan custom/metadata/udta/free/skip boxes (commonly used by BetaFPV P1 / ArtLynk / Caddx Ascent)
  const candidateBoxes = topBoxes.filter(
    (b) => b.type !== 'mdat' && b.type !== 'ftyp' && b.size <= 32 * 1024 * 1024
  );

  const signatures = ['MSPOSD', 'BTFL', 'INAV', 'ARDU', 'KISS', 'QUIC', '$M>', '$X>'];

  for (const box of candidateBoxes) {
    const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
    const bytes = new Uint8Array(ab);

    // Search for known OSD signatures inside moov/udta/free/meta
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
