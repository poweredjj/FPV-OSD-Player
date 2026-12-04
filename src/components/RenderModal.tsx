import { useEffect, useState } from 'react';
import { Download, Film, Loader2, X } from 'lucide-react';
import { detectExportCapabilities, type ExportCapabilities } from '../export/videoExporter';
import type { RenderEncoderOption, RenderOptions, RenderProgress, VideoInfo } from '../types/osd';

interface RenderModalProps {
  open: boolean;
  onClose: () => void;
  videoInfo: VideoInfo | null;
  renderOptions: RenderOptions;
  onChangeOptions: (next: RenderOptions) => void;
  progress: RenderProgress;
  onStartRender: () => void;
  onCancelRender: () => void;
}

const BITRATE_CHOICES = [12, 20, 25, 40, 60, 80];

export function RenderModal({
  open,
  onClose,
  videoInfo,
  renderOptions,
  onChangeOptions,
  progress,
  onStartRender,
  onCancelRender,
}: RenderModalProps) {
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    detectExportCapabilities(videoInfo?.width, videoInfo?.height).then((c) => {
      if (active) setCaps(c);
    });
    return () => {
      active = false;
    };
  }, [open, videoInfo?.width, videoInfo?.height]);

  if (!open || !videoInfo) return null;

  const isRendering =
    progress.status === 'preparing' ||
    progress.status === 'rendering' ||
    progress.status === 'muxing';

  const handleDownload = () => {
    if (!progress.outputUrl || !progress.outputFileName) return;
    const link = document.createElement('a');
    link.href = progress.outputUrl;
    link.download = progress.outputFileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={() => {
        if (!isRendering) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="render-dialog-title"
        className="w-full max-w-md rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10">
          <h2 id="render-dialog-title" className="text-sm font-semibold">
            Render Video
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isRendering}
            aria-label="Close render dialog"
            className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Encoder */}
          <div className="space-y-1.5">
            <label
              htmlFor="render-encoder-select"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Encoder
            </label>
            <select
              id="render-encoder-select"
              disabled={isRendering}
              value={renderOptions.encoder}
              onChange={(e) =>
                onChangeOptions({
                  ...renderOptions,
                  encoder: e.target.value as RenderEncoderOption,
                })
              }
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] disabled:opacity-50"
            >
              <option value="auto">
                Auto (Best GPU:{' '}
                {caps?.recommendedEncoder === 'webcodecs-h264'
                  ? 'WebCodecs H.264 MP4'
                  : caps?.recommendedEncoder === 'webcodecs-hevc'
                    ? 'WebCodecs HEVC MP4'
                    : 'MediaRecorder WebM'}
                )
              </option>
              <option value="webcodecs-h264" disabled={caps ? !caps.supportsH264Hardware : false}>
                WebCodecs GPU — H.264 (MP4)
              </option>
              <option value="webcodecs-hevc" disabled={caps ? !caps.supportsHevcHardware : false}>
                WebCodecs GPU — HEVC / H.265 (MP4)
              </option>
              <option value="mediarecorder-webm">
                MediaRecorder Fallback (WebM)
              </option>
            </select>
          </div>

          {/* Encoding bitrate */}
          <div className="space-y-1.5">
            <label
              htmlFor="render-bitrate-select"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Encoding bitrate
            </label>
            <select
              id="render-bitrate-select"
              disabled={isRendering}
              value={renderOptions.bitrateMbps}
              onChange={(e) =>
                onChangeOptions({
                  ...renderOptions,
                  bitrateMbps: Number(e.target.value),
                })
              }
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] disabled:opacity-50"
            >
              {BITRATE_CHOICES.map((mbps) => (
                <option key={mbps} value={mbps}>
                  {mbps} Mbps
                </option>
              ))}
            </select>
          </div>

          {/* Upscale to 1440p */}
          <label className="flex items-center justify-between px-3 py-2.5 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] cursor-pointer">
            <div>
              <div className="text-xs font-semibold">Upscale to 1440p</div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                GPU scale footage to 2560×1440 for crisp YouTube compression
              </div>
            </div>
            <input
              type="checkbox"
              disabled={isRendering}
              checked={renderOptions.upscale1440p}
              onChange={(e) =>
                onChangeOptions({
                  ...renderOptions,
                  upscale1440p: e.target.checked,
                })
              }
              className="rounded border-slate-300 dark:border-white/20 text-amber-500 focus:ring-amber-500"
            />
          </label>

          {/* Progress & Result */}
          {progress.status !== 'idle' && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  {progress.status === 'preparing' && 'Preparing GPU pipeline...'}
                  {progress.status === 'rendering' && `Rendering (${progress.encoderUsed})`}
                  {progress.status === 'muxing' && 'Muxing MP4 container...'}
                  {progress.status === 'done' && 'Render complete'}
                  {progress.status === 'error' && 'Render failed'}
                </span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {progress.progress}%
                </span>
              </div>

              <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    progress.status === 'error'
                      ? 'bg-red-500'
                      : progress.status === 'done'
                        ? 'bg-emerald-500'
                        : 'bg-amber-500'
                  }`}
                  style={{ width: `${progress.progress}%` }}
                />
              </div>

              {progress.totalFrames > 0 && progress.status !== 'error' && (
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>
                    Frame {progress.currentFrame} / {progress.totalFrames}
                  </span>
                  {progress.fpsSpeed > 0 && <span>{progress.fpsSpeed} fps</span>}
                </div>
              )}

              {progress.status === 'error' && progress.errorMessage && (
                <p className="text-xs text-red-600 dark:text-red-400">{progress.errorMessage}</p>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-slate-200 dark:border-white/10">
          {progress.status === 'done' && progress.outputUrl && (
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>download video</span>
            </button>
          )}

          {isRendering ? (
            <button
              type="button"
              onClick={onCancelRender}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-md border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 cursor-pointer"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Cancel</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onStartRender}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
            >
              <Film className="w-3.5 h-3.5" />
              <span>Render</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
