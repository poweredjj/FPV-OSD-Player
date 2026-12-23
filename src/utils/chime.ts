let sharedAudioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioContext) {
    try {
      sharedAudioContext = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioContext;
}

/**
 * Unlocks / resumes the shared Web Audio context inside a user gesture handler
 * so completion chimes can play reliably when a long render finishes later.
 */
export function unlockChimeAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      // Ignore autoplay resume errors in restricted contexts.
    });
  }
}

function scheduleBellNote(
  ctx: AudioContext,
  freqHz: number,
  startTime: number,
  durationSec: number,
  peakGain: number
): void {
  const fundamental = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const noteGain = ctx.createGain();
  const overtoneGain = ctx.createGain();

  fundamental.type = 'sine';
  fundamental.frequency.setValueAtTime(freqHz, startTime);

  overtone.type = 'sine';
  overtone.frequency.setValueAtTime(freqHz * 2, startTime);
  overtoneGain.gain.setValueAtTime(0.18, startTime);

  noteGain.gain.setValueAtTime(0.0001, startTime);
  noteGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
  noteGain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

  fundamental.connect(noteGain);
  overtone.connect(overtoneGain);
  overtoneGain.connect(noteGain);
  noteGain.connect(ctx.destination);

  fundamental.start(startTime);
  overtone.start(startTime);
  fundamental.stop(startTime + durationSec + 0.02);
  overtone.stop(startTime + durationSec + 0.02);
}

/**
 * Plays a soft, synthesized completion chime via Web Audio API.
 * - 'single': two-note ascending chime (single video render finished).
 * - 'batch': three-note major triad chime (entire queue finished).
 */
export function playRenderCompleteChime(variant: 'single' | 'batch' = 'single'): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const trigger = () => {
    try {
      const now = ctx.currentTime + 0.02;
      if (variant === 'batch') {
        // Warm ascending C5 -> E5 -> G5 triad
        scheduleBellNote(ctx, 523.25, now, 0.75, 0.14);
        scheduleBellNote(ctx, 659.25, now + 0.11, 0.8, 0.13);
        scheduleBellNote(ctx, 783.99, now + 0.22, 0.95, 0.15);
      } else {
        // Clean ascending E5 -> B5 interval
        scheduleBellNote(ctx, 659.25, now, 0.65, 0.14);
        scheduleBellNote(ctx, 987.77, now + 0.13, 0.85, 0.14);
      }
    } catch {
      // Ignore audio scheduling errors in restricted browsers.
    }
  };

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(trigger)
      .catch(() => {
        // Ignore resume failure.
      });
  } else {
    trigger();
  }
}
