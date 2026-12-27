import {
  createFile,
  DataStream,
  Endianness,
  MP4BoxBuffer,
  type ISOFile,
  type Movie,
} from 'mp4box';
import {
  parsePcmAudioTrackFromMoov,
  readTopLevelBoxes,
  sanitizeMoovBufferForMp4Box,
  type PcmAudioTrackInfo,
} from '../parsers/mp4Parser';
import { getEffectiveClipRange, isClipTrimmed } from '../utils/clipRange';

interface VideoSampleMeta {
  index: number;
  offset: number;
  size: number;
  ctsUs: number;
  durationUs: number;
  isSync: boolean;
}

interface AudioSampleMeta {
  index: number;
  offset: number;
  size: number;
  ctsUs: number;
  durationUs: number;
}

interface QueuedVideoFrame {
  frame: VideoFrame;
  timestampUs: number;
}

export type WebCodecsQueueMode = 'single' | 'buffered';

export interface WebCodecsPlayerCallbacks {
  onReady: (meta: {
    width: number;
    height: number;
    durationSec: number;
    hasAudio: boolean;
  }) => void;
  onFrame: (frame: VideoFrame, timestampMs: number) => void;
  onTimeUpdate: (timeSec: number) => void;
  onPlayStateChange: (isPlaying: boolean) => void;
  onEnded: () => void;
  onFallbackRequired: (reason: string) => void;
}

class RollingFileSampleReader {
  private readonly file: File;
  private windowStart = 0;
  private windowBytes: Uint8Array | null = null;
  private pendingRead: Promise<void> | null = null;

  constructor(file: File) {
    this.file = file;
  }

  async readSample(offset: number, size: number, sequentialHint: boolean): Promise<Uint8Array> {
    if (size <= 0 || offset < 0 || offset + size > this.file.size) {
      return new Uint8Array(0);
    }

    if (
      this.windowBytes &&
      offset >= this.windowStart &&
      offset + size <= this.windowStart + this.windowBytes.byteLength
    ) {
      const rel = offset - this.windowStart;
      return this.windowBytes.subarray(rel, rel + size);
    }

    if (this.pendingRead) {
      await this.pendingRead;
      if (
        this.windowBytes &&
        offset >= this.windowStart &&
        offset + size <= this.windowStart + this.windowBytes.byteLength
      ) {
        const rel = offset - this.windowStart;
        return this.windowBytes.subarray(rel, rel + size);
      }
    }

    const windowSize = Math.max(size, sequentialHint ? 4 * 1024 * 1024 : 512 * 1024);
    const readEnd = Math.min(this.file.size, offset + windowSize);
    const readPromise = this.file
      .slice(offset, readEnd)
      .arrayBuffer()
      .then((ab) => {
        this.windowStart = offset;
        this.windowBytes = new Uint8Array(ab);
      })
      .catch(() => {
        this.windowStart = 0;
        this.windowBytes = null;
      });

    this.pendingRead = readPromise;
    try {
      await readPromise;
    } finally {
      if (this.pendingRead === readPromise) {
        this.pendingRead = null;
      }
    }

    if (!this.windowBytes) return new Uint8Array(0);
    const rel = offset - this.windowStart;
    if (rel < 0 || rel + size > this.windowBytes.byteLength) {
      return new Uint8Array(0);
    }
    return this.windowBytes.subarray(rel, rel + size);
  }

  clear(): void {
    this.windowBytes = null;
    this.windowStart = 0;
  }
}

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

const ISO_CONTAINER_BOXES = new Set([
  'moov',
  'trak',
  'mdia',
  'minf',
  'stbl',
  'dinf',
  'edts',
  'mvex',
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

function findIsoChildBoxes(
  bytes: Uint8Array,
  start: number,
  end: number
): Array<{ type: string; dataStart: number; end: number }> {
  const out: Array<{ type: string; dataStart: number; end: number }> = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readFourCC(bytes, pos + 4);
    let hdr = 8;
    if (size === 1 && pos + 16 <= end) {
      size = view.getUint32(pos + 8, false) * 2 ** 32 + view.getUint32(pos + 12, false);
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    out.push({ type, dataStart: pos + hdr, end: pos + size });
    pos += size;
  }
  return out;
}

function findIsoNestedBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  target: string
): { type: string; dataStart: number; end: number } | null {
  for (const ch of findIsoChildBoxes(bytes, start, end)) {
    if (ch.type === target) return ch;
    if (ISO_CONTAINER_BOXES.has(ch.type)) {
      const inner = ch.type === 'meta' ? ch.dataStart + 4 : ch.dataStart;
      if (inner < ch.end) {
        const found = findIsoNestedBox(bytes, inner, ch.end, target);
        if (found) return found;
      }
    }
  }
  return null;
}

/**
 * Extract raw avcC/hvcC/av1C/vpcC payload directly from moov bytes.
 * mp4box v2.6.0 corrupts hvcC byte 13 (numTemporalLayers/lengthSizeMinusOne) on parse+write.
 */
function extractRawVideoDecoderDescription(
  moovBytes: Uint8Array | null,
  trackId: number
): Uint8Array | undefined {
  if (!moovBytes || moovBytes.byteLength < 16) return undefined;
  try {
    const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
    for (const trak of findIsoChildBoxes(moovBytes, 8, moovBytes.byteLength)) {
      if (trak.type !== 'trak') continue;
      const tkhd = findIsoNestedBox(moovBytes, trak.dataStart, trak.end, 'tkhd');
      if (!tkhd || tkhd.dataStart + 16 > tkhd.end) continue;
      const ver = moovBytes[tkhd.dataStart];
      const id =
        ver === 1 && tkhd.dataStart + 24 <= tkhd.end
          ? view.getUint32(tkhd.dataStart + 20, false)
          : view.getUint32(tkhd.dataStart + 12, false);
      if (id !== trackId) continue;

      const stsd = findIsoNestedBox(moovBytes, trak.dataStart, trak.end, 'stsd');
      if (!stsd || stsd.dataStart + 16 > stsd.end) return undefined;
      const entryStart = stsd.dataStart + 8;
      const entrySize = view.getUint32(entryStart, false);
      const entryEnd = Math.min(stsd.end, entryStart + Math.max(8, entrySize));
      const extStart = entryStart + 86;
      if (extStart + 8 > entryEnd) return undefined;
      for (const sub of findIsoChildBoxes(moovBytes, extStart, entryEnd)) {
        if (sub.type === 'avcC' || sub.type === 'hvcC' || sub.type === 'av1C' || sub.type === 'vpcC') {
          return moovBytes.slice(sub.dataStart, sub.end);
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

function buildFallbackAacConfig(sampleRate: number, channels: number): Uint8Array {
  let idx = AAC_SAMPLE_RATES.indexOf(sampleRate);
  if (idx < 0) idx = 3; // 48kHz fallback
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
        // FullBox header (size:4 + 'esds':4 + version/flags:4 = 12)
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

function findLastSyncBefore(
  samples: VideoSampleMeta[],
  syncIndices: number[],
  targetUs: number
): number {
  if (syncIndices.length === 0) return 0;
  let lo = 0;
  let hi = syncIndices.length - 1;
  let best = syncIndices[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const idx = syncIndices[mid];
    if (samples[idx].ctsUs <= targetUs) {
      best = idx;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function findFirstSyncAfter(syncIndices: number[], afterIdx: number): number | null {
  let lo = 0;
  let hi = syncIndices.length - 1;
  let ans: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (syncIndices[mid] > afterIdx) {
      ans = syncIndices[mid];
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function findFirstSampleNearTime(samples: VideoSampleMeta[], targetUs: number): number {
  if (samples.length === 0) return 0;
  // Walk/scan near target cleanly (B-frame CTS can jitter slightly vs DTS)
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].ctsUs < targetUs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function findAudioSampleNearTime(samples: AudioSampleMeta[], targetUs: number): number {
  if (samples.length === 0) return 0;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].ctsUs < targetUs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export class WebCodecsVideoPlayer {
  private readonly file: File;
  private readonly cb: WebCodecsPlayerCallbacks;

  private destroyed = false;
  private ready = false;

  private videoSamples: VideoSampleMeta[] = [];
  private framePtsUs: number[] = [];
  private syncIndices: number[] = [];
  private audioSamples: AudioSampleMeta[] = [];

  private width = 0;
  private height = 0;
  private durationSec = 0;
  private hasAudio = false;
  private clipStartSec: number | null = null;
  private clipEndSec: number | null = null;

  private videoDecoder: VideoDecoder | null = null;
  private videoConfig: VideoDecoderConfig | null = null;
  private softwareVideoConfig: VideoDecoderConfig | null = null;
  private usingSoftwareFallback = false;
  private videoReader: RollingFileSampleReader;

  private audioDecoder: AudioDecoder | null = null;
  private audioConfig: AudioDecoderConfig | null = null;
  private pcmAudioInfo: PcmAudioTrackInfo | null = null;
  private audioReader: RollingFileSampleReader;
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private activeAudioSources = new Set<AudioBufferSourceNode>();
  private audioCursor = 0;
  private audioEpoch = 0;
  private audioMinScheduleUs = 0;
  private nextAudioCtxTime = 0;
  private pumpingAudio = false;
  private audioResyncPendingResume = false;

  private isPlaying = false;
  private readonly autoPlay: boolean;
  private playbackSpeed = 1;
  private volume = 1;
  private muted = false;

  private anchorMediaSec = 0;
  private anchorWallMs = 0;
  private lastLoopWallMs = 0;
  private pausedMediaSec = 0;
  private isBuffering = false;
  private bufferingMediaSec = 0;
  private lastEmittedTimeSec = -1;
  private lastUiTimeEmitMs = 0;

  private decodeCursor = 0;
  private currentGopSyncIdx = 0;
  private runStartSyncIdx = 0;
  private lastDecodedGopSyncIdx = -1;
  private decodeEpoch = 0;
  private needsKeyframe = true;
  private decoderFlushed = false;
  private minPresentPtsUs = 0;
  private lastPresentedPtsUs = -1;
  private lastRenderedFramePtsUs = -1;
  private pumpingVideo = false;
  private decodedQueue: QueuedVideoFrame[] = [];
  private hasDisplayedInitialFrame = false;
  private readonly queueMode: WebCodecsQueueMode;

  private rafId = 0;
  private seekSeq = 0;
  private isSeeking = false;
  private pendingSeek: { timeSec: number; exact: boolean } | null = null;

  constructor(
    file: File,
    initialOpts: {
      speed: number;
      volume: number;
      muted: boolean;
      autoPlay?: boolean;
      queueMode?: WebCodecsQueueMode;
    },
    callbacks: WebCodecsPlayerCallbacks
  ) {
    this.file = file;
    this.playbackSpeed = initialOpts.speed;
    this.volume = initialOpts.volume;
    this.muted = initialOpts.muted;
    this.autoPlay = initialOpts.autoPlay ?? true;
    this.queueMode = initialOpts.queueMode ?? 'single';
    this.cb = callbacks;
    this.videoReader = new RollingFileSampleReader(file);
    this.audioReader = new RollingFileSampleReader(file);

    void this.init();
  }

  private async init(): Promise<void> {
    if (typeof VideoDecoder === 'undefined') {
      this.cb.onFallbackRequired('WebCodecs VideoDecoder is not supported in this browser.');
      return;
    }

    try {
      const topBoxes = await readTopLevelBoxes(this.file);
      if (this.destroyed) return;

      const metadataBoxes = topBoxes.filter(
        (b) => b.type !== 'mdat' && b.size <= 64 * 1024 * 1024
      );
      if (metadataBoxes.length === 0) {
        this.cb.onFallbackRequired('Could not locate MP4 container metadata boxes.');
        return;
      }

      let mp4file: ISOFile | null = createFile();
      let movieInfo: Movie | null = null;
      let readyTimer: number | null = null;
      const readyPromise = new Promise<Movie | null>((resolve) => {
        mp4file!.onReady = (info: Movie) => {
          movieInfo = info;
          if (readyTimer !== null) {
            window.clearTimeout(readyTimer);
            readyTimer = null;
          }
          resolve(info);
        };
        readyTimer = window.setTimeout(() => {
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
          const ab = await this.file.slice(box.offset, box.offset + box.size).arrayBuffer();
          if (this.destroyed) return;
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
          window.clearTimeout(readyTimer);
          readyTimer = null;
        }
      }
      if (this.destroyed) return;

      const vTrack = info?.videoTracks?.[0];
      if (!vTrack) {
        this.cb.onFallbackRequired('No video track found in MP4 metadata.');
        return;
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
        this.cb.onFallbackRequired('MP4 uses fragmented or unindexed video samples.');
        return;
      }

      const vTimescale = vTrack.timescale || rawSamples[0]?.timescale || 90000;
      let minCts = Number.POSITIVE_INFINITY;
      for (let i = 0; i < rawSamples.length; i++) {
        if (rawSamples[i].cts < minCts) minCts = rawSamples[i].cts;
      }
      const baseCts =
        Number.isFinite(minCts) && (minCts < 0 || minCts < 0.5 * vTimescale) ? minCts : 0;

      const videoSamples: VideoSampleMeta[] = new Array(rawSamples.length);
      const syncIndices: number[] = [];
      let maxEndUs = 0;

      for (let i = 0; i < rawSamples.length; i++) {
        const s = rawSamples[i];
        const ts = s.timescale || vTimescale;
        const ctsUs = Math.max(0, Math.round(((s.cts - baseCts) / ts) * 1_000_000));
        const durationUs = Math.max(1, Math.round((s.duration / ts) * 1_000_000));
        const isSync = Boolean(s.is_sync);
        if (isSync) syncIndices.push(i);
        if (ctsUs + durationUs > maxEndUs) maxEndUs = ctsUs + durationUs;
        videoSamples[i] = {
          index: i,
          offset: s.offset,
          size: s.size,
          ctsUs,
          durationUs,
          isSync,
        };
      }

      if (syncIndices.length === 0 && videoSamples.length > 0) {
        videoSamples[0].isSync = true;
        syncIndices.push(0);
      }

      this.videoSamples = videoSamples;
      this.syncIndices = syncIndices;
      const sortedPts = videoSamples.map((s) => s.ctsUs).sort((a, b) => a - b);
      const uniquePts: number[] = [];
      for (let i = 0; i < sortedPts.length; i++) {
        if (i === 0 || sortedPts[i] !== sortedPts[i - 1]) {
          uniquePts.push(sortedPts[i]);
        }
      }
      this.framePtsUs = uniquePts;

      this.width = vTrack.video?.width || vTrack.track_width || 1920;
      this.height = vTrack.video?.height || vTrack.track_height || 1080;
      const trackDurSec =
        vTrack.timescale > 0 && vTrack.duration > 0 ? vTrack.duration / vTrack.timescale : 0;
      const movieDurSec =
        info && info.timescale > 0 && info.duration > 0 ? info.duration / info.timescale : 0;
      this.durationSec = Math.max(trackDurSec, movieDurSec, maxEndUs / 1_000_000);

      const description =
        extractRawVideoDecoderDescription(rawMoovBytes, vTrack.id) ??
        extractVideoDecoderDescription(mp4file, vTrack.id);
      const candidates: VideoDecoderConfig[] = [
        {
          codec: vTrack.codec,
          codedWidth: this.width,
          codedHeight: this.height,
          description,
          hardwareAcceleration: 'prefer-hardware',
        },
        {
          codec: vTrack.codec,
          codedWidth: this.width,
          codedHeight: this.height,
          description,
          hardwareAcceleration: 'no-preference',
        },
        {
          codec: vTrack.codec,
          description,
          hardwareAcceleration: 'no-preference',
        },
      ];

      let supportedConfig: VideoDecoderConfig | null = null;
      for (const cfg of candidates) {
        try {
          const check = await VideoDecoder.isConfigSupported(cfg);
          if (check.supported) {
            supportedConfig = cfg;
            break;
          }
        } catch {
          // try next
        }
      }

      if (this.destroyed) return;
      if (!supportedConfig) {
        this.cb.onFallbackRequired(`WebCodecs cannot decode "${vTrack.codec}".`);
        return;
      }

      this.videoConfig = supportedConfig;
      if (supportedConfig.hardwareAcceleration === 'prefer-software') {
        this.softwareVideoConfig = supportedConfig;
        this.usingSoftwareFallback = true;
      } else {
        const swCandidates: VideoDecoderConfig[] = [
          {
            codec: vTrack.codec,
            codedWidth: this.width,
            codedHeight: this.height,
            description,
            hardwareAcceleration: 'prefer-software',
          },
          {
            codec: vTrack.codec,
            description,
            hardwareAcceleration: 'prefer-software',
          },
        ];
        for (const cfg of swCandidates) {
          try {
            const check = await VideoDecoder.isConfigSupported(cfg);
            if (check.supported) {
              this.softwareVideoConfig = cfg;
              break;
            }
          } catch {
            // try next
          }
        }
      }
      if (this.destroyed) return;
      this.createVideoDecoder();

      // Optional non-blocking AAC or QuickTime PCM audio setup
      const aTrack = info?.audioTracks?.[0];
      if (aTrack) {
        this.hasAudio = true;
        if (
          aTrack.codec?.toLowerCase().startsWith('mp4a') &&
          typeof AudioDecoder !== 'undefined'
        ) {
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
            const asc = extractAudioSpecificConfig(mp4file, aTrack.id, sampleRate, numberOfChannels);
            const aCfg: AudioDecoderConfig = {
              codec: aTrack.codec,
              sampleRate,
              numberOfChannels,
              description: asc,
            };
            try {
              const aCheck = await AudioDecoder.isConfigSupported(aCfg);
              if (aCheck.supported && !this.destroyed) {
                this.audioConfig = aCfg;
                const aTs = aTrack.timescale || sampleRate;
                this.audioSamples = rawAudioSamples.map((s, index) => ({
                  index,
                  offset: s.offset,
                  size: s.size,
                  ctsUs: Math.max(0, Math.round((s.cts / (s.timescale || aTs)) * 1_000_000)),
                  durationUs: Math.max(1, Math.round((s.duration / (s.timescale || aTs)) * 1_000_000)),
                }));
              }
            } catch {
              // ignore unsupported audio decoder; video plays cleanly without audio
            }
          }
        }
      }

      if (!this.audioConfig && rawMoovBytes && !this.destroyed) {
        const pcmInfo = parsePcmAudioTrackFromMoov(rawMoovBytes);
        if (pcmInfo && pcmInfo.chunks.length > 0) {
          this.pcmAudioInfo = pcmInfo;
          this.hasAudio = true;
          this.audioSamples = pcmInfo.chunks.map((c, index) => ({
            index,
            offset: c.offset,
            size: c.size,
            ctsUs: c.ctsUs,
            durationUs: c.durationUs,
          }));
        }
      }

      // Release large temporary parser objects immediately before playback begins
      rawMoovBytes = null;
      mp4file = null;

      if (this.destroyed) return;
      this.ready = true;
      this.cb.onReady({
        width: this.width,
        height: this.height,
        durationSec: this.durationSec,
        hasAudio: this.hasAudio,
      });

      // Render initial frame 0 and only auto-play when requested
      await this.decodeSingleInitialFrame();
      if (this.autoPlay && !this.destroyed) {
        this.play();
      }
    } catch (err) {
      if (!this.destroyed) {
        this.cb.onFallbackRequired(err instanceof Error ? err.message : 'WebCodecs init failed.');
      }
    }
  }

  private createVideoDecoder(): void {
    const prevDecoder = this.videoDecoder;
    this.videoDecoder = null;
    if (prevDecoder) {
      prevDecoder.ondequeue = null;
      try {
        prevDecoder.close();
      } catch {
        // ignore
      }
    }

    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.destroyed || this.videoDecoder !== decoder) {
          frame.close();
          return;
        }
        const timestampUs = frame.timestamp ?? 0;

        if (!this.hasDisplayedInitialFrame) {
          this.hasDisplayedInitialFrame = true;
          this.lastRenderedFramePtsUs = timestampUs;
          try {
            this.cb.onFrame(frame, timestampUs / 1000);
          } finally {
            frame.close();
          }
          return;
        }

        // Reject frames whose PTS is at or behind an already-presented frame (prevents HEVC B-frame flicker)
        if (this.lastPresentedPtsUs >= 0 && timestampUs <= this.lastPresentedPtsUs) {
          frame.close();
          if (this.queueMode === 'single' && this.decodedQueue.length === 0 && this.isPlaying) {
            queueMicrotask(() => {
              if (!this.destroyed && this.isPlaying) void this.pumpVideoDecoder();
            });
          }
          return;
        }

        // In single-frame pacing, discard seek pre-roll frames immediately so the next chunk feeds without waiting for rAF
        if (
          this.queueMode === 'single' &&
          this.minPresentPtsUs > 0 &&
          timestampUs < this.minPresentPtsUs
        ) {
          frame.close();
          if (this.decodedQueue.length === 0 && this.isPlaying) {
            queueMicrotask(() => {
              if (!this.destroyed && this.isPlaying) void this.pumpVideoDecoder();
            });
          }
          return;
        }

        this.lastDecodedGopSyncIdx = findLastSyncBefore(
          this.videoSamples,
          this.syncIndices,
          timestampUs
        );

        const item: QueuedVideoFrame = { frame, timestampUs };
        const q = this.decodedQueue;
        if (q.length === 0 || timestampUs >= q[q.length - 1].timestampUs) {
          q.push(item);
        } else {
          // Maintain PTS ordering when B-frames reorder
          let idx = q.length;
          while (idx > 0 && q[idx - 1].timestampUs > timestampUs) {
            idx--;
          }
          q.splice(idx, 0, item);
        }

        // Hard safety cap so decoded frames never accumulate unboundedly while leaving plenty of
        // headroom above pumpVideoDecoder's lookahead cap so q[0] is never dropped prematurely.
        while (q.length > 48) {
          const dropped = q.shift();
          dropped?.frame.close();
        }
      },
      error: () => {
        if (this.destroyed || this.videoDecoder !== decoder) return;
        this.recoverDecoderToNextSync();
      },
    });

    this.videoDecoder = decoder;
    if (this.videoConfig) {
      decoder.configure(this.videoConfig);
    }
    const maxDequeueRefill = this.queueMode === 'single' ? 1 : 8;
    decoder.ondequeue = () => {
      if (
        this.isPlaying &&
        !this.destroyed &&
        this.videoDecoder === decoder &&
        decoder.decodeQueueSize < maxDequeueRefill
      ) {
        void this.pumpVideoDecoder();
      }
    };
    this.needsKeyframe = true;
    this.decoderFlushed = false;
  }

  private recoverDecoderToNextSync(): void {
    if (!this.videoConfig || this.destroyed || !this.isPlaying) return;
    this.decodeEpoch++;
    this.clearDecodedQueue();

    const nowUs = Math.max(0, Math.round(this.getCurrentTimeSec() * 1_000_000));
    const monotonicFloorUs =
      this.lastPresentedPtsUs >= 0
        ? Math.max(this.minPresentPtsUs, this.lastPresentedPtsUs + 1)
        : Math.max(this.minPresentPtsUs, nowUs);

    // Hardware decoders often error out on FPV RF glitches (e.g. frame_num gaps with
    // gaps_in_frame_num_allowed_flag=0) that software decoders conceal cleanly.
    // Switch once to prefer-software while keeping presentation strictly monotonic.
    if (!this.usingSoftwareFallback && this.softwareVideoConfig) {
      this.usingSoftwareFallback = true;
      this.videoConfig = this.softwareVideoConfig;
      this.createVideoDecoder();
      const syncIdx = findLastSyncBefore(this.videoSamples, this.syncIndices, monotonicFloorUs);
      this.decodeCursor = syncIdx;
      this.currentGopSyncIdx = syncIdx;
      this.runStartSyncIdx = syncIdx;
      this.lastDecodedGopSyncIdx = -1;
      this.needsKeyframe = true;
      this.decoderFlushed = false;
      this.minPresentPtsUs = monotonicFloorUs;
      this.enterBuffering(monotonicFloorUs / 1_000_000);
      return;
    }

    // Never jump backward to an earlier keyframe (prevents infinite glitch loops), and anchor
    // on the last actually-decoded GOP rather than lookahead-submitted samples so a lookahead
    // error never skips a healthy upcoming keyframe.
    const failedBaseSyncIdx = Math.max(this.runStartSyncIdx, this.lastDecodedGopSyncIdx);
    const nextSyncIdx = findFirstSyncAfter(this.syncIndices, failedBaseSyncIdx);

    this.createVideoDecoder();
    this.needsKeyframe = true;
    this.decoderFlushed = false;

    if (nextSyncIdx === null) {
      this.decodeCursor = this.videoSamples.length;
      this.minPresentPtsUs = monotonicFloorUs;
      this.isBuffering = false;
      return;
    }

    const nextSyncCtsUs = this.videoSamples[nextSyncIdx].ctsUs;
    this.decodeCursor = nextSyncIdx;
    this.currentGopSyncIdx = nextSyncIdx;
    this.runStartSyncIdx = nextSyncIdx;
    this.lastDecodedGopSyncIdx = -1;
    this.minPresentPtsUs = Math.max(monotonicFloorUs, nextSyncCtsUs);

    // Pin the clock at the next decodable keyframe while decoding it so we don't skip past it.
    const resumeSec = Math.min(
      this.durationSec || nextSyncCtsUs / 1_000_000,
      this.minPresentPtsUs / 1_000_000
    );
    this.pausedMediaSec = resumeSec;
    this.enterBuffering(resumeSec);
    this.emitTimeNow(resumeSec);
  }

  private enterBuffering(mediaSec: number): void {
    const clamped = Math.max(0, Math.min(this.durationSec || mediaSec, mediaSec));
    this.isBuffering = true;
    this.bufferingMediaSec = clamped;
    this.anchorMediaSec = clamped;
    this.anchorWallMs = performance.now();
    this.lastLoopWallMs = this.anchorWallMs;
    this.audioMinScheduleUs = Math.max(0, Math.round(clamped * 1_000_000) - 50_000);
    this.stopAudioPlayback();
  }

  private exitBuffering(resumeMediaSec: number): void {
    if (!this.isBuffering) return;
    const clamped = Math.max(0, Math.min(this.durationSec || resumeMediaSec, resumeMediaSec));
    this.isBuffering = false;
    this.bufferingMediaSec = clamped;
    this.anchorMediaSec = clamped;
    this.anchorWallMs = performance.now();
    this.lastLoopWallMs = this.anchorWallMs;
    if (this.isPlaying) {
      this.resyncAudioPlayback(clamped);
    }
  }

  private clearDecodedQueue(): void {
    for (let i = 0; i < this.decodedQueue.length; i++) {
      this.decodedQueue[i].frame.close();
    }
    this.decodedQueue.length = 0;
  }

  private async decodeSingleInitialFrame(): Promise<void> {
    if (!this.videoDecoder || !this.videoConfig || this.videoSamples.length === 0) return;
    const firstIdx = this.syncIndices[0] ?? 0;
    const first = this.videoSamples[firstIdx];
    const bytes = await this.videoReader.readSample(first.offset, first.size, true);
    if (this.destroyed || bytes.byteLength === 0) return;
    this.videoDecoder.decode(
      new EncodedVideoChunk({
        type: 'key',
        timestamp: first.ctsUs,
        duration: first.durationUs,
        data: bytes,
      })
    );
    try {
      await this.videoDecoder.flush();
    } catch {
      // ignore flush error on single frame probe
    }
    if (!this.destroyed && this.videoDecoder) {
      try {
        this.videoDecoder.reset();
        if (this.videoConfig) {
          this.videoDecoder.configure(this.videoConfig);
        }
      } catch {
        this.createVideoDecoder();
      }
      this.decodeCursor = firstIdx;
      this.currentGopSyncIdx = firstIdx;
      this.runStartSyncIdx = firstIdx;
      this.lastDecodedGopSyncIdx = -1;
      this.needsKeyframe = true;
      this.decoderFlushed = false;
      this.lastPresentedPtsUs = -1;
    }
  }

  public getCurrentTimeSec(): number {
    if (!this.isPlaying) {
      return this.pausedMediaSec;
    }
    if (this.isBuffering) {
      return this.bufferingMediaSec;
    }
    const elapsedSec = Math.max(0, (performance.now() - this.anchorWallMs) / 1000);
    return Math.min(this.durationSec, Math.max(0, this.anchorMediaSec + elapsedSec * this.playbackSpeed));
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public setClipRange(startSec: number | null, endSec: number | null): void {
    this.clipStartSec = startSec;
    this.clipEndSec = endSec;
  }

  public play(): void {
    if (this.destroyed || !this.ready || this.isPlaying) return;

    if (this.durationSec > 0) {
      if (isClipTrimmed(this.clipStartSec, this.clipEndSec, this.durationSec)) {
        const eff = getEffectiveClipRange(this.clipStartSec, this.clipEndSec, this.durationSec);
        if (this.pausedMediaSec < eff.startSec - 0.02 || this.pausedMediaSec >= eff.endSec - 0.02) {
          this.pausedMediaSec = eff.startSec;
        }
      } else if (this.pausedMediaSec >= this.durationSec - 0.02) {
        this.pausedMediaSec = 0;
      }
    }

    const startSec = this.pausedMediaSec;
    this.anchorMediaSec = startSec;
    this.anchorWallMs = performance.now();
    this.isPlaying = true;
    this.cb.onPlayStateChange(true);

    const startUs = startSec * 1_000_000;
    const curSampleCts =
      this.decodeCursor < this.videoSamples.length
        ? this.videoSamples[this.decodeCursor].ctsUs
        : Number.POSITIVE_INFINITY;

    // If resuming after a flushed seek/pause or far from decode cursor, reset cleanly to nearest keyframe
    if (
      this.decoderFlushed ||
      this.needsKeyframe ||
      Math.abs(curSampleCts - startUs) > 2_000_000 ||
      curSampleCts > startUs + 500_000
    ) {
      this.resetDecodePipelineForTime(startSec);
    } else {
      this.minPresentPtsUs = Math.max(0, startUs - 25_000);
      if (startSec <= 0.01) {
        this.lastPresentedPtsUs = -1;
      } else {
        this.lastPresentedPtsUs = Math.min(this.lastPresentedPtsUs, Math.max(-1, startUs - 1));
      }
    }

    if (this.isBuffering) {
      if (this.hasPlayableAudio() && !this.muted && this.volume > 0 && this.playbackSpeed <= 4 && this.playbackSpeed >= 0.25) {
        this.ensureAudioContext();
      }
    } else {
      this.prepareAudioForPlay(startSec);
    }
    this.startLoop();
  }

  public pause(): void {
    if (!this.isPlaying) return;
    this.pausedMediaSec = this.getCurrentTimeSec();
    this.isBuffering = false;
    this.isPlaying = false;
    this.stopAudioPlayback();
    this.stopLoop();
    this.cb.onPlayStateChange(false);
    this.cb.onTimeUpdate(this.pausedMediaSec);
  }

  public setSpeed(speed: number): void {
    const safeSpeed = Math.max(0.1, Math.min(16, speed));
    if (safeSpeed === this.playbackSpeed) return;

    if (this.isPlaying) {
      const nowSec = this.getCurrentTimeSec();
      this.anchorMediaSec = nowSec;
      this.anchorWallMs = performance.now();
      this.playbackSpeed = safeSpeed;
      if (!this.isBuffering) {
        this.resyncAudioPlayback(nowSec);
      }
    } else {
      this.playbackSpeed = safeSpeed;
    }
  }

  public setVolume(volume: number, muted: boolean): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.muted = muted;
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setValueAtTime(
        this.muted ? 0 : this.volume,
        this.audioCtx.currentTime
      );
    }
    if (this.muted || this.volume === 0) {
      this.stopAudioPlayback();
    } else if (this.isPlaying && !this.isBuffering && this.playbackSpeed <= 4 && this.playbackSpeed >= 0.25) {
      this.prepareAudioForPlay(this.getCurrentTimeSec());
    }
  }

  private hasPlayableAudio(): boolean {
    return Boolean(this.audioConfig || this.pcmAudioInfo) && this.audioSamples.length > 0;
  }

  public unlockAudio(): void {
    if (
      this.destroyed ||
      !this.hasAudio ||
      !this.hasPlayableAudio() ||
      this.muted ||
      this.volume <= 0
    ) {
      return;
    }
    const wasSuspended = !this.audioCtx || this.audioCtx.state === 'suspended';
    this.ensureAudioContext();
    if (
      wasSuspended &&
      this.isPlaying &&
      !this.isBuffering &&
      this.playbackSpeed <= 4 &&
      this.playbackSpeed >= 0.25
    ) {
      this.resyncAudioPlayback(this.getCurrentTimeSec());
    }
  }

  public seek(targetSec: number, exact = true): void {
    if (this.destroyed || !this.ready || this.videoSamples.length === 0) return;
    const clamped = Math.max(0, Math.min(this.durationSec || 0, targetSec));

    if (this.isPlaying) {
      this.anchorMediaSec = clamped;
      this.anchorWallMs = performance.now();
      this.pausedMediaSec = clamped;
      this.resetDecodePipelineForTime(clamped);
      if (!this.isBuffering) {
        this.resyncAudioPlayback(clamped);
      }
      this.emitTimeNow(clamped);
      void this.pumpVideoDecoder();
      return;
    }

    this.pausedMediaSec = clamped;
    this.emitTimeNow(clamped);

    if (this.isSeeking) {
      this.pendingSeek = { timeSec: clamped, exact };
      return;
    }

    void this.runPausedSeek(clamped, exact);
  }

  public stepFrame(deltaFrames: number): void {
    if (this.destroyed || !this.ready || this.framePtsUs.length === 0 || deltaFrames === 0) {
      return;
    }
    if (this.isPlaying) {
      this.pause();
    }

    const pts = this.framePtsUs;
    const refUs =
      !this.isSeeking && !this.pendingSeek && this.lastRenderedFramePtsUs >= 0
        ? this.lastRenderedFramePtsUs
        : this.pausedMediaSec * 1_000_000;

    const curIdx = this.findNearestFrameIndex(refUs);
    const nextIdx = Math.max(0, Math.min(pts.length - 1, curIdx + deltaFrames));
    const targetSec = pts[nextIdx] / 1_000_000;
    this.seek(targetSec, true);
  }

  public getCurrentFrameInfo(): { frameNumber: number; timestampMs: number } | null {
    if (this.destroyed || !this.ready || this.framePtsUs.length === 0) return null;
    const refUs =
      this.lastRenderedFramePtsUs >= 0
        ? this.lastRenderedFramePtsUs
        : Math.max(0, this.pausedMediaSec * 1_000_000);
    const curIdx = this.findNearestFrameIndex(refUs);
    return {
      frameNumber: curIdx + 1,
      timestampMs: refUs / 1000,
    };
  }

  private findNearestFrameIndex(refUs: number): number {
    const pts = this.framePtsUs;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid] < refUs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0 && Math.abs(pts[lo - 1] - refUs) < Math.abs(pts[lo] - refUs)) {
      return lo - 1;
    }
    return lo;
  }

  public seekToBoundary(edge: 'start' | 'end'): void {
    if (this.destroyed || !this.ready || this.framePtsUs.length === 0) return;
    if (this.isPlaying) {
      this.pause();
    }
    const targetUs =
      edge === 'start'
        ? this.framePtsUs[0]
        : this.framePtsUs[this.framePtsUs.length - 1];
    this.seek(targetUs / 1_000_000, true);
  }

  private async runPausedSeek(targetSec: number, exact: boolean): Promise<void> {
    this.isSeeking = true;
    let curTarget = targetSec;
    let curExact = exact;

    try {
      while (!this.destroyed && !this.isPlaying) {
        const mySeq = ++this.seekSeq;
        await this.decodeSingleFrameAtTime(curTarget, curExact, mySeq);
        if (this.pendingSeek && !this.destroyed && !this.isPlaying) {
          curTarget = this.pendingSeek.timeSec;
          curExact = this.pendingSeek.exact;
          this.pendingSeek = null;
        } else {
          break;
        }
      }
    } finally {
      this.isSeeking = false;
    }
  }

  private async decodeSingleFrameAtTime(
    targetSec: number,
    exact: boolean,
    mySeq: number
  ): Promise<void> {
    if (!this.videoDecoder || !this.videoConfig || this.videoSamples.length === 0) return;

    const targetUs = targetSec * 1_000_000;
    const syncIdx = findLastSyncBefore(this.videoSamples, this.syncIndices, targetUs);
    const approxIdx = findFirstSampleNearTime(this.videoSamples, targetUs);
    const endIdx =
      !exact && approxIdx - syncIdx > 10
        ? syncIdx
        : Math.min(this.videoSamples.length - 1, Math.max(syncIdx, approxIdx + 8));

    const sampleDurUs = this.videoSamples[approxIdx]?.durationUs || 16_667;
    const matchTolUs = exact
      ? Math.min(8_000, Math.max(500, Math.round(sampleDurUs * 0.45)))
      : 8_000;

    this.decodeEpoch++;
    this.clearDecodedQueue();
    this.lastPresentedPtsUs = -1;

    // Hold at most 1 best VideoFrame + 1 earliest fallback VideoFrame instead of buffering an entire GOP in GPU RAM
    const holder: {
      best: QueuedVideoFrame | null;
      fallback: QueuedVideoFrame | null;
    } = { best: null, fallback: null };
    const configsToTry: VideoDecoderConfig[] = [this.videoConfig];
    if (
      !this.usingSoftwareFallback &&
      this.softwareVideoConfig &&
      this.softwareVideoConfig !== this.videoConfig
    ) {
      configsToTry.push(this.softwareVideoConfig);
    }

    let rendered = false;
    try {
      for (const cfg of configsToTry) {
        if (this.destroyed || mySeq !== this.seekSeq || this.isPlaying) break;
        let errored = false;
        let tempDone = false;

        const tempDecoder = new VideoDecoder({
          output: (frame) => {
            if (this.destroyed || tempDone || mySeq !== this.seekSeq) {
              frame.close();
              return;
            }
            const ts = frame.timestamp ?? 0;
            if (ts <= targetUs + matchTolUs) {
              if (!holder.best || ts >= holder.best.timestampUs) {
                holder.best?.frame.close();
                holder.best = { frame, timestampUs: ts };
                if (holder.fallback) {
                  holder.fallback.frame.close();
                  holder.fallback = null;
                }
              } else {
                frame.close();
              }
            } else if (!holder.best) {
              if (!holder.fallback || ts < holder.fallback.timestampUs) {
                holder.fallback?.frame.close();
                holder.fallback = { frame, timestampUs: ts };
              } else {
                frame.close();
              }
            } else {
              frame.close();
            }
          },
          error: () => {
            errored = true;
          },
        });

        const waitTempSlot = () =>
          new Promise<void>((resolve) => {
            let settled = false;
            let tid = 0;
            const done = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(tid);
              tempDecoder.ondequeue = null;
              resolve();
            };
            tempDecoder.ondequeue = done;
            tid = window.setTimeout(done, 12);
          });

        try {
          tempDecoder.configure(cfg);
          for (let i = syncIdx; i <= endIdx; i++) {
            if (errored || this.destroyed || mySeq !== this.seekSeq || this.isPlaying) {
              tempDone = true;
              break;
            }
            while (tempDecoder.decodeQueueSize >= 12) {
              await waitTempSlot();
              if (errored || this.destroyed || mySeq !== this.seekSeq || this.isPlaying) {
                tempDone = true;
                break;
              }
            }
            if (tempDone) break;
            const s = this.videoSamples[i];
            const bytes = await this.videoReader.readSample(s.offset, s.size, i > syncIdx);
            if (errored || this.destroyed || mySeq !== this.seekSeq || this.isPlaying) {
              tempDone = true;
              break;
            }
            if (bytes.byteLength === 0) continue;
            tempDecoder.decode(
              new EncodedVideoChunk({
                type: s.isSync ? 'key' : 'delta',
                timestamp: s.ctsUs,
                duration: s.durationUs,
                data: bytes,
              })
            );
          }

          if (!tempDone && !errored) {
            await tempDecoder.flush();
          }
          if (this.destroyed || mySeq !== this.seekSeq || this.isPlaying) return;

          const chosen = holder.best ?? holder.fallback;
          if (chosen) {
            this.hasDisplayedInitialFrame = true;
            this.lastRenderedFramePtsUs = chosen.timestampUs;
            this.cb.onFrame(chosen.frame, chosen.timestampUs / 1000);
            rendered = true;
          }
        } catch {
          errored = true;
        } finally {
          tempDone = true;
          tempDecoder.ondequeue = null;
          holder.best?.frame.close();
          holder.fallback?.frame.close();
          holder.best = null;
          holder.fallback = null;
          try {
            tempDecoder.close();
          } catch {
            // ignore
          }
        }

        if (rendered) break;
      }
    } finally {
      if (!this.isPlaying) {
        this.decoderFlushed = true;
      }
    }
  }

  private resetDecodePipelineForTime(targetSec: number): void {
    if (!this.videoDecoder || !this.videoConfig || this.videoSamples.length === 0) return;
    const targetUs = targetSec * 1_000_000;
    const syncIdx = findLastSyncBefore(this.videoSamples, this.syncIndices, targetUs);

    this.decodeEpoch++;
    this.clearDecodedQueue();
    this.lastPresentedPtsUs = -1;

    try {
      this.videoDecoder.reset();
      this.videoDecoder.configure(this.videoConfig);
    } catch {
      this.createVideoDecoder();
    }

    this.decodeCursor = syncIdx;
    this.currentGopSyncIdx = syncIdx;
    this.runStartSyncIdx = syncIdx;
    this.lastDecodedGopSyncIdx = -1;
    this.needsKeyframe = true;
    this.decoderFlushed = false;
    this.minPresentPtsUs = Math.max(0, targetUs - 25_000);
    if (this.isPlaying) {
      this.enterBuffering(targetSec);
    }
  }

  private startLoop(): void {
    this.stopLoop();
    this.lastLoopWallMs = performance.now();
    const tick = () => {
      if (this.destroyed || !this.isPlaying) return;

      const wallNow = performance.now();
      const wallGapMs = wallNow - this.lastLoopWallMs;
      this.lastLoopWallMs = wallNow;

      // Prevent huge clock jumps after tab backgrounding or main-thread freezes so playback
      // resumes smoothly instead of dumping frames and skipping GOPs.
      if (!this.isBuffering && wallGapMs > 500) {
        const resumeSec =
          this.lastPresentedPtsUs >= 0
            ? Math.min(this.durationSec || 0, this.lastPresentedPtsUs / 1_000_000)
            : this.lastEmittedTimeSec >= 0
              ? this.lastEmittedTimeSec
              : this.anchorMediaSec;
        this.anchorMediaSec = resumeSec;
        this.anchorWallMs = wallNow;
        this.resyncAudioPlayback(resumeSec);
      }

      const nowSec = this.getCurrentTimeSec();
      const nowUs = nowSec * 1_000_000;

      // Throttle React state updates (~20fps) while video & OSD paint at full display Hz
      if (wallNow - this.lastUiTimeEmitMs >= 45 || Math.abs(nowSec - this.lastEmittedTimeSec) >= 0.08) {
        this.emitTimeNow(nowSec);
      }

      // Drop already-passed intermediate frames and enforce monotonic PTS presentation
      const q = this.decodedQueue;
      while (
        q.length > 0 &&
        (q[0].timestampUs < this.minPresentPtsUs ||
          (this.lastPresentedPtsUs >= 0 && q[0].timestampUs <= this.lastPresentedPtsUs))
      ) {
        const preRoll = q.shift()!;
        preRoll.frame.close();
      }

      // If decoder still has B-frame chunks in flight and the queue only holds 1-2 future frames,
      // wait briefly in buffered mode so an earlier B-frame can enter the sorted queue before presenting.
      const decoderQueue = this.videoDecoder?.decodeQueueSize ?? 0;
      const waitingForReorder =
        this.queueMode === 'buffered' &&
        q.length >= 1 &&
        q.length < 3 &&
        decoderQueue > 0 &&
        this.decodeCursor < this.videoSamples.length &&
        q[0].timestampUs > nowUs - 16_000;

      if (!waitingForReorder) {
        if (this.isBuffering) {
          if (q.length >= 1) {
            const next = q.shift()!;
            this.minPresentPtsUs = 0;
            this.lastPresentedPtsUs = next.timestampUs;
            this.lastRenderedFramePtsUs = next.timestampUs;
            this.hasDisplayedInitialFrame = true;
            this.exitBuffering(next.timestampUs / 1_000_000);
            try {
              this.cb.onFrame(next.frame, next.timestampUs / 1000);
            } finally {
              next.frame.close();
            }
          } else if (
            this.decodeCursor >= this.videoSamples.length &&
            decoderQueue === 0
          ) {
            this.exitBuffering(this.bufferingMediaSec);
          }
        } else {
          while (q.length >= 2 && q[1].timestampUs <= nowUs) {
            const skipped = q.shift()!;
            skipped.frame.close();
          }
          if (q.length >= 1 && q[0].timestampUs <= nowUs + 8_000) {
            const next = q.shift()!;
            this.minPresentPtsUs = 0;
            this.lastPresentedPtsUs = next.timestampUs;
            this.lastRenderedFramePtsUs = next.timestampUs;
            this.hasDisplayedInitialFrame = true;
            try {
              this.cb.onFrame(next.frame, next.timestampUs / 1000);
            } finally {
              next.frame.close();
            }
          } else if (
            q.length === 0 &&
            this.playbackSpeed <= 2 &&
            this.decodeCursor < this.videoSamples.length
          ) {
            const refUs =
              this.lastPresentedPtsUs >= 0
                ? this.lastPresentedPtsUs
                : this.videoSamples[this.decodeCursor].ctsUs;
            if (nowUs - refUs > 350_000) {
              // Pin clock at nowSec (preserving lookahead across VFR gaps) while disk read /
              // decoder catches up so normal playback never skips GOPs.
              this.enterBuffering(nowSec);
            }
          }
        }
      }

      void this.pumpVideoDecoder();
      if (!this.isBuffering) {
        void this.pumpAudioDecoder(nowSec);
      }

      if (this.durationSec > 0) {
        const trimmed = isClipTrimmed(this.clipStartSec, this.clipEndSec, this.durationSec);
        if (trimmed) {
          const eff = getEffectiveClipRange(this.clipStartSec, this.clipEndSec, this.durationSec);
          if (nowSec >= eff.endSec) {
            this.anchorMediaSec = eff.startSec;
            this.anchorWallMs = performance.now();
            this.pausedMediaSec = eff.startSec;
            this.resetDecodePipelineForTime(eff.startSec);
            if (!this.isBuffering) {
              this.resyncAudioPlayback(eff.startSec);
            }
            this.emitTimeNow(eff.startSec);
            void this.pumpVideoDecoder();
            this.rafId = requestAnimationFrame(tick);
            return;
          }
        } else if (nowSec >= this.durationSec) {
          this.pausedMediaSec = this.durationSec;
          this.isPlaying = false;
          this.stopAudioPlayback();
          this.emitTimeNow(this.durationSec);
          this.cb.onPlayStateChange(false);
          this.cb.onEnded();
          return;
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private emitTimeNow(sec: number): void {
    this.lastEmittedTimeSec = sec;
    this.lastUiTimeEmitMs = performance.now();
    this.cb.onTimeUpdate(sec);
  }

  private async pumpVideoDecoder(): Promise<void> {
    if (
      this.pumpingVideo ||
      this.destroyed ||
      !this.isPlaying ||
      !this.videoDecoder ||
      !this.videoConfig
    ) {
      return;
    }

    this.pumpingVideo = true;
    try {
      while (!this.destroyed && this.isPlaying && this.videoDecoder) {
        if (this.decodeCursor >= this.videoSamples.length) break;

        const nowUs = this.getCurrentTimeSec() * 1_000_000;
        const nextSample = this.videoSamples[this.decodeCursor];

        // Only jump forward to a newer keyframe during high-speed fast-forward (>2x).
        // At normal speeds (<=2x), startLoop enters buffering so no GOP is silently skipped.
        if (
          !this.isBuffering &&
          this.playbackSpeed > 2 &&
          nowUs - nextSample.ctsUs > 1_500_000 &&
          this.decodedQueue.length === 0 &&
          this.videoDecoder.decodeQueueSize <= 1
        ) {
          const newerSyncIdx = findLastSyncBefore(this.videoSamples, this.syncIndices, nowUs);
          if (newerSyncIdx > this.decodeCursor + 4) {
            this.decodeEpoch++;
            try {
              this.videoDecoder.reset();
              this.videoDecoder.configure(this.videoConfig);
            } catch {
              this.createVideoDecoder();
            }
            const syncCtsUs = this.videoSamples[newerSyncIdx].ctsUs;
            this.clearDecodedQueue();
            this.decodeCursor = newerSyncIdx;
            this.currentGopSyncIdx = newerSyncIdx;
            this.runStartSyncIdx = newerSyncIdx;
            this.lastDecodedGopSyncIdx = -1;
            this.needsKeyframe = true;
            this.minPresentPtsUs = Math.max(
              syncCtsUs,
              this.lastPresentedPtsUs >= 0 ? this.lastPresentedPtsUs + 1 : 0
            );
            continue;
          }
        }

        const lookaheadUs = Math.min(2_500_000, Math.max(500_000, 500_000 * this.playbackSpeed));
        if (nextSample.ctsUs > nowUs + lookaheadUs) {
          break;
        }
        const maxDecQ = this.queueMode === 'single' ? 1 : 10;
        const maxOutQ = this.queueMode === 'single' ? 1 : 16;
        if (this.videoDecoder.decodeQueueSize >= maxDecQ || this.decodedQueue.length >= maxOutQ) {
          break;
        }

        const s = this.videoSamples[this.decodeCursor];
        if (this.needsKeyframe && !s.isSync) {
          const nextSync = findFirstSyncAfter(this.syncIndices, this.decodeCursor - 1);
          if (nextSync === null) {
            this.decodeCursor = this.videoSamples.length;
            break;
          }
          this.decodeCursor = nextSync;
          continue;
        }

        const epochAtRead = this.decodeEpoch;
        const sampleIdx = this.decodeCursor;
        const bytes = await this.videoReader.readSample(s.offset, s.size, true);
        if (
          this.destroyed ||
          !this.isPlaying ||
          !this.videoDecoder ||
          epochAtRead !== this.decodeEpoch
        ) {
          break;
        }

        if (bytes.byteLength > 0) {
          if (s.isSync) {
            this.currentGopSyncIdx = sampleIdx;
          }
          try {
            this.videoDecoder.decode(
              new EncodedVideoChunk({
                type: s.isSync ? 'key' : 'delta',
                timestamp: s.ctsUs,
                duration: s.durationUs,
                data: bytes,
              })
            );
            this.needsKeyframe = false;
          } catch {
            this.recoverDecoderToNextSync();
            break;
          }
        }
        this.decodeCursor++;
      }
    } finally {
      this.pumpingVideo = false;
    }
  }

  private ensureAudioContext(): void {
    if (!this.hasPlayableAudio()) return;
    if (!this.audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.audioCtx = new Ctx();
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : this.volume;
      this.gainNode.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended' && !this.audioResyncPendingResume) {
      this.audioResyncPendingResume = true;
      this.audioCtx
        .resume()
        .then(() => {
          this.audioResyncPendingResume = false;
          if (
            !this.destroyed &&
            this.isPlaying &&
            !this.isBuffering &&
            !this.muted &&
            this.volume > 0 &&
            this.playbackSpeed <= 4 &&
            this.playbackSpeed >= 0.25
          ) {
            this.resyncAudioPlayback(this.getCurrentTimeSec());
          }
        })
        .catch(() => {
          this.audioResyncPendingResume = false;
        });
    }
  }

  private prepareAudioForPlay(mediaSec: number): void {
    if (!this.hasPlayableAudio()) return;
    if (this.muted || this.volume <= 0 || this.playbackSpeed > 4 || this.playbackSpeed < 0.25) {
      return;
    }
    this.ensureAudioContext();
    this.resyncAudioPlayback(mediaSec);
  }

  private resyncAudioPlayback(mediaSec: number): void {
    this.stopAudioPlayback();
    if (!this.hasPlayableAudio()) return;
    if (this.muted || this.volume <= 0 || this.playbackSpeed > 4 || this.playbackSpeed < 0.25) {
      return;
    }
    this.ensureAudioContext();
    if (!this.audioCtx) return;

    this.audioCursor = findAudioSampleNearTime(this.audioSamples, mediaSec * 1_000_000);
    this.audioMinScheduleUs = Math.max(0, Math.round(mediaSec * 1_000_000) - 50_000);
    this.nextAudioCtxTime = this.audioCtx.currentTime + 0.03;

    if (!this.audioConfig) {
      // Direct PCM playback does not use AudioDecoder
      return;
    }

    if (this.audioDecoder && this.audioDecoder.state === 'closed') {
      this.audioDecoder = null;
    }

    if (!this.audioDecoder) {
      this.audioDecoder = new AudioDecoder({
        output: (audioData) => {
          try {
            this.scheduleDecodedAudio(audioData);
          } finally {
            audioData.close();
          }
        },
        error: () => {
          // Audio never blocks or breaks video playback
        },
      });
      try {
        this.audioDecoder.configure(this.audioConfig);
      } catch {
        this.audioDecoder = null;
      }
    } else {
      try {
        this.audioDecoder.reset();
        this.audioDecoder.configure(this.audioConfig);
      } catch {
        this.audioDecoder = null;
      }
    }
  }

  private scheduleAudioBuffer(buffer: AudioBuffer, chunkTimestampUs?: number): void {
    if (
      this.destroyed ||
      !this.isPlaying ||
      this.isBuffering ||
      !this.audioCtx ||
      !this.gainNode ||
      this.muted ||
      this.volume <= 0 ||
      this.playbackSpeed > 4 ||
      this.playbackSpeed < 0.25
    ) {
      return;
    }

    const src = this.audioCtx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = this.playbackSpeed;
    src.connect(this.gainNode);

    const nowCtx = this.audioCtx.currentTime;
    if (chunkTimestampUs !== undefined && Number.isFinite(chunkTimestampUs)) {
      const expectedCtxTime =
        nowCtx + (chunkTimestampUs / 1_000_000 - this.getCurrentTimeSec()) / this.playbackSpeed;
      if (Math.abs(this.nextAudioCtxTime - expectedCtxTime) > 0.12) {
        this.nextAudioCtxTime = Math.max(nowCtx + 0.015, expectedCtxTime);
      }
    }
    if (this.nextAudioCtxTime < nowCtx) {
      this.nextAudioCtxTime = nowCtx + 0.02;
    }
    src.start(this.nextAudioCtxTime);
    const playedDuration = buffer.duration / this.playbackSpeed;
    this.nextAudioCtxTime += playedDuration;

    this.activeAudioSources.add(src);
    src.onended = () => {
      this.activeAudioSources.delete(src);
      try {
        src.disconnect();
        src.buffer = null;
      } catch {
        // ignore
      }
    };
  }

  private scheduleDecodedAudio(audioData: AudioData): void {
    if (
      this.destroyed ||
      !this.isPlaying ||
      this.isBuffering ||
      !this.audioCtx ||
      !this.gainNode ||
      this.muted ||
      this.volume <= 0 ||
      this.playbackSpeed > 4 ||
      this.playbackSpeed < 0.25
    ) {
      return;
    }

    const tsUs = audioData.timestamp ?? 0;
    const durUs = audioData.duration ?? 0;
    if (this.audioMinScheduleUs > 0 && tsUs + durUs < this.audioMinScheduleUs) {
      return;
    }

    const numFrames = audioData.numberOfFrames;
    const numChannels = audioData.numberOfChannels;
    const sampleRate = audioData.sampleRate;
    if (numFrames <= 0 || numChannels <= 0 || sampleRate <= 0) return;

    const buffer = this.audioCtx.createBuffer(numChannels, numFrames, sampleRate);
    for (let ch = 0; ch < numChannels; ch++) {
      const channelData = buffer.getChannelData(ch);
      audioData.copyTo(channelData, { planeIndex: ch, format: 'f32-planar' });
    }
    this.scheduleAudioBuffer(buffer, tsUs);
  }

  private decodePcmBytesToAudioBuffer(
    bytes: Uint8Array,
    info: PcmAudioTrackInfo
  ): AudioBuffer | null {
    if (!this.audioCtx || bytes.byteLength === 0) return null;
    const bytesPerSample = Math.max(1, Math.ceil(info.bitsPerSample / 8));
    const bytesPerFrame = info.channels * bytesPerSample;
    const numFrames = Math.floor(bytes.byteLength / bytesPerFrame);
    if (numFrames <= 0) return null;

    const buffer = this.audioCtx.createBuffer(info.channels, numFrames, info.sampleRate);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = info.isLittleEndian;

    for (let ch = 0; ch < info.channels; ch++) {
      const out = buffer.getChannelData(ch);
      if (info.bitsPerSample === 16 && info.isSigned && !info.isFloat) {
        let off = ch * 2;
        for (let i = 0; i < numFrames; i++) {
          out[i] = view.getInt16(off, le) / 32768;
          off += bytesPerFrame;
        }
      } else if (info.bitsPerSample === 8) {
        let off = ch;
        if (info.isSigned) {
          for (let i = 0; i < numFrames; i++) {
            out[i] = view.getInt8(off) / 128;
            off += bytesPerFrame;
          }
        } else {
          for (let i = 0; i < numFrames; i++) {
            out[i] = (bytes[off] - 128) / 128;
            off += bytesPerFrame;
          }
        }
      } else if (info.bitsPerSample === 24 && !info.isFloat) {
        let off = ch * 3;
        for (let i = 0; i < numFrames; i++) {
          const b0 = bytes[off];
          const b1 = bytes[off + 1];
          const b2 = bytes[off + 2];
          let v = le ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
          if (info.isSigned && (v & 0x800000)) v |= ~0xffffff;
          out[i] = info.isSigned ? v / 8388608 : v / 8388608 - 1;
          off += bytesPerFrame;
        }
      } else if (info.bitsPerSample === 32 && info.isFloat) {
        let off = ch * 4;
        for (let i = 0; i < numFrames; i++) {
          out[i] = view.getFloat32(off, le);
          off += bytesPerFrame;
        }
      } else if (info.bitsPerSample === 32 && !info.isFloat) {
        let off = ch * 4;
        for (let i = 0; i < numFrames; i++) {
          out[i] = view.getInt32(off, le) / 2147483648;
          off += bytesPerFrame;
        }
      } else if (info.bitsPerSample === 64 && info.isFloat) {
        let off = ch * 8;
        for (let i = 0; i < numFrames; i++) {
          out[i] = view.getFloat64(off, le);
          off += bytesPerFrame;
        }
      }
    }

    return buffer;
  }

  private async pumpAudioDecoder(mediaSec: number): Promise<void> {
    if (
      this.pumpingAudio ||
      this.destroyed ||
      !this.isPlaying ||
      this.isBuffering ||
      !this.hasPlayableAudio() ||
      !this.audioCtx ||
      this.muted ||
      this.volume <= 0 ||
      this.playbackSpeed > 4 ||
      this.playbackSpeed < 0.25
    ) {
      return;
    }

    if (this.audioCtx.state === 'suspended') {
      return;
    }

    this.pumpingAudio = true;
    try {
      const targetUs = mediaSec * 1_000_000;
      const horizonUs = targetUs + 450_000 * this.playbackSpeed;

      if (this.pcmAudioInfo) {
        const pcmInfo = this.pcmAudioInfo;
        while (
          !this.destroyed &&
          this.isPlaying &&
          !this.isBuffering &&
          this.audioCursor < this.audioSamples.length &&
          this.activeAudioSources.size < 24
        ) {
          const s = this.audioSamples[this.audioCursor];
          if (s.ctsUs > horizonUs) break;
          const epochAtRead = this.audioEpoch;
          const bytes = await this.audioReader.readSample(s.offset, s.size, true);
          if (
            this.destroyed ||
            !this.isPlaying ||
            this.isBuffering ||
            !this.audioCtx ||
            epochAtRead !== this.audioEpoch
          ) {
            break;
          }
          if (bytes.byteLength > 0) {
            const buf = this.decodePcmBytesToAudioBuffer(bytes, pcmInfo);
            if (buf) {
              this.scheduleAudioBuffer(buf, s.ctsUs);
            }
          }
          this.audioCursor++;
        }
        return;
      }

      if (!this.audioDecoder) return;
      while (
        !this.destroyed &&
        this.isPlaying &&
        this.audioDecoder &&
        this.audioCursor < this.audioSamples.length &&
        this.audioDecoder.decodeQueueSize < 16
      ) {
        const s = this.audioSamples[this.audioCursor];
        if (s.ctsUs > horizonUs) break;
        const epochAtRead = this.audioEpoch;
        const bytes = await this.audioReader.readSample(s.offset, s.size, true);
        if (
          this.destroyed ||
          !this.isPlaying ||
          !this.audioDecoder ||
          epochAtRead !== this.audioEpoch
        ) {
          break;
        }
        if (bytes.byteLength > 0) {
          try {
            this.audioDecoder.decode(
              new EncodedAudioChunk({
                type: 'key',
                timestamp: s.ctsUs,
                duration: s.durationUs,
                data: bytes,
              })
            );
          } catch {
            break;
          }
        }
        this.audioCursor++;
      }
    } finally {
      this.pumpingAudio = false;
    }
  }

  private stopAudioPlayback(): void {
    this.audioEpoch++;
    for (const src of this.activeAudioSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
        src.buffer = null;
      } catch {
        // ignore
      }
    }
    this.activeAudioSources.clear();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.isPlaying = false;
    this.decodeEpoch++;
    this.pendingSeek = null;
    this.stopLoop();
    this.stopAudioPlayback();
    this.clearDecodedQueue();
    this.videoReader.clear();
    this.audioReader.clear();
    this.videoSamples = [];
    this.syncIndices = [];
    this.audioSamples = [];
    this.pcmAudioInfo = null;

    if (this.videoDecoder) {
      try {
        this.videoDecoder.ondequeue = null;
        this.videoDecoder.close();
      } catch {
        // ignore
      }
      this.videoDecoder = null;
    }

    if (this.audioDecoder) {
      try {
        this.audioDecoder.close();
      } catch {
        // ignore
      }
      this.audioDecoder = null;
    }

    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.gainNode = null;
    }
  }
}
