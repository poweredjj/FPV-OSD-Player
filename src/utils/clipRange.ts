export const CLIP_EDGE_TOLERANCE_SEC = 0.05;
export const CLIP_COLLISION_OFFSET_SEC = 5;
export const CLIP_MIN_GAP_SEC = 0.1;

export interface ClipRange {
  startSec: number | null;
  endSec: number | null;
}

export function getEffectiveClipRange(
  startSec: number | null | undefined,
  endSec: number | null | undefined,
  durationSec: number
): { startSec: number; endSec: number } {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (safeDur <= 0) {
    return { startSec: 0, endSec: 0 };
  }
  const rawStart =
    typeof startSec === 'number' && Number.isFinite(startSec) ? startSec : 0;
  const rawEnd =
    typeof endSec === 'number' && Number.isFinite(endSec) ? endSec : safeDur;
  const clampedStart = Math.max(0, Math.min(safeDur, rawStart));
  const clampedEnd = Math.max(clampedStart, Math.min(safeDur, rawEnd));
  return { startSec: clampedStart, endSec: clampedEnd };
}

/**
 * Returns true when either the start or end marker has been moved away from
 * the video's full boundaries (beyond CLIP_EDGE_TOLERANCE_SEC).
 */
export function isClipTrimmed(
  startSec: number | null | undefined,
  endSec: number | null | undefined,
  durationSec: number
): boolean {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (safeDur <= 0) return false;
  const eff = getEffectiveClipRange(startSec, endSec, safeDur);
  return (
    eff.startSec > CLIP_EDGE_TOLERANCE_SEC ||
    eff.endSec < safeDur - CLIP_EDGE_TOLERANCE_SEC
  );
}

function normalizeClipBounds(
  startSec: number,
  endSec: number,
  durationSec: number
): ClipRange {
  const normStart = startSec <= CLIP_EDGE_TOLERANCE_SEC ? null : startSec;
  const normEnd = endSec >= durationSec - CLIP_EDGE_TOLERANCE_SEC ? null : endSec;
  return { startSec: normStart, endSec: normEnd };
}

/**
 * Updates the clip start marker. If the new start is at or past the current end,
 * automatically pushes the end marker 5 seconds after start (clamped to video end).
 */
export function resolveClipStart(
  nextStartSec: number,
  currentEndSec: number | null | undefined,
  durationSec: number
): ClipRange {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (safeDur <= 0) {
    return { startSec: null, endSec: null };
  }

  const minGap = Math.min(CLIP_MIN_GAP_SEC, safeDur);
  let nextStart = Math.max(0, Math.min(safeDur - minGap, nextStartSec));
  let nextEnd =
    typeof currentEndSec === 'number' && Number.isFinite(currentEndSec)
      ? Math.max(0, Math.min(safeDur, currentEndSec))
      : safeDur;

  if (nextStart >= nextEnd) {
    nextEnd = Math.min(safeDur, nextStart + CLIP_COLLISION_OFFSET_SEC);
    if (nextEnd - nextStart < minGap) {
      nextStart = Math.max(0, nextEnd - minGap);
    }
  }

  return normalizeClipBounds(nextStart, nextEnd, safeDur);
}

/**
 * Updates the clip end marker. If the new end is at or before the current start,
 * automatically pulls the start marker 5 seconds before end (clamped to 0).
 */
export function resolveClipEnd(
  nextEndSec: number,
  currentStartSec: number | null | undefined,
  durationSec: number
): ClipRange {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (safeDur <= 0) {
    return { startSec: null, endSec: null };
  }

  const minGap = Math.min(CLIP_MIN_GAP_SEC, safeDur);
  let nextEnd = Math.max(minGap, Math.min(safeDur, nextEndSec));
  let nextStart =
    typeof currentStartSec === 'number' && Number.isFinite(currentStartSec)
      ? Math.max(0, Math.min(safeDur, currentStartSec))
      : 0;

  if (nextEnd <= nextStart) {
    nextStart = Math.max(0, nextEnd - CLIP_COLLISION_OFFSET_SEC);
    if (nextEnd - nextStart < minGap) {
      nextEnd = Math.min(safeDur, nextStart + minGap);
    }
  }

  return normalizeClipBounds(nextStart, nextEnd, safeDur);
}

export function formatClipTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const tenthsTotal = Math.round(sec * 10);
  const tenths = tenthsTotal % 10;
  const totalSec = Math.floor(tenthsTotal / 10);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}
