import { useEffect, useState } from 'react';
import { Download, Film, Loader2, Trash2, X } from 'lucide-react';
import { detectExportCapabilities, type ExportCapabilities } from '../export/videoExporter';
import type { BatchQueueItem, RenderEncoderOption, RenderOptions } from '../types/osd';

interface QueueModalProps {
  open: boolean;
  onClose: () => void;
  items: BatchQueueItem[];
  renderOptions: RenderOptions;
  onChangeRenderOptions: (next: RenderOptions) => void;
  isBatchRendering: boolean;
  onRemoveItem: (id: string) => void;
  onRenderItem: (id: string) => void;
  onStartBatchRender: () => void;
  onCancelBatchRender: () => void;
  onDownloadItem: (item: BatchQueueItem) => void;
  onDownloadAllDone: () => void;
}

const BITRATE_CHOICES = [12, 20, 25, 40, 60, 80];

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
  renderOptions,
  onChangeRenderOptions,
  isBatchRendering,
  onRemoveItem,
  onRenderItem,
  onStartBatchRender,
  onCancelBatchRender,
  onDownloadItem,
  onDownloadAllDone,
}: QueueModalProps) {
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const refItem = items[0]?.videoInfo;
    detectExportCapabilities(refItem?.width, refItem?.height).then((c) => {
      if (active) setCaps(c);
    });
    return () => {
      active = false;
    };
  }, [open, items]);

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
      className="fixed right-4 top-16 z-40 w-[min(560px,calc(100vw-2rem))] max-h-[84vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/98 dark:bg-[#14181F]/98 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md"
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
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 min-h-[120px]">
        {items.length === 0 ? (
          <div className="py-8 px-4 text-center text-xs text-slate-500 dark:text-slate-400">
            Queue is empty. Load a video and click{' '}
            <strong className="text-slate-700 dark:text-slate-200">Add</strong> in the top bar to
            enqueue it with all current OSD, SRT, mask, and encoder settings.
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
            const fpsTag =
              item.videoInfo.fps > 0
                ? `${Number(item.videoInfo.fps.toFixed(2))} fps`
                : '— fps';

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
                        {encoderTag} · {item.renderOptions.bitrateMbps}Mbps · {resTag} · {fpsTag}
                      </span>
                      <span>OSD: {item.osdOptions.osdEnabled ? 'ON' : 'OFF'}</span>
                      <span>SRT: {item.osdOptions.srtEnabled ? 'ON' : 'OFF'}</span>
                      {item.osdOptions.masks.length > 0 && (
                        <span>Masks: {item.osdOptions.masks.length}</span>
                      )}
                      {item.font && <span className="truncate max-w-[210px]">{item.font.name}</span>}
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

                  {/* Right side controls: Download (when done) + Render + Trash */}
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

                    {activeItem ? (
                      <button
                        type="button"
                        onClick={onCancelBatchRender}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 cursor-pointer"
                      >
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Cancel</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBatchRendering}
                        onClick={() => onRenderItem(item.id)}
                        title="Render this video"
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Film className="w-3 h-3" />
                        <span>Render</span>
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

      {/* Render Options (same controls as Render Video modal) */}
      <div className="px-4 py-3 border-t border-slate-200 dark:border-white/10 space-y-3 shrink-0 bg-slate-50/60 dark:bg-[#11151B]/60">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label
              htmlFor="queue-encoder-select"
              className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200"
            >
              Encoder
            </label>
            <select
              id="queue-encoder-select"
              disabled={isBatchRendering}
              value={renderOptions.encoder}
              onChange={(e) =>
                onChangeRenderOptions({
                  ...renderOptions,
                  encoder: e.target.value as RenderEncoderOption,
                })
              }
              className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] disabled:opacity-50"
            >
              <option value="webcodecs-h264" disabled={caps ? !caps.supportsH264 : false}>
                H.264 / AVC (MP4 — Default)
                {caps && !caps.supportsH264 ? ' [Unavailable]' : ''}
              </option>
              <option value="webcodecs-hevc" disabled={caps ? !caps.supportsHevc : false}>
                H.265 / HEVC (MP4)
                {caps && !caps.supportsHevc ? ' [Unavailable]' : ''}
              </option>
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="queue-bitrate-select"
              className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200"
            >
              Encoding bitrate
            </label>
            <select
              id="queue-bitrate-select"
              disabled={isBatchRendering}
              value={renderOptions.bitrateMbps}
              onChange={(e) =>
                onChangeRenderOptions({
                  ...renderOptions,
                  bitrateMbps: Number(e.target.value),
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] disabled:opacity-50"
            >
              {BITRATE_CHOICES.map((mbps) => (
                <option key={mbps} value={mbps}>
                  {mbps} Mbps
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="flex items-center justify-between px-3 py-2 rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] cursor-pointer">
          <div>
            <div className="text-xs font-semibold">Upscale to 1440p</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              GPU scale footage to 2560×1440 for crisp YouTube compression
            </div>
          </div>
          <input
            type="checkbox"
            disabled={isBatchRendering}
            checked={renderOptions.upscale1440p}
            onChange={(e) =>
              onChangeRenderOptions({
                ...renderOptions,
                upscale1440p: e.target.checked,
              })
            }
            className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500"
          />
        </label>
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
            <span>Render all</span>
          </button>
        )}
      </div>
    </aside>
  );
}
