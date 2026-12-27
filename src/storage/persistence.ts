import type {
  FirmwareType,
  FontPresetId,
  FontResolution,
  OsdMask,
  OsdOptions,
  PlaybackEngine,
  PlayerAspectRatio,
  PlaylistSortMode,
  RenderOptions,
  ScalingQuality,
  ThemeMode,
} from '../types/osd';

const THEME_KEY = 'fpv-osd-theme';
const FIRMWARE_KEY = 'fpv-osd-firmware';
const OPTIONS_KEY = 'fpv-osd-options';
const TOGGLES_MIGRATION_KEY = 'fpv-osd-toggles-off-v3';
const STYMODE_HIDDEN_MIGRATION_KEY = 'fpv-osd-stymode-off-v1';
const RENDER_KEY = 'fpv-osd-render';
const ENCODER_H264_MIGRATION_KEY = 'fpv-osd-encoder-h264-v1';
const PLAYER_AUDIO_KEY = 'fpv-osd-audio';
const PLAYBACK_SPEED_KEY = 'fpv-osd-playback-speed';
const PLAYBACK_ENGINE_KEY = 'fpv-osd-playback-engine';
const ASPECT_RATIO_KEY = 'fpv-osd-aspect-ratio';
const PLAYLIST_SORT_KEY = 'fpv-osd-playlist-sort';
const RENDER_CHIME_KEY = 'fpv-osd-render-chime';

const DB_NAME = 'fpv-osd-player-cache';
const DB_VERSION = 1;
const FONT_STORE = 'customFonts';
const CUSTOM_FONT_RECORD_KEY = 'activeCustomFont';

const VALID_FONT_PRESETS = new Set<FontPresetId>([
  'ascent',
  'bf-betaflight',
  'bf-bold',
  'bf-clarity',
  'bf-digital',
  'bf-extra-large',
  'bf-impact',
  'bf-impact-mini',
  'bf-large',
  'bf-vision',
  'bkleiner-minimal',
  'blinder',
  'clash',
  'conthrax',
  'dji',
  'emuflight',
  'europa',
  'evilm1',
  'hemi',
  'ligen-rainbow',
  'mainframe',
  'material-osd',
  'neue',
  'nexus',
  'ondrascz-minimal',
  'ondrascz-synthwave',
  'openipc-ubuntumono',
  'retro-boxy-bold',
  'retro-cozette',
  'retro-ibm-bios',
  'retro-ibm-vga',
  'retro-kenpixel',
  'retro-mbf-big',
  'retro-monocraft',
  'retro-public-pixel',
  'retro-spleen',
  'retro-terminus',
  'retro-unscii',
  'retro-victoria-bold',
  'scribble',
  'slappy-graffiti',
  'sphere',
  'team-bbl',
  'vicewize',
  'visionplus',
  'walksnail-stock',
  'wtf-classic',
]);

const VALID_SCALING_QUALITIES = new Set<ScalingQuality>([
  'nearest',
  'bilinear',
  'bicubic',
  'lanczos',
]);

const VALID_FONT_RESOLUTIONS = new Set<FontResolution>(['720p', '1080p', '1440p', '2160p']);

export const PLAYBACK_SPEED_OPTIONS = [0.25, 0.5, 1, 2, 3, 4, 5, 10] as const;

export const DEFAULT_OSD_OPTIONS: OsdOptions = {
  osdEnabled: false,
  offsetX: 0,
  offsetY: 0,
  fontPreset: 'europa',
  fontVariant: 'regular',
  fontResolution: '1080p',
  osdOutlineEnabled: false,
  osdOutlineThickness: 3,
  osdOutlineColor: '#000000',
  osdOutlineOpacity: 1,
  srtEnabled: false,
  hiddenSrtFields: ['STYMode'],
  srtFieldOrder: [],
  srtPosition: 'bottom',
  srtScale: 1,
  srtMargin: 28,
  srtEdgeMargin: 12,
  srtBgOpacity: 0.72,
  masks: [],
};

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  encoder: 'webcodecs-h264',
  bitrateMbps: 25,
  scalingQuality: 'lanczos',
  muteAudio: true,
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

function sanitizeMasks(raw: unknown): OsdMask[] {
  if (!Array.isArray(raw)) return [];
  const valid: OsdMask[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Partial<OsdMask>;
    if (
      typeof m.id === 'string' &&
      typeof m.x === 'number' &&
      typeof m.y === 'number' &&
      typeof m.width === 'number' &&
      typeof m.height === 'number' &&
      Number.isFinite(m.x) &&
      Number.isFinite(m.y) &&
      Number.isFinite(m.width) &&
      Number.isFinite(m.height) &&
      m.width > 0.005 &&
      m.height > 0.005
    ) {
      valid.push({
        id: m.id,
        x: Math.max(0, Math.min(0.99, m.x)),
        y: Math.max(0, Math.min(0.99, m.y)),
        width: Math.max(0.01, Math.min(1, m.width)),
        height: Math.max(0.01, Math.min(1, m.height)),
      });
    }
  }
  return valid;
}

export function loadOsdOptions(): OsdOptions {
  try {
    const raw = localStorage.getItem(OPTIONS_KEY);
    const migrated = localStorage.getItem(TOGGLES_MIGRATION_KEY) === '1';
    const styModeMigrated = localStorage.getItem(STYMODE_HIDDEN_MIGRATION_KEY) === '1';
    if (!migrated) {
      localStorage.setItem(TOGGLES_MIGRATION_KEY, '1');
    }
    if (!styModeMigrated) {
      localStorage.setItem(STYMODE_HIDDEN_MIGRATION_KEY, '1');
    }
    if (!raw) return DEFAULT_OSD_OPTIONS;

    const parsed = JSON.parse(raw) as Partial<OsdOptions>;
    const rawPreset = parsed.fontPreset as string | undefined;
    const normalizedPreset = rawPreset === 'ws-neue' ? 'neue' : rawPreset;
    const fontPreset: FontPresetId =
      normalizedPreset && VALID_FONT_PRESETS.has(normalizedPreset as FontPresetId)
        ? (normalizedPreset as FontPresetId)
        : 'europa';

    const rawRes = parsed.fontResolution as string | undefined;
    const fontResolution: FontResolution =
      rawRes && VALID_FONT_RESOLUTIONS.has(rawRes as FontResolution)
        ? (rawRes as FontResolution)
        : '1080p';

    const next: OsdOptions = {
      osdEnabled: migrated && typeof parsed.osdEnabled === 'boolean' ? parsed.osdEnabled : false,
      offsetX: typeof parsed.offsetX === 'number' ? parsed.offsetX : 0,
      offsetY: typeof parsed.offsetY === 'number' ? parsed.offsetY : 0,
      fontPreset,
      fontVariant: parsed.fontVariant === 'night' ? 'night' : 'regular',
      fontResolution,
      osdOutlineEnabled: typeof parsed.osdOutlineEnabled === 'boolean' ? parsed.osdOutlineEnabled : false,
      osdOutlineThickness:
        typeof parsed.osdOutlineThickness === 'number' && Number.isFinite(parsed.osdOutlineThickness)
          ? Math.max(1, Math.min(15, Math.round(parsed.osdOutlineThickness)))
          : 3,
      osdOutlineColor:
        typeof parsed.osdOutlineColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.osdOutlineColor)
          ? parsed.osdOutlineColor.toLowerCase()
          : '#000000',
      osdOutlineOpacity:
        typeof parsed.osdOutlineOpacity === 'number' && Number.isFinite(parsed.osdOutlineOpacity)
          ? Math.max(0, Math.min(1, parsed.osdOutlineOpacity))
          : 1,
      srtEnabled: migrated && typeof parsed.srtEnabled === 'boolean' ? parsed.srtEnabled : false,
      hiddenSrtFields: (() => {
        const list = Array.isArray(parsed.hiddenSrtFields)
          ? parsed.hiddenSrtFields.filter((f): f is string => typeof f === 'string')
          : [];
        if (!styModeMigrated && !list.some((f) => f.toLowerCase() === 'stymode')) {
          return [...list, 'STYMode'];
        }
        return list;
      })(),
      srtFieldOrder: Array.isArray(parsed.srtFieldOrder)
        ? parsed.srtFieldOrder.filter((f): f is string => typeof f === 'string')
        : [],
      srtPosition: parsed.srtPosition === 'top' ? 'top' : 'bottom',
      srtScale:
        typeof parsed.srtScale === 'number' && Number.isFinite(parsed.srtScale)
          ? Math.max(0.5, Math.min(2, parsed.srtScale))
          : 1,
      srtMargin:
        typeof parsed.srtMargin === 'number' && Number.isFinite(parsed.srtMargin)
          ? Math.max(6, Math.min(64, parsed.srtMargin))
          : 28,
      srtEdgeMargin:
        typeof parsed.srtEdgeMargin === 'number' && Number.isFinite(parsed.srtEdgeMargin)
          ? Math.max(0, Math.min(200, parsed.srtEdgeMargin))
          : 12,
      srtBgOpacity:
        typeof parsed.srtBgOpacity === 'number' && Number.isFinite(parsed.srtBgOpacity)
          ? Math.max(0, Math.min(1, parsed.srtBgOpacity))
          : 0.72,
      masks: sanitizeMasks(parsed.masks),
    };
    if (!migrated || !styModeMigrated) {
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
    const migrated = localStorage.getItem(ENCODER_H264_MIGRATION_KEY) === '1';
    if (!migrated) {
      localStorage.setItem(ENCODER_H264_MIGRATION_KEY, '1');
    }
    if (!raw) return DEFAULT_RENDER_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<RenderOptions>;
    const encoder =
      migrated &&
      (parsed.encoder === 'webcodecs-hevc' || parsed.encoder === 'quicktime-mov')
        ? parsed.encoder
        : 'webcodecs-h264';
    const rawQuality = parsed.scalingQuality as string | undefined;
    const scalingQuality: ScalingQuality =
      rawQuality && VALID_SCALING_QUALITIES.has(rawQuality as ScalingQuality)
        ? (rawQuality as ScalingQuality)
        : 'lanczos';
    const next: RenderOptions = {
      encoder,
      bitrateMbps: typeof parsed.bitrateMbps === 'number' ? parsed.bitrateMbps : 25,
      scalingQuality,
      muteAudio: typeof parsed.muteAudio === 'boolean' ? parsed.muteAudio : true,
    };
    if (!migrated) {
      localStorage.setItem(RENDER_KEY, JSON.stringify(next));
    }
    return next;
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
  try {
    await new Promise<void>((resolve, reject) => {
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
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export async function loadCachedCustomFont(): Promise<CachedCustomFontRecord | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await openFontDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db!.transaction(FONT_STORE, 'readonly');
      const store = tx.objectStore(FONT_STORE);
      const req = store.get(CUSTOM_FONT_RECORD_KEY);
      let result: CachedCustomFontRecord | null = null;
      req.onsuccess = () => {
        result = (req.result as CachedCustomFontRecord) ?? null;
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function clearCachedCustomFont(): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openFontDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(FONT_STORE, 'readwrite');
      const store = tx.objectStore(FONT_STORE);
      store.delete(CUSTOM_FONT_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } catch {
    // ignore
  } finally {
    db?.close();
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

export function loadPlaybackSpeed(): number {
  try {
    const raw = localStorage.getItem(PLAYBACK_SPEED_KEY);
    if (!raw) return 1;
    const parsed = Number(raw);
    return (PLAYBACK_SPEED_OPTIONS as readonly number[]).includes(parsed) ? parsed : 1;
  } catch {
    return 1;
  }
}

export function savePlaybackSpeed(speed: number): void {
  try {
    localStorage.setItem(PLAYBACK_SPEED_KEY, String(speed));
  } catch {
    // ignore
  }
}

export function loadAspectRatio(): PlayerAspectRatio {
  try {
    const val = localStorage.getItem(ASPECT_RATIO_KEY);
    return val === '4:3' || val === '16:9' ? val : 'native';
  } catch {
    return 'native';
  }
}

export function saveAspectRatio(ratio: PlayerAspectRatio): void {
  try {
    localStorage.setItem(ASPECT_RATIO_KEY, ratio);
  } catch {
    // ignore
  }
}

export function loadPlaybackEngine(): PlaybackEngine {
  try {
    const val = localStorage.getItem(PLAYBACK_ENGINE_KEY);
    if (val === 'webcodecs-buffered' || val === 'native' || val === 'webcodecs-single') {
      return val;
    }
    return 'webcodecs-single';
  } catch {
    return 'webcodecs-single';
  }
}

export function savePlaybackEngine(engine: PlaybackEngine): void {
  try {
    localStorage.setItem(PLAYBACK_ENGINE_KEY, engine);
  } catch {
    // ignore
  }
}

export function loadPlaylistSortMode(): PlaylistSortMode {
  try {
    return localStorage.getItem(PLAYLIST_SORT_KEY) === 'custom' ? 'custom' : 'automatic';
  } catch {
    return 'automatic';
  }
}

export function savePlaylistSortMode(mode: PlaylistSortMode): void {
  try {
    localStorage.setItem(PLAYLIST_SORT_KEY, mode);
  } catch {
    // ignore
  }
}

export function loadRenderChimeEnabled(): boolean {
  try {
    return localStorage.getItem(RENDER_CHIME_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveRenderChimeEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(RENDER_CHIME_KEY, enabled ? '1' : '0');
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
    localStorage.removeItem(PLAYBACK_SPEED_KEY);
    localStorage.removeItem(ASPECT_RATIO_KEY);
    localStorage.removeItem(PLAYLIST_SORT_KEY);
    localStorage.removeItem(RENDER_CHIME_KEY);
  } catch {
    // ignore
  }
  await clearCachedCustomFont();
}
