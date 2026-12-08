import { useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  CheckCircle2,
  Download,
  Film,
  GripHorizontal,
  GripVertical,
  Info,
  ListVideo,
  Loader2,
  Lock,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  detectExportCapabilities,
  QUEUE_BITRATE_CHOICES,
  type ExportCapabilities,
} from '../export/videoExporter';
import { extractDroppedFiles } from '../utils/droppedFiles';
import type {
  PlaylistItem,
  PlaylistSortMode,
  RenderEncoderOption,
  RenderOptions,
  ScalingQuality,
} from '../types/osd';

interface PlaylistModalProps {
  open: boolean;
  onClose: () => void;
  items: PlaylistItem[];
  activeItemId: string | null;
  sortMode: PlaylistSortMode;
  onChangeSortMode: (mode: PlaylistSortMode) => void;
  onReorderItems: (fromIndex: number, toIndex: number) => void;
  onSelectItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onRemoveItemOsd: (id: string) => void;
  onRemoveItemSrt: (id: string) => void;
  onClearPlaylist: () => void;
  onFilesDropped?: (
    files: FileList | File[],
    meta?: { hadDirectory?: boolean; directoryBlocked?: boolean }
  ) => void;
  onFilesDroppedOnItem?: (
    itemId: string,
    files: FileList | File[],
    meta?: { hadDirectory?: boolean; directoryBlocked?: boolean }
  ) => void;
  renderOptions: RenderOptions;
  onChangeRenderOptions: (next: RenderOptions) => void;
  onChangeItemTargetHeight: (id: string, targetHeight: number) => void;
  onChangeItemBitrate: (id: string, bitrateMbps: number) => void;
  onUnlockItemBitrate: (id: string) => void;
  isBatchRendering: boolean;
  onRenderItem: (id: string) => void;
  onStartBatchRender: () => void;
  onCancelBatchRender: () => void;
  onDownloadItem: (item: PlaylistItem) => void;
  onDownloadAllDone: () => void;
  onApplyCurrentSettingsToAll: () => void;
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

function formatDuration(sec: number | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '—';
  const totalSec = Math.round(sec);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function PlaylistModal({
  open,
  onClose,
  items,
  activeItemId,
  sortMode,
  onChangeSortMode,
  onReorderItems,
  onSelectItem,
  onRemoveItem,
  onRemoveItemOsd,
  onRemoveItemSrt,
  onClearPlaylist,
  onFilesDropped,
  onFilesDroppedOnItem,
  renderOptions,
  onChangeRenderOptions,
  onChangeItemTargetHeight,
  onChangeItemBitrate,
  onUnlockItemBitrate,
  isBatchRendering,
  onRenderItem,
  onStartBatchRender,
  onCancelBatchRender,
  onDownloadItem,
  onDownloadAllDone,
  onApplyCurrentSettingsToAll,
}: PlaylistModalProps) {
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ index: number; pos: 'before' | 'after' } | null>(
    null
  );
  const [hoveredFileItemId, setHoveredFileItemId] = useState<string | null>(null);
  const [appliedAllFeedback, setAppliedAllFeedback] = useState(false);

  const draggedIndexRef = useRef<number | null>(null);
  const appliedTimerRef = useRef<number | null>(null);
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

  useEffect(() => {
    return () => {
      if (appliedTimerRef.current !== null) {
        window.clearTimeout(appliedTimerRef.current);
      }
    };
  }, []);

  if (!open) return null;

  const totalDurationSec = items.reduce(
    (acc, it) =>
      acc + (it.videoInfo?.durationSec && it.videoInfo.durationSec > 0 ? it.videoInfo.durationSec : 0),
    0
  );
  const doneCount = items.filter(
    (it) => it.progress.status === 'done' && Boolean(it.progress.outputUrl)
  ).length;
  const pendingCount = items.filter(
    (it) => it.progress.status === 'idle' || it.progress.status === 'error'
  ).length;
  const hasScaledItem = items.some((it) => {
    const nativeH = Math.round(it.videoInfo?.height || 0) || 1080;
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
    const nextX = Math.max(
      8 - Math.max(0, drag.width - 180),
      Math.min(maxX, drag.origX + (e.clientX - drag.startX))
    );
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

  const isInternalReorderDrag = (e: DragEvent<HTMLElement>): boolean => {
    if (draggedIndexRef.current !== null) return true;
    const types = e.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes('application/x-fpv-playlist-reorder'));
  };

  const handleContainerDrop = (e: DragEvent<HTMLElement>) => {
    setHoveredFileItemId(null);
    if (isInternalReorderDrag(e)) {
      e.preventDefault();
      e.stopPropagation();
      draggedIndexRef.current = null;
      setDraggedIndex(null);
      setDropTarget(null);
      return;
    }
    if (!onFilesDropped) return;
    e.preventDefault();
    e.stopPropagation();
    const nativeDt = e.nativeEvent.dataTransfer ?? e.dataTransfer;
    void extractDroppedFiles(nativeDt, true).then((res) => {
      onFilesDropped(res.files, {
        hadDirectory: res.hadDirectory,
        directoryBlocked: res.directoryBlocked,
      });
    });
  };

  const handleApplyAllClick = () => {
    onApplyCurrentSettingsToAll();
    setAppliedAllFeedback(true);
    if (appliedTimerRef.current !== null) {
      window.clearTimeout(appliedTimerRef.current);
    }
    appliedTimerRef.current = window.setTimeout(() => {
      appliedTimerRef.current = null;
      setAppliedAllFeedback(false);
    }, 1600);
  };

  return (
    <aside
      ref={asideRef}
      role="dialog"
      aria-label="Playlist"
      onDragOver={(e) => {
        if (isInternalReorderDrag(e)) {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          return;
        }
        if (onFilesDropped) {
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'copy';
          }
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHoveredFileItemId(null);
        }
      }}
      onDrop={handleContainerDrop}
      style={position ? { left: `${position.x}px`, top: `${position.y}px` } : undefined}
      className={`fixed z-40 w-[86vw] max-w-[1160px] max-h-[85vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/98 dark:bg-[#14181F]/98 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md ${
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
          <ListVideo className="w-4 h-4 text-amber-500" />
          <h2 className="text-sm font-semibold">Playlist</h2>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            ({items.length})
          </span>
        </div>

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
          aria-label="Close playlist window"
          className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Info Hint Banner */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-slate-200/80 dark:border-white/10 bg-slate-50/75 dark:bg-[#11151B]/75 text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
        <Info className="w-3.5 h-3.5 text-amber-500 shrink-0" />
        <span>
          Click a video to preview and edit its independent settings (aspect ratio, OSD, SRT, font,
          masks). Drag <strong className="font-mono">.osd</strong> or{' '}
          <strong className="font-mono">.srt</strong> files directly onto any video row below to
          attach them to that video regardless of filename.
        </span>
      </div>

      {/* Playlist Items */}
      <div className="min-h-[120px] flex-1 overflow-y-auto p-3 space-y-2.5">
        {items.length === 0 ? (
          <div className="py-8 px-4 max-w-lg mx-auto text-center text-xs text-slate-500 dark:text-slate-400">
            Playlist is empty. Drag &amp; drop <strong className="text-slate-700 dark:text-slate-200">.mp4</strong>{' '}
            video files (or folders) onto the player window or use{' '}
            <strong className="text-slate-700 dark:text-slate-200">load file</strong> in the top bar
            to watch and render videos.
          </div>
        ) : (
          items.map((item, idx) => {
            const isActive = item.id === activeItemId;
            const info = item.videoInfo;
            const resLabel =
              info && info.width > 0 && info.height > 0 ? `${info.width}×${info.height}` : '—';
            const fpsLabel =
              info && info.fps > 0 ? `${Number(info.fps.toFixed(2))} fps` : '— fps';
            const durLabel = formatDuration(info?.durationSec);

            const hasOsd = Boolean(item.osdTimeline);
            const hasExternalOsd = Boolean(
              item.osdTimeline && item.osdTimeline.source !== 'embedded-mp4'
            );
            const osdSourceTag =
              item.osdTimeline?.source === 'embedded-mp4' ? 'metadata' : 'file';
            const hasSrt = Boolean(item.srtTimeline);
            const hasExternalSrt = Boolean(
              item.srtTimeline && item.srtTimeline.source !== 'embedded-mp4'
            );
            const srtSourceTag =
              item.srtTimeline?.source === 'embedded-mp4' ? 'metadata' : 'file';

            const p = item.progress;
            const activeRender =
              p.status === 'preparing' || p.status === 'rendering' || p.status === 'muxing';
            const isDone = p.status === 'done' && Boolean(p.outputUrl);
            const isError = p.status === 'error';

            const encoderTag = formatEncoderTag(item.renderOptions.encoder);
            const nativeH = Math.round(info?.height || 0) || 1080;
            const resChoices = buildVerticalResolutionChoices(nativeH);
            const selectedHeight = item.targetHeight > 0 ? item.targetHeight : nativeH;
            const fontLabel = item.customFont?.name || `${item.osdOptions.fontPreset} (${item.firmware})`;

            const isDraggingThis = draggedIndex === idx;
            const isFileDropHovered = hoveredFileItemId === item.id;
            const showDropBefore = dropTarget?.index === idx && dropTarget.pos === 'before';
            const showDropAfter = dropTarget?.index === idx && dropTarget.pos === 'after';

            return (
              <div
                key={item.id}
                draggable={!activeRender}
                onDragStart={(e) => {
                  if (
                    activeRender ||
                    (e.target as HTMLElement | null)?.closest('button, select, input')
                  ) {
                    e.preventDefault();
                    return;
                  }
                  e.stopPropagation();
                  draggedIndexRef.current = idx;
                  setDraggedIndex(idx);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('application/x-fpv-playlist-reorder', item.id);
                }}
                onDragOver={(e) => {
                  if (isInternalReorderDrag(e)) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pos: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    setDropTarget((prev) =>
                      prev && prev.index === idx && prev.pos === pos ? prev : { index: idx, pos }
                    );
                    return;
                  }
                  if (onFilesDroppedOnItem) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.dataTransfer) {
                      e.dataTransfer.dropEffect = 'copy';
                    }
                    if (hoveredFileItemId !== item.id) {
                      setHoveredFileItemId(item.id);
                    }
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setHoveredFileItemId((prev) => (prev === item.id ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  setHoveredFileItemId(null);
                  if (isInternalReorderDrag(e)) {
                    e.preventDefault();
                    e.stopPropagation();
                    const fromIdx = draggedIndexRef.current;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const pos: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    draggedIndexRef.current = null;
                    setDraggedIndex(null);
                    setDropTarget(null);
                    if (fromIdx === null) return;
                    const rawInsertIdx = pos === 'before' ? idx : idx + 1;
                    const finalIdx = fromIdx < rawInsertIdx ? rawInsertIdx - 1 : rawInsertIdx;
                    if (finalIdx !== fromIdx) {
                      onReorderItems(fromIdx, finalIdx);
                    }
                    return;
                  }
                  if (onFilesDroppedOnItem) {
                    e.preventDefault();
                    e.stopPropagation();
                    const nativeDt = e.nativeEvent.dataTransfer ?? e.dataTransfer;
                    void extractDroppedFiles(nativeDt, true).then((res) => {
                      onFilesDroppedOnItem(item.id, res.files, {
                        hadDirectory: res.hadDirectory,
                        directoryBlocked: res.directoryBlocked,
                      });
                    });
                  }
                }}
                onDragEnd={() => {
                  draggedIndexRef.current = null;
                  setDraggedIndex(null);
                  setDropTarget(null);
                  setHoveredFileItemId(null);
                }}
                onClick={() => onSelectItem(item.id)}
                className={`relative rounded-md border overflow-hidden cursor-pointer transition-all ${
                  isDraggingThis ? 'opacity-45' : ''
                } ${
                  isFileDropHovered
                    ? 'border-amber-400 ring-2 ring-amber-400/75 bg-amber-500/18 dark:bg-amber-500/20'
                    : isActive
                      ? 'border-amber-500/80 bg-amber-500/10 dark:bg-amber-500/12'
                      : 'border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-[#1A2029]/90 hover:bg-slate-100/90 dark:hover:bg-[#212834]'
                }`}
              >
                {showDropBefore && (
                  <div className="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-amber-500 z-10" />
                )}
                {showDropAfter && (
                  <div className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-amber-500 z-10" />
                )}

                <div className="p-3 pb-2 flex flex-wrap lg:flex-nowrap items-center gap-3">
                  <span
                    title="Drag to reorder"
                    className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-grab active:cursor-grabbing shrink-0"
                  >
                    <GripVertical className="w-4 h-4" />
                  </span>

                  {/* Left Preview Thumbnail */}
                  <div className="w-[120px] aspect-video rounded overflow-hidden bg-black border border-slate-200 dark:border-white/10 shrink-0 flex items-center justify-center relative">
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt={item.file.name}
                        className="w-full h-full object-cover"
                      />
                    ) : item.inspecting ? (
                      <Loader2 className="w-4 h-4 text-amber-400 animate-spin" />
                    ) : (
                      <Film className="w-4 h-4 text-slate-500" />
                    )}
                    <span className="absolute left-1 top-1 px-1 py-0.5 rounded bg-black/75 text-[10px] font-mono text-slate-200 leading-none">
                      #{idx + 1}
                    </span>
                  </div>

                  {/* Center Metadata, Settings Summary & Render Progress */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.file.name}
                      </span>
                      {isActive && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500 text-slate-950 shrink-0 leading-none">
                          Active
                        </span>
                      )}
                      {isFileDropHovered && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500 text-slate-950 shrink-0 leading-none">
                          Drop .OSD / .SRT to attach
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                      <span>{durLabel}</span>
                      <span>{resLabel}</span>
                      <span>{fpsLabel}</span>
                      <span>AR: {item.aspectRatio}</span>
                      <span>
                        {encoderTag} · {item.renderOptions.bitrateMbps}Mbps · {selectedHeight}p
                      </span>
                      <span className="truncate max-w-[200px] text-slate-500 dark:text-slate-400">
                        {fontLabel}
                      </span>
                    </div>

                    {/* Status Annotations */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                      <span className="inline-flex items-center gap-1">
                        <span
                          title={hasOsd ? item.osdTimeline?.fileName : undefined}
                          className={`px-1.5 py-0.5 rounded border leading-tight ${
                            hasOsd
                              ? item.osdOptions.osdEnabled
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              : 'border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          OSD:{' '}
                          {hasOsd
                            ? `${item.osdOptions.osdEnabled ? 'ON' : 'OFF'} (${osdSourceTag})`
                            : 'None'}
                        </span>
                        {hasExternalOsd && (
                          <button
                            type="button"
                            disabled={activeRender || isBatchRendering}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveItemOsd(item.id);
                            }}
                            title={`Remove external OSD (${item.osdTimeline?.fileName ?? 'file'})`}
                            aria-label={`Remove external OSD from ${item.file.name}`}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-red-300/80 dark:border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer leading-tight"
                          >
                            <X className="w-2.5 h-2.5 shrink-0" />
                            <span>remove</span>
                          </button>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span
                          title={hasSrt ? item.srtTimeline?.fileName : undefined}
                          className={`px-1.5 py-0.5 rounded border leading-tight ${
                            hasSrt
                              ? item.osdOptions.srtEnabled
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              : 'border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          SRT:{' '}
                          {hasSrt
                            ? `${item.osdOptions.srtEnabled ? 'ON' : 'OFF'} (${srtSourceTag})`
                            : 'None'}
                        </span>
                        {hasExternalSrt && (
                          <button
                            type="button"
                            disabled={activeRender || isBatchRendering}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveItemSrt(item.id);
                            }}
                            title={`Remove external SRT (${item.srtTimeline?.fileName ?? 'file'})`}
                            aria-label={`Remove external SRT from ${item.file.name}`}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-red-300/80 dark:border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer leading-tight"
                          >
                            <X className="w-2.5 h-2.5 shrink-0" />
                            <span>remove</span>
                          </button>
                        )}
                      </span>
                      {item.osdOptions.masks.length > 0 && (
                        <span className="px-1.5 py-0.5 rounded border border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-600 dark:text-slate-300 leading-tight">
                          Masks: {item.osdOptions.masks.length}
                        </span>
                      )}
                      {item.osdOptions.osdOutlineEnabled && (
                        <span className="px-1.5 py-0.5 rounded border border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-600 dark:text-slate-300 leading-tight">
                          Outlines
                        </span>
                      )}
                    </div>

                    {/* Render progress line */}
                    {(p.status !== 'idle' || activeRender) && (
                      <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                        <span
                          className={
                            isError
                              ? 'text-red-600 dark:text-red-400'
                              : isDone
                                ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                : activeRender
                                  ? 'text-amber-600 dark:text-amber-400 font-medium'
                                  : 'text-slate-500 dark:text-slate-400'
                          }
                        >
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
                        {activeRender && (
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {p.currentFrame}/{p.totalFrames}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Right Actions: Resolution, Bitrate, Download, Render, Remove */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex flex-wrap items-center gap-1.5 shrink-0"
                  >
                    <select
                      aria-label={`Output vertical resolution for ${item.file.name}`}
                      disabled={activeRender || isBatchRendering}
                      value={selectedHeight}
                      onChange={(e) => onChangeItemTargetHeight(item.id, Number(e.target.value))}
                      className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 disabled:opacity-45 cursor-pointer"
                    >
                      {resChoices.map((h) => (
                        <option key={h} value={h}>
                          {h}p{info && h === nativeH ? ' (native)' : ''}
                        </option>
                      ))}
                    </select>

                    <div className="inline-flex items-center gap-0.5">
                      <select
                        aria-label={`Encoding bitrate for ${item.file.name}`}
                        disabled={activeRender || isBatchRendering}
                        value={item.renderOptions.bitrateMbps}
                        onChange={(e) => onChangeItemBitrate(item.id, Number(e.target.value))}
                        title={
                          item.bitrateLocked
                            ? 'Manual bitrate (locked against auto-recalc on resolution or aspect changes)'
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
                          disabled={activeRender || isBatchRendering}
                          onClick={() => onUnlockItemBitrate(item.id)}
                          title="Manual bitrate locked — click to revert to automatic bitrate"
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

                    {activeRender ? (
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
                      disabled={activeRender}
                      onClick={() => onRemoveItem(item.id)}
                      aria-label={`Remove ${item.file.name} from playlist`}
                      title="Remove from playlist"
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
                          : activeRender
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

      {/* Render Encoding Settings */}
      <div className="px-4 py-3 border-t border-slate-200 dark:border-white/10 shrink-0 bg-slate-50/60 dark:bg-[#11151B]/60 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor="playlist-encoder-select"
            className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200"
          >
            Encoder
          </label>
          <select
            id="playlist-encoder-select"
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
              htmlFor="playlist-scaling-quality-select"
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
            id="playlist-scaling-quality-select"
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
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-t border-slate-200 dark:border-white/10 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
            {items.length} {items.length === 1 ? 'video' : 'videos'}
            {totalDurationSec > 0 ? ` · Total ${formatDuration(totalDurationSec)}` : ''}
          </div>

          <button
            type="button"
            disabled={items.length === 0 || isBatchRendering}
            onClick={handleApplyAllClick}
            title="Copy the active video's aspect ratio, OSD, SRT style, font, outlines, masks, and encoder settings to every video in the playlist"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              appliedAllFeedback
                ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-200 dark:border-white/15 bg-slate-50 dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
            }`}
          >
            {appliedAllFeedback ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <SlidersHorizontal className="w-3.5 h-3.5 text-amber-500" />
            )}
            <span>
              {appliedAllFeedback ? 'Applied to all videos' : 'Apply current settings to all videos'}
            </span>
          </button>

          <button
            type="button"
            disabled={doneCount === 0}
            onClick={onDownloadAllDone}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              doneCount > 0 && !isBatchRendering
                ? 'border-emerald-600 bg-emerald-600 text-white font-semibold hover:bg-emerald-500'
                : 'border-slate-200 dark:border-white/15 bg-slate-50 dark:bg-[#1A2029] font-medium hover:bg-slate-100 dark:hover:bg-[#232A36]'
            }`}
          >
            <Download className={`w-3.5 h-3.5 ${doneCount > 0 && !isBatchRendering ? 'text-white' : 'text-emerald-500'}`} />
            <span>Download all rendered videos ({doneCount})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#1A2029]">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 px-1">
              sorting
            </span>
            <div className="inline-flex items-center gap-1">
              {(['automatic', 'custom'] as const).map((mode) => {
                const active = sortMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChangeSortMode(mode)}
                    title={
                      mode === 'automatic'
                        ? 'Sort playlist alphabetically by filename'
                        : 'Preserve manual drag-and-drop playlist order'
                    }
                    className={`px-2 py-0.5 text-xs font-medium rounded border transition-colors cursor-pointer ${
                      active
                        ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold'
                        : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
                    }`}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={isBatchRendering || items.length === 0}
            onClick={onClearPlaylist}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/15 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear playlist</span>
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
