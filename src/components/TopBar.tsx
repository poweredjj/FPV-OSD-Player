import {
  Cpu,
  Drama,
  Eraser,
  FileCode2,
  FileVideo,
  HeartHandshake,
  Image as ImageIcon,
  Info,
  Keyboard,
  ListVideo,
  Loader2,
  Moon,
  Ratio,
  RotateCcw,
  Save,
  Scissors,
  SlidersHorizontal,
  SquarePlus,
  Subtitles,
  Sun,
  Trash2,
} from 'lucide-react';
import type { PlaybackEngine, PlayerAspectRatio, ThemeMode } from '../types/osd';

interface TopBarProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  aspectRatio: PlayerAspectRatio;
  onChangeAspectRatio: (ratio: PlayerAspectRatio) => void;
  playbackEngine: PlaybackEngine;
  onChangePlaybackEngine: (engine: PlaybackEngine) => void;
  playlistCount: number;
  isBatchRendering: boolean;
  onOpenPlaylist: () => void;
  hasVideo: boolean;
  hasOsd: boolean;
  hasSrt: boolean;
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
  onOpenMp4: () => void;
  onOpenOsd: () => void;
  onOpenSrt: () => void;
  onLoadFont: () => void;
  onOpenInfo: () => void;
  onOpenOptions: () => void;
  onResetAll: () => void;
  onOpenCredits: () => void;
  onOpenShortcuts: () => void;
  clipStartActive: boolean;
  clipEndActive: boolean;
  onSetClipStart: () => void;
  onSetClipEnd: () => void;
  onResetClip: () => void;
}

const btnBase =
  'inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

const btnNeutral =
  `${btnBase} border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]`;

const groupBtnBase =
  'inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

const groupBtnNeutral =
  `${groupBtnBase} border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]`;

const groupBtnPrimary =
  `${groupBtnBase} border-amber-600/80 dark:border-amber-500/80 bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400`;

export function TopBar({
  theme,
  onToggleTheme,
  aspectRatio,
  onChangeAspectRatio,
  playbackEngine,
  onChangePlaybackEngine,
  playlistCount,
  isBatchRendering,
  onOpenPlaylist,
  hasVideo,
  hasOsd,
  hasSrt,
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
  onOpenMp4,
  onOpenOsd,
  onOpenSrt,
  onLoadFont,
  onOpenInfo,
  onOpenOptions,
  onResetAll,
  onOpenCredits,
  onOpenShortcuts,
  clipStartActive,
  clipEndActive,
  onSetClipStart,
  onSetClipEnd,
  onResetClip,
}: TopBarProps) {
  return (
    <header className="w-full shrink-0 border-b border-slate-200 dark:border-white/10 bg-white/95 dark:bg-[#11151B]/95 backdrop-blur-sm px-3 py-2 z-20">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="inline-flex items-stretch gap-2 shrink-0">
          <div className="inline-flex flex-col items-start justify-between shrink-0">
            <span className="text-sm font-bold tracking-tight leading-none text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 pt-0.5">
              FPV OSD Player
            </span>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className={`${groupBtnNeutral} py-0.5 px-1.5 text-[11px]`}
            >
              {theme === 'dark' ? (
                <Sun className="w-3 h-3 text-amber-400" />
              ) : (
                <Moon className="w-3 h-3 text-slate-700" />
              )}
            </button>
          </div>
          <div className="inline-flex flex-col gap-1 shrink-0">
            <button
              type="button"
              onClick={onOpenPlaylist}
              title="Open floating playlist & render window"
              className={`${groupBtnNeutral} py-0.5 text-[11px] justify-start`}
            >
              {isBatchRendering ? (
                <Loader2 className="w-3 h-3 text-amber-500 animate-spin shrink-0" />
              ) : (
                <ListVideo className="w-3 h-3 text-amber-500 shrink-0" />
              )}
              <span>playlist{playlistCount > 0 ? ` (${playlistCount})` : ''}</span>
            </button>

            <button
              type="button"
              onClick={onOpenOptions}
              className={`${groupBtnNeutral} py-0.5 text-[11px] justify-start`}
            >
              <SlidersHorizontal className="w-3 h-3 shrink-0" />
              <span>OSD options</span>
            </button>
          </div>
        </div>

          {/* Load File Group */}
          <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
            <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
              <Save className="w-3 h-3 shrink-0" />
              <span>load file</span>
            </span>
            <div className="inline-flex flex-nowrap items-center gap-1">
              <button type="button" onClick={onOpenMp4} className={groupBtnPrimary}>
                <FileVideo className="w-3 h-3" />
                <span>MP4</span>
              </button>

              <button type="button" onClick={onOpenOsd} className={groupBtnNeutral}>
                <FileCode2 className="w-3 h-3" />
                <span>OSD</span>
              </button>

              <button type="button" onClick={onOpenSrt} className={groupBtnNeutral}>
                <Subtitles className="w-3 h-3" />
                <span>SRT</span>
              </button>

              <button type="button" onClick={onLoadFont} className={`${groupBtnNeutral} py-0.5`}>
                <ImageIcon className="w-3 h-3 shrink-0" />
                <span className="flex flex-col items-center leading-[1.0]">
                  <span className="text-[11px] font-medium">PNG</span>
                  <span className="text-[9px] text-slate-500 dark:text-slate-400">(font)</span>
                </span>
              </button>
            </div>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          {/* OSD & SRT Visibility Toggles */}
          <div className="inline-flex flex-col gap-1 shrink-0">
            <button
              type="button"
              role="switch"
              disabled={!hasOsd}
              aria-checked={hasOsd && osdEnabled}
              onClick={onToggleOsd}
              title={
                hasOsd
                  ? 'Toggle OSD overlay visibility during playback and render'
                  : 'Load an OSD file or MP4 with embedded OSD to enable'
              }
              className="inline-flex items-center justify-between gap-1.5 px-1.5 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]"
            >
              <span
                className={`w-5 text-left leading-none ${
                  hasOsd && osdEnabled ? 'font-semibold text-orange-600 dark:text-orange-400' : ''
                }`}
              >
                osd
              </span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-3.5 w-7 shrink-0 items-center rounded-full border transition-colors duration-150 ${
                  hasOsd && osdEnabled
                    ? 'bg-orange-500 border-orange-400'
                    : 'bg-neutral-950 border-orange-500/35'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-2.5 w-2.5 rounded-full transition-transform duration-150 ${
                    hasOsd && osdEnabled
                      ? 'translate-x-[15px] bg-neutral-950'
                      : 'translate-x-[2px] bg-neutral-400'
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              disabled={!hasSrt}
              aria-checked={hasSrt && srtEnabled}
              onClick={onToggleSrt}
              title={
                hasSrt
                  ? 'Toggle SRT telemetry visibility during playback and render'
                  : 'Load an SRT file or MP4 with embedded SRT to enable'
              }
              className="inline-flex items-center justify-between gap-1.5 px-1.5 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]"
            >
              <span
                className={`w-5 text-left leading-none ${
                  hasSrt && srtEnabled ? 'font-semibold text-orange-600 dark:text-orange-400' : ''
                }`}
              >
                srt
              </span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-3.5 w-7 shrink-0 items-center rounded-full border transition-colors duration-150 ${
                  hasSrt && srtEnabled
                    ? 'bg-orange-500 border-orange-400'
                    : 'bg-neutral-950 border-orange-500/35'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-2.5 w-2.5 rounded-full transition-transform duration-150 ${
                    hasSrt && srtEnabled
                      ? 'translate-x-[15px] bg-neutral-950'
                      : 'translate-x-[2px] bg-neutral-400'
                  }`}
                />
              </span>
            </button>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          {/* Aspect Ratio Controls (per active video) */}
          <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
            <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
              <Ratio className="w-3 h-3 shrink-0" />
              <span>aspect ratio</span>
            </span>
            <div className="inline-flex flex-nowrap items-center gap-1">
              {(['native', '4:3', '16:9'] as const).map((ratio) => {
                const active = aspectRatio === ratio;
                return (
                  <button
                    key={ratio}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChangeAspectRatio(ratio)}
                    title={`Set current video aspect ratio to ${ratio}`}
                    className={`inline-flex items-center px-2 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold'
                        : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
                    }`}
                  >
                    {ratio}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          {/* Playback Engine Selector */}
          <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
            <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
              <Cpu className="w-3 h-3 shrink-0" />
              <span>playback engine</span>
            </span>
            <div className="inline-flex flex-nowrap items-center gap-1">
              {(
                [
                  {
                    id: 'webcodecs-single',
                    label: '1f',
                    sublabel: 'no-flicker',
                    summary:
                      'WebCodecs (1 frame): keeps at most 1 frame in flight to avoid GPU flicker. Full 60 fps on modern GPUs; may stutter on heavy 4K or >1×.',
                  },
                  {
                    id: 'webcodecs-buffered',
                    label: 'buf',
                    sublabel: 'preload',
                    summary:
                      'WebCodecs (buffered): pre-decodes up to 16 frames for heavy files, B-frames, or >1× speed, but may flicker on some HEVC/GPU drivers.',
                  },
                  {
                    id: 'native',
                    label: 'native',
                    sublabel: 'fallback',
                    summary:
                      'Browser <video> player: bypasses WebCodecs queue bugs (no flicker), though it may drop some frames and handles fewer broken FPV files.',
                  },
                ] as const
              ).map((opt) => {
                const active = playbackEngine === opt.id;
                return (
                  <div key={opt.id} className="relative group">
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangePlaybackEngine(opt.id)}
                      aria-description={opt.summary}
                      className={`inline-flex flex-col items-center justify-center leading-[1.0] px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold'
                          : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span
                        className={`text-[9px] font-normal ${
                          active
                            ? 'text-amber-700/80 dark:text-amber-300/80'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {opt.sublabel}
                      </span>
                    </button>
                    <div
                      role="tooltip"
                      className="pointer-events-none absolute left-1/2 top-full z-50 mt-2 w-56 -translate-x-1/2 whitespace-normal rounded-md border border-slate-200 dark:border-white/15 bg-white dark:bg-[#181D25] px-2.5 py-1.5 text-[11px] leading-snug text-slate-700 dark:text-slate-200 shadow-lg opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
                    >
                      {opt.summary}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          {/* Clip In/Out Marker Controls (per active video) */}
          <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
            <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
              <Scissors className="w-3 h-3 shrink-0" />
              <span>clip</span>
            </span>
            <div className="inline-flex flex-nowrap items-center gap-1">
              <button
                type="button"
                disabled={!hasVideo}
                aria-pressed={clipStartActive}
                onClick={onSetClipStart}
                title="Set clip start marker at current playback position (Q)"
                className={`inline-flex items-center px-2 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  clipStartActive
                    ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
                }`}
              >
                start
              </button>
              <button
                type="button"
                disabled={!hasVideo}
                aria-pressed={clipEndActive}
                onClick={onSetClipEnd}
                title="Set clip end marker at current playback position (W)"
                className={`inline-flex items-center px-2 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  clipEndActive
                    ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
                }`}
              >
                end
              </button>
              <button
                type="button"
                disabled={!hasVideo || (!clipStartActive && !clipEndActive)}
                onClick={onResetClip}
                aria-label="Reset clip markers"
                title="Reset clip markers to full video"
                className={`${groupBtnNeutral} px-1.5`}
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          {/* OSD Mask Controls */}
          <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
            <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
              <Drama className="w-3 h-3 shrink-0" />
              <span>masks</span>
            </span>
            <div className="inline-flex flex-nowrap items-center gap-1">
              <label className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded border border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36] cursor-pointer select-none whitespace-nowrap shrink-0">
                <input
                  type="checkbox"
                  checked={showMasks}
                  onChange={onToggleShowMasks}
                  className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500"
                />
                <span>show</span>
              </label>

              <button
                type="button"
                disabled={!hasVideo}
                aria-pressed={addingMask}
                onClick={onToggleAddingMask}
                title="Draw a rectangular mask over the video to hide overlapping OSD glyphs"
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  addingMask
                    ? 'border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
                }`}
              >
                <SquarePlus className="w-3 h-3" />
                <span>add</span>
              </button>

              <button
                type="button"
                disabled={maskCount === 0}
                onClick={onRemoveAllMasks}
                title="Delete all OSD masks"
                className={groupBtnNeutral}
              >
                <Eraser className="w-3 h-3" />
                <span>remove all</span>
              </button>
            </div>
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

          <div className="inline-flex flex-col gap-1 shrink-0">
            <button
              type="button"
              onClick={onOpenInfo}
              disabled={!hasVideo}
              className={`${groupBtnNeutral} py-0.5 text-[11px] justify-start`}
            >
              <Info className="w-3 h-3 shrink-0" />
              <span>video info</span>
            </button>

            <button
              type="button"
              onClick={onResetAll}
              title="Clear all loaded files and reset all saved app & font settings"
              className={`${groupBtnNeutral} py-0.5 text-[11px] justify-start`}
            >
              <Trash2 className="w-3 h-3 shrink-0" />
              <span>reset</span>
            </button>
          </div>

          <div className="inline-flex flex-col gap-1 shrink-0">
            <button
              type="button"
              onClick={onOpenShortcuts}
              className={`${groupBtnNeutral} py-0.5 text-[11px] justify-start`}
            >
              <Keyboard className="w-3 h-3 shrink-0" />
              <span>shortcuts</span>
            </button>

            <button
              type="button"
              onClick={onOpenCredits}
              className={`${groupBtnNeutral} py-0.5 text-[11px] justify-start`}
            >
              <HeartHandshake className="w-3 h-3 shrink-0" />
              <span>credits</span>
            </button>
          </div>
      </div>
    </header>
  );
}
