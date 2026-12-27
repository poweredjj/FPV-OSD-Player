import { useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  BellOff,
  CheckCircle2,
  Download,
  FileDown,
  Film,
  GripHorizontal,
  GripVertical,
  HardDrive,
  Info,
  ListVideo,
  Loader2,
  Lock,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  detectExportCapabilities,
  QUEUE_BITRATE_CHOICES,
  type ExportCapabilities,
} from '../export/videoExporter';
import { extractDroppedFiles } from '../utils/droppedFiles';
import type { FsDirectoryHandle } from '../utils/diskAccess';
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
    meta?: {
      hadDirectory?: boolean;
      directoryBlocked?: boolean;
      sourceDirByFile?: Map<File, FsDirectoryHandle>;
    }
  ) => void;
  onFilesDroppedOnItem?: (
    itemId: string,
    files: FileList | File[],
    meta?: {
      hadDirectory?: boolean;
      directoryBlocked?: boolean;
      sourceDirByFile?: Map<File, FsDirectoryHandle>;
    }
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
  embeddingMetadataItemId: string | null;
  downloadingAllCopies: boolean;
  onDownloadMetadataCopy: (item: PlaylistItem) => void;
  onDownloadAllMetadataCopies: () => void;
  onDownloadEmbeddedOsd: (item: PlaylistItem) => void;
  onDownloadEmbeddedSrt: (item: PlaylistItem) => void;
  onApplyCurrentSettingsToAll: () => void;
  diskAccessEnabled: boolean;
  onToggleDiskAccess: () => void;
  renderChimeEnabled: boolean;
  onToggleRenderChime: () => void;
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
  embeddingMetadataItemId,
  downloadingAllCopies,
  onDownloadMetadataCopy,
  onDownloadAllMetadataCopies,
  onDownloadEmbeddedOsd,
  onDownloadEmbeddedSrt,
  onApplyCurrentSettingsToAll,
  diskAccessEnabled,
  onToggleDiskAccess,
  renderChimeEnabled,
  onToggleRenderChime,
}: PlaylistModalProps) {
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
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
  const resizeStateRef = useRef<{
    pointerId: number;
    dir: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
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

  useEffect(() => {
    const onWindowResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setSize((prev) => {
        if (!prev) return prev;
        const maxW = Math.max(300, vw - 16);
        const maxH = Math.max(240, vh - 16);
        const nextW = Math.min(prev.width, maxW);
        const nextH = Math.min(prev.height, maxH);
        if (nextW === prev.width && nextH === prev.height) return prev;
        return { width: nextW, height: nextH };
      });
      setPosition((prev) => {
        if (!prev) return prev;
        const curW = asideRef.current?.getBoundingClientRect().width ?? 420;
        const maxX = Math.max(8, vw - Math.min(curW, vw - 16) - 8);
        const maxY = Math.max(8, vh - 52);
        const nextX = Math.max(8, Math.min(maxX, prev.x));
        const nextY = Math.max(8, Math.min(maxY, prev.y));
        if (nextX === prev.x && nextY === prev.y) return prev;
        return { x: nextX, y: nextY };
      });
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  const [fullscreenEl, setFullscreenEl] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.fullscreenElement instanceof HTMLElement
      ? document.fullscreenElement
      : null
  );

  useEffect(() => {
    const syncFullscreen = () => {
      setFullscreenEl(
        document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : null
      );
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (items.length === 0) return;
      e.preventDefault();
      const curIdx = activeItemId ? items.findIndex((it) => it.id === activeItemId) : -1;
      const nextIdx =
        curIdx < 0
          ? e.key === 'ArrowDown'
            ? 0
            : items.length - 1
          : e.key === 'ArrowDown'
            ? Math.min(items.length - 1, curIdx + 1)
            : Math.max(0, curIdx - 1);
      const nextItem = items[nextIdx];
      if (nextItem && nextItem.id !== activeItemId) {
        onSelectItem(nextItem.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeItemId, items, onSelectItem, open]);

  useEffect(() => {
    if (!open || !activeItemId || !asideRef.current) return;
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(activeItemId)
        : activeItemId.replace(/"/g, '\\"');
    const el = asideRef.current.querySelector(`[data-playlist-item-id="${escaped}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeItemId, fullscreenEl, open]);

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
  const externalMetadataCount = items.filter(
    (it) => it.osdTimeline?.source === 'external-osd' || it.srtTimeline?.source === 'external-srt'
  ).length;
  const hasScaledItem = items.some((it) => {
    const nativeH = Math.round(it.videoInfo?.height || 0) || 1080;
    const selectedH = it.targetHeight > 0 ? it.targetHeight : nativeH;
    return selectedH !== nativeH;
  });
  const hasAudioItem = items.some((it) => Boolean(it.videoInfo?.hasAudio));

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

  const handleResizePointerDown =
    (dir: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw') =>
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      e.preventDefault();
      const aside = asideRef.current;
      if (!aside) return;
      const rect = aside.getBoundingClientRect();
      e.currentTarget.setPointerCapture(e.pointerId);
      resizeStateRef.current = {
        pointerId: e.pointerId,
        dir,
        startX: e.clientX,
        startY: e.clientY,
        origX: rect.left,
        origY: rect.top,
        origW: rect.width,
        origH: rect.height,
      };
    };

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rs = resizeStateRef.current;
    if (!rs || rs.pointerId !== e.pointerId) return;
    const dx = e.clientX - rs.startX;
    const dy = e.clientY - rs.startY;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minW = Math.min(360, vw - 16);
    const minH = Math.min(260, vh - 16);

    let nextX = rs.origX;
    let nextY = rs.origY;
    let nextW = rs.origW;
    let nextH = rs.origH;

    if (rs.dir.includes('e')) {
      const maxW = Math.max(minW, vw - rs.origX - 8);
      nextW = Math.max(minW, Math.min(maxW, rs.origW + dx));
    }
    if (rs.dir.includes('w')) {
      const rightEdge = rs.origX + rs.origW;
      const clampedX = Math.max(8, Math.min(rightEdge - minW, rs.origX + dx));
      nextX = clampedX;
      nextW = rightEdge - clampedX;
    }
    if (rs.dir.includes('s')) {
      const maxH = Math.max(minH, vh - rs.origY - 8);
      nextH = Math.max(minH, Math.min(maxH, rs.origH + dy));
    }
    if (rs.dir.includes('n')) {
      const bottomEdge = rs.origY + rs.origH;
      const clampedY = Math.max(8, Math.min(bottomEdge - minH, rs.origY + dy));
      nextY = clampedY;
      nextH = bottomEdge - clampedY;
    }

    setPosition({ x: Math.round(nextX), y: Math.round(nextY) });
    setSize({ width: Math.round(nextW), height: Math.round(nextH) });
  };

  const handleResizePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rs = resizeStateRef.current;
    if (!rs || rs.pointerId !== e.pointerId) return;
    resizeStateRef.current = null;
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
        sourceDirByFile: res.sourceDirByFile,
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

  const modalNode = (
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
      style={{
        ...(position ? { left: `${position.x}px`, top: `${position.y}px` } : {}),
        width: size ? `${size.width}px` : 'min(95vw, max(75vw, 880px))',
        ...(size
          ? { height: `${size.height}px` }
          : { maxHeight: '85vh' }),
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: size ? 'calc(100vh - 16px)' : '85vh',
      }}
      className={`fixed z-40 flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/98 dark:bg-[#14181F]/98 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md ${
        position ? '' : 'right-2.5 sm:right-4 top-16'
      }`}
    >
      {/* Edge & Corner Resize Handles */}
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('n')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute inset-x-3 -top-1 h-2 cursor-n-resize z-20"
      />
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('s')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute inset-x-3 -bottom-1 h-2 cursor-s-resize z-20"
      />
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('w')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute inset-y-3 -left-1 w-2 cursor-w-resize z-20"
      />
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('e')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute inset-y-3 -right-1 w-2 cursor-e-resize z-20"
      />
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('nw')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute -top-1 -left-1 w-3.5 h-3.5 cursor-nw-resize z-30"
      />
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('ne')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute -top-1 -right-1 w-3.5 h-3.5 cursor-ne-resize z-30"
      />
      <div
        aria-hidden="true"
        onPointerDown={handleResizePointerDown('sw')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute -bottom-1 -left-1 w-3.5 h-3.5 cursor-sw-resize z-30"
      />
      <div
        aria-hidden="true"
        title="Drag to resize playlist window"
        onPointerDown={handleResizePointerDown('se')}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        className="absolute bottom-0 right-0 w-4 h-4 cursor-se-resize z-30 flex items-end justify-end p-0.5 text-slate-400/70 hover:text-amber-500"
      >
        <svg viewBox="0 0 10 10" className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M9 3.5L3.5 9M9 6.5L6.5 9" strokeLinecap="round" />
        </svg>
      </div>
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

        <div className="flex items-center gap-2.5">
          <div className="text-[10px] leading-tight text-right text-slate-500 dark:text-slate-400 select-text shrink-0">
            <div>New videos will be written to original paths.</div>
            <div>No file will be overwritten.</div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={diskAccessEnabled}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleDiskAccess();
            }}
            title="Save all playlist downloads directly to each video's source folder (with _1, _2 numbering on conflicts). Quick render (R) always downloads via browser."
            className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <HardDrive
              className={`w-3.5 h-3.5 shrink-0 ${
                diskAccessEnabled ? 'text-amber-500' : 'text-slate-400'
              }`}
            />
            <span className={diskAccessEnabled ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}>
              disk access
            </span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-3.5 w-7 shrink-0 items-center rounded-full border transition-colors duration-150 ${
                diskAccessEnabled
                  ? 'bg-amber-500 border-amber-400'
                  : 'bg-neutral-950 border-white/25'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-2.5 w-2.5 rounded-full transition-transform duration-150 ${
                  diskAccessEnabled
                    ? 'translate-x-[15px] bg-neutral-950'
                    : 'translate-x-[2px] bg-neutral-400'
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            aria-pressed={renderChimeEnabled}
            aria-label={
              renderChimeEnabled
                ? 'Disable render completion chime'
                : 'Enable render completion chime'
            }
            title={
              renderChimeEnabled
                ? 'Render completion chime is ON (click to mute)'
                : 'Render completion chime is OFF (click to enable)'
            }
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleRenderChime();
            }}
            className={`inline-flex items-center justify-center p-[5px] rounded-md border transition-colors cursor-pointer shrink-0 ${
              renderChimeEnabled
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-500 hover:bg-amber-500/20'
                : 'border-slate-200 dark:border-white/10 bg-transparent text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5'
            }`}
          >
            {renderChimeEnabled ? (
              <Bell className="w-3.5 h-3.5" />
            ) : (
              <BellOff className="w-3.5 h-3.5" />
            )}
          </button>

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
      </div>

      {/* Info Hint Banner */}
      <div className="flex items-start gap-2 px-4 py-2 border-b border-slate-200/80 dark:border-white/10 bg-slate-50/75 dark:bg-[#11151B]/75 text-[11px] leading-snug text-slate-600 dark:text-slate-300 shrink-0">
        <Info className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
        <div className="flex flex-col gap-0.5">
          <span>
            Click a video to preview and edit its independent settings (aspect ratio, OSD, SRT, font,
            masks).
          </span>
          <span>
            Drag <strong className="font-mono">.osd</strong> or{' '}
            <strong className="font-mono">.srt</strong> files directly onto any video row below to
            attach them to that video regardless of filename.
          </span>
        </div>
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
            const hasExternalOsd = item.osdTimeline?.source === 'external-osd';
            const hasEmbeddedOsd = item.osdTimeline?.source === 'embedded-mp4';
            const osdSourceTag =
              item.osdTimeline?.source === 'embedded-mp4' ? 'metadata' : 'file';
            const hasSrt = Boolean(item.srtTimeline);
            const hasExternalSrt = item.srtTimeline?.source === 'external-srt';
            const hasEmbeddedSrt = item.srtTimeline?.source === 'embedded-mp4';
            const srtSourceTag =
              item.srtTimeline?.source === 'embedded-mp4' ? 'metadata' : 'file';

            const p = item.progress;
            const activeRender =
              p.status === 'preparing' || p.status === 'rendering' || p.status === 'muxing';
            const isDone = p.status === 'done' && Boolean(p.outputUrl);
            const isError = p.status === 'error';
            const isEmbeddingCopy = embeddingMetadataItemId === item.id;
            const hasExternalFiles = hasExternalOsd || hasExternalSrt;
            const canEmbedMetadata = hasExternalFiles && !item.inspecting;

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
                        sourceDirByFile: res.sourceDirByFile,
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
                data-playlist-item-id={item.id}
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

                <div className="p-3 pb-2 flex items-center gap-3">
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

                  {/* Right Content: Full-width Title & File Properties above Status Badges + Render Controls */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="space-y-0.5 min-w-0">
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
                        <span className="whitespace-nowrap">{durLabel}</span>
                        <span className="whitespace-nowrap">{resLabel}</span>
                        <span className="whitespace-nowrap">{fpsLabel}</span>
                        <span className="whitespace-nowrap">AR: {item.aspectRatio}</span>
                        <span className="whitespace-nowrap">
                          {encoderTag} · {item.renderOptions.bitrateMbps}Mbps · {selectedHeight}p
                          {item.videoInfo?.hasAudio && (item.renderOptions.muteAudio ?? true)
                            ? ' · muted'
                            : ''}
                        </span>
                        <span className="truncate max-w-[260px] text-slate-500 dark:text-slate-400">
                          {fontLabel}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {/* Left: Status Annotations & Render Progress */}
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-start gap-2 text-[11px] font-mono">
                          <div className="inline-flex flex-col items-start gap-1">
                            <span className="inline-flex items-center gap-1">
                              <span
                                title={hasOsd ? item.osdTimeline?.fileName : undefined}
                                className={`px-1.5 py-0.5 rounded border leading-tight whitespace-nowrap ${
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
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-red-300/80 dark:border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer leading-tight whitespace-nowrap"
                                >
                                  <X className="w-2.5 h-2.5 shrink-0" />
                                  <span>remove</span>
                                </button>
                              )}
                            </span>
                            {hasEmbeddedOsd && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDownloadEmbeddedOsd(item);
                                }}
                                title="Download embedded OSD metadata as a standard .osd file"
                                aria-label={`Download embedded OSD metadata from ${item.file.name}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer leading-tight whitespace-nowrap"
                              >
                                <Download className="w-2.5 h-2.5 shrink-0" />
                                <span>download</span>
                              </button>
                            )}
                          </div>
                          <div className="inline-flex flex-col items-start gap-1">
                            <span className="inline-flex items-center gap-1">
                              <span
                                title={hasSrt ? item.srtTimeline?.fileName : undefined}
                                className={`px-1.5 py-0.5 rounded border leading-tight whitespace-nowrap ${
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
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-red-300/80 dark:border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer leading-tight whitespace-nowrap"
                                >
                                  <X className="w-2.5 h-2.5 shrink-0" />
                                  <span>remove</span>
                                </button>
                              )}
                            </span>
                            {hasEmbeddedSrt && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDownloadEmbeddedSrt(item);
                                }}
                                title="Download embedded SRT metadata as a standard .srt subtitle file"
                                aria-label={`Download embedded SRT metadata from ${item.file.name}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer leading-tight whitespace-nowrap"
                              >
                                <Download className="w-2.5 h-2.5 shrink-0" />
                                <span>download</span>
                              </button>
                            )}
                          </div>
                          {item.osdOptions.masks.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded border border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-600 dark:text-slate-300 leading-tight whitespace-nowrap">
                              Masks: {item.osdOptions.masks.length}
                            </span>
                          )}
                          {item.osdOptions.osdOutlineEnabled && (
                            <span className="px-1.5 py-0.5 rounded border border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-600 dark:text-slate-300 leading-tight whitespace-nowrap">
                              Outlines
                            </span>
                          )}
                        </div>

                        {/* Render progress line */}
                        {(p.status !== 'idle' || activeRender) && (
                          <div className="flex items-center gap-3 text-[11px]">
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

                      {/* Right Actions: Resolution, Bitrate, Download, Metadata Copy, Render, Remove */}
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="flex flex-wrap items-center justify-end gap-1.5 ml-auto max-w-full"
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

                        {hasExternalFiles && (
                          <button
                            type="button"
                            disabled={
                              !canEmbedMetadata ||
                              activeRender ||
                              Boolean(embeddingMetadataItemId && !isEmbeddingCopy)
                            }
                            onClick={() => onDownloadMetadataCopy(item)}
                            title="Download a lossless byte-accurate copy of the original MP4 with attached OSD/SRT files embedded in metadata (no recompression, no timestamp changes)"
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap text-left"
                          >
                            {isEmbeddingCopy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            ) : (
                              <FileDown className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span className="flex flex-col leading-none">
                              <span className="text-[11px] font-semibold leading-tight">
                                Download copy
                              </span>
                              <span className="text-[9px] font-normal opacity-85 leading-tight">
                                with embedded metadata
                              </span>
                            </span>
                          </button>
                        )}

                        {isDone && !diskAccessEnabled && (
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
      <div className="px-4 py-3 border-t border-slate-200 dark:border-white/10 shrink-0 bg-slate-50/60 dark:bg-[#11151B]/60 flex flex-wrap gap-3">
        <div className="space-y-1 flex-1 min-w-[240px]">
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
          className={`space-y-1 flex-1 min-w-[240px] transition-opacity duration-150 ${
            hasScaledItem ? 'opacity-100' : 'opacity-45'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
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

        <div
          className={`space-y-1 flex-1 min-w-[200px] transition-opacity duration-150 ${
            items.length === 0 || hasAudioItem ? 'opacity-100' : 'opacity-45'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <label
              htmlFor="playlist-mute-audio-toggle"
              className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200"
            >
              Export audio
            </label>
            <span className="text-[10px] text-slate-500 dark:text-slate-400">
              {items.length > 0 && !hasAudioItem
                ? 'No audio tracks'
                : (renderOptions.muteAudio ?? true)
                  ? 'Audio stripped'
                  : 'Keep original'}
            </span>
          </div>
          <label
            htmlFor="playlist-mute-audio-toggle"
            className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-xs rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 select-none ${
              isBatchRendering ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:bg-slate-100 dark:hover:bg-[#232A36]'
            }`}
          >
            <input
              id="playlist-mute-audio-toggle"
              type="checkbox"
              disabled={isBatchRendering}
              checked={renderOptions.muteAudio ?? true}
              onChange={(e) =>
                onChangeRenderOptions({
                  ...renderOptions,
                  muteAudio: e.target.checked,
                })
              }
              className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500"
            />
            {(renderOptions.muteAudio ?? true) ? (
              <VolumeX className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            ) : (
              <Volume2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
            )}
            <span className="whitespace-nowrap">Mute audio</span>
          </label>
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
            title="Copy the active video's aspect ratio, OSD, SRT style, font, outlines, masks, encoder, and export audio settings to every video in the playlist"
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

          {externalMetadataCount > 0 && (
            <button
              type="button"
              disabled={downloadingAllCopies || Boolean(embeddingMetadataItemId)}
              onClick={onDownloadAllMetadataCopies}
              title={`Download lossless MP4 copies (${externalMetadataCount}) with attached OSD/SRT files embedded in metadata (no recompression, no timestamp changes)`}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer text-left whitespace-nowrap"
            >
              {downloadingAllCopies ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <FileDown className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="flex flex-col leading-none">
                <span className="text-xs font-semibold leading-tight">
                  Download all copies
                </span>
                <span className="text-[10px] font-normal opacity-85 leading-tight">
                  with embedded metadata
                </span>
              </span>
            </button>
          )}

          {!diskAccessEnabled && (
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
          )}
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

          <span className="text-[11px] leading-tight font-medium text-emerald-600 dark:text-emerald-400 max-w-[230px]">
            All rendering is done locally on your machine. Nothing is uploaded to server.
          </span>
        </div>
      </div>
    </aside>
  );

  return fullscreenEl ? createPortal(modalNode, fullscreenEl) : modalNode;
}
