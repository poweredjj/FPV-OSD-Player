import type { SrtCue, SrtTimeline } from '../types/osd';

const CANONICAL_FIELD_ORDER = [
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
  'MCS',
  'SP',
  'GP',
  'GSNR',
  'Gtemp',
];

function parseSrtTimestamp(ts: string): number {
  const clean = ts.trim().replace(',', '.');
  const match = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(clean);
  if (!match) return 0;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = match[4] ? Number(match[4].padEnd(3, '0')) : 0;
  return (hours * 3600 + minutes * 60 + seconds) * 1000 + millis;
}

/**
 * Extracts Walksnail / MSPOSD telemetry key:value pairs from an SRT cue text block.
 * Example:
 * "Signal:4 CH:1 FlightTime:22 SBat:16.1V GBat:11.2V Delay:31ms Bitrate:25.0Mbps Distance:0m"
 */
export function parseSrtTelemetryFields(text: string): {
  fields: Record<string, string>;
  fieldOrder: string[];
} {
  const fields: Record<string, string> = {};
  const fieldOrder: string[] = [];

  const normalized = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Match Key:Value pairs (allowing optional space after colon, e.g. "Signal:4" or "Signal: 4")
  const kvRegex = /([A-Za-z][A-Za-z0-9_.-]{0,24}):\s*([^\s]+(?:\s+(?![A-Za-z][A-Za-z0-9_.-]{0,24}:)[^\s]+)*)/g;
  let match: RegExpExecArray | null;
  while ((match = kvRegex.exec(normalized)) !== null) {
    const key = match[1].trim();
    const value = match[2].trim();
    if (!key || !value) continue;
    if (!(key in fields)) {
      fieldOrder.push(key);
    }
    fields[key] = value;
  }

  return { fields, fieldOrder };
}

export function parseSrtText(
  rawSrt: string,
  fileName: string,
  source: 'external-srt' | 'embedded-mp4' = 'external-srt',
  rawBytes?: Uint8Array
): SrtTimeline {
  const cleaned = rawSrt.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = cleaned.split(/\n{2,}/);
  const cues: SrtCue[] = [];
  const discoveredFields = new Set<string>();

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;

    let timeLineIdx = 0;
    let index = cues.length + 1;

    if (/^\d+$/.test(lines[0])) {
      index = Number(lines[0]);
      timeLineIdx = 1;
    }

    const timeLine = lines[timeLineIdx];
    if (!timeLine || !timeLine.includes('-->')) continue;

    const [startRaw, endRaw] = timeLine.split('-->');
    const startMs = parseSrtTimestamp(startRaw);
    const endMs = parseSrtTimestamp(endRaw.split(/\s+/)[0] ?? '');
    const bodyLines = lines.slice(timeLineIdx + 1);
    const rawText = bodyLines.join(' ').trim();
    if (!rawText) continue;

    const { fields, fieldOrder } = parseSrtTelemetryFields(rawText);
    for (const key of fieldOrder) {
      discoveredFields.add(key);
    }

    cues.push({
      index,
      startMs,
      endMs: Math.max(endMs, startMs + 100),
      rawText,
      fields,
      fieldOrder,
    });
  }

  cues.sort((a, b) => a.startMs - b.startMs);

  const availableFields = Array.from(discoveredFields).sort((a, b) => {
    const ia = CANONICAL_FIELD_ORDER.indexOf(a);
    const ib = CANONICAL_FIELD_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const maxFieldTexts: Record<string, string> = {};
  for (const cue of cues) {
    const tokens = buildSrtRenderTokens(cue, []);
    for (const token of tokens) {
      if (token.kind === 'signal') continue;
      const slotKey = getSrtTokenSlotKey(token);
      const display = getSrtTokenDisplayText(token);
      if (!display) continue;
      const padded = display.replace(/\d/g, '8');
      const prev = maxFieldTexts[slotKey];
      if (!prev || padded.length > prev.length) {
        maxFieldTexts[slotKey] = padded;
      }
    }
  }

  return {
    source,
    fileName,
    cues,
    availableFields,
    maxFieldTexts,
    rawText: rawSrt,
    ...(rawBytes ? { rawBytes } : {}),
  };
}

/**
 * Binary search for active SRT cue at `timeMs`.
 */
export function findSrtCueAtTime(timeline: SrtTimeline | null, timeMs: number): SrtCue | null {
  if (!timeline || timeline.cues.length === 0) return null;
  const cues = timeline.cues;
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startMs <= timeMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const candidate = cues[hi];
  if (!candidate) return null;
  if (timeMs >= candidate.startMs && timeMs <= candidate.endMs + 250) {
    return candidate;
  }
  return null;
}

export type SrtRenderToken =
  | { kind: 'signal'; level: number }
  | { kind: 'ch'; value: string }
  | { kind: 'flighttime'; value: string }
  | { kind: 'delay'; value: string }
  | { kind: 'bitrate'; value: string }
  | { kind: 'distance'; value: string }
  | { kind: 'sbat'; value: string }
  | { kind: 'gbat'; value: string }
  | { kind: 'airtemp'; value: string }
  | { kind: 'gndtemp'; value: string }
  | { kind: 'field'; key: string; value: string }
  | { kind: 'raw'; text: string };

export function getSrtTokenSlotKey(token: SrtRenderToken): string {
  if (token.kind === 'field') {
    return `field:${token.key.toLowerCase()}`;
  }
  return token.kind;
}

export function getSrtTokenDisplayText(token: SrtRenderToken): string {
  switch (token.kind) {
    case 'signal':
      return '';
    case 'field':
      return `${token.key}:${token.value}`;
    case 'raw':
      return token.text;
    default:
      return token.value;
  }
}

function formatVoltageUnit(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/[vV]$/.test(trimmed)) return trimmed;
  return `${trimmed}V`;
}

function formatCelsiusUnit(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/°\s*[cCfF]$/.test(trimmed)) return trimmed;
  if (/(\d|\s)[cC]$/.test(trimmed)) {
    return trimmed.replace(/[cC]$/, '°C');
  }
  return `${trimmed}°C`;
}

function formatFlightTime(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;

  const colonMatch = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(trimmed);
  if (colonMatch) {
    let totalSec = 0;
    if (colonMatch[3] !== undefined) {
      totalSec =
        Number(colonMatch[1]) * 3600 +
        Number(colonMatch[2]) * 60 +
        Number(colonMatch[3]);
    } else {
      totalSec = Number(colonMatch[1]) * 60 + Number(colonMatch[2]);
    }
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  const secMatch = /^(\d+(?:\.\d+)?)\s*(?:s|sec)?$/i.exec(trimmed);
  if (secMatch) {
    const totalSec = Math.max(0, Math.floor(Number(secMatch[1])));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  return trimmed;
}

export function buildSrtRenderTokens(
  cue: SrtCue,
  hiddenFields: string[],
  customFieldOrder?: string[]
): SrtRenderToken[] {
  if (cue.fieldOrder.length === 0) {
    return cue.rawText ? [{ kind: 'raw', text: cue.rawText }] : [];
  }

  const hiddenSet = new Set(hiddenFields.map((f) => f.toLowerCase()));
  let orderedKeys = cue.fieldOrder;
  if (customFieldOrder && customFieldOrder.length > 0) {
    const rankMap = new Map<string, number>();
    customFieldOrder.forEach((key, idx) => {
      const lower = key.toLowerCase();
      if (!rankMap.has(lower)) {
        rankMap.set(lower, idx);
      }
    });
    const origIdxMap = new Map<string, number>();
    cue.fieldOrder.forEach((key, idx) => {
      origIdxMap.set(key.toLowerCase(), idx);
    });
    orderedKeys = [...cue.fieldOrder].sort((a, b) => {
      const ra = rankMap.get(a.toLowerCase());
      const rb = rankMap.get(b.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return (origIdxMap.get(a.toLowerCase()) ?? 0) - (origIdxMap.get(b.toLowerCase()) ?? 0);
    });
  }

  const tokens: SrtRenderToken[] = [];

  for (const key of orderedKeys) {
    const keyLower = key.toLowerCase();
    if (hiddenSet.has(keyLower)) continue;
    const val = cue.fields[key];
    if (!val) continue;

    if (keyLower === 'signal') {
      const parsed = Number.parseInt(val, 10);
      if (Number.isFinite(parsed)) {
        tokens.push({ kind: 'signal', level: Math.max(0, Math.min(4, parsed)) });
        continue;
      }
    }
    if (keyLower === 'ch') {
      tokens.push({ kind: 'ch', value: val });
      continue;
    }
    if (keyLower === 'flighttime') {
      tokens.push({ kind: 'flighttime', value: formatFlightTime(val) });
      continue;
    }
    if (keyLower === 'delay') {
      tokens.push({ kind: 'delay', value: val });
      continue;
    }
    if (keyLower === 'bitrate') {
      tokens.push({ kind: 'bitrate', value: val });
      continue;
    }
    if (keyLower === 'distance') {
      tokens.push({ kind: 'distance', value: val });
      continue;
    }
    if (keyLower === 'sbat' || keyLower === 'vbat') {
      tokens.push({ kind: 'sbat', value: formatVoltageUnit(val) });
      continue;
    }
    if (keyLower === 'gbat') {
      tokens.push({ kind: 'gbat', value: formatVoltageUnit(val) });
      continue;
    }
    if (keyLower === 'airtemp') {
      tokens.push({ kind: 'airtemp', value: formatCelsiusUnit(val) });
      continue;
    }
    if (keyLower === 'gndtemp' || keyLower === 'gtemp') {
      tokens.push({ kind: 'gndtemp', value: formatCelsiusUnit(val) });
      continue;
    }

    tokens.push({ kind: 'field', key, value: val });
  }

  return tokens;
}
