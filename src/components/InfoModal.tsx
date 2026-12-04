import { X } from 'lucide-react';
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
  if (!open || !videoInfo) return null;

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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="info-dialog-title"
        className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10">
          <h2 id="info-dialog-title" className="text-sm font-semibold">
            Media & Telemetry Info
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close info dialog"
            className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-white/5 px-5 py-2 max-h-[75vh] overflow-y-auto">
          {rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-4 py-2.5 text-xs">
              <span className="text-slate-500 dark:text-slate-400 shrink-0">{row.label}</span>
              <span className="font-mono tabular-nums text-right text-slate-900 dark:text-slate-100 truncate">
                {row.value}
              </span>
            </div>
          ))}
        </div>

        <div className="flex justify-end px-5 py-3 border-t border-slate-200 dark:border-white/10">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] hover:bg-slate-100 dark:hover:bg-[#232A36] cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
