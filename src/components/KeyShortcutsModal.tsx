import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface KeyShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Playback & Playlist',
    items: [
      { keys: ['Space'], description: 'Play / Pause' },
      { keys: ['1–5'], description: 'Set playback speed (1×–5×)' },
      { keys: ['Z'], description: 'Previous video in playlist' },
      { keys: ['X'], description: 'Next video in playlist' },
      { keys: ['L'], description: 'Toggle playlist' },
      { keys: ['↑', '↓'], description: 'Previous / next video (playlist open)' },
    ],
  },
  {
    title: 'Seeking & Frame Step',
    items: [
      { keys: ['←'], description: 'Seek backward 5 seconds' },
      { keys: ['→'], description: 'Seek forward 5 seconds' },
      { keys: ['Shift', '←'], description: 'Seek backward 15 seconds (3×)' },
      { keys: ['Shift', '→'], description: 'Seek forward 15 seconds (3×)' },
      { keys: [','], description: 'Previous frame' },
      { keys: ['.'], description: 'Next frame' },
      { keys: ['Home'], description: 'Jump to first frame (paused)' },
      { keys: ['End'], description: 'Jump to last frame (paused)' },
      { keys: ['Q'], description: 'Set clip start marker' },
      { keys: ['W'], description: 'Set clip end marker' },
    ],
  },
  {
    title: 'Audio & View',
    items: [
      { keys: ['R'], description: 'Quick render & download current video' },
      { keys: ['Shift', 'R'], description: 'Quick copy without OSD (stream copy)' },
      { keys: ['P'], description: 'Save screenshot with OSD (PNG)' },
      { keys: ['Shift', 'P'], description: 'Save original frame without OSD (PNG)' },
      { keys: ['M'], description: 'Mute / Unmute audio' },
      { keys: ['F'], description: 'Toggle fullscreen' },
      { keys: ['I'], description: 'Toggle video info' },
      { keys: ['F1'], description: 'Toggle keyboard shortcuts' },
    ],
  },
];

function KeyCap({ label }: { label: string }) {
  return (
    <kbd className="inline-flex min-w-[1.6rem] items-center justify-center rounded border border-slate-300 dark:border-white/20 bg-white dark:bg-[#11151B] px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none text-slate-800 dark:text-slate-100 shadow-[0_1px_0_rgba(0,0,0,0.08)] dark:shadow-[0_1px_0_rgba(255,255,255,0.08)]">
      {label}
    </kbd>
  );
}

export function KeyShortcutsModal({ open, onClose }: KeyShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="key-shortcuts-dialog-title"
        className="w-full max-w-md max-h-[90vh] flex flex-col rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#14181F] text-slate-900 dark:text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-white/10 shrink-0">
          <h2
            id="key-shortcuts-dialog-title"
            className="inline-flex items-center gap-2 text-sm font-semibold"
          >
            <Keyboard className="w-4 h-4 text-amber-500 shrink-0" />
            <span>Keyboard Shortcuts</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts dialog"
            className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-xs text-slate-600 dark:text-slate-300">
          {SHORTCUT_GROUPS.map((group) => (
            <div
              key={group.title}
              className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] overflow-hidden"
            >
              <div className="px-3 py-2 border-b border-slate-200 dark:border-white/10 text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                {group.title}
              </div>
              <ul className="divide-y divide-slate-200/70 dark:divide-white/5">
                {group.items.map((item) => {
                  const isCombo = item.keys[0] === 'Shift';
                  return (
                    <li
                      key={`${group.title}-${item.keys.join('-')}`}
                      className="flex items-center justify-between gap-3 px-3 py-2"
                    >
                      <span className="text-slate-700 dark:text-slate-200">{item.description}</span>
                      <span className="inline-flex items-center gap-1 shrink-0">
                        {item.keys.map((k, idx) => (
                          <span key={k} className="inline-flex items-center gap-1">
                            {idx > 0 && (
                              <span className="text-[10px] text-slate-400 dark:text-slate-500">
                                {isCombo ? '+' : '/'}
                              </span>
                            )}
                            <KeyCap label={k} />
                          </span>
                        ))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Shortcuts are active when a video is loaded and no dialog or input field is focused.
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
