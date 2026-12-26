import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ChevronDown, GripVertical, Moon, Sun, X } from 'lucide-react';
import {
  BUILTIN_FONT_PRESETS,
  FIRMWARE_LABELS,
  FONT_RESOLUTIONS,
  getSupportedFontResolutions,
  resolveEffectiveFontResolution,
} from '../osd/fontEngine';
import { drawSrtFieldPreviewIcon, hasSrtFieldIcon } from '../osd/osdRenderer';
import { extractDroppedFiles } from '../utils/droppedFiles';
import type {
  FirmwareType,
  FontPresetId,
  FontResolution,
  LoadedFontAsset,
  OsdOptions,
  SrtTimeline,
} from '../types/osd';

interface OsdOptionsModalProps {
  open: boolean;
  onClose: () => void;
  options: OsdOptions;
  onChange: (next: OsdOptions) => void;
  firmware: FirmwareType;
  onFirmwareChange: (fw: FirmwareType) => void;
  activeFont: LoadedFontAsset | null;
  hasCustomFont: boolean;
  onResetCustomFont: () => void;
  onResetFont: () => void;
  srtTimeline: SrtTimeline | null;
  onFilesDropped?: (
    files: File[],
    meta?: { hadDirectory?: boolean; directoryBlocked?: boolean }
  ) => void;
}

const FIRMWARE_LIST: FirmwareType[] = [
  'betaflight',
  'inav',
  'ardupilot',
  'kiss',
  'quicksilver',
];

function SrtFieldIconSwatch({ field }: { field: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasIcon = hasSrtFieldIcon(field);

  useEffect(() => {
    if (!hasIcon) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = 28;
    const cssH = 22;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSrtFieldPreviewIcon(ctx, field, cssW, cssH);
  }, [field, hasIcon]);

  if (!hasIcon) {
    return <span className="w-7 h-[22px] shrink-0" aria-hidden="true" />;
  }

  return (
    <span className="w-7 h-[22px] shrink-0 rounded bg-[#0B0D10]/85 border border-white/10 inline-flex items-center justify-center">
      <canvas ref={canvasRef} className="w-7 h-[22px] block" />
    </span>
  );
}

export function OsdOptionsModal({
  open,
  onClose,
  options,
  onChange,
  firmware,
  onFirmwareChange,
  activeFont,
  hasCustomFont,
  onResetCustomFont,
  onResetFont,
  srtTimeline,
  onFilesDropped,
}: OsdOptionsModalProps) {
  const [shouldRender, setShouldRender] = useState(open);
  const [slideIn, setSlideIn] = useState(open);
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const [showHighRes, setShowHighRes] = useState(true);
  const [showLowRes, setShowLowRes] = useState(true);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [draggedSrtIdx, setDraggedSrtIdx] = useState<number | null>(null);
  const [srtDropTarget, setSrtDropTarget] = useState<{
    index: number;
    pos: 'before' | 'after';
  } | null>(null);
  const dragDepthRef = useRef(0);
  const draggedSrtIdxRef = useRef<number | null>(null);
  const fontMenuRef = useRef<HTMLDivElement | null>(null);
  const fontListRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    if (open) {
      setShouldRender(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setSlideIn(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    } else {
      setFontMenuOpen(false);
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      setSlideIn(false);
      const t = window.setTimeout(() => setShouldRender(false), 220);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  useEffect(() => {
    if (!fontMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (fontMenuRef.current && !fontMenuRef.current.contains(e.target as Node)) {
        setFontMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [fontMenuOpen]);

  useEffect(() => {
    if (!fontMenuOpen || !fontListRef.current) return;
    const activeEl = fontListRef.current.querySelector<HTMLElement>(
      `[data-font-id="${options.fontPreset}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [fontMenuOpen, options.fontPreset]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (fontMenuOpen) {
          setFontMenuOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fontMenuOpen, onClose, open]);

  if (!shouldRender) return null;

  const update = (patch: Partial<OsdOptions>) => {
    onChange({ ...options, ...patch });
  };

  const toggleSrtField = (field: string) => {
    const lower = field.toLowerCase();
    const exists = options.hiddenSrtFields.some((f) => f.toLowerCase() === lower);
    const nextHidden = exists
      ? options.hiddenSrtFields.filter((f) => f.toLowerCase() !== lower)
      : [...options.hiddenSrtFields, field];
    update({ hiddenSrtFields: nextHidden });
  };

  const baseSrtFields = srtTimeline?.availableFields ?? [
    'Signal',
    'CH',
    'FlightTime',
    'SBat',
    'VBat',
    'GBat',
    'Delay',
    'Bitrate',
    'Distance',
    'STYMode',
    'AirTemp',
    'GndTemp',
  ];

  const customSrtOrder = options.srtFieldOrder ?? [];
  const allSrtFields =
    customSrtOrder.length > 0
      ? (() => {
          const rankMap = new Map<string, number>();
          customSrtOrder.forEach((f, idx) => {
            const lower = f.toLowerCase();
            if (!rankMap.has(lower)) rankMap.set(lower, idx);
          });
          const origIdxMap = new Map<string, number>();
          baseSrtFields.forEach((f, idx) => origIdxMap.set(f.toLowerCase(), idx));
          return [...baseSrtFields].sort((a, b) => {
            const ra = rankMap.get(a.toLowerCase());
            const rb = rankMap.get(b.toLowerCase());
            if (ra !== undefined && rb !== undefined) return ra - rb;
            if (ra !== undefined) return -1;
            if (rb !== undefined) return 1;
            return (origIdxMap.get(a.toLowerCase()) ?? 0) - (origIdxMap.get(b.toLowerCase()) ?? 0);
          });
        })()
      : baseSrtFields;

  const reorderSrtField = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    if (fromIndex >= allSrtFields.length || toIndex >= allSrtFields.length) return;
    const reorderedVisible = [...allSrtFields];
    const [moved] = reorderedVisible.splice(fromIndex, 1);
    reorderedVisible.splice(toIndex, 0, moved);
    const visibleLower = new Set(reorderedVisible.map((f) => f.toLowerCase()));
    const preservedExtra = customSrtOrder.filter((f) => !visibleLower.has(f.toLowerCase()));
    update({ srtFieldOrder: [...reorderedVisible, ...preservedExtra] });
  };

  const isInternalSrtReorderDrag = (e: DragEvent<HTMLElement>): boolean => {
    if (draggedSrtIdxRef.current !== null) return true;
    const types = e.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes('application/x-fpv-srt-field-reorder'));
  };

  const hasDraggedFiles = (e: DragEvent<HTMLDivElement>) =>
    !isInternalSrtReorderDrag(e) &&
    Array.from(e.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!open || !onFilesDropped || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!open || !onFilesDropped || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!open || !onFilesDropped) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!open || !onFilesDropped) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const nativeDt = e.nativeEvent.dataTransfer ?? e.dataTransfer;
    void extractDroppedFiles(nativeDt, true).then((res) => {
      if (res.files.length > 0 || res.hadDirectory || res.directoryBlocked) {
        onFilesDropped(res.files, {
          hadDirectory: res.hadDirectory,
          directoryBlocked: res.directoryBlocked,
        });
      }
    });
  };

  return (
    <div
      onPointerDown={(e) => {
        if (open && e.target === e.currentTarget) {
          onClose();
        }
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`fixed inset-0 z-50 flex justify-end ${
        open ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
    >
      <div
        role="dialog"
        aria-modal="false"
        aria-labelledby="osd-options-title"
        className={`pointer-events-auto h-full w-full md:w-[30%] md:max-w-[30vw] min-w-0 flex flex-col border-l border-slate-300/60 dark:border-white/15 bg-white/40 dark:bg-[#14181F]/40 backdrop-blur-[2px] text-slate-900 dark:text-slate-100 shadow-2xl transform transition-transform duration-200 ease-out ${
          slideIn ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/70 dark:border-white/15 shrink-0">
          <h2
            id="osd-options-title"
            className="text-sm font-semibold drop-shadow-[0_1px_2px_rgba(255,255,255,0.6)] dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]"
          >
            OSD Options
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close OSD options"
            className="p-1 rounded-md text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white bg-white/50 dark:bg-black/30 hover:bg-white/80 dark:hover:bg-black/50 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 flex-1 overflow-y-auto">
          {/* FC App Selection */}
          <section className="space-y-1.5">
            <label
              htmlFor="options-fc-app-select"
              className="block text-xs font-semibold text-slate-900 dark:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
            >
              FC App
            </label>
            <select
              id="options-fc-app-select"
              value={firmware}
              onChange={(e) => onFirmwareChange(e.target.value as FirmwareType)}
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-300/80 dark:border-white/15 bg-white/80 dark:bg-[#1A2029]/80 text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              {FIRMWARE_LIST.map((fw) => (
                <option key={fw} value={fw}>
                  {FIRMWARE_LABELS[fw]}
                </option>
              ))}
            </select>
          </section>

          <div className="border-t border-slate-300/50 dark:border-white/10" />

          {/* Font Selection */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="builtin-font-select"
                className="text-xs font-semibold text-slate-900 dark:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
              >
                Font
              </label>
              <div className="flex items-center gap-1.5 min-w-0">
                {hasCustomFont && activeFont && (
                  <button
                    type="button"
                    onClick={onResetCustomFont}
                    className="text-xs font-medium text-amber-600 dark:text-amber-400 hover:underline cursor-pointer truncate"
                  >
                    Clear custom PNG ({activeFont.name})
                  </button>
                )}
                <button
                  type="button"
                  onClick={onResetFont}
                  className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer shrink-0"
                >
                  Reset
                </button>
              </div>
            </div>

            {(() => {
              const supportedResolutions = getSupportedFontResolutions(
                options.fontPreset,
                firmware
              );
              const effectiveResolution = resolveEffectiveFontResolution(
                options.fontPreset,
                firmware,
                options.fontResolution
              );
              const highResCount = BUILTIN_FONT_PRESETS.filter(
                (p) => p.category === 'high-res'
              ).length;
              const lowResCount = BUILTIN_FONT_PRESETS.filter(
                (p) => p.category === 'low-res'
              ).length;
              const filteredPresets = BUILTIN_FONT_PRESETS.filter(
                (p) =>
                  (p.category === 'high-res' && showHighRes) ||
                  (p.category === 'low-res' && showLowRes)
              );
              return (
                <>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={hasCustomFont}
                      aria-pressed={showLowRes}
                      onClick={() => setShowLowRes((v) => !v)}
                      className={`flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                        showLowRes
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'border-slate-300/70 dark:border-white/15 bg-white/60 dark:bg-[#1A2029]/60 text-slate-600 dark:text-slate-400 hover:bg-white/80 dark:hover:bg-[#232A36]/80'
                      }`}
                    >
                      <span>Low Res</span>
                      <span className="font-mono text-[10px] opacity-80">{lowResCount}</span>
                    </button>
                    <button
                      type="button"
                      disabled={hasCustomFont}
                      aria-pressed={showHighRes}
                      onClick={() => setShowHighRes((v) => !v)}
                      className={`flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                        showHighRes
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'border-slate-300/70 dark:border-white/15 bg-white/60 dark:bg-[#1A2029]/60 text-slate-600 dark:text-slate-400 hover:bg-white/80 dark:hover:bg-[#232A36]/80'
                      }`}
                    >
                      <span>High Res</span>
                      <span className="font-mono text-[10px] opacity-80">{highResCount}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <div
                      ref={fontMenuRef}
                      onKeyDown={(e) => {
                        if (hasCustomFont || filteredPresets.length === 0) return;
                        const currentIndex = filteredPresets.findIndex(
                          (p) => p.id === options.fontPreset
                        );

                        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
                          e.preventDefault();
                          e.stopPropagation();
                          let nextIndex = currentIndex >= 0 ? currentIndex : 0;
                          if (e.key === 'ArrowDown') {
                            nextIndex =
                              currentIndex >= 0
                                ? Math.min(filteredPresets.length - 1, currentIndex + 1)
                                : 0;
                          } else if (e.key === 'ArrowUp') {
                            nextIndex =
                              currentIndex >= 0
                                ? Math.max(0, currentIndex - 1)
                                : filteredPresets.length - 1;
                          } else if (e.key === 'Home') {
                            nextIndex = 0;
                          } else if (e.key === 'End') {
                            nextIndex = filteredPresets.length - 1;
                          }
                          if (nextIndex !== currentIndex) {
                            const nextPreset = filteredPresets[nextIndex].id as FontPresetId;
                            const nextRes = resolveEffectiveFontResolution(
                              nextPreset,
                              firmware,
                              options.fontResolution
                            );
                            update({ fontPreset: nextPreset, fontResolution: nextRes });
                          }
                        } else if (e.key === 'Enter' && fontMenuOpen) {
                          e.preventDefault();
                          e.stopPropagation();
                          setFontMenuOpen(false);
                          fontMenuRef.current
                            ?.querySelector<HTMLButtonElement>('#builtin-font-select')
                            ?.focus();
                        }
                      }}
                      className="relative min-w-0"
                    >
                      {(() => {
                        const selectedPreset =
                          BUILTIN_FONT_PRESETS.find((p) => p.id === options.fontPreset) ??
                          BUILTIN_FONT_PRESETS[0];
                        return (
                          <>
                            <button
                              id="builtin-font-select"
                              type="button"
                              disabled={hasCustomFont}
                              aria-haspopup="listbox"
                              aria-expanded={fontMenuOpen}
                              onClick={() => setFontMenuOpen((v) => !v)}
                              className="w-full min-w-0 flex items-center justify-between gap-2 px-3 py-2 text-xs rounded-md border border-slate-300/80 dark:border-white/15 bg-white/80 dark:bg-[#1A2029]/80 text-slate-900 dark:text-slate-100 disabled:opacity-50 cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500"
                            >
                              <span className="truncate font-medium">{selectedPreset.label}</span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                                  {selectedPreset.author}
                                </span>
                                <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                              </span>
                            </button>

                            {fontMenuOpen && !hasCustomFont && (
                              <ul
                                ref={fontListRef}
                                role="listbox"
                                aria-labelledby="builtin-font-select"
                                className="absolute left-0 right-0 mt-1 max-h-64 overflow-y-auto z-30 rounded-md border border-slate-300 dark:border-white/15 bg-white dark:bg-[#1A2029] shadow-xl py-1"
                              >
                                {filteredPresets.length === 0 ? (
                                  <li className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400 text-center">
                                    Enable Low Res or High Res filter
                                  </li>
                                ) : (
                                  filteredPresets.map((preset) => {
                                    const isSelected = preset.id === options.fontPreset;
                                    return (
                                      <li
                                        key={preset.id}
                                        data-font-id={preset.id}
                                        role="option"
                                        aria-selected={isSelected}
                                      >
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const nextPreset = preset.id as FontPresetId;
                                            const nextRes = resolveEffectiveFontResolution(
                                              nextPreset,
                                              firmware,
                                              options.fontResolution
                                            );
                                            update({ fontPreset: nextPreset, fontResolution: nextRes });
                                            setFontMenuOpen(false);
                                            fontMenuRef.current
                                              ?.querySelector<HTMLButtonElement>('#builtin-font-select')
                                              ?.focus();
                                          }}
                                          className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-left cursor-pointer transition-colors ${
                                            isSelected
                                              ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 font-semibold'
                                              : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10'
                                          }`}
                                        >
                                          <span className="truncate">{preset.label}</span>
                                          <span className="shrink-0 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                                            {preset.author}
                                          </span>
                                        </button>
                                      </li>
                                    );
                                  })
                                )}
                              </ul>
                            )}
                          </>
                        );
                      })()}
                    </div>

                    <select
                      aria-label="Font resolution"
                      value={effectiveResolution}
                      disabled={hasCustomFont}
                      onChange={(e) =>
                        update({ fontResolution: e.target.value as FontResolution })
                      }
                      className="px-2.5 py-2 text-xs font-mono rounded-md border border-slate-300/80 dark:border-white/15 bg-white/80 dark:bg-[#1A2029]/80 text-slate-900 dark:text-slate-100 disabled:opacity-50 cursor-pointer"
                    >
                      {FONT_RESOLUTIONS.map((res) => {
                        const supported = supportedResolutions.includes(res.id);
                        return (
                          <option key={res.id} value={res.id} disabled={!supported}>
                            {res.label}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  {activeFont && (
                    <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                      Active: {activeFont.name} · {activeFont.glyphWidth}×{activeFont.glyphHeight}px
                    </div>
                  )}
                </>
              );
            })()}

            <div className="flex items-center justify-between pt-0.5">
              <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Font mode
              </span>
              <div
                role="group"
                aria-label="Font mode"
                className={`inline-flex rounded-md border border-slate-300/80 dark:border-white/15 p-0.5 bg-white/70 dark:bg-[#1A2029]/80 ${
                  hasCustomFont ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <button
                  type="button"
                  disabled={hasCustomFont}
                  aria-pressed={options.fontVariant === 'regular'}
                  onClick={() => update({ fontVariant: 'regular' })}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                    options.fontVariant === 'regular'
                      ? 'bg-white dark:bg-[#27303D] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  <Sun
                    className={`w-3.5 h-3.5 ${
                      options.fontVariant === 'regular' ? 'text-amber-500' : ''
                    }`}
                  />
                  <span>Regular</span>
                </button>
                <button
                  type="button"
                  disabled={hasCustomFont}
                  aria-pressed={options.fontVariant === 'night'}
                  onClick={() => update({ fontVariant: 'night' })}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                    options.fontVariant === 'night'
                      ? 'bg-white dark:bg-[#27303D] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  <Moon
                    className={`w-3.5 h-3.5 ${
                      options.fontVariant === 'night' ? 'text-emerald-400' : ''
                    }`}
                  />
                  <span>Night</span>
                </button>
              </div>
            </div>

            {/* Add outlines (drawn behind glyphs) */}
            <div
              className={`rounded-md border border-slate-300/60 dark:border-white/10 bg-white/40 dark:bg-[#1A2029]/45 p-2.5 ${
                options.osdOutlineEnabled ? 'space-y-2.5' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="osd-outline-toggle"
                  className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] cursor-pointer select-none"
                >
                  <input
                    id="osd-outline-toggle"
                    type="checkbox"
                    checked={Boolean(options.osdOutlineEnabled)}
                    onChange={(e) => update({ osdOutlineEnabled: e.target.checked })}
                    className="w-3.5 h-3.5 rounded accent-amber-500 cursor-pointer"
                  />
                  <span>Add outlines</span>
                </label>
                {options.osdOutlineEnabled && (
                  <button
                    type="button"
                    onClick={() =>
                      update({
                        osdOutlineThickness: 3,
                        osdOutlineColor: '#000000',
                        osdOutlineOpacity: 1,
                      })
                    }
                    className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>

              {options.osdOutlineEnabled && (
                <div className="space-y-2.5">
                  {/* Thickness */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <label
                        htmlFor="osd-outline-thickness"
                        className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                      >
                        Thickness
                      </label>
                      <span className="font-mono tabular-nums text-[11px] text-slate-800 dark:text-slate-200">
                        {typeof options.osdOutlineThickness === 'number'
                          ? options.osdOutlineThickness
                          : 3}{' '}
                        px
                      </span>
                    </div>
                    <input
                      id="osd-outline-thickness"
                      type="range"
                      aria-label="Outline thickness in pixels"
                      min={1}
                      max={15}
                      step={1}
                      value={
                        typeof options.osdOutlineThickness === 'number'
                          ? Math.max(1, Math.min(15, options.osdOutlineThickness))
                          : 3
                      }
                      onChange={(e) => update({ osdOutlineThickness: Number(e.target.value) })}
                      className="w-full fpv-range rounded-full h-1"
                    />
                  </div>

                  {/* Color */}
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <label
                      htmlFor="osd-outline-color"
                      className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                    >
                      Color
                    </label>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] uppercase text-slate-700 dark:text-slate-300">
                        {options.osdOutlineColor || '#000000'}
                      </span>
                      <input
                        id="osd-outline-color"
                        type="color"
                        aria-label="Outline color"
                        value={options.osdOutlineColor || '#000000'}
                        onChange={(e) => update({ osdOutlineColor: e.target.value })}
                        className="w-7 h-6 p-0.5 rounded border border-slate-300/80 dark:border-white/15 bg-white/80 dark:bg-[#1A2029]/80 cursor-pointer"
                      />
                    </div>
                  </div>

                  {/* Opacity */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <label
                        htmlFor="osd-outline-opacity"
                        className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                      >
                        Opacity
                      </label>
                      <span className="font-mono tabular-nums text-[11px] text-slate-800 dark:text-slate-200">
                        {Math.round(
                          (typeof options.osdOutlineOpacity === 'number'
                            ? options.osdOutlineOpacity
                            : 1) * 100
                        )}
                        %
                      </span>
                    </div>
                    <input
                      id="osd-outline-opacity"
                      type="range"
                      aria-label="Outline opacity"
                      min={0}
                      max={1}
                      step={0.02}
                      value={
                        typeof options.osdOutlineOpacity === 'number'
                          ? Math.max(0, Math.min(1, options.osdOutlineOpacity))
                          : 1
                      }
                      onChange={(e) => update({ osdOutlineOpacity: Number(e.target.value) })}
                      className="w-full fpv-range rounded-full h-1"
                    />
                  </div>
                </div>
              )}
            </div>
          </section>

          <div className="border-t border-slate-300/50 dark:border-white/10" />

          {/* Horizontal Offset */}
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Horizontal offset
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  aria-label="Horizontal offset pixels"
                  value={options.offsetX}
                  min={-600}
                  max={600}
                  step={1}
                  onChange={(e) => update({ offsetX: Number(e.target.value) || 0 })}
                  className="w-16 px-2 py-1 text-xs font-mono tabular-nums text-right rounded-md border border-slate-300/80 dark:border-white/15 bg-white/80 dark:bg-[#1A2029]/80"
                />
                <span className="text-[11px] font-medium text-slate-700 dark:text-slate-200 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                  px
                </span>
                <button
                  type="button"
                  onClick={() => update({ offsetX: 0 })}
                  className="px-2 py-1 text-xs font-medium rounded-md border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                >
                  Center
                </button>
                <button
                  type="button"
                  onClick={() => update({ offsetX: 0 })}
                  className="px-2 py-1 text-xs font-medium rounded-md border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                >
                  Reset
                </button>
              </div>
            </div>
            <input
              type="range"
              aria-label="Horizontal offset slider"
              min={-400}
              max={400}
              step={1}
              value={Math.max(-400, Math.min(400, options.offsetX))}
              onChange={(e) => update({ offsetX: Number(e.target.value) })}
              className="w-full fpv-range rounded-full h-1"
            />
          </section>

          {/* Vertical Offset */}
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Vertical offset
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  aria-label="Vertical offset pixels"
                  value={options.offsetY}
                  min={-600}
                  max={600}
                  step={1}
                  onChange={(e) => update({ offsetY: Number(e.target.value) || 0 })}
                  className="w-16 px-2 py-1 text-xs font-mono tabular-nums text-right rounded-md border border-slate-300/80 dark:border-white/15 bg-white/80 dark:bg-[#1A2029]/80"
                />
                <span className="text-[11px] font-medium text-slate-700 dark:text-slate-200 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                  px
                </span>
                <button
                  type="button"
                  onClick={() => update({ offsetY: 0 })}
                  className="px-2 py-1 text-xs font-medium rounded-md border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                >
                  Center
                </button>
                <button
                  type="button"
                  onClick={() => update({ offsetY: 0 })}
                  className="px-2 py-1 text-xs font-medium rounded-md border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                >
                  Reset
                </button>
              </div>
            </div>
            <input
              type="range"
              aria-label="Vertical offset slider"
              min={-400}
              max={400}
              step={1}
              value={Math.max(-400, Math.min(400, options.offsetY))}
              onChange={(e) => update({ offsetY: Number(e.target.value) })}
              className="w-full fpv-range rounded-full h-1"
            />
          </section>

          <div className="border-t border-slate-300/50 dark:border-white/10" />

          {/* SRT Telemetry Controls (1 option per row with matching renderer icons) */}
          <section className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                SRT Telemetry Overlay
              </h3>
              <p className="text-[11px] text-slate-700 dark:text-slate-300 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Show or hide individual Walksnail SRT fields
              </p>
            </div>

            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Position
              </span>
              <div className="inline-flex rounded-md border border-slate-300/80 dark:border-white/15 p-0.5 bg-white/70 dark:bg-[#1A2029]/80">
                {(['bottom', 'top'] as const).map((pos) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => update({ srtPosition: pos })}
                    className={`px-2.5 py-1 text-xs font-medium rounded capitalize cursor-pointer ${
                      options.srtPosition === pos
                        ? 'bg-white dark:bg-[#27303D] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {pos}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label
                  htmlFor="srt-scale-range"
                  className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                >
                  Scale
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {options.srtScale.toFixed(2)}×
                  </span>
                  <button
                    type="button"
                    onClick={() => update({ srtScale: 1 })}
                    className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>
              <input
                id="srt-scale-range"
                type="range"
                aria-label="SRT text scale"
                min={0.5}
                max={2}
                step={0.05}
                value={Math.max(0.5, Math.min(2, options.srtScale))}
                onChange={(e) => update({ srtScale: Number(e.target.value) })}
                className="w-full fpv-range rounded-full h-1"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label
                  htmlFor="srt-bg-opacity-range"
                  className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                >
                  Background opacity
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {Math.round(
                      (typeof options.srtBgOpacity === 'number' ? options.srtBgOpacity : 0.72) * 100
                    )}
                    %
                  </span>
                  <button
                    type="button"
                    onClick={() => update({ srtBgOpacity: 0.72 })}
                    className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              </div>
              <input
                id="srt-bg-opacity-range"
                type="range"
                aria-label="SRT background opacity"
                min={0}
                max={1}
                step={0.02}
                value={
                  typeof options.srtBgOpacity === 'number'
                    ? Math.max(0, Math.min(1, options.srtBgOpacity))
                    : 0.72
                }
                onChange={(e) => update({ srtBgOpacity: Number(e.target.value) })}
                className="w-full fpv-range rounded-full h-1"
              />
            </div>

            <div className="space-y-2.5 pt-0.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                Margins
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <label
                    htmlFor="srt-margins-range"
                    className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                  >
                    Between elements
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {options.srtMargin} px
                    </span>
                    <button
                      type="button"
                      onClick={() => update({ srtMargin: 28 })}
                      className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>
                <input
                  id="srt-margins-range"
                  type="range"
                  aria-label="Margins between SRT elements"
                  min={6}
                  max={64}
                  step={2}
                  value={options.srtMargin}
                  onChange={(e) => update({ srtMargin: Number(e.target.value) })}
                  className="w-full fpv-range rounded-full h-1"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <label
                    htmlFor="srt-edge-margin-range"
                    className="text-slate-800 dark:text-slate-200 font-medium dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                  >
                    Edge
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {options.srtEdgeMargin} px
                    </span>
                    <button
                      type="button"
                      onClick={() => update({ srtEdgeMargin: 12 })}
                      className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300/80 dark:border-white/15 bg-white/70 dark:bg-[#1A2029]/80 hover:bg-white dark:hover:bg-[#232A36] cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>
                <input
                  id="srt-edge-margin-range"
                  type="range"
                  aria-label="SRT distance from video edge"
                  min={0}
                  max={200}
                  step={2}
                  value={options.srtEdgeMargin}
                  onChange={(e) => update({ srtEdgeMargin: Number(e.target.value) })}
                  className="w-full fpv-range rounded-full h-1"
                />
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                <span className="font-semibold uppercase tracking-wider">Elements</span>
                <span className="text-[10px] text-slate-500 dark:text-slate-400">
                  Drag to reorder
                </span>
              </div>
              <div className="flex flex-col gap-1.5">
                {allSrtFields.map((field, idx) => {
                  const visible = !options.hiddenSrtFields.some(
                    (f) => f.toLowerCase() === field.toLowerCase()
                  );
                  const isDraggingThis = draggedSrtIdx === idx;
                  const showDropBefore =
                    srtDropTarget?.index === idx && srtDropTarget.pos === 'before';
                  const showDropAfter =
                    srtDropTarget?.index === idx && srtDropTarget.pos === 'after';

                  return (
                    <div
                      key={field}
                      draggable
                      onDragStart={(e) => {
                        if ((e.target as HTMLElement | null)?.closest('input')) {
                          e.preventDefault();
                          return;
                        }
                        e.stopPropagation();
                        draggedSrtIdxRef.current = idx;
                        setDraggedSrtIdx(idx);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('application/x-fpv-srt-field-reorder', field);
                      }}
                      onDragOver={(e) => {
                        if (!isInternalSrtReorderDrag(e)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        const rect = e.currentTarget.getBoundingClientRect();
                        const pos: 'before' | 'after' =
                          e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                        setSrtDropTarget((prev) =>
                          prev && prev.index === idx && prev.pos === pos ? prev : { index: idx, pos }
                        );
                      }}
                      onDrop={(e) => {
                        if (!isInternalSrtReorderDrag(e)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const fromIdx = draggedSrtIdxRef.current;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const pos: 'before' | 'after' =
                          e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                        draggedSrtIdxRef.current = null;
                        setDraggedSrtIdx(null);
                        setSrtDropTarget(null);
                        if (fromIdx === null) return;
                        const rawInsertIdx = pos === 'before' ? idx : idx + 1;
                        const finalIdx = fromIdx < rawInsertIdx ? rawInsertIdx - 1 : rawInsertIdx;
                        if (finalIdx !== fromIdx) {
                          reorderSrtField(fromIdx, finalIdx);
                        }
                      }}
                      onDragEnd={() => {
                        draggedSrtIdxRef.current = null;
                        setDraggedSrtIdx(null);
                        setSrtDropTarget(null);
                      }}
                      className={`relative flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-slate-300/70 dark:border-white/15 bg-white/75 dark:bg-[#1A2029]/75 text-xs font-mono cursor-grab active:cursor-grabbing select-none hover:bg-white/90 dark:hover:bg-[#232A36]/85 transition-colors ${
                        isDraggingThis ? 'opacity-45' : ''
                      }`}
                    >
                      {showDropBefore && (
                        <div className="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-amber-500 z-10" />
                      )}
                      {showDropAfter && (
                        <div className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-amber-500 z-10" />
                      )}
                      <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={visible}
                          onChange={() => toggleSrtField(field)}
                          className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500 shrink-0 cursor-pointer"
                        />
                        <SrtFieldIconSwatch field={field} />
                        <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                          {field}
                        </span>
                      </label>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200/70 dark:border-white/15 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (hasCustomFont) {
                onResetFont();
              }
              onChange({
                ...options,
                offsetX: 0,
                offsetY: 0,
                fontPreset: 'europa',
                fontVariant: 'regular',
                fontResolution: '1080p',
                osdOutlineEnabled: false,
                osdOutlineThickness: 3,
                osdOutlineColor: '#000000',
                osdOutlineOpacity: 1,
                hiddenSrtFields: ['STYMode'],
                srtFieldOrder: [],
                srtPosition: 'bottom',
                srtScale: 1,
                srtMargin: 28,
                srtEdgeMargin: 12,
                srtBgOpacity: 0.72,
              });
            }}
            className="text-xs font-medium text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white dark:drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] cursor-pointer"
          >
            Reset all options
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>

      {isDraggingFiles && (
        <div className="absolute inset-0 z-60 bg-amber-500/10 border-2 border-dashed border-amber-500 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-lg bg-white/95 dark:bg-[#14181F]/95 border border-amber-500/40 shadow-xl text-xs font-semibold text-slate-900 dark:text-slate-100">
            Drop MP4, OSD, SRT, PNG font files, or folders
          </div>
        </div>
      )}
    </div>
  );
}
