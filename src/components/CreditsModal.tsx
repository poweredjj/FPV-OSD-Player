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
        className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10 shrink-0">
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

        <div className="p-5 space-y-4 overflow-y-auto text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          <div className="space-y-1.5">
            <p>
              <strong className="text-slate-900 dark:text-slate-100">FPV OSD Player</strong> is a
              client-side web player and GPU exporter based on the open-source{' '}
              <strong className="text-slate-900 dark:text-slate-100">walksnail-osd-tool</strong>{' '}
              ecosystem.
            </p>
            <a
              href="https://github.com/poweredjj/FPV-OSD-Player"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400 hover:underline"
            >
              <span>GitHub: poweredjj/FPV-OSD-Player</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
          </div>

          <div className="space-y-2.5 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] p-3">
            <a
              href="https://github.com/avsaase/walksnail-osd-tool"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between font-medium text-amber-600 dark:text-amber-400 hover:underline"
            >
              <span>avsaase/walksnail-osd-tool (Original Project)</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
            <a
              href="https://github.com/ksielick/walksnail-osd-tool"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between font-medium text-amber-600 dark:text-amber-400 hover:underline"
            >
              <span>ksielick/walksnail-osd-tool (ArtLynk SEI & Font Slicing)</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              BetaFPV P1 / ArtLynk embedded H.264/H.265 SEI OSD extraction, firmware detection,
              and multi-page font geometry rules are ported directly to client-side TypeScript
              with WebCodecs GPU rendering.
            </p>
          </div>

          <div className="space-y-2 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] p-3">
            <a
              href="https://sites.google.com/view/sneaky-fpv/"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between font-medium text-amber-600 dark:text-amber-400 hover:underline"
            >
              <span>SNEAKY_FPV HD OSD Fonts (Shannon M Baker)</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Built-in HD font packs (Europa default, Ascent, Blinder, Clash, Conthrax, DJI,
              Hemi, Nexus, Scribble, Sphere — 720p, 1080p, 1440p, 2160p) are © Shannon M Baker
              (SNEAKY_FPV) under the{' '}
              <strong className="text-slate-700 dark:text-slate-200">
                SNEAKY_FPV HD Font Licence (Community Use)
              </strong>{' '}
              — free for personal non-commercial FPV use.
            </p>
          </div>

          <div className="space-y-2 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] p-3">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Community, Firmware &amp; Open-Source Font Packs
            </div>
            <ul className="space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/Kw0ngk4n/WS-Neue"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>Neue (WS-Neue) by Kw0ngk4n</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">CC-BY-SA 4.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/Knifa/material-osd"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>Material OSD by Knifa</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">CC-BY-SA 4.0 / GPL-3.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/vicewize/vicewizeosdfontset"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>Vicewize Colorized by Matt Renshaw (vicewize)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">GPL-3.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/EVilm1/EVilm1-OSD-Font"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>EVilm1 OSD by EVilm1</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">GPL-3.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/fpv-wtf/msp-osd"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>WTFOS Classic, KISS Ultra &amp; Quicksilver (fpv-wtf)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">GPL-3.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/OpenIPC/msposd"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>UbuntuMono HD by OpenIPC (msposd)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">GPL-3.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/ysoldak/digital-font-tools"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>FPVCombat by Yurii Soldak</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">MIT</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/hd-zero/hdzero-osd-font-library"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>HDZero Community (VisionPlus, Rainbow, Team BBL, Minimal, Graffiti)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">Community</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/betaflight/betaflight-configurator"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>Betaflight &amp; INAV Configurator Official Analog Fonts</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">GPL-3.0</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <a
                  href="https://github.com/rotordeck/osd-fonts"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  <span>Retro &amp; Terminal Fonts (IBM PC, Terminus, Spleen, Monocraft, CC0)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <span className="font-mono text-[10px]">CC0 / OFL / MIT / CC-BY-SA</span>
              </li>
            </ul>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Application source code is licensed under{' '}
            <strong className="text-slate-700 dark:text-slate-200">
              GNU General Public License v3.0 (GPL-3.0)
            </strong>
            . All media parsing, playback, and rendering run locally inside your browser.
          </p>
        </div>

        <div className="flex justify-end px-5 py-3 border-t border-slate-200 dark:border-white/10 shrink-0">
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
