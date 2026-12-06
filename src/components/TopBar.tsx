import {
  ClipboardList,
  Drama,
  Eraser,
  FileCode2,
  FileVideo,
  FolderOpen,
  HeartHandshake,
  Image as ImageIcon,
  Info,
  ListVideo,
  Loader2,
  Moon,
  Plus,
  Ratio,
  Save,
  SlidersHorizontal,
  SquarePlus,
  Subtitles,
  Sun,
  Trash2,
} from 'lucide-react';
import type { PlayerAspectRatio, ThemeMode } from '../types/osd';

interface TopBarProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  playerMode: boolean;
  onTogglePlayerMode: () => void;
  aspectRatio: PlayerAspectRatio;
  onChangeAspectRatio: (ratio: PlayerAspectRatio) => void;
  playlistCount: number;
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
  queueCount: number;
  isBatchRendering: boolean;
  onAddToQueue: () => void;
  onOpenQueue: () => void;
  onOpenMp4: () => void;
  onOpenFolder: () => void;
  onOpenOsd: () => void;
  onOpenSrt: () => void;
  onLoadFont: () => void;
  onOpenInfo: () => void;
  onOpenOptions: () => void;
  onResetAll: () => void;
  onOpenCredits: () => void;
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
  playerMode,
  onTogglePlayerMode,
  aspectRatio,
  onChangeAspectRatio,
  playlistCount,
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
  queueCount,
  isBatchRendering,
  onAddToQueue,
  onOpenQueue,
  onOpenMp4,
  onOpenFolder,
  onOpenOsd,
  onOpenSrt,
  onLoadFont,
  onOpenInfo,
  onOpenOptions,
  onResetAll,
  onOpenCredits,
}: TopBarProps) {
  return (
    <header className="w-full shrink-0 border-b border-slate-200 dark:border-white/10 bg-white/95 dark:bg-[#11151B]/95 backdrop-blur-sm px-3 py-2 z-20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Brand & Player Mode Switch */}
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            FPV OSD Player
          </span>

          <button
            type="button"
            role="switch"
            aria-checked={playerMode}
            onClick={onTogglePlayerMode}
            title="Switch between editor mode (masks & render queue) and continuous playlist player mode"
            className={`inline-flex items-center gap-2 px-2 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer ${
              playerMode
                ? 'border-orange-500/70 bg-orange-500/12 text-orange-700 dark:text-orange-300'
                : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]'
            }`}
          >
            <span className={playerMode ? 'font-semibold' : ''}>player mode</span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-3.5 w-7 shrink-0 items-center rounded-full border transition-colors duration-150 ${
                playerMode
                  ? 'bg-orange-500 border-orange-400'
                  : 'bg-neutral-950 border-orange-500/35'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-2.5 w-2.5 rounded-full transition-transform duration-150 ${
                  playerMode
                    ? 'translate-x-[15px] bg-neutral-950'
                    : 'translate-x-[2px] bg-neutral-400'
                }`}
              />
            </span>
          </button>
        </div>

        {/* Center / Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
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

              {playerMode && (
                <button
                  type="button"
                  onClick={onOpenFolder}
                  title="Select a folder to load all its MP4, OSD, SRT, and PNG files into the playlist"
                  className={groupBtnNeutral}
                >
                  <FolderOpen className="w-3 h-3 shrink-0" />
                  <span>folder</span>
                </button>
              )}
            </div>
          </div>

          {playerMode && (
            <button
              type="button"
              onClick={onOpenPlaylist}
              title="Open floating playlist window"
              className={btnNeutral}
            >
              <ListVideo className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span>playlist{playlistCount > 0 ? ` (${playlistCount})` : ''}</span>
            </button>
          )}

          <button type="button" onClick={onOpenOptions} className={`${btnNeutral} py-1`}>
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="flex flex-col items-start leading-[1.05] text-[11px]">
              <span>OSD</span>
              <span>options</span>
            </span>
          </button>

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

          {/* OSD & SRT Visibility Toggles (label above switch pill) */}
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
            className="inline-flex flex-col items-center justify-center gap-0.5 px-1.5 py-0.5 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]"
          >
            <span
              className={`leading-none ${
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
            className="inline-flex flex-col items-center justify-center gap-0.5 px-1.5 py-0.5 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border-slate-200 dark:border-white/10 bg-white dark:bg-[#1A2029] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232A36]"
          >
            <span
              className={`leading-none ${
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

          {playerMode ? (
            <>
              <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

              {/* Aspect Ratio Controls */}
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
                        title={`Display video with ${ratio} aspect ratio`}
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
            </>
          ) : (
            <>
              <div className="h-4 w-px bg-slate-200 dark:bg-white/10 shrink-0" aria-hidden="true" />

              {/* OSD Mask Controls */}
              <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
                <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
                  <Drama className="w-3 h-3 shrink-0" />
                  <span>masks</span>
                </span>
                <div className="inline-flex flex-nowrap items-center gap-1">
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
            </>
          )}

          <div className="h-4 w-px bg-slate-200 dark:bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={onOpenInfo}
            disabled={!hasVideo}
            className={`${btnNeutral} py-1`}
          >
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span className="flex flex-col items-start leading-[1.05] text-[11px]">
              <span>video</span>
              <span>info</span>
            </span>
          </button>

          {!playerMode && (
            /* Batch Queue Group */
            <div className="inline-flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#14181F] shrink-0 whitespace-nowrap">
              <span className="inline-flex items-center justify-center gap-1 text-[10px] leading-none font-medium text-slate-500 dark:text-slate-400 px-1 whitespace-nowrap">
                <ClipboardList className="w-3 h-3 shrink-0" />
                <span>render queue</span>
              </span>
              <div className="inline-flex flex-nowrap items-center gap-1">
                <button
                  type="button"
                  disabled={!hasVideo}
                  onClick={onAddToQueue}
                  title="Add current video and settings snapshot to render queue"
                  className={groupBtnNeutral}
                >
                  <Plus className="w-3 h-3" />
                  <span>add</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenQueue}
                  title="Open floating render queue window"
                  className={groupBtnNeutral}
                >
                  {isBatchRendering ? (
                    <Loader2 className="w-3 h-3 text-amber-500 animate-spin" />
                  ) : (
                    <ListVideo className="w-3 h-3" />
                  )}
                  <span>view{queueCount > 0 ? ` (${queueCount})` : ''}</span>
                </button>
              </div>
            </div>
          )}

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
