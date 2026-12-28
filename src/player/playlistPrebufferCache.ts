import type { DemuxWorkerSuccess } from './mp4DemuxCore';
import type { PrebufferWorkerResponse } from './playlistPrebufferWorker';

export interface PrebufferedClip {
  demux: DemuxWorkerSuccess;
  startChunkOffset: number;
  startChunkBytes: Uint8Array | null;
  thumbnailUrl: string | null;
}

interface QueueEntry {
  id: string;
  file: File;
  includeThumbnail: boolean;
  includeStartChunk: boolean;
  onComplete?: (result: { thumbnailUrl: string | null; ok: boolean }) => void;
}

const MAX_CACHED_START_CHUNKS = 8;

const clipCache = new WeakMap<File, PrebufferedClip>();
const queuedFiles = new WeakSet<File>();
const startChunkOrder: File[] = [];
const queue: QueueEntry[] = [];

let worker: Worker | null = null;
let activeEntry: QueueEntry | null = null;
let seq = 0;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('./playlistPrebufferWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<PrebufferWorkerResponse>) => {
      const msg = event.data;
      const entry = activeEntry;
      activeEntry = null;
      if (!entry || entry.id !== msg.id) {
        pumpNext();
        return;
      }

      queuedFiles.delete(entry.file);

      let thumbnailUrl: string | null = null;
      if (msg.ok && msg.demux) {
        if (msg.thumbnailBlob) {
          thumbnailUrl = URL.createObjectURL(msg.thumbnailBlob);
        }
        clipCache.set(entry.file, {
          demux: msg.demux,
          startChunkOffset: msg.startChunkOffset,
          startChunkBytes: msg.startChunkBytes,
          thumbnailUrl,
        });
        if (msg.startChunkBytes) {
          const existingIdx = startChunkOrder.indexOf(entry.file);
          if (existingIdx >= 0) startChunkOrder.splice(existingIdx, 1);
          startChunkOrder.push(entry.file);
          while (startChunkOrder.length > MAX_CACHED_START_CHUNKS) {
            const oldest = startChunkOrder.shift();
            if (oldest) {
              const cached = clipCache.get(oldest);
              if (cached) cached.startChunkBytes = null;
            }
          }
        }
      }

      entry.onComplete?.({ thumbnailUrl, ok: msg.ok });
      // Gentle yield so active video playback retains priority over background disk I/O
      setTimeout(pumpNext, 60);
    };
    worker.onerror = () => {
      const entry = activeEntry;
      activeEntry = null;
      if (entry) {
        queuedFiles.delete(entry.file);
        entry.onComplete?.({ thumbnailUrl: null, ok: false });
      }
      setTimeout(pumpNext, 120);
    };
  } catch {
    worker = null;
  }
  return worker;
}

function pumpNext(): void {
  if (activeEntry || queue.length === 0) return;
  const w = ensureWorker();
  if (!w) {
    while (queue.length > 0) {
      const dropped = queue.shift()!;
      queuedFiles.delete(dropped.file);
      dropped.onComplete?.({ thumbnailUrl: null, ok: false });
    }
    return;
  }

  const next = queue.shift()!;
  activeEntry = next;
  w.postMessage({
    id: next.id,
    file: next.file,
    includeThumbnail: next.includeThumbnail,
    includeStartChunk: next.includeStartChunk,
  });
}

export function getPrebufferedClip(file: File): PrebufferedClip | undefined {
  return clipCache.get(file);
}

export function enqueuePlaylistPrebuffer(
  file: File,
  opts?: {
    includeThumbnail?: boolean;
    includeStartChunk?: boolean;
    onComplete?: (result: { thumbnailUrl: string | null; ok: boolean }) => void;
  }
): void {
  const existing = clipCache.get(file);
  if (existing && (!opts?.includeThumbnail || existing.thumbnailUrl)) {
    opts?.onComplete?.({ thumbnailUrl: existing.thumbnailUrl, ok: true });
    return;
  }
  if (queuedFiles.has(file)) {
    return;
  }
  queuedFiles.add(file);
  queue.push({
    id: `prebuf-${++seq}`,
    file,
    includeThumbnail: opts?.includeThumbnail ?? true,
    includeStartChunk: opts?.includeStartChunk ?? true,
    onComplete: opts?.onComplete,
  });
  pumpNext();
}

export function releasePrebufferedThumbnail(file: File): void {
  const cached = clipCache.get(file);
  if (cached?.thumbnailUrl?.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(cached.thumbnailUrl);
    } catch {
      // ignore
    }
    cached.thumbnailUrl = null;
  }
}
