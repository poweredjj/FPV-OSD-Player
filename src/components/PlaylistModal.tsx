import { useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Film, GripHorizontal, ListVideo, Loader2, Play, Trash2, X } from 'lucide-react';
import { extractDroppedFiles } from '../utils/droppedFiles';
import type { PlaylistItem } from '../types/osd';

interface PlaylistModalProps {
  open: boolean;
  onClose: () => void;
  items: PlaylistItem[];
  activeItemId: string | null;
  onSelectItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onClearPlaylist: () => void;
  onFilesDropped?: (
    files: FileList | File[],
    meta?: { hadDirectory?: boolean; directoryBlocked?: boolean }
  ) => void;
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

export function PlaylistModal({
  open,
  onClose,
  items,
  activeItemId,
  onSelectItem,
  onRemoveItem,
  onClearPlaylist,
  onFilesDropped,
}: PlaylistModalProps) {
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

  if (!open) return null;

  const totalDurationSec = items.reduce(
    (acc, it) => acc + (it.videoInfo?.durationSec && it.videoInfo.durationSec > 0 ? it.videoInfo.durationSec : 0),
    0
  );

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

  const handleDrop = (e: DragEvent<HTMLElement>) => {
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

  return (
    <aside
      ref={asideRef}
      role="dialog"
      aria-label="Playlist"
      onDragOver={(e) => {
        if (onFilesDropped) {
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'copy';
          }
        }
      }}
      onDrop={handleDrop}
      style={position ? { left: `${position.x}px`, top: `${position.y}px` } : undefined}
      className={`fixed z-40 w-fit max-w-[80vw] max-h-[84vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/98 dark:bg-[#14181F]/98 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md ${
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

      {/* Playlist Items */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-2.5">
        {items.length === 0 ? (
          <div className="py-6 px-4 max-w-md text-center text-xs text-slate-500 dark:text-slate-400">
            Playlist is empty. Drag & drop video files or folders (along with matching .osd or .srt
            files) to build an alphabetically sorted playback playlist.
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
            const osdSourceTag =
              item.osdTimeline?.source === 'embedded-mp4' ? 'metadata' : 'file';
            const hasSrt = Boolean(item.srtTimeline);
            const srtSourceTag =
              item.srtTimeline?.source === 'embedded-mp4' ? 'metadata' : 'file';

            return (
              <div
                key={item.id}
                onClick={() => onSelectItem(item.id)}
                className={`rounded-md border p-3 flex items-center gap-3 cursor-pointer transition-colors ${
                  isActive
                    ? 'border-amber-500/80 bg-amber-500/10 dark:bg-amber-500/12'
                    : 'border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-[#1A2029]/90 hover:bg-slate-100/90 dark:hover:bg-[#212834]'
                }`}
              >
                {/* Left Preview Thumbnail (first frame) */}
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

                {/* Metadata & Telemetry Annotations */}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.file.name}
                    </span>
                    {isActive && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500 text-slate-950 shrink-0 leading-none">
                        Active
                      </span>
                    )}
                  </div>

                  {/* Duration, Resolution, FPS */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                    <span>Duration: {durLabel}</span>
                    <span>Resolution: {resLabel}</span>
                    <span>FPS: {fpsLabel}</span>
                  </div>

                  {/* OSD & SRT Status Annotations */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                    <span
                      className={`px-1.5 py-0.5 rounded border leading-tight ${
                        hasOsd
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      OSD: {hasOsd ? `Loaded (${osdSourceTag})` : 'None'}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border leading-tight ${
                        hasSrt
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300/70 dark:border-white/10 bg-slate-200/50 dark:bg-white/5 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      SRT: {hasSrt ? `Loaded (${srtSourceTag})` : 'None'}
                    </span>
                  </div>
                </div>

                {/* Right Actions: Play & Remove */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectItem(item.id);
                    }}
                    title="Play this video"
                    aria-label={`Play ${item.file.name}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    <span>Play</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item.id);
                    }}
                    aria-label={`Remove ${item.file.name} from playlist`}
                    title="Remove from playlist"
                    className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-200/70 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-6 px-4 py-3 border-t border-slate-200 dark:border-white/10 shrink-0">
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
          {items.length} {items.length === 1 ? 'video' : 'videos'}
          {totalDurationSec > 0 ? ` · Total ${formatDuration(totalDurationSec)}` : ''}
        </div>

        <button
          type="button"
          disabled={items.length === 0}
          onClick={onClearPlaylist}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/15 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Clear playlist</span>
        </button>
      </div>
    </aside>
  );
}
