import { useEffect, useRef, useState } from 'react';
import { Moon, Sun, X } from 'lucide-react';
import { BUILTIN_FONT_PRESETS, FONT_RESOLUTIONS } from '../osd/fontEngine';
import { renderOsdAndSrtOverlay } from '../osd/osdRenderer';
import type {
  FirmwareType,
  FontPresetId,
  FontResolution,
  LoadedFontAsset,
  OsdFrame,
  OsdOptions,
  SrtTimeline,
} from '../types/osd';

interface OsdOptionsModalProps {
  open: boolean;
  onClose: () => void;
  options: OsdOptions;
  onChange: (next: OsdOptions) => void;
  firmware: FirmwareType;
  activeFont: LoadedFontAsset | null;
  hasCustomFont: boolean;
  onResetCustomFont: () => void;
  srtTimeline: SrtTimeline | null;
}

function buildFontPreviewFrame(font: LoadedFontAsset | null): OsdFrame {
  const cols = 30;
  const rows = 12;
  const cells = new Uint16Array(cols * rows);

  const writeText = (r: number, c: number, text: string, pageOffset = 0) => {
    for (let i = 0; i < text.length; i++) {
      if (c + i < cols) {
        cells[r * cols + c + i] = text.charCodeAt(i) + pageOffset;
      }
    }
  };
  const writeGlyph = (r: number, c: number, code: number) => {
    if (r >= 0 && r < rows && c >= 0 && c < cols) {
      cells[r * cols + c] = code;
    }
  };

  // Row 0: Signal / LQ on left, GPS satellites on right
  writeGlyph(0, 1, 0x01);
  writeText(0, 2, '99');
  writeGlyph(0, 6, 0x7b);
  writeText(0, 7, '100:2');
  writeGlyph(0, 24, 0x1e);
  writeGlyph(0, 25, 0x1f);
  writeText(0, 26, '18');

  // Row 1: Speed on left, Altitude on right
  writeGlyph(1, 1, 0x70);
  writeText(1, 2, '78');
  writeGlyph(1, 4, 0x9e);
  writeGlyph(1, 23, 0x7f);
  writeText(1, 24, '124');
  writeGlyph(1, 27, 0x0c);

  // Row 4-5: Center crosshair & flight mode
  writeGlyph(4, 13, 0x03);
  writeGlyph(4, 14, 0x73);
  writeGlyph(4, 15, 0x02);
  writeText(5, 12, 'ACRO');

  // Row 6: Multi-color sample when 4-page font is loaded
  const warnPage = font && font.pages >= 4 ? 0x200 : 0;
  const alertPage = font && font.pages >= 4 ? 0x300 : 0;
  writeText(6, 5, 'GPS RESCUE', warnPage);
  writeText(6, 18, 'ARMED', alertPage);

  // Row 9: Voltage / Home distance & arrow
  writeGlyph(9, 1, 0x90);
  writeText(9, 2, '15.8');
  writeGlyph(9, 6, 0x06);
  writeGlyph(9, 22, 0x11);
  writeGlyph(9, 23, 0x68);
  writeText(9, 24, '340');
  writeGlyph(9, 27, 0x0c);

  // Row 10: Current / mAh / Flight time
  writeGlyph(10, 1, 0x9a);
  writeText(10, 2, '18.4A 642');
  writeGlyph(10, 11, 0x07);
  writeGlyph(10, 23, 0x9c);
  writeText(10, 24, '02:47');

  // Row 11: Numbers + sample OSD icon showcase
  writeText(11, 1, '0123456789');
  const sampleIcons = [0x01, 0x90, 0x93, 0x1e, 0x1f, 0x11, 0x7a, 0x7f, 0x70, 0x9c, 0x04];
  sampleIcons.forEach((code, idx) => writeGlyph(11, 15 + idx, code));

  return {
    timestampMs: 0,
    cols,
    rows,
    cells,
  };
}

export function OsdOptionsModal({
  open,
  onClose,
  options,
  onChange,
  firmware,
  activeFont,
  hasCustomFont,
  onResetCustomFont,
  srtTimeline,
}: OsdOptionsModalProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImagesRef = useRef<{ day?: HTMLImageElement; night?: HTMLImageElement }>({});
  const [bgReadyVersion, setBgReadyVersion] = useState(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const load = (key: 'day' | 'night', src: string) => {
      if (bgImagesRef.current[key]) return;
      const img = new Image();
      img.onload = () => {
        bgImagesRef.current[key] = img;
        if (active) setBgReadyVersion((v) => v + 1);
      };
      img.src = src;
    };
    load('day', '/preview/fpv-day.jpg');
    load('night', '/preview/fpv-night.jpg');
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const isNightMode = !hasCustomFont && options.fontVariant === 'night';
    const bg = isNightMode ? bgImagesRef.current.night : bgImagesRef.current.day;

    if (bg && bg.complete && bg.naturalWidth > 0 && bg.naturalHeight > 0) {
      const imgRatio = bg.naturalWidth / bg.naturalHeight;
      const boxRatio = w / h;
      let sx = 0;
      let sy = 0;
      let sw = bg.naturalWidth;
      let sh = bg.naturalHeight;
      if (imgRatio > boxRatio) {
        sw = bg.naturalHeight * boxRatio;
        sx = (bg.naturalWidth - sw) / 2;
      } else {
        sh = bg.naturalWidth / boxRatio;
        sy = (bg.naturalHeight - sh) / 2;
      }
      ctx.drawImage(bg, sx, sy, sw, sh, 0, 0, w, h);
    } else {
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      if (isNightMode) {
        sky.addColorStop(0, '#05080F');
        sky.addColorStop(0.55, '#09101B');
        sky.addColorStop(1, '#070B11');
      } else {
        sky.addColorStop(0, '#2B4C7E');
        sky.addColorStop(0.54, '#D98A4E');
        sky.addColorStop(0.56, '#1E2832');
        sky.addColorStop(1, '#0C1015');
      }
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);
    }

    if (activeFont) {
      const sampleFrame = buildFontPreviewFrame(activeFont);
      renderOsdAndSrtOverlay({
        ctx,
        canvasWidth: w,
        canvasHeight: h,
        osdFrame: sampleFrame,
        srtCue: null,
        font: activeFont,
        firmware,
        options: {
          ...options,
          osdEnabled: true,
          masks: [],
          offsetX: 0,
          offsetY: 0,
          srtEnabled: false,
        },
      });
    }
  }, [activeFont, bgReadyVersion, firmware, hasCustomFont, open, options]);

  if (!open) return null;

  const update = (patch: Partial<OsdOptions>) => {
    onChange({ ...options, ...patch });
  };

  const toggleSrtField = (field: string) => {
    const exists = options.hiddenSrtFields.includes(field);
    const nextHidden = exists
      ? options.hiddenSrtFields.filter((f) => f !== field)
      : [...options.hiddenSrtFields, field];
    update({ hiddenSrtFields: nextHidden });
  };

  const allSrtFields = srtTimeline?.availableFields ?? [
    'Signal',
    'CH',
    'FlightTime',
    'SBat',
    'GBat',
    'Delay',
    'Bitrate',
    'Distance',
    'STYMode',
    'AirTemp',
    'GndTemp',
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="flex flex-col lg:flex-row items-center lg:items-stretch justify-center gap-4 w-full max-w-[95vw] xl:max-w-7xl my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="osd-options-title"
          className="w-full max-w-xl lg:w-[440px] shrink-0 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl flex flex-col"
        >
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10">
            <h2 id="osd-options-title" className="text-sm font-semibold">
              OSD Options
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close OSD options"
              className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 space-y-5 max-h-[78vh] overflow-y-auto flex-1">
            {/* Font Selection */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="builtin-font-select"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  Font
                </label>
                {hasCustomFont && activeFont && (
                  <button
                    type="button"
                    onClick={onResetCustomFont}
                    className="text-xs font-medium text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Clear custom PNG ({activeFont.name})
                  </button>
                )}
              </div>

              <div className="grid grid-cols-[1fr_auto] gap-2">
                <select
                  id="builtin-font-select"
                  value={options.fontPreset}
                  disabled={hasCustomFont}
                  onChange={(e) => update({ fontPreset: e.target.value as FontPresetId })}
                  className="w-full px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] text-slate-900 dark:text-slate-100 disabled:opacity-50"
                >
                  {BUILTIN_FONT_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Font resolution"
                  value={options.fontResolution}
                  disabled={hasCustomFont}
                  onChange={(e) => update({ fontResolution: e.target.value as FontResolution })}
                  className="px-2.5 py-2 text-xs font-mono rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] text-slate-900 dark:text-slate-100 disabled:opacity-50 cursor-pointer"
                >
                  {FONT_RESOLUTIONS.map((res) => (
                    <option key={res.id} value={res.id}>
                      {res.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between pt-0.5">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Font mode
                </span>
                <div
                  role="group"
                  aria-label="Font mode"
                  className={`inline-flex rounded-md border border-slate-200 dark:border-white/10 p-0.5 bg-slate-100 dark:bg-[#1A2029] ${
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
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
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
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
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
            </section>

            <div className="border-t border-slate-100 dark:border-white/5" />

            {/* Horizontal Offset */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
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
                    className="w-16 px-2 py-1 text-xs font-mono tabular-nums text-right rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029]"
                  />
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">px</span>
                  <button
                    type="button"
                    onClick={() => update({ offsetX: 0 })}
                    className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
                  >
                    Center
                  </button>
                  <button
                    type="button"
                    onClick={() => update({ offsetX: 0 })}
                    className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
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
                className="w-full fpv-range bg-slate-200 dark:bg-white/10 rounded-full h-1"
              />
            </section>

            {/* Vertical Offset */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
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
                    className="w-16 px-2 py-1 text-xs font-mono tabular-nums text-right rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029]"
                  />
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">px</span>
                  <button
                    type="button"
                    onClick={() => update({ offsetY: 0 })}
                    className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
                  >
                    Center
                  </button>
                  <button
                    type="button"
                    onClick={() => update({ offsetY: 0 })}
                    className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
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
                className="w-full fpv-range bg-slate-200 dark:bg-white/10 rounded-full h-1"
              />
            </section>

            <div className="border-t border-slate-100 dark:border-white/5" />

            {/* SRT Telemetry Controls */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    SRT Telemetry Overlay
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Show or hide individual Walksnail SRT fields
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Position</span>
                  <div className="inline-flex rounded-md border border-slate-200 dark:border-white/10 p-0.5 bg-slate-100 dark:bg-[#1A2029]">
                    {(['bottom', 'top'] as const).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => update({ srtPosition: pos })}
                        className={`px-2.5 py-1 text-xs font-medium rounded capitalize cursor-pointer ${
                          options.srtPosition === pos
                            ? 'bg-white dark:bg-[#27303D] text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {pos}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Scale</span>
                  <select
                    aria-label="SRT text scale"
                    value={options.srtScale}
                    onChange={(e) => update({ srtScale: Number(e.target.value) })}
                    className="px-2 py-1 text-xs font-mono rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029]"
                  >
                    <option value={0.8}>0.8×</option>
                    <option value={1}>1.0×</option>
                    <option value={1.2}>1.2×</option>
                    <option value={1.4}>1.4×</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                {allSrtFields.map((field) => {
                  const visible = !options.hiddenSrtFields.includes(field);
                  return (
                    <label
                      key={field}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] text-xs font-mono cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={visible}
                        onChange={() => toggleSrtField(field)}
                        className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500"
                      />
                      <span className="truncate">{field}</span>
                    </label>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 dark:border-white/10">
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...options,
                  offsetX: 0,
                  offsetY: 0,
                  fontPreset: 'europa',
                  fontVariant: 'regular',
                  fontResolution: '1080p',
                  hiddenSrtFields: [],
                  srtPosition: 'bottom',
                  srtScale: 1,
                })
              }
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer"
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

        {/* Wide Proportional Companion Font Preview Panel on the Right */}
        <aside
          aria-label="Font preview"
          className="w-full max-w-3xl lg:flex-1 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden flex flex-col justify-between"
        >
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10">
            <h3 className="text-sm font-semibold">Font Preview</h3>
            {activeFont && (
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {activeFont.glyphWidth}×{activeFont.glyphHeight} · {activeFont.colorMode}
              </span>
            )}
          </div>

          <div className="p-4 sm:p-5 flex-1 flex flex-col justify-center gap-3">
            <div className="w-full rounded-md overflow-hidden border border-slate-200 dark:border-white/10 bg-[#0B0F17]">
              <canvas
                ref={previewCanvasRef}
                width={1152}
                height={648}
                className="w-full aspect-video block"
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                {activeFont ? activeFont.name : 'Loading font...'}
              </span>
              <span className="shrink-0 font-mono uppercase">
                {hasCustomFont
                  ? 'Custom PNG'
                  : `${options.fontResolution} · ${options.fontVariant}`}
              </span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
