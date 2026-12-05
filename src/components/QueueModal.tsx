import { Download, Film, Loader2, Trash2, X } from 'lucide-react';
import type { BatchQueueItem } from '../types/osd';

interface QueueModalProps {
  open: boolean;
  onClose: () => void;
  items: BatchQueueItem[];
  isBatchRendering: boolean;
  onRemoveItem: (id: string) => void;
  onStartBatchRender: () => void;
  onCancelBatchRender: () => void;
  onDownloadItem: (item: BatchQueueItem) => void;
  onDownloadAllDone: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function QueueModal({
  open,
  onClose,
  items,
  isBatchRendering,
  onRemoveItem,
  onStartBatchRender,
  onCancelBatchRender,
  onDownloadItem,
  onDownloadAllDone,
}: QueueModalProps) {
  if (!open) return null;

  const doneCount = items.filter(
    (it) => it.progress.status === 'done' && Boolean(it.progress.outputUrl)
  ).length;
  const pendingCount = items.filter(
    (it) => it.progress.status === 'idle' || it.progress.status === 'error'
  ).length;

  return (
    <aside
      role="dialog"
      aria-label="Render queue"
      className="fixed right-4 top-16 z-40 w-[min(560px,calc(100vw-2rem))] max-h-[80vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/98 dark:bg-[#14181F]/98 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md"
    >
      {/* Floating Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-white/10 shrink-0">
        <div className="flex items-center gap-2">
          <Film className="w-4 h-4 text-amber-500" />
          <h2 className="text-sm font-semibold">Render Queue</h2>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            ({items.length})
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close queue window"
          className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Queue Item List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {items.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400">
            Queue is empty. Load a video and click <strong className="text-slate-700 dark:text-slate-200">Add</strong> in the top bar to enqueue it with all current OSD, SRT, mask, and encoder settings.
          </div>
        ) : (
          items.map((item) => {
            const p = item.progress;
            const activeItem =
              p.status === 'preparing' || p.status === 'rendering' || p.status === 'muxing';
            const isDone = p.status === 'done' && Boolean(p.outputUrl);
            const isError = p.status === 'error';

            const encoderTag =
              item.renderOptions.encoder === 'webcodecs-h264' ? 'H.264' : 'H.265';
            const resTag = item.renderOptions.upscale1440p
              ? '1440p'
              : item.videoInfo.height > 0
                ? `${item.videoInfo.height}p`
                : 'Source';

            return (
              <div
                key={item.id}
                className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-[#1A2029]/90 overflow-hidden"
              >
                <div className="p-3 pb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.file.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      <span>
                        {encoderTag} · {item.renderOptions.bitrateMbps}Mbps · {resTag}
                      </span>
                      <span>OSD: {item.osdOptions.osdEnabled ? 'ON' : 'OFF'}</span>
                      <span>SRT: {item.osdOptions.srtEnabled ? 'ON' : 'OFF'}</span>
                      {item.osdOptions.masks.length > 0 && (
                        <span>Masks: {item.osdOptions.masks.length}</span>
                      )}
                      {item.font && <span className="truncate max-w-[140px]">{item.font.name}</span>}
                    </div>

                    {/* Status row */}
                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                      <span
                        className={
                          isError
                            ? 'text-red-600 dark:text-red-400'
                            : isDone
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : activeItem
                                ? 'text-amber-600 dark:text-amber-400 font-medium'
                                : 'text-slate-500 dark:text-slate-400'
                        }
                      >
                        {p.status === 'idle' && 'Queued'}
                        {p.status === 'preparing' && 'Preparing...'}
                        {p.status === 'rendering' &&
                          `Rendering ${p.progress}%${p.fpsSpeed > 0 ? ` · ${p.fpsSpeed} fps` : ''}`}
                        {p.status === 'muxing' && 'Muxing MP4...'}
                        {isDone && `Done · ${formatBytes(p.outputSizeBytes)}`}
                        {isError && (p.errorMessage || 'Render failed')}
                      </span>
                      {activeItem && (
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {p.currentFrame}/{p.totalFrames}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right side controls: Download (when done) + Trash */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isDone && (
                      <button
                        type="button"
                        onClick={() => onDownloadItem(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>Download</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={activeItem}
                      onClick={() => onRemoveItem(item.id)}
                      aria-label={`Remove ${item.file.name} from queue`}
                      title="Remove from queue"
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-200/70 dark:hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Per-item bottom progress bar */}
                <div className="h-1.5 w-full bg-slate-200 dark:bg-white/10">
                  <div
                    className={`h-full transition-all duration-150 ${
                      isError
                        ? 'bg-red-500'
                        : isDone
                          ? 'bg-emerald-500'
                          : activeItem
                            ? 'bg-amber-500'
                            : 'bg-transparent'
                    }`}
                    style={{ width: `${p.progress}%` }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 dark:border-white/10 shrink-0">
        <button
          type="button"
          disabled={doneCount === 0}
          onClick={onDownloadAllDone}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/15 bg-slate-50 dark:bg-[#1A2029] hover:bg-slate-100 dark:hover:bg-[#232A36] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-emerald-500" />
          <span>Download all rendered videos ({doneCount})</span>
        </button>

        {isBatchRendering ? (
          <button
            type="button"
            onClick={onCancelBatchRender}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-md border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 cursor-pointer"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Cancel</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={pendingCount === 0}
            onClick={onStartBatchRender}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Film className="w-3.5 h-3.5" />
            <span>Render</span>
          </button>
        )}
      </div>
    </aside>
  );
}
