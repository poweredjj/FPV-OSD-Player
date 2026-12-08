import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { GripHorizontal, X } from 'lucide-react';
import { FIRMWARE_LABELS } from '../osd/fontEngine';
import type { LoadedFontAsset, OsdTimeline, SrtTimeline, VideoInfo } from '../types/osd';

interface InfoModalProps {
  open: boolean;
  onClose: () => void;
  videoInfo: VideoInfo | null;
  osdTimeline: OsdTimeline | null;
  srtTimeline: SrtTimeline | null;
  activeFont: LoadedFontAsset | null;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00.00';
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function formatBitrate(bps: number): string {
  if (!bps || bps <= 0) return 'Unknown';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function InfoModal({
  open,
  onClose,
  videoInfo,
  osdTimeline,
  srtTimeline,
  activeFont,
}: InfoModalProps) {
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
    const onWindowResize = () => {
      setPosition((prev) => {
        if (!prev) return prev;
        const rect = asideRef.current?.getBoundingClientRect();
        const width = rect?.width ?? 420;
        const maxX = Math.max(8, window.innerWidth - Math.min(width, 180));
        const maxY = Math.max(8, window.innerHeight - 52);
        const nextX = Math.max(8 - Math.max(0, width - 180), Math.min(maxX, prev.x));
        const nextY = Math.max(8, Math.min(maxY, prev.y));
        if (nextX === prev.x && nextY === prev.y) return prev;
        return { x: nextX, y: nextY };
      });
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  if (!open || !videoInfo) return null;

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

  const rows: Array<{ label: string; value: string }> = [
    { label: 'File Name', value: videoInfo.fileName },
    { label: 'Resolution', value: `${videoInfo.width || '—'} × ${videoInfo.height || '—'}` },
    { label: 'Frame Rate', value: videoInfo.fps > 0 ? `${videoInfo.fps} fps` : 'Variable / Unknown' },
    { label: 'Bitrate', value: formatBitrate(videoInfo.bitrateBps) },
    { label: 'Duration', value: formatDuration(videoInfo.durationSec) },
    { label: 'Video Codec', value: videoInfo.videoCodec },
    {
      label: 'Audio Track',
      value: videoInfo.hasAudio ? `${videoInfo.audioCodec ?? 'AAC / Audio'}` : 'None',
    },
    { label: 'File Size', value: formatBytes(videoInfo.fileSize) },
    {
      label: 'OSD Stream',
      value: osdTimeline
        ? `${osdTimeline.formatLabel} (${osdTimeline.frames.length} frames, ${osdTimeline.cols}×${osdTimeline.rows})`
        : 'Not loaded',
    },
    {
      label: 'Detected FC',
      value: osdTimeline?.detectedFirmware
        ? FIRMWARE_LABELS[osdTimeline.detectedFirmware]
        : 'Manual / Unspecified',
    },
    {
      label: 'SRT Telemetry',
      value: srtTimeline
        ? `${srtTimeline.cues.length} cues (${srtTimeline.availableFields.length} fields)`
        : 'Not loaded',
    },
    {
      label: 'Active Font',
      value: activeFont
        ? `${activeFont.name} (${activeFont.glyphWidth}×${activeFont.glyphHeight}px)`
        : 'Default',
    },
  ];

  return (
    <aside
      ref={asideRef}
      role="dialog"
      aria-labelledby="info-dialog-title"
      style={position ? { left: `${position.x}px`, top: `${position.y}px` } : undefined}
      className={`fixed z-40 w-[min(460px,calc(100vw-1rem))] max-h-[82vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/15 bg-white/95 dark:bg-[#14181F]/95 text-slate-900 dark:text-slate-100 shadow-2xl backdrop-blur-md ${
        position ? '' : 'right-4 top-16'
      }`}
    >
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
        className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-white/10 shrink-0 cursor-grab active:cursor-grabbing select-none"
      >
        <div className="flex items-center gap-2">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <h2 id="info-dialog-title" className="text-sm font-semibold">
            Media &amp; Telemetry Info
          </h2>
        </div>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
          aria-label="Close info dialog"
          className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="divide-y divide-slate-100 dark:divide-white/5 px-5 py-2 flex-1 overflow-y-auto">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-4 py-2.5 text-xs">
            <span className="text-slate-500 dark:text-slate-400 shrink-0">{row.label}</span>
            <span className="font-mono tabular-nums text-right text-slate-900 dark:text-slate-100 truncate">
              {row.value}
            </span>
          </div>
        ))}
      </div>

      <div className="flex justify-end px-5 py-2.5 border-t border-slate-200 dark:border-white/10 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] hover:bg-slate-100 dark:hover:bg-[#232A36] cursor-pointer"
        >
          Close
        </button>
      </div>
    </aside>
  );
}
