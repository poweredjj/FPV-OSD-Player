import {
  createFile,
  DataStream,
  Endianness,
  MP4BoxBuffer,
  type ISOFile,
  type Movie,
} from 'mp4box';
import {
  extractRawVideoDecoderDescription,
  parsePcmAudioTrackFromMoov,
  readTopLevelBoxes,
  sanitizeMoovBufferForMp4Box,
  type PcmAudioTrackInfo,
} from '../parsers/mp4Parser';

export interface DemuxWorkerRequest {
  file: File;
}

export interface DemuxWorkerSuccess {
  ok: true;
  width: number;
  height: number;
  durationSec: number;
  videoCodec: string;
  videoDescription?: Uint8Array;
  vOffsets: Float64Array;
  vSizes: Uint32Array;
  vCtsUs: Float64Array;
  vDurationUs: Uint32Array;
  vIsSync: Uint8Array;
  syncIndices: Int32Array;
  framePtsUs: Float64Array;
  hasAudio: boolean;
  aacConfig?: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
    description: Uint8Array;
  };
  pcmAudioInfo?: PcmAudioTrackInfo;
  aOffsets?: Float64Array;
  aSizes?: Uint32Array;
  aCtsUs?: Float64Array;
  aDurationUs?: Uint32Array;
}

export interface DemuxWorkerFailure {
  ok: false;
  reason: string;
}

export type DemuxWorkerResponse = DemuxWorkerSuccess | DemuxWorkerFailure;


function extractVideoDecoderDescription(mp4file: ISOFile, trackId: number): Uint8Array | undefined {
  try {
    const trak = mp4file.getTrackById(trackId) as unknown as {
      mdia?: {
        minf?: {
          stbl?: {
            stsd?: {
              entries?: Array<{
                avcC?: { write: (s: DataStream) => void };
                hvcC?: { write: (s: DataStream) => void };
                av1C?: { write: (s: DataStream) => void };
                vpcC?: { write: (s: DataStream) => void };
              }>;
            };
          };
        };
      };
    };
    const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
    const cfgBox = entry?.avcC ?? entry?.hvcC ?? entry?.av1C ?? entry?.vpcC;
    if (!cfgBox) return undefined;

    const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
    cfgBox.write(stream);
    const totalLen = stream.getPosition();
    if (totalLen <= 8) return undefined;
    return new Uint8Array(stream.buffer.slice(8, totalLen));
  } catch {
    return undefined;
  }
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

function buildFallbackAacConfig(sampleRate: number, channels: number): Uint8Array {
  let idx = AAC_SAMPLE_RATES.indexOf(sampleRate);
  if (idx < 0) idx = 3;
  const ch = Math.max(1, Math.min(7, channels || 2));
  const val = (2 << 11) | (idx << 7) | (ch << 3);
  return new Uint8Array([(val >> 8) & 0xff, val & 0xff]);
}

function parseDescriptorLen(bytes: Uint8Array, pos: number): { len: number; nextPos: number } {
  let len = 0;
  let count = 0;
  let p = pos;
  while (p < bytes.length && count < 4) {
    const b = bytes[p++];
    len = (len << 7) | (b & 0x7f);
    count++;
    if ((b & 0x80) === 0) break;
  }
  return { len, nextPos: p };
}

function extractAudioSpecificConfig(
  mp4file: ISOFile,
  trackId: number,
  sampleRate: number,
  channels: number
): Uint8Array {
  try {
    const trak = mp4file.getTrackById(trackId) as unknown as {
      mdia?: {
        minf?: {
          stbl?: {
            stsd?: {
              entries?: Array<{
                esds?: { write: (s: DataStream) => void };
              }>;
            };
          };
        };
      };
    };
    const esds = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0]?.esds;
    if (esds) {
      const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
      esds.write(stream);
      const totalLen = stream.getPosition();
      if (totalLen > 12) {
        const bytes = new Uint8Array(stream.buffer.slice(12, totalLen));
        let pos = 0;
        while (pos + 2 < bytes.length) {
          const tag = bytes[pos++];
          const { len, nextPos } = parseDescriptorLen(bytes, pos);
          pos = nextPos;
          if (tag === 0x05 && len > 0 && pos + len <= bytes.length) {
            return bytes.slice(pos, pos + len);
          }
          if (tag === 0x03) {
            if (pos + 3 > bytes.length) break;
            const flags = bytes[pos + 2];
            pos += 3;
            if (flags & 0x80) pos += 2;
            if (flags & 0x40 && pos < bytes.length) {
              pos += 1 + bytes[pos];
            }
            if (flags & 0x20) pos += 2;
            continue;
          }
          if (tag === 0x04) {
            pos += 13;
            continue;
          }
          pos += len;
        }
      }
    }
  } catch {
    // use fallback
  }
  return buildFallbackAacConfig(sampleRate, channels);
}

async function demuxFile(file: File): Promise<{
  response: DemuxWorkerResponse;
  transfer: ArrayBuffer[];
}> {
  const topBoxes = await readTopLevelBoxes(file);
  const metadataBoxes = topBoxes.filter(
    (b) => b.type !== 'mdat' && b.size <= 64 * 1024 * 1024
  );
  if (metadataBoxes.length === 0) {
    return {
      response: { ok: false, reason: 'Could not locate MP4 container metadata boxes.' },
      transfer: [],
    };
  }

  let mp4file: ISOFile | null = createFile(true, undefined, { allowInvalidBoxTypes: true });
  let movieInfo: Movie | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  const readyPromise = new Promise<Movie | null>((resolve) => {
    mp4file!.onReady = (info: Movie) => {
      movieInfo = info;
      if (readyTimer !== null) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      resolve(info);
    };
    readyTimer = setTimeout(() => {
      readyTimer = null;
      resolve(movieInfo);
    }, 3500);
  });

  let rawMoovBytes: Uint8Array | null = null;
  let info: Movie | null = null;
  try {
    let virtualCursor = 0;
    for (let i = 0; i < metadataBoxes.length; i++) {
      const box = metadataBoxes[i];
      const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
      if (box.type === 'moov' && !rawMoovBytes) {
        rawMoovBytes = new Uint8Array(ab);
      }
      const safeAb = box.type === 'moov' ? sanitizeMoovBufferForMp4Box(ab) : ab;
      const buf = MP4BoxBuffer.fromArrayBuffer(safeAb, virtualCursor);
      virtualCursor += safeAb.byteLength;
      mp4file.appendBuffer(buf, i === metadataBoxes.length - 1);
    }
    mp4file.flush();
    info = await readyPromise;
  } finally {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
  }

  const vTrack =
    info?.videoTracks?.find((t) => !/jpe?g/i.test(t.codec ?? '')) ?? info?.videoTracks?.[0];
  if (!vTrack) {
    return {
      response: { ok: false, reason: 'No video track found in MP4 metadata.' },
      transfer: [],
    };
  }

  const rawTrak = mp4file.getTrackById(vTrack.id) as unknown as {
    samples?: Array<{
      offset: number;
      size: number;
      cts: number;
      dts: number;
      duration: number;
      timescale: number;
      is_sync: boolean;
    }>;
  };
  const rawSamples = rawTrak?.samples;
  if (!rawSamples || rawSamples.length === 0) {
    return {
      response: { ok: false, reason: 'MP4 uses fragmented or unindexed video samples.' },
      transfer: [],
    };
  }

  const n = rawSamples.length;
  const vTimescale = vTrack.timescale || rawSamples[0]?.timescale || 90000;
  let minCts = Number.POSITIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    if (rawSamples[i].cts < minCts) minCts = rawSamples[i].cts;
  }
  const baseCts =
    Number.isFinite(minCts) && (minCts < 0 || minCts < 0.5 * vTimescale) ? minCts : 0;

  const vOffsets = new Float64Array(n);
  const vSizes = new Uint32Array(n);
  const vCtsUs = new Float64Array(n);
  const vDurationUs = new Uint32Array(n);
  const vIsSync = new Uint8Array(n);
  const syncList: number[] = [];
  let maxEndUs = 0;
  let isAlreadySorted = true;
  let prevCtsUs = -1;

  for (let i = 0; i < n; i++) {
    const s = rawSamples[i];
    const ts = s.timescale || vTimescale;
    const ctsUs = Math.max(0, Math.round(((s.cts - baseCts) / ts) * 1_000_000));
    const durationUs = Math.max(1, Math.round((s.duration / ts) * 1_000_000));
    const isSync = s.is_sync ? 1 : 0;
    if (isSync) syncList.push(i);
    if (ctsUs + durationUs > maxEndUs) maxEndUs = ctsUs + durationUs;
    if (ctsUs < prevCtsUs) isAlreadySorted = false;
    prevCtsUs = ctsUs;

    vOffsets[i] = s.offset;
    vSizes[i] = s.size;
    vCtsUs[i] = ctsUs;
    vDurationUs[i] = durationUs;
    vIsSync[i] = isSync;
  }

  if (syncList.length === 0 && n > 0) {
    vIsSync[0] = 1;
    syncList.push(0);
  }
  const syncIndices = Int32Array.from(syncList);

  // Skip O(n log n) sort when CTS is already monotonic (true for almost all FPV cameras)
  let framePtsUs: Float64Array;
  if (isAlreadySorted) {
    let uniqueCount = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0 || vCtsUs[i] !== vCtsUs[i - 1]) uniqueCount++;
    }
    framePtsUs = new Float64Array(uniqueCount);
    let p = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0 || vCtsUs[i] !== vCtsUs[i - 1]) framePtsUs[p++] = vCtsUs[i];
    }
  } else {
    const sorted = new Float64Array(vCtsUs);
    sorted.sort();
    let uniqueCount = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0 || sorted[i] !== sorted[i - 1]) uniqueCount++;
    }
    framePtsUs = new Float64Array(uniqueCount);
    let p = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0 || sorted[i] !== sorted[i - 1]) framePtsUs[p++] = sorted[i];
    }
  }

  const width = vTrack.video?.width || vTrack.track_width || 1920;
  const height = vTrack.video?.height || vTrack.track_height || 1080;
  const trackDurSec =
    vTrack.timescale > 0 && vTrack.duration > 0 ? vTrack.duration / vTrack.timescale : 0;
  const movieDurSec =
    info && info.timescale > 0 && info.duration > 0 ? info.duration / info.timescale : 0;
  const durationSec = Math.max(trackDurSec, movieDurSec, maxEndUs / 1_000_000);

  const videoDescription =
    extractRawVideoDecoderDescription(rawMoovBytes, vTrack.id) ??
    extractVideoDecoderDescription(mp4file, vTrack.id);

  let hasAudio = false;
  let aacConfig: DemuxWorkerSuccess['aacConfig'];
  let pcmAudioInfo: PcmAudioTrackInfo | undefined;
  let aOffsets: Float64Array | undefined;
  let aSizes: Uint32Array | undefined;
  let aCtsUs: Float64Array | undefined;
  let aDurationUs: Uint32Array | undefined;

  const aTrack = info?.audioTracks?.[0];
  if (aTrack) {
    hasAudio = true;
    if (aTrack.codec?.toLowerCase().startsWith('mp4a')) {
      const rawAudioTrak = mp4file.getTrackById(aTrack.id) as unknown as {
        samples?: Array<{
          offset: number;
          size: number;
          cts: number;
          duration: number;
          timescale: number;
        }>;
      };
      const rawAudioSamples = rawAudioTrak?.samples;
      if (rawAudioSamples && rawAudioSamples.length > 0) {
        const sampleRate = aTrack.audio?.sample_rate || 48000;
        const numberOfChannels = aTrack.audio?.channel_count || 2;
        const description = extractAudioSpecificConfig(
          mp4file,
          aTrack.id,
          sampleRate,
          numberOfChannels
        );
        aacConfig = {
          codec: aTrack.codec,
          sampleRate,
          numberOfChannels,
          description,
        };
        const aTs = aTrack.timescale || sampleRate;
        const an = rawAudioSamples.length;
        aOffsets = new Float64Array(an);
        aSizes = new Uint32Array(an);
        aCtsUs = new Float64Array(an);
        aDurationUs = new Uint32Array(an);
        for (let i = 0; i < an; i++) {
          const s = rawAudioSamples[i];
          const ts = s.timescale || aTs;
          aOffsets[i] = s.offset;
          aSizes[i] = s.size;
          aCtsUs[i] = Math.max(0, Math.round((s.cts / ts) * 1_000_000));
          aDurationUs[i] = Math.max(1, Math.round((s.duration / ts) * 1_000_000));
        }
      }
    }
  }

  if (!aacConfig && rawMoovBytes) {
    const pcm = parsePcmAudioTrackFromMoov(rawMoovBytes);
    if (pcm && pcm.chunks.length > 0) {
      pcmAudioInfo = pcm;
      hasAudio = true;
      const pn = pcm.chunks.length;
      aOffsets = new Float64Array(pn);
      aSizes = new Uint32Array(pn);
      aCtsUs = new Float64Array(pn);
      aDurationUs = new Uint32Array(pn);
      for (let i = 0; i < pn; i++) {
        const c = pcm.chunks[i];
        aOffsets[i] = c.offset;
        aSizes[i] = c.size;
        aCtsUs[i] = c.ctsUs;
        aDurationUs[i] = c.durationUs;
      }
    }
  }

  rawMoovBytes = null;
  mp4file = null;

  const transfer: ArrayBuffer[] = [
    vOffsets.buffer as ArrayBuffer,
    vSizes.buffer as ArrayBuffer,
    vCtsUs.buffer as ArrayBuffer,
    vDurationUs.buffer as ArrayBuffer,
    vIsSync.buffer as ArrayBuffer,
    syncIndices.buffer as ArrayBuffer,
    framePtsUs.buffer as ArrayBuffer,
  ];
  if (videoDescription) transfer.push(videoDescription.buffer as ArrayBuffer);
  if (aacConfig) transfer.push(aacConfig.description.buffer as ArrayBuffer);
  if (aOffsets && aSizes && aCtsUs && aDurationUs) {
    transfer.push(
      aOffsets.buffer as ArrayBuffer,
      aSizes.buffer as ArrayBuffer,
      aCtsUs.buffer as ArrayBuffer,
      aDurationUs.buffer as ArrayBuffer
    );
  }

  return {
    response: {
      ok: true,
      width,
      height,
      durationSec,
      videoCodec: vTrack.codec,
      videoDescription,
      vOffsets,
      vSizes,
      vCtsUs,
      vDurationUs,
      vIsSync,
      syncIndices,
      framePtsUs,
      hasAudio,
      aacConfig,
      pcmAudioInfo,
      aOffsets,
      aSizes,
      aCtsUs,
      aDurationUs,
    },
    transfer,
  };
}

self.onmessage = async (event: MessageEvent<DemuxWorkerRequest>) => {
  try {
    const { response, transfer } = await demuxFile(event.data.file);
    (self as unknown as Worker).postMessage(response, transfer);
  } catch (err) {
    const msg: DemuxWorkerResponse = {
      ok: false,
      reason: err instanceof Error ? err.message : 'MP4 demux failed.',
    };
    (self as unknown as Worker).postMessage(msg);
  }
};
