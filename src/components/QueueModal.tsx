import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Download, Film, GripHorizontal, Loader2, Lock, Trash2, X } from 'lucide-react';
import {
  detectExportCapabilities,
  QUEUE_BITRATE_CHOICES,
  type ExportCapabilities,
} from '../export/videoExporter';
import type {
  BatchQueueItem,
  RenderEncoderOption,
  RenderOptions,
  ScalingQuality,
} from '../types/osd';

interface QueueModalProps {
  open: boolean;
  onClose: () => void;
  items: BatchQueueItem[];
  renderOptions: RenderOptions;
  onChangeRenderOptions: (next: RenderOptions) => void;
  onChangeItemTargetHeight: (id: string, targetHeight: number) => void;
  onChangeItemBitrate: (id: string, bitrateMbps: number) => void;
  onUnlockItemBitrate: (id: string) => void;
  isBatchRendering: boolean;
  onRemoveItem: (id: string) => void;
  onClearQueue: () => void;
  onRenderItem: (id: string) => void;
  onStartBatchRender: () => void;
  onCancelBatchRender: () => void;
  onDownloadItem: (item: BatchQueueItem) => void;
  onDownloadAllDone: () => void;
}

const SCALING_QUALITY_OPTIONS: Array<{ id: ScalingQuality; label: string }> = [
  {
    id: 'lanczos',
    label: 'Lanczos — best upscaling & sharpest downscaling (slower)',
  },
  {
    id: 'bicubic',
    label: 'Bicubic — balanced speed, crisp downscaling & smooth edges',
  },
  {
    id: 'bilinear',
    label: 'Bilinear — fast, smooth blend (softer when upscaling)',
  },
  {
    id: 'nearest',
    label: 'Nearest Neighbor — fastest, sharp pixels (blocky on video)',
  },
];

const BASE_VERTICAL_RESOLUTIONS = [544, 720, 1080, 1440, 2160];

function buildVerticalResolutionChoices(nativeHeight: number): number[] {
  const set = new Set<number>(BASE_VERTICAL_RESOLUTIONS);
  if (nativeHeight > 0 && Number.isFinite(nativeHeight)) {
    set.add(Math.round(nativeHeight));
  }
  return Array.from(set).sort((a, b) => a - b);
}

function formatEncoderTag(encoder: RenderEncoderOption): string {
  if (encoder === 'webcodecs-hevc') return 'H.265';
  if (encoder === 'quicktime-mov') return 'QuickTime (.mov)';
  return 'H.264';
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
  renderOptions,
  onChangeRenderOptions,
  onChangeItemTargetHeight,
  onChangeItemBitrate,
  onUnlockItemBitrate,
  isBatchRendering,
  onRemoveItem,
  onClearQueue,
  onRenderItem,
  onStartBatchRender,
  onCancelBatchRender,
  onDownloadItem,
  onDownloadAllDone,
}: QueueModalProps) {
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    detectExportCapabilities(1920, 1080).then((c) => {
      if (active) setCaps(c);
    });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const doneCount = items.filter(
    (it) => it.progress.status === 'done' && Boolean(it.progress.outputUrl)
  ).length;
  const pendingCount = items.filter(
    (it) => it.progress.status === 'idle' || it.progress.status === 'error'
  ).length;
  const hasScaledItem = items.some((it) => {
    const nativeH = Math.round(it.videoInfo.height) || 1080;
    const selectedH = it.targetHeight > 0 ? it.targetHeight : nativeH;
    return selectedH !== nativeH;
  });

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    const aside = asideRef.current;
    if (!aside) return;
    const rect = aside.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      width: rect.width,
      height: rect.height,
    };
  };

  const handleHeaderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const maxX = Math.max(8, window.innerWidth - Math.min(drag.width, 180));
    const maxY = Math.max(8, window.innerHeight - 52);
    const nextX = Math.max(8 - Math.max(0, drag.width - 180), Math.min(maxX, drag.origX + (e.clientX - drag.startX)));
    const nextY = Math.max(8, Math.min(maxY, drag.origY + (e.clientY - drag.startY)));
    setPosition({ x: Math.round(nextX), y: Math.round(nextY) });
  };

  const handleHeaderPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  return (
    <aside
      ref={asideRef}
      role="dialog"
      aria-label="Render queue"
      style={position ? { left: `${position.x}px`, top: `${position.y}px` } : undefined}
      className={`fixed z-40 w-[min(680px,calc(100vw-2rem))] max-h-[84vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/98 dark:bg-[#14181F]/98 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md ${
        position ? '' : 'right-4 top-16'
      }`}
    >
      {/* Draggable Floating Header */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
        className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-white/10 shrink-0 cursor-grab active:cursor-grabbing select-none"
      >
        <div className="flex items-center gap-2">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <Film className="w-4 h-4 text-amber-500" />
          <h2 className="text-sm font-semibold">Render Queue</h2>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            ({items.length})
          </span>
        </div>

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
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

            const encoderTag = formatEncoderTag(item.renderOptions.encoder);
            const nativeH = Math.round(item.videoInfo.height) || 1080;
            const resChoices = buildVerticalResolutionChoices(nativeH);
            const selectedHeight = item.targetHeight > 0 ? item.targetHeight : nativeH;
            const fpsTag =
              item.videoInfo.fps > 0
                ? `${Number(item.videoInfo.fps.toFixed(2))} fps`
                : '— fps';

            return (
              <div
                key={item.id}
                className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-[#1A2029]/90 overflow-hidden"
              >
                <div className="p-3 pb-2 flex items-start gap-3">
                  {/* Left Preview Thumbnail */}
                  <div className="w-24 aspect-video rounded overflow-hidden bg-black border border-slate-200 dark:border-white/10 shrink-0 flex items-center justify-center">
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt={item.file.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Film className="w-4 h-4 text-slate-500" />
                    )}
                  </div>

                  {/* Center Metadata & Status */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.file.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      <span>
                        {encoderTag} · {item.renderOptions.bitrateMbps}Mbps · {selectedHeight}p ·{' '}
                        {fpsTag}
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
                        {p.status === 'muxing' &&
                          (item.renderOptions.encoder === 'quicktime-mov'
                            ? 'Muxing MOV...'
                            : 'Muxing MP4...')}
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

                  {/* Right side controls: Resolution + Bitrate + Download + Render + Trash */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <select
                      aria-label={`Output vertical resolution for ${item.file.name}`}
                      disabled={activeItem || isBatchRendering}
                      value={selectedHeight}
                      onChange={(e) => onChangeItemTargetHeight(item.id, Number(e.target.value))}
                      className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 disabled:opacity-45 cursor-pointer"
                    >
                      {resChoices.map((h) => (
                        <option key={h} value={h}>
                          {h}p{h === nativeH ? ' (native)' : ''}
                        </option>
                      ))}
                    </select>

                    <div className="inline-flex items-center gap-0.5">
                      <select
                        aria-label={`Encoding bitrate for ${item.file.name}`}
                        disabled={activeItem || isBatchRendering}
                        value={item.renderOptions.bitrateMbps}
                        onChange={(e) => onChangeItemBitrate(item.id, Number(e.target.value))}
                        title={
                          item.bitrateLocked
                            ? 'Manual bitrate (locked against auto-recalc on resolution changes)'
                            : 'Auto bitrate calculated from resolution and FPS'
                        }
                        className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 disabled:opacity-45 cursor-pointer"
                      >
                        {QUEUE_BITRATE_CHOICES.map((mbps) => (
                          <option key={mbps} value={mbps}>
                            {mbps} Mbps
                          </option>
                        ))}
                      </select>
                      {item.bitrateLocked && (
                        <button
                          type="button"
                          disabled={activeItem || isBatchRendering}
                          onClick={() => onUnlockItemBitrate(item.id)}
                          title="Manual bitrate locked — click to revert to automatic resolution/FPS bitrate"
                          aria-label={`Unlock automatic bitrate for ${item.file.name}`}
                          className="p-1 rounded text-amber-500 hover:bg-amber-500/15 disabled:opacity-45 cursor-pointer"
                        >
                          <Lock className="w-3 h-3" />
                        </button>
                      )}
                    </div>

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

      {/* Render Options */}
      <div className="px-4 py-3 border-t border-slate-200 dark:border-white/10 shrink-0 bg-slate-50/60 dark:bg-[#11151B]/60 space-y-2.5">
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
            <option value="quicktime-mov" disabled={caps ? !caps.supportsMov : false}>
              QuickTime (.mov)
              {caps && !caps.supportsMov ? ' [Unavailable]' : ''}
            </option>
          </select>
        </div>

        <div
          className={`space-y-1 transition-opacity duration-150 ${
            hasScaledItem ? 'opacity-100' : 'opacity-45'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="queue-scaling-quality-select"
              className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200"
            >
              Scaling quality
            </label>
            <span className="text-[10px] text-slate-500 dark:text-slate-400">
              {hasScaledItem
                ? 'Active for non-native resolution'
                : 'Unused while all items are native resolution'}
            </span>
          </div>
          <select
            id="queue-scaling-quality-select"
            disabled={isBatchRendering}
            value={renderOptions.scalingQuality ?? 'lanczos'}
            onChange={(e) =>
              onChangeRenderOptions({
                ...renderOptions,
                scalingQuality: e.target.value as ScalingQuality,
              })
            }
            className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] disabled:opacity-50 cursor-pointer"
          >
            {SCALING_QUALITY_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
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

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isBatchRendering || items.length === 0}
            onClick={onClearQueue}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/15 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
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
      </div>
    </aside>
  );
}
