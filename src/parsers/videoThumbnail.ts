import { createFile, DataStream, Endianness, MP4BoxBuffer, type ISOFile, type Movie } from 'mp4box';
import { readTopLevelBoxes, sanitizeMoovBufferForMp4Box } from './mp4Parser';

function extractCodecDescription(mp4file: ISOFile, trackId: number): Uint8Array | undefined {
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

function renderSourceToThumbnailDataUrl(
  source: CanvasImageSource,
  srcW: number,
  srcH: number
): string | null {
  if (srcW <= 0 || srcH <= 0) return null;
  const thumbW = 240;
  const thumbH = Math.max(50, Math.round((srcH / srcW) * thumbW));
  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, thumbW, thumbH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, thumbW, thumbH);
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function extractThumbnailViaWebCodecs(file: File): Promise<string | null> {
  if (typeof VideoDecoder === 'undefined') return null;

  try {
    const topBoxes = await readTopLevelBoxes(file);
    const metadataBoxes = topBoxes.filter(
      (b) => b.type !== 'mdat' && b.size <= 64 * 1024 * 1024
    );
    if (metadataBoxes.length === 0) return null;

    const mp4file: ISOFile = createFile();
    let movieInfo: Movie | null = null;
    let readyTimer: number | null = null;
    const readyPromise = new Promise<Movie | null>((resolve) => {
      mp4file.onReady = (info: Movie) => {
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
      }, 2500);
    });

    let info: Movie | null = null;
    try {
      let virtualCursor = 0;
      for (let i = 0; i < metadataBoxes.length; i++) {
        const box = metadataBoxes[i];
        const ab = await file.slice(box.offset, box.offset + box.size).arrayBuffer();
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
    const vTrack = info?.videoTracks?.[0];
    if (!vTrack) return null;

    const rawTrak = mp4file.getTrackById(vTrack.id) as unknown as {
      samples?: Array<{
        offset: number;
        size: number;
        cts: number;
        duration: number;
        timescale: number;
        is_sync: boolean;
      }>;
    };
    const samples = rawTrak?.samples;
    if (!samples || samples.length === 0) return null;

    const syncIdx = Math.max(
      0,
      samples.findIndex((s) => Boolean(s.is_sync))
    );
    const width = vTrack.video?.width || vTrack.track_width || 1920;
    const height = vTrack.video?.height || vTrack.track_height || 1080;
    const description = extractCodecDescription(mp4file, vTrack.id);

    let supportedCfg: VideoDecoderConfig | null = null;
    for (const cfg of [
      {
        codec: vTrack.codec,
        codedWidth: width,
        codedHeight: height,
        description,
        hardwareAcceleration: 'prefer-hardware' as const,
      },
      {
        codec: vTrack.codec,
        description,
        hardwareAcceleration: 'no-preference' as const,
      },
    ]) {
      try {
        const chk = await VideoDecoder.isConfigSupported(cfg);
        if (chk.supported) {
          supportedCfg = cfg;
          break;
        }
      } catch {
        // try next
      }
    }
    if (!supportedCfg) return null;

    let firstFrame: VideoFrame | null = null;
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (!firstFrame) {
          firstFrame = frame;
        } else {
          frame.close();
        }
      },
      error: () => {
        // ignore decode error
      },
    });

    try {
      decoder.configure(supportedCfg);
      const endIdx = Math.min(samples.length - 1, syncIdx + 2);
      for (let i = syncIdx; i <= endIdx; i++) {
        const s = samples[i];
        if (!s || s.size <= 0) continue;
        const ab = await file.slice(s.offset, s.offset + s.size).arrayBuffer();
        const ts = s.timescale || vTrack.timescale || 90000;
        decoder.decode(
          new EncodedVideoChunk({
            type: i === syncIdx || s.is_sync ? 'key' : 'delta',
            timestamp: Math.max(0, Math.round((s.cts / ts) * 1_000_000)),
            duration: Math.max(1, Math.round((s.duration / ts) * 1_000_000)),
            data: new Uint8Array(ab),
          })
        );
      }
      await decoder.flush();

      if (firstFrame) {
        const f = firstFrame as VideoFrame;
        return renderSourceToThumbnailDataUrl(
          f,
          f.displayWidth || width,
          f.displayHeight || height
        );
      }
      return null;
    } finally {
      if (firstFrame) {
        try {
          (firstFrame as VideoFrame).close();
        } catch {
          // ignore
        }
      }
      try {
        decoder.close();
      } catch {
        // ignore
      }
    }
  } catch {
    return null;
  }
}

async function extractThumbnailViaHtmlVideo(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    const cleanup = (result: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      video.onloadeddata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const timeoutId = window.setTimeout(() => cleanup(null), 4000);

    video.onloadeddata = () => {
      const thumb = renderSourceToThumbnailDataUrl(video, video.videoWidth, video.videoHeight);
      cleanup(thumb);
    };
    video.onerror = () => cleanup(null);
    video.src = url;
  });
}

export async function extractFirstVideoFrameThumbnail(file: File): Promise<string | null> {
  const wcThumb = await extractThumbnailViaWebCodecs(file);
  if (wcThumb) return wcThumb;
  return extractThumbnailViaHtmlVideo(file);
}
