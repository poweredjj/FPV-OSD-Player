import { demuxMp4File, type DemuxWorkerSuccess } from './mp4DemuxCore';

export interface PrebufferWorkerRequest {
  id: string;
  file: File;
  includeThumbnail: boolean;
  includeStartChunk: boolean;
}

export interface PrebufferWorkerResponse {
  id: string;
  ok: boolean;
  demux: DemuxWorkerSuccess | null;
  startChunkOffset: number;
  startChunkBytes: Uint8Array | null;
  thumbnailBlob: Blob | null;
}

const START_CHUNK_BYTES = 4 * 1024 * 1024;

async function decodeThumbnailInWorker(
  file: File,
  demux: DemuxWorkerSuccess
): Promise<Blob | null> {
  if (typeof VideoDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const n = demux.vOffsets.length;
  if (n === 0) return null;

  const desiredIdx = Math.min(n - 1, 59);
  let keyIdx = -1;
  for (let i = desiredIdx; i >= 0; i--) {
    if (demux.vIsSync[i] === 1) {
      keyIdx = i;
      break;
    }
  }
  if (keyIdx < 0) {
    keyIdx = demux.syncIndices[0] ?? 0;
  }
  const targetIdx = Math.max(desiredIdx, keyIdx);
  const targetTsUs = demux.vCtsUs[targetIdx] ?? 0;

  let supportedCfg: VideoDecoderConfig | null = null;
  const cfgs: VideoDecoderConfig[] = [
    {
      codec: demux.videoCodec,
      codedWidth: demux.width,
      codedHeight: demux.height,
      description: demux.videoDescription,
      hardwareAcceleration: 'prefer-hardware',
    },
    {
      codec: demux.videoCodec,
      description: demux.videoDescription,
      hardwareAcceleration: 'no-preference',
    },
    {
      codec: demux.videoCodec,
      description: demux.videoDescription,
      hardwareAcceleration: 'prefer-software',
    },
  ];
  for (const cfg of cfgs) {
    try {
      const res = await VideoDecoder.isConfigSupported(cfg);
      if (res.supported) {
        supportedCfg = cfg;
        break;
      }
    } catch {
      // try next
    }
  }
  if (!supportedCfg) return null;

  let bestFrame: VideoFrame | null = null;
  let bestDist = Infinity;
  const decoder = new VideoDecoder({
    output: (frame) => {
      const dist = Math.abs((frame.timestamp ?? 0) - targetTsUs);
      if (!bestFrame || dist <= bestDist) {
        if (bestFrame) {
          try {
            bestFrame.close();
          } catch {
            // ignore
          }
        }
        bestFrame = frame;
        bestDist = dist;
      } else {
        frame.close();
      }
    },
    error: () => {
      // ignore thumbnail decode errors
    },
  });

  try {
    decoder.configure(supportedCfg);
    const endIdx = Math.min(n - 1, targetIdx + 2);
    for (let i = keyIdx; i <= endIdx; i++) {
      const offset = demux.vOffsets[i];
      const size = demux.vSizes[i];
      if (size <= 0) continue;
      const ab = await file.slice(offset, offset + size).arrayBuffer();
      decoder.decode(
        new EncodedVideoChunk({
          type: i === keyIdx || demux.vIsSync[i] === 1 ? 'key' : 'delta',
          timestamp: demux.vCtsUs[i],
          duration: Math.max(1, demux.vDurationUs[i]),
          data: new Uint8Array(ab),
        })
      );
    }
    await decoder.flush();

    if (!bestFrame) return null;
    const f = bestFrame as VideoFrame;
    const srcW = f.displayWidth || demux.width || 1920;
    const srcH = f.displayHeight || demux.height || 1080;
    const thumbW = 240;
    const thumbH = Math.max(50, Math.round((srcH / srcW) * thumbW));
    const canvas = new OffscreenCanvas(thumbW, thumbH);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, thumbW, thumbH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(f, 0, 0, thumbW, thumbH);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    canvas.width = 0;
    canvas.height = 0;
    return blob;
  } catch {
    return null;
  } finally {
    if (bestFrame) {
      try {
        (bestFrame as VideoFrame).close();
      } catch {
        // ignore
      }
    }
    try {
      if (decoder.state !== 'closed') decoder.close();
    } catch {
      // ignore
    }
  }
}

self.onmessage = async (event: MessageEvent<PrebufferWorkerRequest>) => {
  const { id, file, includeThumbnail, includeStartChunk } = event.data;
  try {
    const { response, transfer } = await demuxMp4File(file);
    if (!response.ok) {
      const fail: PrebufferWorkerResponse = {
        id,
        ok: false,
        demux: null,
        startChunkOffset: 0,
        startChunkBytes: null,
        thumbnailBlob: null,
      };
      (self as unknown as Worker).postMessage(fail);
      return;
    }

    let startChunkOffset = 0;
    let startChunkBytes: Uint8Array | null = null;
    if (includeStartChunk && response.vOffsets.length > 0) {
      const firstSyncIdx = response.syncIndices[0] ?? 0;
      const offset = response.vOffsets[firstSyncIdx] ?? 0;
      const firstSize = response.vSizes[firstSyncIdx] ?? 0;
      const readLen = Math.max(firstSize, START_CHUNK_BYTES);
      const readEnd = Math.min(file.size, offset + readLen);
      if (readEnd > offset) {
        const ab = await file.slice(offset, readEnd).arrayBuffer();
        startChunkOffset = offset;
        startChunkBytes = new Uint8Array(ab);
      }
    }

    let thumbnailBlob: Blob | null = null;
    if (includeThumbnail) {
      thumbnailBlob = await decodeThumbnailInWorker(file, response);
    }

    // Clone videoDescription so transferring response buffers never conflicts with thumbnail decode above
    const outTransfer = [...transfer];
    if (startChunkBytes) {
      outTransfer.push(startChunkBytes.buffer as ArrayBuffer);
    }

    const okMsg: PrebufferWorkerResponse = {
      id,
      ok: true,
      demux: response,
      startChunkOffset,
      startChunkBytes,
      thumbnailBlob,
    };
    (self as unknown as Worker).postMessage(okMsg, outTransfer);
  } catch {
    const fail: PrebufferWorkerResponse = {
      id,
      ok: false,
      demux: null,
      startChunkOffset: 0,
      startChunkBytes: null,
      thumbnailBlob: null,
    };
    (self as unknown as Worker).postMessage(fail);
  }
};
