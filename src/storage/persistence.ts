import type { FirmwareType, FontPresetId, OsdOptions, RenderOptions, ThemeMode } from '../types/osd';

const THEME_KEY = 'fpv-osd-theme';
const FIRMWARE_KEY = 'fpv-osd-firmware';
const OPTIONS_KEY = 'fpv-osd-options';
const DEFAULT_FONT_MIGRATION_KEY = 'fpv-osd-default-font-europa-v2';
const RENDER_KEY = 'fpv-osd-render';
const PLAYER_AUDIO_KEY = 'fpv-osd-audio';

const DB_NAME = 'fpv-osd-player-cache';
const DB_VERSION = 1;
const FONT_STORE = 'customFonts';
const CUSTOM_FONT_RECORD_KEY = 'activeCustomFont';

const VALID_FONT_PRESETS = new Set<FontPresetId>([
  'europa',
  'ascent',
  'blinder',
  'clash',
  'conthrax',
  'dji',
  'hemi',
  'neue',
  'nexus',
  'scribble',
  'sphere',
  'betaflight-mono',
]);

export const DEFAULT_OSD_OPTIONS: OsdOptions = {
  offsetX: 0,
  offsetY: 0,
  fontPreset: 'europa',
  fontVariant: 'regular',
  srtEnabled: true,
  hiddenSrtFields: [],
  srtPosition: 'bottom',
  srtScale: 1,
};

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  encoder: 'auto',
  bitrateMbps: 25,
  upscale1440p: false,
};

export interface CachedCustomFontRecord {
  id: string;
  name: string;
  blob: Blob;
  updatedAt: number;
}

export function loadThemeMode(): ThemeMode {
  try {
    const val = localStorage.getItem(THEME_KEY);
    return val === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveThemeMode(theme: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadFirmwareChoice(): FirmwareType {
  try {
    const val = localStorage.getItem(FIRMWARE_KEY);
    if (
      val === 'betaflight' ||
      val === 'inav' ||
      val === 'ardupilot' ||
      val === 'kiss' ||
      val === 'quicksilver'
    ) {
      return val;
    }
  } catch {
    // ignore
  }
  return 'betaflight';
}

export function saveFirmwareChoice(fw: FirmwareType): void {
  try {
    localStorage.setItem(FIRMWARE_KEY, fw);
  } catch {
    // ignore
  }
}

export function loadOsdOptions(): OsdOptions {
  try {
    const raw = localStorage.getItem(OPTIONS_KEY);
    const migrated = localStorage.getItem(DEFAULT_FONT_MIGRATION_KEY) === '1';
    if (!migrated) {
      localStorage.setItem(DEFAULT_FONT_MIGRATION_KEY, '1');
    }
    if (!raw) return DEFAULT_OSD_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<OsdOptions>;
    const rawPreset = parsed.fontPreset as string | undefined;
    let fontPreset: FontPresetId =
      rawPreset && VALID_FONT_PRESETS.has(rawPreset as FontPresetId)
        ? (rawPreset as FontPresetId)
        : 'europa';
    if (!migrated && (!rawPreset || rawPreset === 'auto-walksnail-avatar' || rawPreset === 'ascent-p1')) {
      fontPreset = 'europa';
    }
    const next: OsdOptions = {
      offsetX: typeof parsed.offsetX === 'number' ? parsed.offsetX : 0,
      offsetY: typeof parsed.offsetY === 'number' ? parsed.offsetY : 0,
      fontPreset,
      fontVariant: parsed.fontVariant === 'night' ? 'night' : 'regular',
      srtEnabled: typeof parsed.srtEnabled === 'boolean' ? parsed.srtEnabled : true,
      hiddenSrtFields: Array.isArray(parsed.hiddenSrtFields) ? parsed.hiddenSrtFields : [],
      srtPosition: parsed.srtPosition === 'top' ? 'top' : 'bottom',
      srtScale: typeof parsed.srtScale === 'number' ? parsed.srtScale : 1,
    };
    if (!migrated) {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
    }
    return next;
  } catch {
    return DEFAULT_OSD_OPTIONS;
  }
}

export function saveOsdOptions(opts: OsdOptions): void {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(opts));
  } catch {
    // ignore
  }
}

export function loadRenderOptions(): RenderOptions {
  try {
    const raw = localStorage.getItem(RENDER_KEY);
    if (!raw) return DEFAULT_RENDER_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<RenderOptions>;
    return {
      encoder: parsed.encoder ?? 'auto',
      bitrateMbps: typeof parsed.bitrateMbps === 'number' ? parsed.bitrateMbps : 25,
      upscale1440p: Boolean(parsed.upscale1440p),
    };
  } catch {
    return DEFAULT_RENDER_OPTIONS;
  }
}

export function saveRenderOptions(opts: RenderOptions): void {
  try {
    localStorage.setItem(RENDER_KEY, JSON.stringify(opts));
  } catch {
    // ignore
  }
}

function openFontDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FONT_STORE)) {
        db.createObjectStore(FONT_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCachedCustomFont(file: File | Blob, name: string): Promise<void> {
  const db = await openFontDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FONT_STORE, 'readwrite');
    const store = tx.objectStore(FONT_STORE);
    const record: CachedCustomFontRecord = {
      id: CUSTOM_FONT_RECORD_KEY,
      name,
      blob: file,
      updatedAt: Date.now(),
    };
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadCachedCustomFont(): Promise<CachedCustomFontRecord | null> {
  try {
    const db = await openFontDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(FONT_STORE, 'readonly');
      const store = tx.objectStore(FONT_STORE);
      const req = store.get(CUSTOM_FONT_RECORD_KEY);
      req.onsuccess = () => resolve((req.result as CachedCustomFontRecord) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearCachedCustomFont(): Promise<void> {
  try {
    const db = await openFontDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FONT_STORE, 'readwrite');
      const store = tx.objectStore(FONT_STORE);
      store.delete(CUSTOM_FONT_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export interface PlayerAudioPrefs {
  volume: number;
  muted: boolean;
}

export const DEFAULT_AUDIO_PREFS: PlayerAudioPrefs = {
  volume: 1,
  muted: false,
};

export function loadAudioPrefs(): PlayerAudioPrefs {
  try {
    const raw = localStorage.getItem(PLAYER_AUDIO_KEY);
    if (!raw) return DEFAULT_AUDIO_PREFS;
    const parsed = JSON.parse(raw) as Partial<PlayerAudioPrefs>;
    const volume =
      typeof parsed.volume === 'number' && parsed.volume >= 0 && parsed.volume <= 1
        ? parsed.volume
        : 1;
    const muted = Boolean(parsed.muted);
    return { volume, muted };
  } catch {
    return DEFAULT_AUDIO_PREFS;
  }
}

export function saveAudioPrefs(prefs: PlayerAudioPrefs): void {
  try {
    localStorage.setItem(PLAYER_AUDIO_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export async function resetAllPersistedSettings(): Promise<void> {
  try {
    localStorage.removeItem(THEME_KEY);
    localStorage.removeItem(FIRMWARE_KEY);
    localStorage.removeItem(OPTIONS_KEY);
    localStorage.removeItem(RENDER_KEY);
    localStorage.removeItem(PLAYER_AUDIO_KEY);
  } catch {
    // ignore
  }
  await clearCachedCustomFont();
}
