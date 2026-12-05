import {
  FileVideo,
  FileCode2,
  Subtitles,
  Image as ImageIcon,
  RotateCcw,
  Info,
  SlidersHorizontal,
  Film,
  Trash2,
  HeartHandshake,
  Sun,
  Moon,
  SquarePlus,
  Eraser,
  ListVideo,
  Plus,
  Loader2,
} from 'lucide-react';
import { FIRMWARE_LABELS } from '../osd/fontEngine';
import type { FirmwareType, ThemeMode } from '../types/osd';

interface TopBarProps {
  firmware: FirmwareType;
  onFirmwareChange: (fw: FirmwareType) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  hasVideo: boolean;
  canResetFont: boolean;
  osdEnabled: boolean;
  onToggleOsd: () => void;
  srtEnabled: boolean;
  onToggleSrt: () => void;
  addingMask: boolean;
  onToggleAddingMask: () => void;
  showMasks: boolean;
  onToggleShowMasks: () => void;
  maskCount: number;
  onRemoveAllMasks: () => void;
  queueCount: number;
  isBatchRendering: boolean;
  onAddToQueue: () => void;
  onOpenQueue: () => void;
  onOpenMp4: () => void;
  onOpenOsd: () => void;
  onOpenSrt: () => void;
  onLoadFont: () => void;
  onResetFont: () => void;
  onOpenInfo: () => void;
  onOpenOptions: () => void;
  onOpenRender: () => void;
  onResetAll: () => void;
  onOpenCredits: () => void;
}

const FIRMWARE_LIST: FirmwareType[] = [
  'betaflight',
  'inav',
  'ardupilot',
  'kiss',
  'quicksilver',
];

const btnBase =
  'inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

const btnNeutral =
  `${btnBase} border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]`;

const btnToggleActive =
  `${btnBase} border-emerald-500/70 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 font-semibold`;

const btnMaskActive =
  `${btnBase} border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold`;

const btnPrimary =
  `${btnBase} border-amber-600/80 dark:border-amber-500/80 bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400`;

export function TopBar({
  firmware,
  onFirmwareChange,
  theme,
  onToggleTheme,
  hasVideo,
  canResetFont,
  osdEnabled,
  onToggleOsd,
  srtEnabled,
  onToggleSrt,
  addingMask,
  onToggleAddingMask,
  showMasks,
  onToggleShowMasks,
  maskCount,
  onRemoveAllMasks,
  queueCount,
  isBatchRendering,
  onAddToQueue,
  onOpenQueue,
  onOpenMp4,
  onOpenOsd,
  onOpenSrt,
  onLoadFont,
  onResetFont,
  onOpenInfo,
  onOpenOptions,
  onOpenRender,
  onResetAll,
  onOpenCredits,
}: TopBarProps) {
  return (
    <header className="w-full shrink-0 border-b border-slate-200 dark:border-white/10 bg-white/95 dark:bg-[#11151B]/95 backdrop-blur-sm px-3 py-2 z-20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Brand & Firmware Selector */}
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            FPV OSD Player
          </span>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          <label className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              FC App
            </span>
            <select
              aria-label="Flight controller firmware"
              value={firmware}
              onChange={(e) => onFirmwareChange(e.target.value as FirmwareType)}
              className="px-2 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] text-slate-800 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer"
            >
              {FIRMWARE_LIST.map((fw) => (
                <option key={fw} value={fw}>
                  {FIRMWARE_LABELS[fw]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Center / Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={onOpenMp4} className={btnPrimary}>
            <FileVideo className="w-3.5 h-3.5" />
            <span>Open MP4 file</span>
          </button>

          <button type="button" onClick={onOpenOsd} className={btnNeutral}>
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Open OSD file</span>
          </button>

          <button type="button" onClick={onOpenSrt} className={btnNeutral}>
            <Subtitles className="w-3.5 h-3.5" />
            <span>Open SRT file</span>
          </button>

          <button type="button" onClick={onLoadFont} className={btnNeutral}>
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Load font file</span>
          </button>

          <button
            type="button"
            onClick={onResetFont}
            disabled={!canResetFont}
            title="Restore built-in SNEAKY_FPV Europa (1080p Regular) default font"
            className={btnNeutral}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>reset to default font</span>
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

          {/* OSD & SRT Visibility Toggles */}
          <button
            type="button"
            aria-pressed={osdEnabled}
            onClick={onToggleOsd}
            title="Toggle OSD overlay visibility during playback and render"
            className={osdEnabled ? btnToggleActive : btnNeutral}
          >
            <span>osd</span>
          </button>

          <button
            type="button"
            aria-pressed={srtEnabled}
            onClick={onToggleSrt}
            title="Toggle SRT telemetry visibility during playback and render"
            className={srtEnabled ? btnToggleActive : btnNeutral}
          >
            <span>srt</span>
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

          {/* OSD Mask Controls */}
          <button
            type="button"
            disabled={!hasVideo}
            aria-pressed={addingMask}
            onClick={onToggleAddingMask}
            title="Draw a rectangular mask over the video to hide overlapping OSD glyphs"
            className={addingMask ? btnMaskActive : btnNeutral}
          >
            <SquarePlus className="w-3.5 h-3.5" />
            <span>add mask</span>
          </button>

          <label className="inline-flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 cursor-pointer select-none whitespace-nowrap shrink-0">
            <input
              type="checkbox"
              checked={showMasks}
              onChange={onToggleShowMasks}
              className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500"
            />
            <span>show masks</span>
          </label>

          <button
            type="button"
            disabled={maskCount === 0}
            onClick={onRemoveAllMasks}
            title="Delete all OSD masks"
            className={btnNeutral}
          >
            <Eraser className="w-3.5 h-3.5" />
            <span>remove all masks</span>
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={onOpenInfo}
            disabled={!hasVideo}
            className={btnNeutral}
          >
            <Info className="w-3.5 h-3.5" />
            <span>info</span>
          </button>

          <button type="button" onClick={onOpenOptions} className={btnNeutral}>
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>OSD options</span>
          </button>

          <button
            type="button"
            onClick={onOpenRender}
            disabled={!hasVideo}
            className={btnNeutral}
          >
            <Film className="w-3.5 h-3.5" />
            <span>render video</span>
          </button>

          {/* Batch Queue Group */}
          <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F]">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
              queue
            </span>
            <button
              type="button"
              disabled={!hasVideo}
              onClick={onAddToQueue}
              title="Add current video and settings snapshot to render queue"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3 h-3" />
              <span>add</span>
            </button>
            <button
              type="button"
              onClick={onOpenQueue}
              title="Open floating render queue window"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] cursor-pointer whitespace-nowrap"
            >
              {isBatchRendering ? (
                <Loader2 className="w-3 h-3 text-amber-500 animate-spin" />
              ) : (
                <ListVideo className="w-3 h-3" />
              )}
              <span>view{queueCount > 0 ? ` (${queueCount})` : ''}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onResetAll}
            title="Clear all loaded files and reset all saved app & font settings"
            className={btnNeutral}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>reset</span>
          </button>

          <button type="button" onClick={onOpenCredits} className={btnNeutral}>
            <HeartHandshake className="w-3.5 h-3.5" />
            <span>credits</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className={`${btnNeutral} px-2`}
          >
            {theme === 'dark' ? (
              <Sun className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-slate-700" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
