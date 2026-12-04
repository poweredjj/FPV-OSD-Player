import { ExternalLink, X } from 'lucide-react';

interface CreditsModalProps {
  open: boolean;
  onClose: () => void;
}

export function CreditsModal({ open, onClose }: CreditsModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="credits-dialog-title"
        className="w-full max-w-md rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10">
          <h2 id="credits-dialog-title" className="text-sm font-semibold">
            Credits & License
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close credits dialog"
            className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          <p>
            <strong className="text-slate-900 dark:text-slate-100">FPV OSD Player</strong> is a
            client-side web player and GPU exporter based on the open-source{' '}
            <strong className="text-slate-900 dark:text-slate-100">walksnail-osd-tool</strong>{' '}
            methodology by Alexander van Saase (avsaase).
          </p>

          <div className="space-y-2 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] p-3">
            <a
              href="https://github.com/avsaase/walksnail-osd-tool"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between font-medium text-amber-600 dark:text-amber-400 hover:underline"
            >
              <span>Based on avsaase/walksnail-osd-tool</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Extended with browser-side MP4 box extraction for BetaFPV P1 / ArtLynk, Caddx Ascent,
              and Walksnail Avatar recordings, plus WebCodecs GPU acceleration.
            </p>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Licensed under the{' '}
            <strong className="text-slate-700 dark:text-slate-200">
              GNU General Public License v3.0 (GPL-3.0)
            </strong>
            . All media parsing, playback, and rendering happen locally inside your browser.
          </p>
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
