import { useEffect, useState } from 'react';
import { Moon, Sun, X } from 'lucide-react';
import { BUILTIN_FONT_PRESETS, FONT_RESOLUTIONS } from '../osd/fontEngine';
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
  activeFont: LoadedFontAsset | null;
  hasCustomFont: boolean;
  onResetCustomFont: () => void;
  srtTimeline: SrtTimeline | null;
}

export function OsdOptionsModal({
  open,
  onClose,
  options,
  onChange,
  activeFont,
  hasCustomFont,
  onResetCustomFont,
  srtTimeline,
}: OsdOptionsModalProps) {
  const [shouldRender, setShouldRender] = useState(open);
  const [slideIn, setSlideIn] = useState(open);

  useEffect(() => {
    if (open) {
      setShouldRender(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setSlideIn(true));
      });
      return () => cancelAnimationFrame(raf);
    } else {
      setSlideIn(false);
      const t = window.setTimeout(() => setShouldRender(false), 220);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!shouldRender) return null;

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
    <div className="fixed inset-0 z-50 flex justify-end pointer-events-none">
      <div
        role="dialog"
        aria-modal="false"
        aria-labelledby="osd-options-title"
        className={`pointer-events-auto h-full w-full md:w-1/2 flex flex-col border-l border-slate-200 dark:border-white/10 bg-white/95 dark:bg-[#14181F]/95 backdrop-blur-md text-slate-900 dark:text-slate-100 shadow-2xl transform transition-transform duration-200 ease-out ${
          slideIn ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10 shrink-0">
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

        <div className="p-5 space-y-5 flex-1 overflow-y-auto">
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
              className="w-full fpv-range rounded-full h-1"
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
              className="w-full fpv-range rounded-full h-1"
            />
          </section>

          <div className="border-t border-slate-100 dark:border-white/5" />

          {/* SRT Telemetry Controls */}
          <section className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                SRT Telemetry Overlay
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Show or hide individual Walksnail SRT fields
              </p>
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

        <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 dark:border-white/10 shrink-0">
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
    </div>
  );
}
