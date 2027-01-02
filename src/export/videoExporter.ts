import {
  createFile,
  DataStream,
  Endianness,
  MP4BoxBuffer,
  type ISOFile,
  type Movie,
} from 'mp4box';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { renderOsdAndSrtOverlay } from '../osd/osdRenderer';
import {
  extractRawVideoDecoderDescription,
  readTopLevelBoxes,
  sanitizeMoovBufferForMp4Box,
} from '../parsers/mp4Parser';
import { findOsdFrameAtTime } from '../parsers/osdParser';
import { findSrtCueAtTime } from '../parsers/srtParser';
import { getEffectiveClipRange, isClipTrimmed } from '../utils/clipRange';
import type {
  FirmwareType,
  LoadedFontAsset,
  OsdOptions,
  OsdTimeline,
  PlayerAspectRatio,
  RenderEncoderOption,
  RenderOptions,
  RenderProgress,
  ScalingQuality,
  SrtTimeline,
  VideoInfo,
} from '../types/osd';

export interface ExportCapabilities {
  hasWebCodecs: boolean;
  supportsH264: boolean;
  supportsHevc: boolean;
  supportsMov: boolean;
  h264CodecString: string | null;
  h264Hardware: boolean;
  hevcCodecString: string | null;
  hevcHardware: boolean;
}

const H264_CANDIDATES = [
  'avc1.640034', // High L5.2 (2160p @ 60fps)
  'avc1.4D4034', // Main L5.2 (2160p @ 60fps)
  'avc1.64003C', // High L6.0 (2160p @ 60fps+ high bitrate)
  'avc1.640033', // High L5.1
  'avc1.4D4033', // Main L5.1
  'avc1.640032', // High L5.0
  'avc1.4D4032', // Main L5.0
  'avc1.64002A', // High L4.2 (1080p60)
  'avc1.4D402A', // Main L4.2
  'avc1.42E034', // Baseline L5.2
  'avc1.42E032', // Baseline L5.0
  'avc1.42E028', // Baseline L4.0
];

const HEVC_CANDIDATES = [
  'hvc1.1.6.L156.B0', // Main L5.2 (2160p @ 60fps+ high bitrate)
  'hev1.1.6.L156.B0',
  'hvc1.1.6.L153.B0', // Main L5.1 (2160p @ 60fps)
  'hev1.1.6.L153.B0',
  'hvc1.1.6.L150.B0', // Main L5.0
  'hev1.1.6.L150.B0',
  'hvc1.1.6.L120.B0', // Main L4.0
  'hev1.1.6.L120.90',
];

async function findSupportedCodec(
  candidates: string[],
  width: number,
  height: number
): Promise<{ codec: string | null; hardware: boolean }> {
  const w = Math.max(640, Math.round(width / 4) * 4);
  const h = Math.max(360, Math.round(height / 4) * 4);
  for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software'] as const) {
    for (const codec of candidates) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: w,
          height: h,
          bitrate: 25_000_000,
          framerate: 60,
          hardwareAcceleration: hw,
          latencyMode: 'realtime',
        });
        if (res.supported) {
          return { codec, hardware: hw === 'prefer-hardware' };
        }
      } catch {
        // continue
      }
    }
  }
  return { codec: null, hardware: false };
}

export async function detectExportCapabilities(
  width = 1920,
  height = 1080
): Promise<ExportCapabilities> {
  const hasWebCodecs =
    typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';

  if (!hasWebCodecs) {
    return {
      hasWebCodecs: false,
      supportsH264: false,
      supportsHevc: false,
      supportsMov: false,
      h264CodecString: null,
      h264Hardware: false,
      hevcCodecString: null,
      hevcHardware: false,
    };
  }

  const [hevc, h264] = await Promise.all([
    findSupportedCodec(HEVC_CANDIDATES, width, height),
    findSupportedCodec(H264_CANDIDATES, width, height),
  ]);

  return {
    hasWebCodecs,
    supportsH264: Boolean(h264.codec),
    supportsHevc: Boolean(hevc.codec),
    supportsMov: Boolean(h264.codec),
    h264CodecString: h264.codec,
    h264Hardware: h264.hardware,
    hevcCodecString: hevc.codec,
    hevcHardware: hevc.hardware,
  };
}

export interface ExportVideoJobParams {
  file: File;
  videoInfo: VideoInfo;
  osdTimeline: OsdTimeline | null;
  srtTimeline: SrtTimeline | null;
  font: LoadedFontAsset | null;
  firmware: FirmwareType;
  aspectRatio?: PlayerAspectRatio;
  clipStartSec?: number | null;
  clipEndSec?: number | null;
  osdOptions: OsdOptions;
  renderOptions: RenderOptions;
  targetHeight: number;
  allowStreamCopy?: boolean;
  forceStreamCopyWithoutOsd?: boolean;
  signal: AbortSignal;
  onProgress: (state: RenderProgress) => void;
}

export const QUEUE_BITRATE_CHOICES = [8, 12, 16, 20, 25, 35, 40, 50, 60, 80, 100] as const;

/**
 * Scales source dimensions proportionally to `targetHeight` and requested `aspectRatio`
 * while keeping both width and height aligned to multiples of 4 for codec compatibility.
 */
export function computeTargetDimensions(
  srcW: number,
  srcH: number,
  targetHeight?: number,
  aspectRatio: PlayerAspectRatio = 'native'
): { width: number; height: number } {
  const safeW = Math.max(4, srcW || 1920);
  const safeH = Math.max(4, srcH || 1080);
  const desiredH = targetHeight && targetHeight > 0 ? targetHeight : safeH;
  const outH = Math.max(4, Math.round(desiredH / 4) * 4);
  const effectiveRatio =
    aspectRatio === '4:3'
      ? 4 / 3
      : aspectRatio === '16:9'
        ? 16 / 9
        : safeW / safeH;
  const rawW = effectiveRatio * outH;
  const outW = Math.max(4, Math.round(rawW / 4) * 4);
  return { width: outW, height: outH };
}

/**
 * Computes a recommended encoding bitrate (snapped to `QUEUE_BITRATE_CHOICES`)
 * based on output pixel area and frame rate relative to 1080p @ 60fps = 25 Mbps.
 */
export function computeRecommendedBitrateMbps(
  srcWidth: number,
  srcHeight: number,
  targetHeight: number,
  fps: number,
  aspectRatio: PlayerAspectRatio = 'native'
): number {
  const { width, height } = computeTargetDimensions(srcWidth, srcHeight, targetHeight, aspectRatio);
  const pxRatio = Math.max(0.1, (width * height) / (1920 * 1080));
  const safeFps = fps > 0 && Number.isFinite(fps) ? Math.max(24, Math.min(240, fps)) : 60;
  const fpsRatio = safeFps / 60;
  const rawMbps = 25 * Math.pow(pxRatio, 0.85) * Math.pow(fpsRatio, 0.72);

  let best: number = QUEUE_BITRATE_CHOICES[0];
  let bestDiff = Math.abs(rawMbps - best);
  for (const candidate of QUEUE_BITRATE_CHOICES) {
    const diff = Math.abs(rawMbps - candidate);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

function buildOutputFileName(
  originalName: string,
  targetHeight: number,
  nativeHeight: number,
  encoderChoice: RenderEncoderOption,
  isTrimmed: boolean,
  isStreamCopy = false
): string {
  const stem = originalName.replace(/\.[^.]+$/, '');
  const ext = encoderChoice === 'quicktime-mov' ? 'mov' : 'mp4';
  const resSuffix = isStreamCopy
    ? '_copy'
    : targetHeight > 0 && targetHeight !== nativeHeight
      ? `_osd_${targetHeight}p`
      : '_osd';
  const clipSuffix = isTrimmed ? '_clip' : '';
  return `${stem}${resSuffix}${clipSuffix}.${ext}`;
}

export async function exportVideoWithOsd(params: ExportVideoJobParams): Promise<RenderProgress> {
  if (params.forceStreamCopyWithoutOsd) {
    const copied = await exportStreamCopy({
      ...params,
      osdOptions: {
        ...params.osdOptions,
        osdEnabled: false,
        srtEnabled: false,
      },
    });
    if (copied) return copied;
    throw new Error('Lossless stream copy without OSD is not supported for this codec/container.');
  }

  const hasOsd = Boolean(params.osdOptions.osdEnabled && params.osdTimeline);
  const hasSrt = Boolean(params.osdOptions.srtEnabled && params.srtTimeline);

  if (params.allowStreamCopy && !hasOsd && !hasSrt) {
    const copied = await exportStreamCopy(params);
    if (copied) return copied;
  }

  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') {
    throw new Error('This browser does not support WebCodecs video encoding.');
  }

  const chosen: RenderEncoderOption =
    params.renderOptions.encoder === 'webcodecs-hevc' ||
    params.renderOptions.encoder === 'quicktime-mov'
      ? params.renderOptions.encoder
      : 'webcodecs-h264';

  return exportViaWebCodecs(params, chosen);
}

function mapSourceCodecToMuxerCodec(
  codec: string
): 'avc' | 'hevc' | 'vp9' | 'av1' | null {
  const c = codec.toLowerCase();
  if (c.startsWith('avc1') || c.startsWith('avc3')) return 'avc';
  if (c.startsWith('hvc1') || c.startsWith('hev1')) return 'hevc';
  if (c.startsWith('vp09')) return 'vp9';
  if (c.startsWith('av01')) return 'av1';
  return null;
}

/**
 * Performs a fast lossless stream copy aligned to nearest keyframes around the clip markers
 * when Quick Render is invoked with neither OSD nor SRT overlays enabled.
 * Returns `null` if the source codec/container cannot be losslessly remuxed cleanly.
 */
async function exportStreamCopy(params: ExportVideoJobParams): Promise<RenderProgress | null> {
  const { file, videoInfo, renderOptions, signal, onProgress } = params;
  const encoderLabel = 'Stream copy (lossless)';
  const startWall = performance.now();

  onProgress({
    status: 'preparing',
    progress: 0,
    currentFrame: 0,
    totalFrames: 0,
    fpsSpeed: 0,
    encoderUsed: encoderLabel,
    outputUrl: null,
    outputFileName: null,
    outputSizeBytes: 0,
    errorMessage: null,
  });

  let demuxed: DemuxedSourceResult;
  try {
    demuxed = await demuxSourceFileSamples(file, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    return null;
  }

  const muxerCodec = mapSourceCodecToMuxerCodec(demuxed.videoCodec);
  if (!muxerCodec) return null;
  if ((muxerCodec === 'avc' || muxerCodec === 'hevc') && !demuxed.decoderDescription) {
    return null;
  }

  const {
    videoCodec,
    videoTimescale: vTimescale,
    decoderDescription,
    audioCodec,
    audioSampleRate,
    audioChannels,
    audioTimescale: audioTs,
    audioSpecificConfig,
    videoSamples,
    audioSamples,
    samplesContainInlineData,
  } = demuxed;

  if (videoSamples.length === 0) return null;

  const srcWidth = demuxed.srcWidth || videoInfo.width || 1920;
  const srcHeight = demuxed.srcHeight || videoInfo.height || 1080;
  const fps = Math.max(1, Math.round(videoInfo.fps || 60));

  let minDts = Number.POSITIVE_INFINITY;
  let minCts = Number.POSITIVE_INFINITY;
  for (let i = 0; i < Math.min(videoSamples.length, 32); i++) {
    if (videoSamples[i].dts < minDts) minDts = videoSamples[i].dts;
    if (videoSamples[i].cts < minCts) minCts = videoSamples[i].cts;
  }
  const baseTime = Math.min(
    Number.isFinite(minDts) ? minDts : 0,
    Number.isFinite(minCts) ? minCts : 0
  );

  const sampleCtsUs = (s: DemuxedSampleRef) =>
    Math.round(((s.cts - baseTime) / (s.timescale || vTimescale)) * 1_000_000);
  const sampleDtsUs = (s: DemuxedSampleRef) =>
    Math.round(((s.dts - baseTime) / (s.timescale || vTimescale)) * 1_000_000);

  const trimmed = isClipTrimmed(params.clipStartSec, params.clipEndSec, videoInfo.durationSec);
  const effClip = getEffectiveClipRange(
    params.clipStartSec,
    params.clipEndSec,
    videoInfo.durationSec
  );

  let copyStartIdx = 0;
  let copyEndIdx = videoSamples.length - 1;

  if (trimmed) {
    const clipStartUs = Math.round(effClip.startSec * 1_000_000);
    const clipEndUs = Math.round(effClip.endSec * 1_000_000);

    let lastSyncBeforeStart = 0;
    for (let i = 0; i < videoSamples.length; i++) {
      if (videoSamples[i].is_sync && sampleCtsUs(videoSamples[i]) <= clipStartUs) {
        lastSyncBeforeStart = i;
      }
    }
    copyStartIdx = lastSyncBeforeStart;

    let firstSyncAtOrAfterEnd = -1;
    for (let i = copyStartIdx + 1; i < videoSamples.length; i++) {
      if (videoSamples[i].is_sync && sampleCtsUs(videoSamples[i]) >= clipEndUs - 1) {
        firstSyncAtOrAfterEnd = i;
        break;
      }
    }
    copyEndIdx =
      firstSyncAtOrAfterEnd > copyStartIdx
        ? firstSyncAtOrAfterEnd - 1
        : videoSamples.length - 1;
  }

  const totalFrames = Math.max(1, copyEndIdx - copyStartIdx + 1);
  const startDtsUs = sampleDtsUs(videoSamples[copyStartIdx]);
  const startCtsUs = sampleCtsUs(videoSamples[copyStartIdx]);
  const rebaseUs = Math.min(startDtsUs, startCtsUs);

  // mp4-muxer writes unsigned 32-bit ctts entries, so shift PTS forward if any sample has CTS < DTS
  let minCtoUs = 0;
  for (let i = copyStartIdx; i <= copyEndIdx; i++) {
    const cto = sampleCtsUs(videoSamples[i]) - sampleDtsUs(videoSamples[i]);
    if (cto < minCtoUs) minCtoUs = cto;
  }
  const ctoShiftUs = minCtoUs < 0 ? -minCtoUs : 0;

  const isQuickTime = renderOptions.encoder === 'quicktime-mov';
  const hasPassthroughAudio =
    !(renderOptions.muteAudio ?? true) &&
    Boolean(audioCodec && audioCodec.toLowerCase().startsWith('mp4a') && audioSamples.length > 0);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: muxerCodec,
      width: srcWidth,
      height: srcHeight,
      frameRate: fps,
    },
    audio: hasPassthroughAudio
      ? {
          codec: 'aac',
          numberOfChannels: audioChannels,
          sampleRate: audioSampleRate,
        }
      : undefined,
    fastStart: 'in-memory',
  });

  const videoReader = new RollingExportSampleReader(file);
  let copiedFrames = 0;
  let lastProgressAt = 0;
  let lastDtsUs = -1;
  let metaSent = false;

  try {
    for (let i = copyStartIdx; i <= copyEndIdx; i++) {
      if (signal.aborted) throw new Error('Render cancelled.');
      const s = videoSamples[i];
      const data = samplesContainInlineData
        ? s.data
        : await videoReader.readSample(s.offset, s.size);
      if (samplesContainInlineData) {
        s.data = undefined;
      }
      if (!data || data.byteLength === 0) continue;

      const rawDtsUs = Math.max(0, sampleDtsUs(s) - rebaseUs);
      const rawPtsUs = Math.max(0, sampleCtsUs(s) - rebaseUs + ctoShiftUs);
      const durUs = Math.max(1, Math.round((s.duration / (s.timescale || vTimescale)) * 1_000_000));

      const outDtsUs = rawDtsUs <= lastDtsUs ? lastDtsUs + 1 : rawDtsUs;
      lastDtsUs = outDtsUs;
      const outPtsUs = Math.max(outDtsUs, rawPtsUs);
      const ctoUs = outPtsUs - outDtsUs;

      const meta =
        !metaSent && decoderDescription
          ? {
              decoderConfig: {
                codec: videoCodec,
                codedWidth: srcWidth,
                codedHeight: srcHeight,
                description: decoderDescription,
              },
            }
          : undefined;
      if (meta) metaSent = true;

      muxer.addVideoChunkRaw(
        data,
        s.is_sync ? 'key' : 'delta',
        outPtsUs,
        durUs,
        meta,
        ctoUs > 0 ? ctoUs : undefined
      );
      copiedFrames++;

      const now = performance.now();
      if (now - lastProgressAt >= 80 || i === copyEndIdx) {
        lastProgressAt = now;
        const elapsedSec = Math.max(0.05, (now - startWall) / 1000);
        const progress = Math.min(96, Math.round((copiedFrames / totalFrames) * 96));
        onProgress({
          status: 'rendering',
          progress,
          currentFrame: copiedFrames,
          totalFrames,
          fpsSpeed: Math.round((copiedFrames / elapsedSec) * 10) / 10,
          encoderUsed: encoderLabel,
          outputUrl: null,
          outputFileName: null,
          outputSizeBytes: 0,
          errorMessage: null,
        });
      }
    }
  } finally {
    videoReader.clear();
  }

  if (copiedFrames === 0) {
    return null;
  }

  if (hasPassthroughAudio && audioCodec) {
    onProgress({
      status: 'muxing',
      progress: 98,
      currentFrame: copiedFrames,
      totalFrames,
      fpsSpeed: 0,
      encoderUsed: encoderLabel,
      outputUrl: null,
      outputFileName: null,
      outputSizeBytes: 0,
      errorMessage: null,
    });

    const copyStartUs = Math.max(0, startCtsUs);
    const lastCopiedSample = videoSamples[copyEndIdx];
    const copyEndUs =
      Math.max(0, sampleCtsUs(lastCopiedSample)) +
      Math.max(
        1,
        Math.round(
          (lastCopiedSample.duration / (lastCopiedSample.timescale || vTimescale)) * 1_000_000
        )
      ) +
      50_000;

    const audioReader = new RollingExportSampleReader(file);
    let audioMetaSent = false;
    let lastAudioTsUs = -1;

    try {
      for (let i = 0; i < audioSamples.length; i++) {
        if (signal.aborted) throw new Error('Render cancelled.');
        const s = audioSamples[i];
        const tsUs = Math.max(0, Math.round((s.cts / (s.timescale || audioTs)) * 1_000_000));
        const durUs = Math.max(1, Math.round((s.duration / (s.timescale || audioTs)) * 1_000_000));
        if (trimmed && (tsUs + durUs <= copyStartUs || tsUs > copyEndUs)) {
          continue;
        }
        const audioData = samplesContainInlineData
          ? s.data
          : await audioReader.readSample(s.offset, s.size);
        if (samplesContainInlineData) {
          s.data = undefined;
        }
        if (!audioData || audioData.byteLength === 0) continue;

        let outAudioTsUs = trimmed ? Math.max(0, tsUs - copyStartUs) : tsUs;
        if (outAudioTsUs <= lastAudioTsUs) outAudioTsUs = lastAudioTsUs + 1;
        lastAudioTsUs = outAudioTsUs;

        const audioMeta =
          !audioMetaSent && audioSpecificConfig
            ? {
                decoderConfig: {
                  codec: audioCodec,
                  sampleRate: audioSampleRate,
                  numberOfChannels: audioChannels,
                  description: audioSpecificConfig,
                },
              }
            : undefined;
        if (audioMeta) audioMetaSent = true;

        muxer.addAudioChunkRaw(audioData, 'key', outAudioTsUs, durUs, audioMeta);
      }
    } finally {
      audioReader.clear();
      audioSamples.length = 0;
    }
  }

  videoSamples.length = 0;
  muxer.finalize();

  const rawBuffer = isQuickTime ? patchFtypToQuickTime(target.buffer) : target.buffer;
  const mimeType = isQuickTime ? 'video/quicktime' : 'video/mp4';
  const blob = new Blob([rawBuffer], { type: mimeType });
  const outputUrl = URL.createObjectURL(blob);
  const outputFileName = buildOutputFileName(
    file.name,
    srcHeight,
    srcHeight,
    renderOptions.encoder,
    trimmed,
    true
  );

  const result: RenderProgress = {
    status: 'done',
    progress: 100,
    currentFrame: copiedFrames,
    totalFrames: copiedFrames,
    fpsSpeed:
      Math.round((copiedFrames / Math.max(0.1, (performance.now() - startWall) / 1000)) * 10) /
      10,
    encoderUsed: encoderLabel,
    outputUrl,
    outputFileName,
    outputSizeBytes: blob.size,
    errorMessage: null,
  };
  onProgress(result);
  return result;
}

/**
 * Patches the leading `ftyp` box brand fields in-place (preserving exact byte length so all
 * `moov` chunk offsets in `stco`/`co64` remain valid) so `.mov` files identify as QuickTime (`qt  `).
 */
function patchFtypToQuickTime(buffer: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 20) return buffer;

  const view = new DataView(buffer);
  const boxSize = view.getUint32(0, false);
  const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (boxType !== 'ftyp' || boxSize < 20 || boxSize > bytes.byteLength) {
    return buffer;
  }

  // Major brand = "qt  "
  bytes[8] = 0x71; // q
  bytes[9] = 0x74; // t
  bytes[10] = 0x20;
  bytes[11] = 0x20;

  // Minor version = 0x00000200 (QuickTime 2.0)
  view.setUint32(12, 0x00000200, false);

  // First compatible brand = "qt  ", zero out trailing slots without altering box length
  bytes[16] = 0x71;
  bytes[17] = 0x74;
  bytes[18] = 0x20;
  bytes[19] = 0x20;
  for (let p = 20; p < boxSize; p++) {
    bytes[p] = 0x00;
  }

  return buffer;
}

class RollingExportSampleReader {
  private readonly file: File;
  private windowStart = 0;
  private windowBytes: Uint8Array | null = null;

  constructor(file: File) {
    this.file = file;
  }

  async readSample(offset: number, size: number): Promise<Uint8Array> {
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

    const windowSize = Math.max(size, 8 * 1024 * 1024);
    const readEnd = Math.min(this.file.size, offset + windowSize);
    const ab = await this.file.slice(offset, readEnd).arrayBuffer();
    this.windowStart = offset;
    this.windowBytes = new Uint8Array(ab);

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

interface DemuxedSampleRef {
  offset: number;
  size: number;
  cts: number;
  dts: number;
  duration: number;
  timescale: number;
  is_sync: boolean;
  data?: Uint8Array;
}

function extractDecoderDescription(mp4file: ISOFile, trackId: number): Uint8Array | undefined {
  try {
    const trak = mp4file.getTrackById(trackId);
    const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0] as
      | {
          avcC?: { write: (s: DataStream) => void };
          hvcC?: { write: (s: DataStream) => void };
          av1C?: { write: (s: DataStream) => void };
          vpcC?: { write: (s: DataStream) => void };
        }
      | undefined;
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

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timerId = 0;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timerId = window.setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timerId);
  }
}

/**
 * Probes and verifies an actual VideoEncoder configuration at exact output resolution, bitrate,
 * and framerate — testing both `isConfigSupported` AND a live 1-frame configure+encode probe so
 * asynchronous hardware "Encoder creation error." failures transparently fall back to working
 * profiles/software acceleration.
 */
async function resolveAndVerifyEncoderConfig(
  encoderChoice: RenderEncoderOption,
  outWidth: number,
  outHeight: number,
  bitrateBps: number,
  fps: number,
  signal: AbortSignal
): Promise<VideoEncoderConfig> {
  const candidates = encoderChoice === 'webcodecs-hevc' ? HEVC_CANDIDATES : H264_CANDIDATES;
  const clampedFps = Math.max(1, Math.min(60, fps));
  const accels: HardwareAcceleration[] = ['prefer-hardware', 'no-preference', 'prefer-software'];
  const latencies: LatencyMode[] = ['realtime', 'quality'];
  const bitrateModes: Array<VideoEncoderBitrateMode | undefined> = [
    'variable',
    undefined,
    'constant',
  ];
  const bitrateTiers = [bitrateBps];
  for (const step of [60_000_000, 40_000_000, 25_000_000]) {
    if (step < bitrateBps) bitrateTiers.push(step);
  }

  let anySupported = false;
  let lastProbeError = '';
  const testCanvas = new OffscreenCanvas(outWidth, outHeight);

  try {
    const testCtx = testCanvas.getContext('2d', { alpha: false });
    if (testCtx) {
      testCtx.fillStyle = '#000';
      testCtx.fillRect(0, 0, outWidth, outHeight);
    }

    const probeConfig = async (
      cfg: VideoEncoderConfig
    ): Promise<'ok' | 'fail' | 'timeout'> => {
      let probeErr: unknown = null;
      let gotChunk = false;
      let timedOut = false;
      const probe = new VideoEncoder({
        output: () => {
          gotChunk = true;
        },
        error: (err) => {
          probeErr = err;
        },
      });
      try {
        probe.configure(cfg);
        const dummyFrame = new VideoFrame(testCanvas, { timestamp: 0, duration: 16667 });
        probe.encode(dummyFrame, { keyFrame: true });
        dummyFrame.close();
        await withTimeout(probe.flush(), 2500, 'Encoder probe timed out');
        if (!probeErr && gotChunk && probe.state !== 'closed') {
          return 'ok';
        }
        if (probeErr) {
          lastProbeError = probeErr instanceof Error ? probeErr.message : String(probeErr);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastProbeError = msg;
        if (msg.includes('timed out')) timedOut = true;
      } finally {
        try {
          if (probe.state !== 'closed') probe.close();
        } catch {
          // ignore
        }
      }
      return timedOut ? 'timeout' : 'fail';
    };

    for (const tierBitrate of bitrateTiers) {
      const seenKeys = new Set<string>();
      for (const hw of accels) {
        let probesInHw = 0;
        let timeoutsInHw = 0;
        for (const latencyMode of latencies) {
          if (probesInHw >= 12 || timeoutsInHw >= 2) break;
          for (const codec of candidates) {
            if (probesInHw >= 12 || timeoutsInHw >= 2) break;
            for (const bitrateMode of bitrateModes) {
              if (probesInHw >= 12 || timeoutsInHw >= 2) break;
              if (signal.aborted) throw new Error('Render cancelled.');
              const key = `${hw}|${latencyMode}|${bitrateMode ?? 'default'}|${codec}|${tierBitrate}`;
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);

              const cfg: VideoEncoderConfig = {
                codec,
                width: outWidth,
                height: outHeight,
                bitrate: tierBitrate,
                framerate: clampedFps,
                hardwareAcceleration: hw,
                latencyMode,
                ...(bitrateMode ? { bitrateMode } : {}),
              };
              try {
                const check = await VideoEncoder.isConfigSupported(cfg);
                if (!check.supported) continue;
                if (signal.aborted) throw new Error('Render cancelled.');
                anySupported = true;
                probesInHw++;
                const candidate = check.config ?? cfg;
                const status = await probeConfig(candidate);
                if (status === 'ok') {
                  return candidate;
                }
                if (status === 'timeout') {
                  timeoutsInHw++;
                }
              } catch (err) {
                if (signal.aborted) throw err;
                // continue
              }
            }
          }
        }
      }
    }
  } finally {
    testCanvas.width = 0;
    testCanvas.height = 0;
  }

  if (!anySupported) {
    throw new Error(
      `${
        encoderChoice === 'webcodecs-hevc' ? 'H.265 / HEVC' : 'H.264'
      } encoding at ${outWidth}×${outHeight} is not supported by this browser or GPU driver.`
    );
  }

  const detail = lastProbeError ? ` (${lastProbeError})` : '';
  throw new Error(
    `Encoder initialization failed at ${outWidth}×${outHeight} (${Math.round(
      bitrateBps / 1_000_000
    )} Mbps)${detail}. Try a lower resolution or different encoder.`
  );
}

interface DemuxedSourceResult {
  srcWidth: number;
  srcHeight: number;
  videoCodec: string;
  videoTimescale: number;
  decoderDescription: Uint8Array | undefined;
  audioCodec: string | undefined;
  audioSampleRate: number;
  audioChannels: number;
  audioTimescale: number;
  audioSpecificConfig: Uint8Array | undefined;
  videoSamples: DemuxedSampleRef[];
  audioSamples: DemuxedSampleRef[];
  samplesContainInlineData: boolean;
}

async function demuxSourceFileSamples(
  file: File,
  signal: AbortSignal
): Promise<DemuxedSourceResult> {
  const topBoxes = await readTopLevelBoxes(file);
  const metadataBoxes = topBoxes.filter((b) => b.type !== 'mdat' && b.size <= 64 * 1024 * 1024);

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

  let rawMoovBytes: Uint8Array | null = null;
  let info: Movie | null = null;
  try {
    if (metadataBoxes.length > 0) {
      let virtualCursor = 0;
      for (let i = 0; i < metadataBoxes.length; i++) {
        if (signal.aborted) throw new Error('Render cancelled.');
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
    }

    info = await readyPromise;
  } finally {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
  }
  const vTrack =
    info?.videoTracks?.find((t) => !/jpe?g/i.test(t.codec ?? '')) ?? info?.videoTracks?.[0];
  if (!info || !vTrack) {
    throw new Error('No video track found in MP4 container.');
  }

  const aTrack = info.audioTracks?.find((at) => at.codec?.toLowerCase().startsWith('mp4a'));

  const vTrak = mp4file.getTrackById(vTrack.id) as unknown as { samples?: DemuxedSampleRef[] };
  const aTrak = aTrack
    ? (mp4file.getTrackById(aTrack.id) as unknown as { samples?: DemuxedSampleRef[] })
    : undefined;

  if (vTrak?.samples && vTrak.samples.length > 0) {
    const audioSampleRate = aTrack?.audio?.sample_rate || 48000;
    const audioChannels = aTrack?.audio?.channel_count || 2;
    const audioSamples = aTrak?.samples ?? [];
    const hasAudio = Boolean(aTrack && audioSamples.length > 0);
    return {
      srcWidth: vTrack.video?.width || 0,
      srcHeight: vTrack.video?.height || 0,
      videoCodec: vTrack.codec,
      videoTimescale: vTrack.timescale || vTrak.samples[0]?.timescale || 90000,
      decoderDescription:
        extractRawVideoDecoderDescription(rawMoovBytes, vTrack.id) ??
        extractDecoderDescription(mp4file, vTrack.id),
      audioCodec: aTrack?.codec,
      audioSampleRate,
      audioChannels,
      audioTimescale: aTrack?.timescale || audioSampleRate,
      audioSpecificConfig: hasAudio
        ? extractAudioSpecificConfig(mp4file, aTrack!.id, audioSampleRate, audioChannels)
        : undefined,
      videoSamples: vTrak.samples,
      audioSamples,
      samplesContainInlineData: false,
    };
  }

  // Fallback for fragmented MP4 (moof/mdat streaming via mp4box)
  const fragFile: ISOFile = createFile(true, undefined, { allowInvalidBoxTypes: true });
  const fragVideoSamples: DemuxedSampleRef[] = [];
  const fragAudioSamples: DemuxedSampleRef[] = [];
  let fragVidId = -1;
  let fragAudId = -1;

  const fragReady = new Promise<Movie>((resolve, reject) => {
    fragFile.onReady = (fInfo: Movie) => {
      const vt =
        fInfo.videoTracks.find((t) => !/jpe?g/i.test(t.codec ?? '')) ?? fInfo.videoTracks[0];
      if (!vt) {
        reject(new Error('No video track found in MP4 container.'));
        return;
      }
      fragVidId = vt.id;
      fragFile.setExtractionOptions(vt.id, null, { nbSamples: 200000 });
      const at = fInfo.audioTracks[0];
      if (at && at.codec?.toLowerCase().startsWith('mp4a')) {
        fragAudId = at.id;
        fragFile.setExtractionOptions(at.id, null, { nbSamples: 200000 });
      }
      fragFile.start();
      resolve(fInfo);
    };
  });

  fragFile.onSamples = (id, _user, samples) => {
    if (id === fragVidId) {
      for (const s of samples) fragVideoSamples.push(s as unknown as DemuxedSampleRef);
    } else if (id === fragAudId) {
      for (const s of samples) fragAudioSamples.push(s as unknown as DemuxedSampleRef);
    }
  };

  const SLICE_SIZE = 16 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += SLICE_SIZE) {
    if (signal.aborted) throw new Error('Render cancelled.');
    const sliceEnd = Math.min(file.size, offset + SLICE_SIZE);
    const ab = await file.slice(offset, sliceEnd).arrayBuffer();
    const buf = MP4BoxBuffer.fromArrayBuffer(ab, offset);
    fragFile.appendBuffer(buf, sliceEnd >= file.size);
  }
  fragFile.flush();

  const fInfo = await fragReady;
  if (fragVideoSamples.length === 0) {
    throw new Error('Could not extract video frames from this container.');
  }

  const fVidTrack =
    fInfo.videoTracks.find((t) => t.id === fragVidId) ?? fInfo.videoTracks[0];
  const fAudTrack = fragAudId !== -1 ? fInfo.audioTracks.find((t) => t.id === fragAudId) : undefined;
  const fAudioRate = fAudTrack?.audio?.sample_rate || 48000;
  const fAudioCh = fAudTrack?.audio?.channel_count || 2;
  const hasFragAudio = Boolean(fAudTrack && fragAudioSamples.length > 0);

  return {
    srcWidth: fVidTrack?.video?.width || 0,
    srcHeight: fVidTrack?.video?.height || 0,
    videoCodec: fVidTrack?.codec || vTrack.codec,
    videoTimescale: fVidTrack?.timescale || fragVideoSamples[0]?.timescale || 90000,
    decoderDescription:
      extractRawVideoDecoderDescription(rawMoovBytes, fragVidId) ??
      extractDecoderDescription(fragFile, fragVidId),
    audioCodec: fAudTrack?.codec,
    audioSampleRate: fAudioRate,
    audioChannels: fAudioCh,
    audioTimescale: fAudTrack?.timescale || fAudioRate,
    audioSpecificConfig: hasFragAudio
      ? extractAudioSpecificConfig(fragFile, fragAudId, fAudioRate, fAudioCh)
      : undefined,
    videoSamples: fragVideoSamples,
    audioSamples: fragAudioSamples,
    samplesContainInlineData: true,
  };
}

interface VideoFrameScaler {
  drawFrame: (
    ctx: OffscreenCanvasRenderingContext2D,
    frame: VideoFrame
  ) => void;
  dispose: () => void;
}

const SCALER_VERTEX_SHADER = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0,  1.0),
  vec2(-1.0, -1.0),
  vec2( 1.0,  1.0),
  vec2( 1.0, -1.0)
);
uniform float uFlipY;
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  gl_Position = vec4(p, 0.0, 1.0);
  float v = uFlipY > 0.5 ? (0.5 - p.y * 0.5) : (p.y * 0.5 + 0.5);
  vUv = vec2(p.x * 0.5 + 0.5, v);
}`;

const SCALER_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uDir;
uniform float uSrcDim;
uniform float uDstDim;
uniform int uMode; // 0 = bicubic (Catmull-Rom), 1 = lanczos3
in vec2 vUv;
out vec4 outColor;

const float PI = 3.14159265358979323846;

float catmullRom(float x) {
  float ax = abs(x);
  if (ax >= 2.0) return 0.0;
  if (ax < 1.0) {
    return 1.5 * ax * ax * ax - 2.5 * ax * ax + 1.0;
  }
  return -0.5 * ax * ax * ax + 2.5 * ax * ax - 4.0 * ax + 2.0;
}

float lanczos3(float x) {
  float ax = abs(x);
  if (ax < 1e-5) return 1.0;
  if (ax >= 3.0) return 0.0;
  float px = PI * ax;
  return (sin(px) / px) * (sin(px / 3.0) / (px / 3.0));
}

void main() {
  float coord = (uDir.x > 0.5 ? vUv.x : vUv.y) * uSrcDim - 0.5;
  float base = floor(coord);
  float frac = coord - base;
  float downRatio = max(1.0, uSrcDim / max(1.0, uDstDim));
  float a = (uMode == 1) ? 3.0 : 2.0;
  int radius = int(ceil(a * downRatio));
  radius = clamp(radius, 2, 10);

  vec4 sum = vec4(0.0);
  float wSum = 0.0;
  for (int i = -10; i <= 10; i++) {
    if (i < -radius + 1 || i > radius) continue;
    float d = (float(i) - frac) / downRatio;
    float w = (uMode == 1) ? lanczos3(d) : catmullRom(d);
    if (abs(w) < 1e-6) continue;
    float sampleCoord = (base + float(i) + 0.5) / uSrcDim;
    vec2 uv = uDir.x > 0.5 ? vec2(sampleCoord, vUv.y) : vec2(vUv.x, sampleCoord);
    sum += texture(uTex, clamp(uv, vec2(0.0), vec2(1.0))) * w;
    wSum += w;
  }

  vec3 rgb = (wSum > 1e-5) ? clamp(sum.rgb / wSum, 0.0, 1.0) : texture(uTex, vUv).rgb;
  outColor = vec4(rgb, 1.0);
}`;

function compileGlShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createVideoFrameScaler(
  srcWidth: number,
  srcHeight: number,
  outWidth: number,
  outHeight: number,
  quality: ScalingQuality
): VideoFrameScaler {
  const needsScale = srcWidth !== outWidth || srcHeight !== outHeight;
  if (!needsScale) {
    return {
      drawFrame: (ctx, frame) => {
        ctx.drawImage(frame, 0, 0, outWidth, outHeight);
      },
      dispose: () => {},
    };
  }

  if (quality === 'nearest' || quality === 'bilinear') {
    const smooth = quality === 'bilinear';
    return {
      drawFrame: (ctx, frame) => {
        ctx.imageSmoothingEnabled = smooth;
        if (smooth) ctx.imageSmoothingQuality = 'low';
        ctx.drawImage(frame, 0, 0, outWidth, outHeight);
      },
      dispose: () => {},
    };
  }

  // GPU WebGL2 separable Bicubic / Lanczos-3 scaler with clean 2D fallback
  try {
    const glCanvas = new OffscreenCanvas(outWidth, outHeight);
    const gl = glCanvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (gl) {
      const vs = compileGlShader(gl, gl.VERTEX_SHADER, SCALER_VERTEX_SHADER);
      const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, SCALER_FRAGMENT_SHADER);
      const prog = vs && fs ? gl.createProgram() : null;
      if (vs && fs && prog) {
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          const vao = gl.createVertexArray();
          const srcTex = gl.createTexture();
          const midTex = gl.createTexture();
          const fbo = gl.createFramebuffer();

          gl.bindTexture(gl.TEXTURE_2D, srcTex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

          gl.bindTexture(gl.TEXTURE_2D, midTex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA8,
            outWidth,
            srcHeight,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            null
          );

          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D,
            midTex,
            0
          );

          const uFlipY = gl.getUniformLocation(prog, 'uFlipY');
          const uDir = gl.getUniformLocation(prog, 'uDir');
          const uSrcDim = gl.getUniformLocation(prog, 'uSrcDim');
          const uDstDim = gl.getUniformLocation(prog, 'uDstDim');
          const uMode = gl.getUniformLocation(prog, 'uMode');
          const modeVal = quality === 'lanczos' ? 1 : 0;

          let glFailed = false;
          return {
            drawFrame: (ctx, frame) => {
              if (glFailed) {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(frame, 0, 0, outWidth, outHeight);
                return;
              }
              try {
                const fw = frame.displayWidth || srcWidth;
                const fh = frame.displayHeight || srcHeight;
                if (fh !== srcHeight) {
                  gl.bindTexture(gl.TEXTURE_2D, midTex);
                  gl.texImage2D(
                    gl.TEXTURE_2D,
                    0,
                    gl.RGBA8,
                    outWidth,
                    fh,
                    0,
                    gl.RGBA,
                    gl.UNSIGNED_BYTE,
                    null
                  );
                }

                gl.useProgram(prog);
                gl.bindVertexArray(vao);
                gl.uniform1i(uMode, modeVal);

                // Upload VideoFrame top-left origin
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, srcTex);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);

                // Pass 1: Horizontal (fw x fh -> outWidth x fh) into FBO
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                gl.viewport(0, 0, outWidth, fh);
                gl.uniform1f(uFlipY, 0.0);
                gl.uniform2f(uDir, 1.0, 0.0);
                gl.uniform1f(uSrcDim, fw);
                gl.uniform1f(uDstDim, outWidth);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

                // Pass 2: Vertical (outWidth x fh -> outWidth x outHeight) to screen canvas (flip Y)
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.viewport(0, 0, outWidth, outHeight);
                gl.bindTexture(gl.TEXTURE_2D, midTex);
                gl.uniform1f(uFlipY, 1.0);
                gl.uniform2f(uDir, 0.0, 1.0);
                gl.uniform1f(uSrcDim, fh);
                gl.uniform1f(uDstDim, outHeight);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

                ctx.drawImage(glCanvas, 0, 0, outWidth, outHeight);
              } catch {
                glFailed = true;
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(frame, 0, 0, outWidth, outHeight);
              }
            },
            dispose: () => {
              gl.deleteTexture(srcTex);
              gl.deleteTexture(midTex);
              gl.deleteFramebuffer(fbo);
              gl.deleteVertexArray(vao);
              gl.deleteProgram(prog);
              gl.deleteShader(vs);
              gl.deleteShader(fs);
              try {
                gl.getExtension('WEBGL_lose_context')?.loseContext();
              } catch {
                // ignore
              }
              glCanvas.width = 0;
              glCanvas.height = 0;
            },
          };
        }
      }
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (prog) gl.deleteProgram(prog);
      try {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // ignore
      }
      glCanvas.width = 0;
      glCanvas.height = 0;
    } else {
      glCanvas.width = 0;
      glCanvas.height = 0;
    }
  } catch {
    // Fallback below
  }

  return {
    drawFrame: (ctx, frame) => {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frame, 0, 0, outWidth, outHeight);
    },
    dispose: () => {},
  };
}

async function exportViaWebCodecs(
  params: ExportVideoJobParams,
  encoderChoice: RenderEncoderOption
): Promise<RenderProgress> {
  const {
    file,
    osdTimeline,
    srtTimeline,
    font,
    firmware,
    osdOptions,
    renderOptions,
    targetHeight,
    signal,
    onProgress,
  } = params;

  const encoderLabel =
    encoderChoice === 'webcodecs-hevc'
      ? 'H.265 / HEVC (MP4)'
      : encoderChoice === 'quicktime-mov'
        ? 'QuickTime (.mov)'
        : 'H.264 / AVC (MP4)';

  onProgress({
    status: 'preparing',
    progress: 0,
    currentFrame: 0,
    totalFrames: 0,
    fpsSpeed: 0,
    encoderUsed: encoderLabel,
    outputUrl: null,
    outputFileName: null,
    outputSizeBytes: 0,
    errorMessage: null,
  });

  // 1. Demux source MP4 metadata directly (handles moov before OR after mdat cleanly)
  const demuxed = await demuxSourceFileSamples(file, signal);
  const {
    videoCodec,
    videoTimescale: vTimescale,
    decoderDescription,
    audioCodec,
    audioSampleRate,
    audioChannels,
    audioTimescale: audioTs,
    audioSpecificConfig,
    videoSamples,
    audioSamples,
    samplesContainInlineData,
  } = demuxed;

  const srcWidth = demuxed.srcWidth || params.videoInfo.width || 1920;
  const srcHeight = demuxed.srcHeight || params.videoInfo.height || 1080;
  const { width: outWidth, height: outHeight } = computeTargetDimensions(
    srcWidth,
    srcHeight,
    targetHeight,
    params.aspectRatio ?? 'native'
  );
  const fps = Math.max(1, Math.round(params.videoInfo.fps || 60));
  const defaultFrameDurUs = Math.round(1_000_000 / fps);
  const halfFrameUs = Math.round(defaultFrameDurUs * 0.5);

  // Normalize base timestamp if source timestamps start at an offset > 0 or near 0
  let minSampleCts = Number.POSITIVE_INFINITY;
  for (let i = 0; i < Math.min(videoSamples.length, 32); i++) {
    if (videoSamples[i].cts < minSampleCts) minSampleCts = videoSamples[i].cts;
  }
  const baseCts =
    Number.isFinite(minSampleCts) && (minSampleCts < 0 || minSampleCts < 0.5 * vTimescale)
      ? minSampleCts
      : 0;

  const sampleTimestampUs = (s: (typeof videoSamples)[number]) => {
    const ts = s.timescale || vTimescale;
    return Math.max(0, Math.round(((s.cts - baseCts) / ts) * 1_000_000));
  };

  const trimmed = isClipTrimmed(
    params.clipStartSec,
    params.clipEndSec,
    params.videoInfo.durationSec
  );
  const effClip = getEffectiveClipRange(
    params.clipStartSec,
    params.clipEndSec,
    params.videoInfo.durationSec
  );
  const clipStartUs = trimmed ? Math.round(effClip.startSec * 1_000_000) : 0;
  const clipEndUs = trimmed ? Math.round(effClip.endSec * 1_000_000) : Number.POSITIVE_INFINITY;

  let decodeStartIdx = 0;
  let decodeEndIdx = Math.max(0, videoSamples.length - 1);
  let totalFrames =
    videoSamples.length || Math.max(1, Math.round(params.videoInfo.durationSec * fps));

  if (trimmed && videoSamples.length > 0) {
    let lastSyncBeforeStart = 0;
    let lastWithinEnd = 0;
    let framesInRange = 0;
    for (let i = 0; i < videoSamples.length; i++) {
      const s = videoSamples[i];
      const tsUs = sampleTimestampUs(s);
      if (s.is_sync && tsUs <= clipStartUs) {
        lastSyncBeforeStart = i;
      }
      if (tsUs >= clipStartUs - halfFrameUs && tsUs <= clipEndUs + halfFrameUs) {
        framesInRange++;
      }
      if (tsUs <= clipEndUs + 500_000) {
        lastWithinEnd = i;
      }
    }
    decodeStartIdx = lastSyncBeforeStart;
    decodeEndIdx = Math.max(decodeStartIdx, Math.min(videoSamples.length - 1, lastWithinEnd));
    totalFrames = Math.max(1, framesInRange);
  }

  const decoderConfigs: VideoDecoderConfig[] = [
    {
      codec: videoCodec,
      codedWidth: srcWidth,
      codedHeight: srcHeight,
      description: decoderDescription,
      hardwareAcceleration: 'prefer-hardware',
    },
    {
      codec: videoCodec,
      codedWidth: srcWidth,
      codedHeight: srcHeight,
      description: decoderDescription,
      hardwareAcceleration: 'no-preference',
    },
    {
      codec: videoCodec,
      description: decoderDescription,
      hardwareAcceleration: 'no-preference',
    },
    {
      codec: videoCodec,
      codedWidth: srcWidth,
      codedHeight: srcHeight,
      description: decoderDescription,
      hardwareAcceleration: 'prefer-software',
    },
    {
      codec: videoCodec,
      description: decoderDescription,
      hardwareAcceleration: 'prefer-software',
    },
  ];

  const supportedDecoderConfigs: VideoDecoderConfig[] = [];
  for (const cfg of decoderConfigs) {
    try {
      const sup = await VideoDecoder.isConfigSupported(cfg);
      if (sup.supported) {
        supportedDecoderConfigs.push(cfg);
      }
    } catch {
      // continue
    }
  }
  if (supportedDecoderConfigs.length === 0) {
    throw new Error(`Browser WebCodecs cannot decode input codec "${videoCodec}".`);
  }

  // Probe the first keyframe so GPUs that advertise Main 10 HEVC hardware support
  // but fail at decode time automatically fall back to no-preference / software decoding.
  let decoderConfig: VideoDecoderConfig = supportedDecoderConfigs[0];
  const probeSample = videoSamples[decodeStartIdx];
  if (probeSample && supportedDecoderConfigs.length > 1) {
    const probeData = samplesContainInlineData
      ? probeSample.data
      : new Uint8Array(
          await file.slice(probeSample.offset, probeSample.offset + probeSample.size).arrayBuffer()
        );
    if (probeData && probeData.byteLength > 0) {
      const probeTs = sampleTimestampUs(probeSample);
      const probeDur = Math.max(
        1,
        Math.round((probeSample.duration / (probeSample.timescale || vTimescale)) * 1_000_000)
      );
      for (const cfg of supportedDecoderConfigs) {
        if (signal.aborted) throw new Error('Render cancelled.');
        let probeErr: unknown = null;
        let gotFrame = false;
        const probeDec = new VideoDecoder({
          output: (f) => {
            gotFrame = true;
            f.close();
          },
          error: (err) => {
            probeErr = err;
          },
        });
        try {
          probeDec.configure(cfg);
          probeDec.decode(
            new EncodedVideoChunk({
              type: 'key',
              timestamp: probeTs,
              duration: probeDur,
              data: probeData,
            })
          );
          await withTimeout(probeDec.flush(), 2500, 'Decoder probe timed out');
          if (!probeErr && gotFrame && probeDec.state !== 'closed') {
            decoderConfig = cfg;
            break;
          }
        } catch (err) {
          probeErr = err;
        } finally {
          try {
            if (probeDec.state !== 'closed') probeDec.close();
          } catch {
            // ignore
          }
        }
      }
    }
  }

  const targetBitrateBps = Math.round(renderOptions.bitrateMbps * 1_000_000);
  const verifiedEncoderConfig = await resolveAndVerifyEncoderConfig(
    encoderChoice,
    outWidth,
    outHeight,
    targetBitrateBps,
    fps,
    signal
  );

  const target = new ArrayBufferTarget();
  const muxerCodec: 'avc' | 'hevc' = encoderChoice === 'webcodecs-hevc' ? 'hevc' : 'avc';
  const hasPassthroughAudio =
    !(renderOptions.muteAudio ?? true) && Boolean(audioCodec && audioSamples.length > 0);

  const muxer = new Muxer({
    target,
    video: {
      codec: muxerCodec,
      width: outWidth,
      height: outHeight,
      frameRate: fps,
    },
    audio: hasPassthroughAudio
      ? {
          codec: 'aac',
          numberOfChannels: audioChannels,
          sampleRate: audioSampleRate,
        }
      : undefined,
    fastStart: 'in-memory',
  });

  const canvas = new OffscreenCanvas(outWidth, outHeight);
  const overlayCanvas = new OffscreenCanvas(outWidth, outHeight);
  let frameScaler: VideoFrameScaler | null = null;
  let videoEncoder: VideoEncoder | null = null;
  let videoDecoder: VideoDecoder | null = null;
  const videoReader = new RollingExportSampleReader(file);
  const decodedBuffer: Array<{ frame: VideoFrame; timestampUs: number }> = [];

  let encodeError: Error | null = null;
  let encodedFrames = 0;
  let hasEncoderMetadata = false;
  const startWall = performance.now();

  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not acquire 2D OffscreenCanvas rendering context.');
    }

    const overlayCtx = overlayCanvas.getContext('2d');
    frameScaler = createVideoFrameScaler(
      srcWidth,
      srcHeight,
      outWidth,
      outHeight,
      renderOptions.scalingQuality ?? 'lanczos'
    );
    let lastOsdFrame: ReturnType<typeof findOsdFrameAtTime> | undefined = undefined;
    let lastSrtCue: ReturnType<typeof findSrtCueAtTime> | undefined = undefined;
    let overlayHasContent = false;
    let lastProgressAt = 0;

    // Track monotonic DTS timestamps fed to the encoder and guard against GPU drivers that
    // emit B-frames despite `latencyMode: 'realtime'` (which otherwise swaps H.264 frames).
    const submittedPtsQueue: number[] = [];
    let lastChunkPtsSeen = -1;
    let detectedBFrames = false;
    let bFrameCtoShiftUs = 0;
    let lastMuxDtsUs = -1;
    const ENCODER_REORDER_PROBE_LIMIT = 12;
    const pendingEncodedChunks: Array<{
      data: Uint8Array;
      type: 'key' | 'delta';
      timestamp: number;
      duration: number;
      metadata: EncodedVideoChunkMetadata | undefined;
      dtsCandidate: number;
    }> = [];

    const flushPendingEncodedChunk = (
      item: (typeof pendingEncodedChunks)[number]
    ) => {
      const shiftedPtsUs = item.timestamp + bFrameCtoShiftUs;
      let dtsUs = detectedBFrames ? item.dtsCandidate : item.timestamp;
      if (dtsUs <= lastMuxDtsUs) dtsUs = lastMuxDtsUs + 1;
      lastMuxDtsUs = dtsUs;
      const outPtsUs = detectedBFrames ? Math.max(dtsUs, shiftedPtsUs) : dtsUs;
      const ctoUs = detectedBFrames ? outPtsUs - dtsUs : 0;
      muxer.addVideoChunkRaw(
        item.data,
        item.type,
        outPtsUs,
        item.duration,
        item.metadata,
        ctoUs > 0 ? ctoUs : undefined
      );
      encodedFrames++;
    };

    const drainAllPendingEncodedChunks = () => {
      if (pendingEncodedChunks.length === 0) return;
      if (detectedBFrames) {
        let maxLagUs = 0;
        for (const it of pendingEncodedChunks) {
          const lag = it.dtsCandidate - it.timestamp;
          if (lag > maxLagUs) maxLagUs = lag;
        }
        bFrameCtoShiftUs = Math.max(defaultFrameDurUs * 4, maxLagUs + defaultFrameDurUs);
      }
      while (pendingEncodedChunks.length > 0) {
        flushPendingEncodedChunk(pendingEncodedChunks.shift()!);
      }
    };

    let encoderProbeSettled = false;

    videoEncoder = new VideoEncoder({
      output: (chunk, metadata) => {
        if (metadata?.decoderConfig) {
          hasEncoderMetadata = true;
        }
        const dtsCandidate =
          submittedPtsQueue.length > 0 ? submittedPtsQueue.shift()! : chunk.timestamp;
        if (chunk.timestamp < lastChunkPtsSeen) {
          detectedBFrames = true;
        }
        lastChunkPtsSeen = Math.max(lastChunkPtsSeen, chunk.timestamp);

        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const item = {
          data,
          type: chunk.type,
          timestamp: Math.max(0, chunk.timestamp),
          duration: Math.max(1, chunk.duration ?? defaultFrameDurUs),
          metadata,
          dtsCandidate: Math.max(0, dtsCandidate),
        };

        if (!encoderProbeSettled) {
          pendingEncodedChunks.push(item);
          if (pendingEncodedChunks.length >= ENCODER_REORDER_PROBE_LIMIT) {
            encoderProbeSettled = true;
            drainAllPendingEncodedChunks();
          }
          return;
        }

        flushPendingEncodedChunk(item);
      },
      error: (err) => {
        encodeError = err instanceof Error ? err : new Error(String(err));
      },
    });

    videoEncoder.configure(verifiedEncoderConfig);

    let decodedFrames = 0;
    let firstKeptTimestampUs: number | null = null;
    let lastFedTsUs = -1;
    const keyFrameInterval = Math.max(30, fps * 2);

    // Only hold decoded VideoFrames open in a reorder buffer when the source actually has B-frames.
    // Non-B-frame streams (e.g. Walksnail Avatar H.264 poc_type=2, max_num_ref_frames=1) must close
    // each VideoFrame immediately so hardware decoders with small DPB pools never deadlock.
    let hasSourceBFrames = false;
    for (let i = decodeStartIdx + 1; i <= decodeEndIdx; i++) {
      if (sampleTimestampUs(videoSamples[i]) < sampleTimestampUs(videoSamples[i - 1])) {
        hasSourceBFrames = true;
        break;
      }
    }
    const REORDER_WINDOW = hasSourceBFrames ? 4 : 1;

    const encodeFrameEntry = (entry: { frame: VideoFrame; timestampUs: number }) => {
      const { frame, timestampUs: origTimestampUs } = entry;
      try {
        if (
          trimmed &&
          (origTimestampUs < clipStartUs - halfFrameUs ||
            origTimestampUs > clipEndUs + halfFrameUs)
        ) {
          frame.close();
          return;
        }
        if (trimmed && firstKeptTimestampUs === null) {
          firstKeptTimestampUs = origTimestampUs;
        }
        let outTimestampUs = trimmed
          ? Math.max(0, origTimestampUs - (firstKeptTimestampUs ?? clipStartUs))
          : origTimestampUs;
        if (outTimestampUs <= lastFedTsUs) {
          outTimestampUs = lastFedTsUs + defaultFrameDurUs;
        }
        lastFedTsUs = outTimestampUs;

        frameScaler!.drawFrame(ctx, frame);
        const timeMs = origTimestampUs / 1000;
        const osdFrame = osdOptions.osdEnabled ? findOsdFrameAtTime(osdTimeline, timeMs) : null;
        const srtCue = osdOptions.srtEnabled ? findSrtCueAtTime(srtTimeline, timeMs) : null;

        if (overlayCtx) {
          if (osdFrame !== lastOsdFrame || srtCue !== lastSrtCue) {
            lastOsdFrame = osdFrame;
            lastSrtCue = srtCue;
            overlayCtx.clearRect(0, 0, outWidth, outHeight);
            overlayHasContent = Boolean(
              (osdOptions.osdEnabled && osdFrame && font) || (osdOptions.srtEnabled && srtCue)
            );
            if (overlayHasContent) {
              renderOsdAndSrtOverlay({
                ctx: overlayCtx,
                canvasWidth: outWidth,
                canvasHeight: outHeight,
                osdFrame,
                srtCue,
                srtMaxFieldTexts: srtTimeline?.maxFieldTexts,
                font,
                firmware,
                options: osdOptions,
              });
            }
          }
          if (overlayHasContent) {
            ctx.drawImage(overlayCanvas, 0, 0);
          }
        } else {
          renderOsdAndSrtOverlay({
            ctx,
            canvasWidth: outWidth,
            canvasHeight: outHeight,
            osdFrame,
            srtCue,
            srtMaxFieldTexts: srtTimeline?.maxFieldTexts,
            font,
            firmware,
            options: osdOptions,
          });
        }

        const composited = new VideoFrame(canvas, {
          timestamp: outTimestampUs,
          duration: frame.duration ?? defaultFrameDurUs,
        });
        frame.close();

        const isKeyFrame = decodedFrames % keyFrameInterval === 0;
        submittedPtsQueue.push(outTimestampUs);
        videoEncoder!.encode(composited, { keyFrame: isKeyFrame });
        composited.close();
        decodedFrames++;

        const now = performance.now();
        if (now - lastProgressAt >= 120 || decodedFrames === totalFrames) {
          lastProgressAt = now;
          const elapsedSec = Math.max(0.05, (now - startWall) / 1000);
          const progress = Math.min(96, Math.round((decodedFrames / totalFrames) * 96));
          onProgress({
            status: 'rendering',
            progress,
            currentFrame: decodedFrames,
            totalFrames,
            fpsSpeed: Math.round((decodedFrames / elapsedSec) * 10) / 10,
            encoderUsed: encoderLabel,
            outputUrl: null,
            outputFileName: null,
            outputSizeBytes: 0,
            errorMessage: null,
          });
        }
      } catch (err) {
        try {
          frame.close();
        } catch {
          // ignore already closed
        }
        encodeError = err instanceof Error ? err : new Error(String(err));
      }
    };

    const flushDecodedBuffer = (keepCount: number) => {
      while (decodedBuffer.length > keepCount) {
        if (encodeError) break;
        const next = decodedBuffer.shift()!;
        encodeFrameEntry(next);
      }
    };

    videoDecoder = new VideoDecoder({
      output: (frame) => {
        const timestampUs = Math.max(0, frame.timestamp ?? 0);
        const item = { frame, timestampUs };
        if (decodedBuffer.length === 0 || timestampUs >= decodedBuffer[decodedBuffer.length - 1].timestampUs) {
          decodedBuffer.push(item);
        } else {
          let idx = decodedBuffer.length;
          while (idx > 0 && decodedBuffer[idx - 1].timestampUs > timestampUs) {
            idx--;
          }
          decodedBuffer.splice(idx, 0, item);
        }
        if (decodedBuffer.length >= REORDER_WINDOW) {
          flushDecodedBuffer(REORDER_WINDOW - 1);
        }
      },
      error: (err) => {
        encodeError = err instanceof Error ? err : new Error(String(err));
      },
    });

    videoDecoder.configure(decoderConfig);

    const waitForQueueSlot = () =>
      new Promise<void>((resolve) => {
        let settled = false;
        let timerId = 0;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timerId);
          if (videoDecoder) videoDecoder.ondequeue = null;
          if (videoEncoder) videoEncoder.ondequeue = null;
          resolve();
        };
        videoDecoder!.ondequeue = done;
        videoEncoder!.ondequeue = done;
        timerId = window.setTimeout(done, 16);
      });

    onProgress({
      status: 'rendering',
      progress: 0,
      currentFrame: 0,
      totalFrames,
      fpsSpeed: 0,
      encoderUsed: encoderLabel,
      outputUrl: null,
      outputFileName: null,
      outputSizeBytes: 0,
      errorMessage: null,
    });

    const hasClosedCodec = () =>
      videoDecoder!.state === 'closed' || videoEncoder!.state === 'closed';

    for (let i = decodeStartIdx; i <= decodeEndIdx; i++) {
      if (signal.aborted) {
        throw new Error('Render cancelled.');
      }
      if (encodeError) throw encodeError;
      if (hasClosedCodec()) break;

      while (videoDecoder.decodeQueueSize > 12 || videoEncoder.encodeQueueSize > 16) {
        await waitForQueueSlot();
        if (signal.aborted) throw new Error('Render cancelled.');
        if (encodeError) throw encodeError;
        if (hasClosedCodec()) break;
      }
      if (hasClosedCodec()) break;

      const s = videoSamples[i];
      const sampleData = samplesContainInlineData
        ? s.data
        : await videoReader.readSample(s.offset, s.size);
      if (samplesContainInlineData) {
        s.data = undefined;
      }
      if (!sampleData || sampleData.byteLength === 0) continue;

      const timescale = s.timescale || vTimescale;
      const timestampUs = Math.max(0, Math.round(((s.cts - baseCts) / timescale) * 1_000_000));
      const durationUs = Math.max(1, Math.round((s.duration / timescale) * 1_000_000));

      videoDecoder.decode(
        new EncodedVideoChunk({
          type: s.is_sync ? 'key' : 'delta',
          timestamp: timestampUs,
          duration: durationUs,
          data: sampleData,
        })
      );
    }

    await videoDecoder.flush();
    videoDecoder.close();

    // Drain any frames remaining inside the PTS reorder buffer
    flushDecodedBuffer(0);

    await videoEncoder.flush();
    videoEncoder.close();

    encoderProbeSettled = true;
    drainAllPendingEncodedChunks();
  } finally {
    while (decodedBuffer.length > 0) {
      try {
        decodedBuffer.pop()!.frame.close();
      } catch {
        // ignore
      }
    }
    frameScaler?.dispose();
    videoReader.clear();
    if (videoDecoder && videoDecoder.state !== 'closed') {
      try {
        videoDecoder.ondequeue = null;
        videoDecoder.close();
      } catch {
        // ignore
      }
    }
    if (videoEncoder && videoEncoder.state !== 'closed') {
      try {
        videoEncoder.ondequeue = null;
        videoEncoder.close();
      } catch {
        // ignore
      }
    }
    canvas.width = 0;
    canvas.height = 0;
    overlayCanvas.width = 0;
    overlayCanvas.height = 0;
    videoSamples.length = 0;
  }

  if (encodeError) throw encodeError;

  if (encodedFrames === 0 || !hasEncoderMetadata) {
    throw new Error('No video frames were encoded. Verify source codec compatibility and try again.');
  }

  if (hasPassthroughAudio && audioCodec) {
    onProgress({
      status: 'muxing',
      progress: 98,
      currentFrame: encodedFrames,
      totalFrames,
      fpsSpeed: 0,
      encoderUsed: encoderLabel,
      outputUrl: null,
      outputFileName: null,
      outputSizeBytes: 0,
      errorMessage: null,
    });

    const audioReader = new RollingExportSampleReader(file);
    let audioMetaSent = false;

    const audioRebaseUs = trimmed ? clipStartUs : 0;

    try {
      for (let i = 0; i < audioSamples.length; i++) {
        if (signal.aborted) throw new Error('Render cancelled.');
        const s = audioSamples[i];
        const tsUs = Math.max(0, Math.round((s.cts / (s.timescale || audioTs)) * 1_000_000));
        const durUs = Math.max(1, Math.round((s.duration / (s.timescale || audioTs)) * 1_000_000));
        if (trimmed && (tsUs + durUs <= audioRebaseUs || tsUs > clipEndUs)) {
          continue;
        }
        const audioData = samplesContainInlineData
          ? s.data
          : await audioReader.readSample(s.offset, s.size);
        if (samplesContainInlineData) {
          s.data = undefined;
        }
        if (!audioData || audioData.byteLength === 0) continue;

        const outAudioTsUs = trimmed ? Math.max(0, tsUs - audioRebaseUs) : tsUs;
        const chunk = new EncodedAudioChunk({
          type: 'key',
          timestamp: outAudioTsUs,
          duration: durUs,
          data: audioData,
        });

        if (!audioMetaSent && audioSpecificConfig) {
          audioMetaSent = true;
          muxer.addAudioChunk(chunk, {
            decoderConfig: {
              codec: audioCodec || 'mp4a.40.2',
              sampleRate: audioSampleRate,
              numberOfChannels: audioChannels,
              description: audioSpecificConfig,
            },
          });
        } else {
          muxer.addAudioChunk(chunk);
        }
      }
    } finally {
      audioReader.clear();
      audioSamples.length = 0;
    }
  }

  muxer.finalize();

  const rawBuffer =
    encoderChoice === 'quicktime-mov' ? patchFtypToQuickTime(target.buffer) : target.buffer;
  const mimeType = encoderChoice === 'quicktime-mov' ? 'video/quicktime' : 'video/mp4';
  const blob = new Blob([rawBuffer], { type: mimeType });
  const outputUrl = URL.createObjectURL(blob);
  const outputFileName = buildOutputFileName(
    file.name,
    outHeight,
    srcHeight,
    encoderChoice,
    trimmed
  );

  const result: RenderProgress = {
    status: 'done',
    progress: 100,
    currentFrame: encodedFrames,
    totalFrames: Math.max(encodedFrames, totalFrames),
    fpsSpeed:
      Math.round((totalFrames / Math.max(0.1, (performance.now() - startWall) / 1000)) * 10) /
      10,
    encoderUsed: encoderLabel,
    outputUrl,
    outputFileName,
    outputSizeBytes: blob.size,
    errorMessage: null,
  };
  onProgress(result);
  return result;
}
