import {
  createFile,
  DataStream,
  Endianness,
  MP4BoxBuffer,
  type ISOFile,
  type Movie,
  type Sample,
} from 'mp4box';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { renderOsdAndSrtOverlay } from '../osd/osdRenderer';
import { findOsdFrameAtTime } from '../parsers/osdParser';
import { findSrtCueAtTime } from '../parsers/srtParser';
import type {
  FirmwareType,
  LoadedFontAsset,
  OsdOptions,
  OsdTimeline,
  RenderEncoderOption,
  RenderOptions,
  RenderProgress,
  SrtTimeline,
  VideoInfo,
} from '../types/osd';

export interface ExportCapabilities {
  hasWebCodecs: boolean;
  supportsH264: boolean;
  supportsHevc: boolean;
  h264CodecString: string | null;
  h264Hardware: boolean;
  hevcCodecString: string | null;
  hevcHardware: boolean;
}

const H264_CANDIDATES = ['avc1.640033', 'avc1.64002A', 'avc1.4D402A', 'avc1.42E028'];
const HEVC_CANDIDATES = [
  'hvc1.1.6.L150.B0',
  'hev1.1.6.L150.B0',
  'hvc1.1.6.L120.B0',
  'hev1.1.6.L120.90',
];

async function findSupportedCodec(
  candidates: string[],
  width: number,
  height: number
): Promise<{ codec: string | null; hardware: boolean }> {
  for (const hw of ['prefer-hardware', 'no-preference'] as const) {
    for (const codec of candidates) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: Math.max(640, width),
          height: Math.max(360, height),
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
  osdOptions: OsdOptions;
  renderOptions: RenderOptions;
  signal: AbortSignal;
  onProgress: (state: RenderProgress) => void;
}

function computeTargetDimensions(
  srcW: number,
  srcH: number,
  upscale1440p: boolean
): { width: number; height: number } {
  const safeW = Math.max(2, srcW || 1920);
  const safeH = Math.max(2, srcH || 1080);

  if (!upscale1440p || safeH >= 1440) {
    return {
      width: safeW % 2 === 0 ? safeW : safeW - 1,
      height: safeH % 2 === 0 ? safeH : safeH - 1,
    };
  }

  const targetH = 1440;
  const rawW = Math.round((safeW / safeH) * targetH);
  const targetW = rawW % 2 === 0 ? rawW : rawW + 1;
  return { width: targetW, height: targetH };
}

function buildOutputFileName(originalName: string, upscale1440p: boolean): string {
  const stem = originalName.replace(/\.[^.]+$/, '');
  const suffix = upscale1440p ? '_osd_1440p' : '_osd';
  return `${stem}${suffix}.mp4`;
}

export async function exportVideoWithOsd(params: ExportVideoJobParams): Promise<RenderProgress> {
  const caps = await detectExportCapabilities(params.videoInfo.width, params.videoInfo.height);
  if (!caps.hasWebCodecs) {
    throw new Error('This browser does not support WebCodecs MP4 encoding.');
  }

  const chosen: RenderEncoderOption =
    params.renderOptions.encoder === 'webcodecs-h264' ? 'webcodecs-h264' : 'webcodecs-hevc';

  if (chosen === 'webcodecs-hevc' && !caps.supportsHevc) {
    throw new Error(
      'H.265 / HEVC encoding is not supported by your browser or GPU driver. Please switch encoder to H.264 (MP4).'
    );
  }
  if (chosen === 'webcodecs-h264' && !caps.supportsH264) {
    throw new Error('H.264 / AVC encoding is not supported by your browser or GPU driver.');
  }

  return exportViaWebCodecs(params, chosen, caps);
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

async function exportViaWebCodecs(
  params: ExportVideoJobParams,
  encoderChoice: RenderEncoderOption,
  caps: ExportCapabilities
): Promise<RenderProgress> {
  const {
    file,
    osdTimeline,
    srtTimeline,
    font,
    firmware,
    osdOptions,
    renderOptions,
    signal,
    onProgress,
  } = params;

  const encoderLabel =
    encoderChoice === 'webcodecs-hevc' ? 'H.265 / HEVC (MP4)' : 'H.264 / AVC (MP4)';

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

  // 1. Demux source MP4 via mp4box (chunked append for responsiveness)
  const mp4file: ISOFile = createFile();
  const videoSamples: Sample[] = [];
  const audioSamples: Sample[] = [];
  let videoTrackId = -1;
  let audioTrackId = -1;

  const demuxReady = new Promise<Movie>((resolve, reject) => {
    mp4file.onReady = (info: Movie) => {
      const vt = info.videoTracks[0];
      if (!vt) {
        reject(new Error('No video track found in MP4 container.'));
        return;
      }
      videoTrackId = vt.id;
      mp4file.setExtractionOptions(vt.id, null, { nbSamples: 200000 });

      const at = info.audioTracks[0];
      if (at && at.codec?.toLowerCase().startsWith('mp4a')) {
        audioTrackId = at.id;
        mp4file.setExtractionOptions(at.id, null, { nbSamples: 200000 });
      }
      mp4file.start();
      resolve(info);
    };
  });

  const SLICE_SIZE = 16 * 1024 * 1024;
  mp4file.onSamples = (id: number, _user: unknown, samples: Sample[]) => {
    if (id === videoTrackId) {
      for (const s of samples) videoSamples.push(s);
    } else if (id === audioTrackId) {
      for (const s of samples) audioSamples.push(s);
    }
  };

  for (let offset = 0; offset < file.size; offset += SLICE_SIZE) {
    if (signal.aborted) throw new Error('Render cancelled.');
    const sliceEnd = Math.min(file.size, offset + SLICE_SIZE);
    const ab = await file.slice(offset, sliceEnd).arrayBuffer();
    const buf = MP4BoxBuffer.fromArrayBuffer(ab, offset);
    mp4file.appendBuffer(buf, sliceEnd >= file.size);
  }
  mp4file.flush();

  const info = await demuxReady;
  const vTrack = info.videoTracks[0];
  const aTrack = audioTrackId !== -1 ? info.audioTracks[0] : undefined;

  const srcWidth = vTrack.video?.width || params.videoInfo.width || 1920;
  const srcHeight = vTrack.video?.height || params.videoInfo.height || 1080;
  const { width: outWidth, height: outHeight } = computeTargetDimensions(
    srcWidth,
    srcHeight,
    renderOptions.upscale1440p
  );
  const fps = Math.max(1, Math.round(params.videoInfo.fps || 60));
  const totalFrames =
    videoSamples.length || Math.max(1, Math.round(params.videoInfo.durationSec * fps));

  const decoderDescription = extractDecoderDescription(mp4file, vTrack.id);
  const decoderConfig: VideoDecoderConfig = {
    codec: vTrack.codec,
    codedWidth: srcWidth,
    codedHeight: srcHeight,
    description: decoderDescription,
    hardwareAcceleration: 'prefer-hardware',
  };

  let decSupport = await VideoDecoder.isConfigSupported(decoderConfig);
  if (!decSupport.supported) {
    decoderConfig.hardwareAcceleration = 'no-preference';
    decSupport = await VideoDecoder.isConfigSupported(decoderConfig);
  }
  if (!decSupport.supported) {
    throw new Error(`Browser WebCodecs cannot decode input codec "${vTrack.codec}".`);
  }

  const outCodec =
    encoderChoice === 'webcodecs-hevc'
      ? (caps.hevcCodecString ?? 'hvc1.1.6.L150.B0')
      : (caps.h264CodecString ?? 'avc1.640033');
  const preferHardware =
    encoderChoice === 'webcodecs-hevc' ? caps.hevcHardware : caps.h264Hardware;

  const target = new ArrayBufferTarget();
  const muxerCodec: 'avc' | 'hevc' = encoderChoice === 'webcodecs-hevc' ? 'hevc' : 'avc';
  const hasPassthroughAudio = Boolean(aTrack && audioSamples.length > 0);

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
          numberOfChannels: aTrack!.audio?.channel_count || 2,
          sampleRate: aTrack!.audio?.sample_rate || 48000,
        }
      : undefined,
    fastStart: 'in-memory',
  });

  const canvas = new OffscreenCanvas(outWidth, outHeight);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Could not acquire 2D OffscreenCanvas rendering context.');
  }

  const overlayCanvas = new OffscreenCanvas(outWidth, outHeight);
  const overlayCtx = overlayCanvas.getContext('2d');
  let lastOsdFrame: ReturnType<typeof findOsdFrameAtTime> | undefined = undefined;
  let lastSrtCue: ReturnType<typeof findSrtCueAtTime> | undefined = undefined;
  let overlayHasContent = false;

  let encodeError: Error | null = null;
  let encodedFrames = 0;
  const startWall = performance.now();
  let lastProgressAt = 0;

  const videoEncoder = new VideoEncoder({
    output: (chunk, metadata) => {
      muxer.addVideoChunk(chunk, metadata);
      encodedFrames++;
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  videoEncoder.configure({
    codec: outCodec,
    width: outWidth,
    height: outHeight,
    bitrate: Math.round(renderOptions.bitrateMbps * 1_000_000),
    framerate: fps,
    hardwareAcceleration: preferHardware ? 'prefer-hardware' : 'no-preference',
    latencyMode: 'realtime',
    bitrateMode: 'variable',
  });

  let decodedFrames = 0;
  const defaultFrameDurUs = Math.round(1_000_000 / fps);
  const keyFrameInterval = Math.max(30, fps * 2);

  const videoDecoder = new VideoDecoder({
    output: (frame) => {
      try {
        ctx.drawImage(frame, 0, 0, outWidth, outHeight);
        const timeMs = (frame.timestamp ?? 0) / 1000;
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
            font,
            firmware,
            options: osdOptions,
          });
        }

        const composited = new VideoFrame(canvas, {
          timestamp: frame.timestamp,
          duration: frame.duration ?? defaultFrameDurUs,
        });
        frame.close();

        const isKeyFrame = decodedFrames % keyFrameInterval === 0;
        videoEncoder.encode(composited, { keyFrame: isKeyFrame });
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
        frame.close();
        encodeError = err instanceof Error ? err : new Error(String(err));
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
      const done = () => {
        if (settled) return;
        settled = true;
        videoDecoder.ondequeue = null;
        videoEncoder.ondequeue = null;
        resolve();
      };
      videoDecoder.ondequeue = done;
      videoEncoder.ondequeue = done;
      setTimeout(done, 16);
    });

  for (let i = 0; i < videoSamples.length; i++) {
    if (signal.aborted) {
      videoDecoder.close();
      videoEncoder.close();
      throw new Error('Render cancelled.');
    }
    if (encodeError) throw encodeError;

    while (videoDecoder.decodeQueueSize > 24 || videoEncoder.encodeQueueSize > 24) {
      await waitForQueueSlot();
      if (signal.aborted) break;
    }

    const s = videoSamples[i];
    if (!s.data) continue;
    const timescale = s.timescale || vTrack.timescale || 90000;
    const timestampUs = Math.round((s.cts / timescale) * 1_000_000);
    const durationUs = Math.max(1, Math.round((s.duration / timescale) * 1_000_000));

    videoDecoder.decode(
      new EncodedVideoChunk({
        type: s.is_sync ? 'key' : 'delta',
        timestamp: timestampUs,
        duration: durationUs,
        data: s.data,
      })
    );
  }

  await videoDecoder.flush();
  videoDecoder.close();

  await videoEncoder.flush();
  videoEncoder.close();

  if (encodeError) throw encodeError;

  if (hasPassthroughAudio && aTrack) {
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

    const audioTs = aTrack.timescale || 48000;
    for (let i = 0; i < audioSamples.length; i++) {
      const s = audioSamples[i];
      if (!s.data) continue;
      const tsUs = Math.round((s.cts / (s.timescale || audioTs)) * 1_000_000);
      const durUs = Math.max(1, Math.round((s.duration / (s.timescale || audioTs)) * 1_000_000));
      muxer.addAudioChunk(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: tsUs,
          duration: durUs,
          data: s.data,
        })
      );
    }
  }

  muxer.finalize();
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  const outputUrl = URL.createObjectURL(blob);
  const outputFileName = buildOutputFileName(file.name, renderOptions.upscale1440p);

  const result: RenderProgress = {
    status: 'done',
    progress: 100,
    currentFrame: totalFrames,
    totalFrames,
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
