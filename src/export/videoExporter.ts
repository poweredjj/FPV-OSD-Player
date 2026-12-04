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
  supportsH264Hardware: boolean;
  supportsHevcHardware: boolean;
  supportsMediaRecorder: boolean;
  recommendedEncoder: RenderEncoderOption;
  h264CodecString: string | null;
  hevcCodecString: string | null;
}

const H264_CANDIDATES = ['avc1.640033', 'avc1.64002A', 'avc1.4D402A', 'avc1.42E028'];
const HEVC_CANDIDATES = ['hvc1.1.6.L150.B0', 'hev1.1.6.L120.90', 'hvc1.1.6.L120.B0'];

export async function detectExportCapabilities(
  width = 1920,
  height = 1080
): Promise<ExportCapabilities> {
  const hasWebCodecs =
    typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';
  const supportsMediaRecorder = typeof MediaRecorder !== 'undefined';

  let h264CodecString: string | null = null;
  let hevcCodecString: string | null = null;

  if (hasWebCodecs) {
    for (const codec of H264_CANDIDATES) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: Math.max(640, width),
          height: Math.max(360, height),
          bitrate: 20_000_000,
          framerate: 60,
          hardwareAcceleration: 'prefer-hardware',
          latencyMode: 'realtime',
        });
        if (res.supported) {
          h264CodecString = codec;
          break;
        }
      } catch {
        // continue
      }
    }

    for (const codec of HEVC_CANDIDATES) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: Math.max(640, width),
          height: Math.max(360, height),
          bitrate: 20_000_000,
          framerate: 60,
          hardwareAcceleration: 'prefer-hardware',
          latencyMode: 'realtime',
        });
        if (res.supported) {
          hevcCodecString = codec;
          break;
        }
      } catch {
        // continue
      }
    }
  }

  const recommendedEncoder: RenderEncoderOption = h264CodecString
    ? 'webcodecs-h264'
    : hevcCodecString
      ? 'webcodecs-hevc'
      : 'mediarecorder-webm';

  return {
    hasWebCodecs,
    supportsH264Hardware: Boolean(h264CodecString),
    supportsHevcHardware: Boolean(hevcCodecString),
    supportsMediaRecorder,
    recommendedEncoder,
    h264CodecString,
    hevcCodecString,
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

function buildOutputFileName(originalName: string, ext: 'mp4' | 'webm', upscale1440p: boolean): string {
  const stem = originalName.replace(/\.[^.]+$/, '');
  const suffix = upscale1440p ? '_osd_1440p' : '_osd';
  return `${stem}${suffix}.${ext}`;
}

export async function exportVideoWithOsd(params: ExportVideoJobParams): Promise<RenderProgress> {
  const caps = await detectExportCapabilities(params.videoInfo.width, params.videoInfo.height);

  let chosen = params.renderOptions.encoder;
  if (chosen === 'auto') {
    chosen = caps.recommendedEncoder;
  }

  if (
    (chosen === 'webcodecs-h264' && !caps.supportsH264Hardware) ||
    (chosen === 'webcodecs-hevc' && !caps.supportsHevcHardware)
  ) {
    if (params.renderOptions.encoder === 'auto') {
      chosen = caps.supportsH264Hardware
        ? 'webcodecs-h264'
        : caps.supportsHevcHardware
          ? 'webcodecs-hevc'
          : 'mediarecorder-webm';
    }
  }

  if (chosen === 'webcodecs-h264' || chosen === 'webcodecs-hevc') {
    try {
      return await exportViaWebCodecs(params, chosen, caps);
    } catch (err) {
      if (params.signal.aborted) {
        throw err;
      }
      // If auto mode hits an unsupported input codec in VideoDecoder, seamlessly fall back to MediaRecorder
      if (params.renderOptions.encoder === 'auto' && caps.supportsMediaRecorder) {
        return await exportViaMediaRecorder(params);
      }
      throw err;
    }
  }

  return await exportViaMediaRecorder(params);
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
  encoderChoice: 'webcodecs-h264' | 'webcodecs-hevc',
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
    encoderChoice === 'webcodecs-hevc' ? 'WebCodecs GPU (HEVC)' : 'WebCodecs GPU (H.264)';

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
  let movieInfo: Movie | null = null;
  const videoSamples: Sample[] = [];
  const audioSamples: Sample[] = [];
  let videoTrackId = -1;
  let audioTrackId = -1;

  const demuxReady = new Promise<Movie>((resolve, reject) => {
    mp4file.onReady = (info: Movie) => {
      movieInfo = info;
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

  // Read file in 16MB slices into MP4Box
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
  const totalFrames = videoSamples.length || Math.max(1, Math.round(params.videoInfo.durationSec * fps));

  const decoderDescription = extractDecoderDescription(mp4file, vTrack.id);
  const decoderConfig: VideoDecoderConfig = {
    codec: vTrack.codec,
    codedWidth: srcWidth,
    codedHeight: srcHeight,
    description: decoderDescription,
    hardwareAcceleration: 'prefer-hardware',
  };

  const decSupport = await VideoDecoder.isConfigSupported(decoderConfig);
  if (!decSupport.supported) {
    throw new Error(`Browser WebCodecs cannot decode input codec "${vTrack.codec}".`);
  }

  const outCodec =
    encoderChoice === 'webcodecs-hevc'
      ? (caps.hevcCodecString ?? 'hvc1.1.6.L150.B0')
      : (caps.h264CodecString ?? 'avc1.640033');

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

  // Dedicated cached overlay canvas: only re-rendered when the active OSD frame or SRT cue changes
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
    hardwareAcceleration: 'prefer-hardware',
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
        const osdFrame = findOsdFrameAtTime(osdTimeline, timeMs);
        const srtCue = findSrtCueAtTime(srtTimeline, timeMs);

        if (overlayCtx) {
          if (osdFrame !== lastOsdFrame || srtCue !== lastSrtCue) {
            lastOsdFrame = osdFrame;
            lastSrtCue = srtCue;
            overlayCtx.clearRect(0, 0, outWidth, outHeight);
            overlayHasContent = Boolean(
              (osdFrame && font) || (osdOptions.srtEnabled && srtCue)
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

  // Feed demuxed video samples with event-driven backpressure so GPU stays saturated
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

  // Mux passthrough AAC audio chunks if present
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
  const outputFileName = buildOutputFileName(file.name, 'mp4', renderOptions.upscale1440p);

  const result: RenderProgress = {
    status: 'done',
    progress: 100,
    currentFrame: totalFrames,
    totalFrames,
    fpsSpeed: Math.round((totalFrames / Math.max(0.1, (performance.now() - startWall) / 1000)) * 10) / 10,
    encoderUsed: encoderLabel,
    outputUrl,
    outputFileName,
    outputSizeBytes: blob.size,
    errorMessage: null,
  };
  onProgress(result);
  return result;
}

async function exportViaMediaRecorder(params: ExportVideoJobParams): Promise<RenderProgress> {
  const {
    file,
    videoInfo,
    osdTimeline,
    srtTimeline,
    font,
    firmware,
    osdOptions,
    renderOptions,
    signal,
    onProgress,
  } = params;

  const encoderLabel = 'MediaRecorder (WebM GPU)';
  const { width: outWidth, height: outHeight } = computeTargetDimensions(
    videoInfo.width || 1920,
    videoInfo.height || 1080,
    renderOptions.upscale1440p
  );
  const fps = Math.max(24, Math.min(60, Math.round(videoInfo.fps || 60)));

  const video = document.createElement('video');
  const srcUrl = URL.createObjectURL(file);
  video.src = srcUrl;
  video.crossOrigin = 'anonymous';
  video.muted = false;
  video.playsInline = true;

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Failed to load video for MediaRecorder export.'));
  });

  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    URL.revokeObjectURL(srcUrl);
    throw new Error('Could not initialize export canvas.');
  }

  const overlayCanvas = document.createElement('canvas');
  overlayCanvas.width = outWidth;
  overlayCanvas.height = outHeight;
  const overlayCtx = overlayCanvas.getContext('2d');
  let lastOsdFrame: ReturnType<typeof findOsdFrameAtTime> | undefined = undefined;
  let lastSrtCue: ReturnType<typeof findSrtCueAtTime> | undefined = undefined;
  let overlayHasContent = false;

  const stream = canvas.captureStream(fps);

  // Route audio track into MediaRecorder stream if video has audio
  let audioCtx: AudioContext | null = null;
  if (videoInfo.hasAudio) {
    try {
      audioCtx = new AudioContext();
      const source = audioCtx.createMediaElementSource(video);
      const dest = audioCtx.createMediaStreamDestination();
      source.connect(dest);
      for (const track of dest.stream.getAudioTracks()) {
        stream.addTrack(track);
      }
    } catch {
      // Proceed video-only if audio graph cannot attach
    }
  }

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : 'video/webm';

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: Math.round(renderOptions.bitrateMbps * 1_000_000),
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const totalFrames = Math.max(1, Math.round((video.duration || videoInfo.durationSec || 1) * fps));
  const startWall = performance.now();
  let lastProgressAt = 0;
  let stopped = false;

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      stopped = true;
      resolve(new Blob(chunks, { type: 'video/webm' }));
    };
    recorder.onerror = () => {
      stopped = true;
      reject(new Error('MediaRecorder encountered an encoding error.'));
    };
  });

  recorder.start(250);
  await video.play();

  const drawLoop = () => {
    if (stopped || signal.aborted) return;
    ctx.drawImage(video, 0, 0, outWidth, outHeight);
    const timeMs = video.currentTime * 1000;
    const osdFrame = findOsdFrameAtTime(osdTimeline, timeMs);
    const srtCue = findSrtCueAtTime(srtTimeline, timeMs);

    if (overlayCtx) {
      if (osdFrame !== lastOsdFrame || srtCue !== lastSrtCue) {
        lastOsdFrame = osdFrame;
        lastSrtCue = srtCue;
        overlayCtx.clearRect(0, 0, outWidth, outHeight);
        overlayHasContent = Boolean(
          (osdFrame && font) || (osdOptions.srtEnabled && srtCue)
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
    }

    const now = performance.now();
    if (now - lastProgressAt >= 150) {
      lastProgressAt = now;
      const ratio = video.duration > 0 ? Math.min(1, video.currentTime / video.duration) : 0;
      const currentFrame = Math.round(ratio * totalFrames);
      const elapsed = Math.max(0.1, (now - startWall) / 1000);
      onProgress({
        status: 'rendering',
        progress: Math.min(99, Math.round(ratio * 99)),
        currentFrame,
        totalFrames,
        fpsSpeed: Math.round((currentFrame / elapsed) * 10) / 10,
        encoderUsed: encoderLabel,
        outputUrl: null,
        outputFileName: null,
        outputSizeBytes: 0,
        errorMessage: null,
      });
    }

    if (!video.ended && !video.paused) {
      requestAnimationFrame(drawLoop);
    }
  };

  requestAnimationFrame(drawLoop);

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      video.pause();
      if (recorder.state !== 'inactive') recorder.stop();
      reject(new Error('Render cancelled.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    video.onended = () => {
      signal.removeEventListener('abort', onAbort);
      if (recorder.state !== 'inactive') recorder.stop();
      resolve();
    };
  });

  const blob = await stopPromise;
  URL.revokeObjectURL(srcUrl);
  if (audioCtx) {
    await audioCtx.close().catch(() => {});
  }

  const outputUrl = URL.createObjectURL(blob);
  const outputFileName = buildOutputFileName(file.name, 'webm', renderOptions.upscale1440p);

  const result: RenderProgress = {
    status: 'done',
    progress: 100,
    currentFrame: totalFrames,
    totalFrames,
    fpsSpeed: Math.round((totalFrames / Math.max(0.1, (performance.now() - startWall) / 1000)) * 10) / 10,
    encoderUsed: encoderLabel,
    outputUrl,
    outputFileName,
    outputSizeBytes: blob.size,
    errorMessage: null,
  };
  onProgress(result);
  return result;
}
