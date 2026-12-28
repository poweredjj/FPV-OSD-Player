import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { CreditsModal } from './components/CreditsModal';
import { InfoModal } from './components/InfoModal';
import { KeyShortcutsModal } from './components/KeyShortcutsModal';
import { OsdOptionsModal } from './components/OsdOptionsModal';
import { PlayerViewport, type PlayerViewportHandle } from './components/PlayerViewport';
import { PlaylistModal } from './components/PlaylistModal';
import { TopBar } from './components/TopBar';
import { computeRecommendedBitrateMbps, exportVideoWithOsd } from './export/videoExporter';
import {
  clearBuiltInFontCache,
  generateBuiltInFontAsset,
  getCachedBuiltInFontAsset,
  loadCustomPngFont,
  prefetchAdjacentBuiltInFonts,
  releaseFontAsset,
  retainFontAsset,
} from './osd/fontEngine';
import { clearOsdGlyphMipCache } from './osd/osdRenderer';
import {
  buildMp4CopyWithEmbeddedMetadata,
  serializeOsdTimelineToMspOsd,
  serializeSrtTimeline,
} from './parsers/mp4MetadataEmbedder';
import { inspectMp4File, readTopLevelBoxes } from './parsers/mp4Parser';
import { parseOsdBuffer } from './parsers/osdParser';
import { playRenderCompleteChime, unlockChimeAudio } from './utils/chime';
import { resolveClipEnd, resolveClipStart } from './utils/clipRange';
import {
  ensureDirectoryWritePermission,
  findDirectoryContainingFile,
  isFileSystemAccessSupported,
  pickWritableDirectory,
  writeBlobToDirectory,
  type FsDirectoryHandle,
} from './utils/diskAccess';
import { parseSrtText } from './parsers/srtParser';
import { extractFirstVideoFrameThumbnail } from './parsers/videoThumbnail';
import {
  enqueuePlaylistPrebuffer,
  releasePrebufferedThumbnail,
} from './player/playlistPrebufferCache';
import {
  clearCachedCustomFont,
  DEFAULT_OSD_OPTIONS,
  DEFAULT_RENDER_OPTIONS,
  loadAspectRatio,
  loadCachedCustomFont,
  loadFirmwareChoice,
  loadOsdOptions,
  loadPlaybackEngine,
  loadPlaybackSpeed,
  loadPlaylistSortMode,
  loadRenderChimeEnabled,
  loadRenderOptions,
  loadThemeMode,
  resetAllPersistedSettings,
  saveAspectRatio,
  saveCachedCustomFont,
  saveFirmwareChoice,
  saveOsdOptions,
  savePlaybackEngine,
  savePlaybackSpeed,
  savePlaylistSortMode,
  saveRenderChimeEnabled,
  saveRenderOptions,
  saveThemeMode,
} from './storage/persistence';
import type {
  FirmwareType,
  LoadedFontAsset,
  PlaybackEngine,
  OsdOptions,
  OsdTimeline,
  PlayerAspectRatio,
  PlaylistItem,
  PlaylistSortMode,
  RenderOptions,
  RenderProgress,
  SrtTimeline,
  ThemeMode,
  VideoInfo,
} from './types/osd';

const INITIAL_RENDER_PROGRESS: RenderProgress = {
  status: 'idle',
  progress: 0,
  currentFrame: 0,
  totalFrames: 0,
  fpsSpeed: 0,
  encoderUsed: '',
  outputUrl: null,
  outputFileName: null,
  outputSizeBytes: 0,
  errorMessage: null,
};

function cloneOsdOptions(opts: OsdOptions): OsdOptions {
  return {
    ...opts,
    hiddenSrtFields: [...opts.hiddenSrtFields],
    srtFieldOrder: [...(opts.srtFieldOrder ?? [])],
    masks: opts.masks.map((m) => ({ ...m })),
  };
}

function getFileTitleStem(fileName: string): string {
  return fileName.replace(/\.[^/.]+$/, '').trim().toLowerCase();
}

function stripSegmentSuffix(titleStem: string): string {
  return titleStem.replace(/-\d+$/, '').trim();
}

function findBestCompanionInMap<T>(map: Map<string, T>, videoStem: string): T | null {
  const exact = map.get(videoStem);
  if (exact) return exact;
  const baseVideo = stripSegmentSuffix(videoStem);
  if (!baseVideo) return null;
  const baseExact = map.get(baseVideo);
  if (baseExact) return baseExact;
  for (const [key, val] of map) {
    if (stripSegmentSuffix(key) === baseVideo) {
      return val;
    }
  }
  return null;
}

function findMatchingPlaylistItemsByTitle(
  items: PlaylistItem[],
  companionStem: string,
  hasExactExisting: (item: PlaylistItem) => boolean
): PlaylistItem[] {
  const baseCompanion = stripSegmentSuffix(companionStem);
  return items.filter((it) => {
    if (it.titleStem === companionStem) return true;
    if (hasExactExisting(it)) return false;
    return baseCompanion !== '' && stripSegmentSuffix(it.titleStem) === baseCompanion;
  });
}

function sortPlaylistAlphabetically(items: PlaylistItem[]): PlaylistItem[] {
  return [...items].sort((a, b) =>
    a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' })
  );
}

const MAX_PENDING_COMPANIONS = 200;

function setBoundedCompanion<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_PENDING_COMPANIONS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function releaseItemResources(item: PlaylistItem): void {
  releasePrebufferedThumbnail(item.file);
  if (item.progress.outputUrl) {
    URL.revokeObjectURL(item.progress.outputUrl);
  }
  if (item.customFont?.isCustom) {
    releaseFontAsset(item.customFont);
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadThemeMode());
  const [aspectRatio, setAspectRatio] = useState<PlayerAspectRatio>(() => loadAspectRatio());
  const [playbackEngine, setPlaybackEngine] = useState<PlaybackEngine>(() => loadPlaybackEngine());
  const [clipStartSec, setClipStartSec] = useState<number | null>(null);
  const [clipEndSec, setClipEndSec] = useState<number | null>(null);
  const [firmware, setFirmware] = useState<FirmwareType>(() => loadFirmwareChoice());
  const [osdOptions, setOsdOptions] = useState<OsdOptions>(() => ({
    ...loadOsdOptions(),
    osdEnabled: false,
    srtEnabled: false,
  }));
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => loadRenderOptions());
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(() => loadPlaybackSpeed());

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [osdTimeline, setOsdTimeline] = useState<OsdTimeline | null>(null);
  const [srtTimeline, setSrtTimeline] = useState<SrtTimeline | null>(null);
  const [activeFont, setActiveFont] = useState<LoadedFontAsset | null>(null);
  const [hasCustomFont, setHasCustomFont] = useState(false);
  const [fontBootstrapped, setFontBootstrapped] = useState(false);

  const [addingMask, setAddingMask] = useState(false);
  const [showMasks, setShowMasks] = useState(false);

  const [infoOpen, setInfoOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  const [playlistItems, setPlaylistItems] = useState<PlaylistItem[]>([]);
  const [playlistSortMode, setPlaylistSortMode] = useState<PlaylistSortMode>(() =>
    loadPlaylistSortMode()
  );
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [isBatchRendering, setIsBatchRendering] = useState(false);
  const [embeddingMetadataItemId, setEmbeddingMetadataItemId] = useState<string | null>(null);
  const [downloadingAllCopies, setDownloadingAllCopies] = useState(false);
  const [diskAccessEnabled, setDiskAccessEnabled] = useState(false);
  const diskAccessEnabledRef = useRef(false);
  diskAccessEnabledRef.current = diskAccessEnabled;
  const [renderChimeEnabled, setRenderChimeEnabled] = useState<boolean>(() =>
    loadRenderChimeEnabled()
  );
  const renderChimeEnabledRef = useRef(renderChimeEnabled);
  renderChimeEnabledRef.current = renderChimeEnabled;
  const fallbackDiskDirRef = useRef<FsDirectoryHandle | null>(null);
  const savedRenderOutputUrlsRef = useRef<Set<string>>(new Set());
  const inFlightDiskSaveUrlsRef = useRef<Set<string>>(new Set());
  const savePlaylistArtifactRef = useRef<
    ((
      item: PlaylistItem,
      desiredFileName: string,
      blob: Blob,
      existingUrl?: string
    ) => Promise<{ savedToDisk: boolean; fileName: string }>) | null
  >(null);
  const [trackBannerName, setTrackBannerName] = useState<string | null>(null);

  const [resetVersion, setResetVersion] = useState(0);
  const [autoPlayOnLoad, setAutoPlayOnLoad] = useState(true);
  const batchAbortRef = useRef<AbortController | null>(null);
  const playerViewportRef = useRef<PlayerViewportHandle | null>(null);

  const playlistItemsRef = useRef<PlaylistItem[]>([]);
  playlistItemsRef.current = playlistItems;
  const playlistSortModeRef = useRef<PlaylistSortMode>(playlistSortMode);
  playlistSortModeRef.current = playlistSortMode;
  const activePlaylistIdRef = useRef<string | null>(null);
  activePlaylistIdRef.current = activePlaylistId;

  // Synchronous live-settings refs so rapid edits, switches, and new-item cloning stay atomic
  const osdOptionsRef = useRef<OsdOptions>(osdOptions);
  osdOptionsRef.current = osdOptions;
  const firmwareRef = useRef<FirmwareType>(firmware);
  firmwareRef.current = firmware;
  const aspectRatioRef = useRef<PlayerAspectRatio>(aspectRatio);
  aspectRatioRef.current = aspectRatio;
  const clipRangeRef = useRef<{ startSec: number | null; endSec: number | null }>({
    startSec: clipStartSec,
    endSec: clipEndSec,
  });
  clipRangeRef.current = { startSec: clipStartSec, endSec: clipEndSec };
  const renderOptionsRef = useRef<RenderOptions>(renderOptions);
  renderOptionsRef.current = renderOptions;
  const customFontRef = useRef<LoadedFontAsset | null>(null);
  const osdTimelineRef = useRef<OsdTimeline | null>(osdTimeline);
  osdTimelineRef.current = osdTimeline;
  const srtTimelineRef = useRef<SrtTimeline | null>(srtTimeline);
  srtTimelineRef.current = srtTimeline;

  const isPlayerPlayingRef = useRef(false);
  const playerSessionRef = useRef(0);
  const inspectionChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingCompanionsRef = useRef<{
    osd: Map<string, OsdTimeline>;
    srt: Map<string, SrtTimeline>;
  }>({ osd: new Map(), srt: new Map() });
  const trackBannerTimerRef = useRef<number | null>(null);
  const downloadTimersRef = useRef<Set<number>>(new Set());
  const prevVideoNameRef = useRef<string | null>(null);
  const fontRequestSeqRef = useRef(0);

  const mp4InputRef = useRef<HTMLInputElement | null>(null);
  const osdInputRef = useRef<HTMLInputElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);
  const fontInputRef = useRef<HTMLInputElement | null>(null);

  // Persist theme, sort mode, playback speed, and last-used default settings
  useEffect(() => {
    saveThemeMode(theme);
  }, [theme]);

  useEffect(() => {
    saveAspectRatio(aspectRatio);
  }, [aspectRatio]);

  useEffect(() => {
    savePlaybackEngine(playbackEngine);
  }, [playbackEngine]);

  useEffect(() => {
    savePlaylistSortMode(playlistSortMode);
  }, [playlistSortMode]);

  useEffect(() => {
    saveRenderChimeEnabled(renderChimeEnabled);
  }, [renderChimeEnabled]);

  useEffect(() => {
    saveFirmwareChoice(firmware);
  }, [firmware]);

  useEffect(() => {
    saveOsdOptions(osdOptions);
  }, [osdOptions]);

  useEffect(() => {
    saveRenderOptions(renderOptions);
  }, [renderOptions]);

  useEffect(() => {
    savePlaybackSpeed(playbackSpeed);
  }, [playbackSpeed]);

  // Pin activeFont ImageBitmap while in use so evicted/replaced fonts dispose only once unpinned
  useEffect(() => {
    if (!activeFont) return;
    retainFontAsset(activeFont);
    return () => {
      releaseFontAsset(activeFont);
    };
  }, [activeFont]);

  // Bootstrap cached custom font from IndexedDB before built-in font generation runs
  useEffect(() => {
    let cancelled = false;
    const seq = ++fontRequestSeqRef.current;

    async function bootstrapFont() {
      const cached = await loadCachedCustomFont();
      if (cached && !cancelled && seq === fontRequestSeqRef.current) {
        try {
          const customAsset = await loadCustomPngFont(cached.blob, cached.name);
          if (!cancelled && seq === fontRequestSeqRef.current) {
            customFontRef.current = customAsset;
            setActiveFont(customAsset);
            setHasCustomFont(true);
            setFontBootstrapped(true);
            return;
          }
        } catch {
          await clearCachedCustomFont();
        }
      }

      if (!cancelled) {
        customFontRef.current = null;
        setHasCustomFont(false);
        setFontBootstrapped(true);
      }
    }

    bootstrapFont();
    return () => {
      cancelled = true;
    };
  }, []);

  // Re-generate built-in font atomically whenever firmware, fontPreset, fontResolution, or fontVariant changes
  useEffect(() => {
    if (!fontBootstrapped || hasCustomFont) return;

    const cached = getCachedBuiltInFontAsset(
      osdOptions.fontPreset,
      firmware,
      osdOptions.fontResolution,
      osdOptions.fontVariant
    );
    if (cached) {
      ++fontRequestSeqRef.current;
      setActiveFont((prev) => (prev === cached ? prev : cached));
      return;
    }

    let cancelled = false;
    const seq = ++fontRequestSeqRef.current;

    generateBuiltInFontAsset(
      osdOptions.fontPreset,
      firmware,
      osdOptions.fontResolution,
      osdOptions.fontVariant
    )
      .then((asset) => {
        if (!cancelled && seq === fontRequestSeqRef.current) {
          setActiveFont(asset);
        }
      })
      .catch((err) => {
        if (!cancelled && seq === fontRequestSeqRef.current) {
          setToastError(err instanceof Error ? err.message : 'Failed to load built-in OSD font.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    fontBootstrapped,
    firmware,
    hasCustomFont,
    osdOptions.fontPreset,
    osdOptions.fontResolution,
    osdOptions.fontVariant,
  ]);

  // Pre-warm adjacent built-in fonts in background while OSD Options is open for instant switching
  useEffect(() => {
    if (!optionsOpen || !fontBootstrapped || hasCustomFont) return;
    return prefetchAdjacentBuiltInFonts(
      osdOptions.fontPreset,
      firmware,
      osdOptions.fontResolution,
      osdOptions.fontVariant,
      2
    );
  }, [
    firmware,
    fontBootstrapped,
    hasCustomFont,
    optionsOpen,
    osdOptions.fontPreset,
    osdOptions.fontResolution,
    osdOptions.fontVariant,
  ]);

  // Auto-dismiss transient error notice
  useEffect(() => {
    if (!toastError) return;
    const t = window.setTimeout(() => setToastError(null), 5000);
    return () => window.clearTimeout(t);
  }, [toastError]);

  // Clean up video URL on unmount/change
  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  // Clean up timers, blob URLs, pinned fonts, and GPU caches on unmount
  useEffect(() => {
    const downloadTimers = downloadTimersRef.current;
    return () => {
      batchAbortRef.current?.abort();
      if (trackBannerTimerRef.current !== null) {
        window.clearTimeout(trackBannerTimerRef.current);
        trackBannerTimerRef.current = null;
      }
      for (const tid of downloadTimers) {
        window.clearTimeout(tid);
      }
      downloadTimers.clear();
      for (const item of playlistItemsRef.current) {
        releaseItemResources(item);
      }
      clearOsdGlyphMipCache();
      clearBuiltInFontCache();
    };
  }, []);

  const showTrackBanner = useCallback((name: string) => {
    if (trackBannerTimerRef.current !== null) {
      window.clearTimeout(trackBannerTimerRef.current);
      trackBannerTimerRef.current = null;
    }
    setTrackBannerName(name);
    trackBannerTimerRef.current = window.setTimeout(() => {
      trackBannerTimerRef.current = null;
      setTrackBannerName(null);
    }, 2000);
  }, []);

  // Unified live <-> active playlist item updaters
  const updateOsdOptions = useCallback(
    (updater: OsdOptions | ((prev: OsdOptions) => OsdOptions)) => {
      const prev = osdOptionsRef.current;
      const next = typeof updater === 'function' ? updater(prev) : updater;
      osdOptionsRef.current = next;
      setOsdOptions(next);

      const activeId = activePlaylistIdRef.current;
      if (activeId) {
        setPlaylistItems((items) =>
          items.map((it) => {
            if (it.id !== activeId) return it;
            const isActivelyRendering =
              it.progress.status === 'preparing' ||
              it.progress.status === 'rendering' ||
              it.progress.status === 'muxing';
            let nextProgress = it.progress;
            if (!isActivelyRendering && it.progress.status === 'done') {
              if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
              nextProgress = { ...INITIAL_RENDER_PROGRESS };
            }
            return {
              ...it,
              osdOptions: cloneOsdOptions(next),
              progress: nextProgress,
            };
          })
        );
      }
    },
    []
  );

  const updateFirmware = useCallback((nextFirmware: FirmwareType) => {
    firmwareRef.current = nextFirmware;
    setFirmware(nextFirmware);
    const activeId = activePlaylistIdRef.current;
    if (activeId) {
      setPlaylistItems((items) =>
        items.map((it) => {
          if (it.id !== activeId) return it;
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status === 'done') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          return {
            ...it,
            firmware: nextFirmware,
            progress: nextProgress,
          };
        })
      );
    }
  }, []);

  const updateAspectRatio = useCallback((nextRatio: PlayerAspectRatio) => {
    aspectRatioRef.current = nextRatio;
    setAspectRatio(nextRatio);
    const activeId = activePlaylistIdRef.current;
    if (activeId) {
      setPlaylistItems((items) =>
        items.map((it) => {
          if (it.id !== activeId) return it;
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status === 'done') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          const nextBitrate =
            !it.bitrateLocked && it.videoInfo
              ? computeRecommendedBitrateMbps(
                  it.videoInfo.width,
                  it.videoInfo.height,
                  it.targetHeight > 0 ? it.targetHeight : Math.round(it.videoInfo.height) || 1080,
                  it.videoInfo.fps || 60,
                  nextRatio
                )
              : it.renderOptions.bitrateMbps;
          return {
            ...it,
            aspectRatio: nextRatio,
            renderOptions: {
              ...it.renderOptions,
              bitrateMbps: nextBitrate,
            },
            progress: nextProgress,
          };
        })
      );
    }
  }, []);

  const updateClipRange = useCallback(
    (next: { startSec: number | null; endSec: number | null }) => {
      clipRangeRef.current = next;
      setClipStartSec(next.startSec);
      setClipEndSec(next.endSec);
      const activeId = activePlaylistIdRef.current;
      if (!activeId) return;
      setPlaylistItems((items) =>
        items.map((it) => {
          if (it.id !== activeId) return it;
          if (it.clipStartSec === next.startSec && it.clipEndSec === next.endSec) {
            return it;
          }
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status === 'done') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          return {
            ...it,
            clipStartSec: next.startSec,
            clipEndSec: next.endSec,
            progress: nextProgress,
          };
        })
      );
    },
    []
  );

  const activatePlaylistItem = useCallback(
    (itemOrId: PlaylistItem | string, opts: { autoPlay: boolean; showBanner: boolean }) => {
      const targetId = typeof itemOrId === 'string' ? itemOrId : itemOrId.id;
      const freshFromList = playlistItemsRef.current.find((it) => it.id === targetId);
      const item = freshFromList ?? (typeof itemOrId === 'string' ? null : itemOrId);
      if (!item) return;

      const prevActiveId = activePlaylistIdRef.current;
      if (prevActiveId && prevActiveId !== item.id) {
        const snapshotOpts = cloneOsdOptions(osdOptionsRef.current);
        const snapshotFw = firmwareRef.current;
        const snapshotAr = aspectRatioRef.current;
        const snapshotClip = clipRangeRef.current;
        setPlaylistItems((prev) =>
          prev.map((it) =>
            it.id === prevActiveId
              ? {
                  ...it,
                  firmware: snapshotFw,
                  aspectRatio: snapshotAr,
                  clipStartSec: snapshotClip.startSec,
                  clipEndSec: snapshotClip.endSec,
                  osdOptions: snapshotOpts,
                }
              : it
          )
        );
      }

      activePlaylistIdRef.current = item.id;
      setActivePlaylistId(item.id);
      setAutoPlayOnLoad(opts.autoPlay);
      prevVideoNameRef.current = item.file.name;

      const nextOsdOpts = cloneOsdOptions({
        ...item.osdOptions,
        osdEnabled: Boolean(item.osdTimeline) && item.osdOptions.osdEnabled,
        srtEnabled: Boolean(item.srtTimeline) && item.osdOptions.srtEnabled,
      });

      osdOptionsRef.current = nextOsdOpts;
      firmwareRef.current = item.firmware;
      aspectRatioRef.current = item.aspectRatio;
      clipRangeRef.current = {
        startSec: item.clipStartSec ?? null,
        endSec: item.clipEndSec ?? null,
      };
      osdTimelineRef.current = item.osdTimeline;
      srtTimelineRef.current = item.srtTimeline;

      setOsdOptions(nextOsdOpts);
      setFirmware(item.firmware);
      setAspectRatio(item.aspectRatio);
      setClipStartSec(item.clipStartSec ?? null);
      setClipEndSec(item.clipEndSec ?? null);
      setOsdTimeline(item.osdTimeline);
      setSrtTimeline(item.srtTimeline);
      setVideoFile(item.file);
      setVideoInfo(item.videoInfo);

      const nextUrl = URL.createObjectURL(item.file);
      setVideoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });

      if (item.customFont) {
        ++fontRequestSeqRef.current;
        customFontRef.current = item.customFont;
        setHasCustomFont(true);
        setActiveFont(item.customFont);
      } else {
        customFontRef.current = null;
        setHasCustomFont(false);
        const cached = getCachedBuiltInFontAsset(
          nextOsdOpts.fontPreset,
          item.firmware,
          nextOsdOpts.fontResolution,
          nextOsdOpts.fontVariant
        );
        if (cached) {
          ++fontRequestSeqRef.current;
          setActiveFont(cached);
        }
      }

      if (opts.showBanner) {
        const items = playlistItemsRef.current;
        const idx = items.findIndex((it) => it.id === item.id);
        const prefix = idx >= 0 && items.length > 0 ? `${idx + 1}/${items.length} · ` : '';
        showTrackBanner(`${prefix}${item.file.name}`);
      }
    },
    [showTrackBanner]
  );

  const enqueuePlaylistInspection = useCallback(
    (itemId: string, file: File, sessionToken: number, hadActiveTemplateOnCreation: boolean) => {
      inspectionChainRef.current = inspectionChainRef.current.then(async () => {
        if (playerSessionRef.current !== sessionToken) return;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 120));
        if (playerSessionRef.current !== sessionToken) return;
        let detectedFps = 0;
        try {
          const inspected = await inspectMp4File(file);
          if (playerSessionRef.current !== sessionToken) return;
          detectedFps = inspected.videoInfo.fps || 0;

          const existingItem = playlistItemsRef.current.find((it) => it.id === itemId);
          const stem = existingItem?.titleStem ?? getFileTitleStem(file.name);
          const pendingOsd = findBestCompanionInMap(pendingCompanionsRef.current.osd, stem);
          const pendingSrt = findBestCompanionInMap(pendingCompanionsRef.current.srt, stem);

          let newlyResolvedOsd: OsdTimeline | null = null;
          let newlyResolvedSrt: SrtTimeline | null = null;
          let resolvedFirmware: FirmwareType | null = null;

          setPlaylistItems((prev) =>
            prev.map((it) => {
              if (it.id !== itemId) return it;
              const keepExistingOsd =
                it.osdTimeline?.source === 'external-osd' || Boolean(it.osdTimeline);
              const nextOsd = keepExistingOsd
                ? it.osdTimeline
                : (pendingOsd ?? inspected.embeddedOsd ?? null);
              if (!it.osdTimeline && nextOsd) {
                newlyResolvedOsd = nextOsd;
              }

              const keepExistingSrt =
                it.srtTimeline?.source === 'external-srt' || Boolean(it.srtTimeline);
              const nextSrt = keepExistingSrt
                ? it.srtTimeline
                : (pendingSrt ?? inspected.embeddedSrt ?? null);
              if (!it.srtTimeline && nextSrt) {
                newlyResolvedSrt = nextSrt;
              }

              const srcW = Math.round(inspected.videoInfo.width) || 1920;
              const nativeH = Math.round(inspected.videoInfo.height) || 1080;
              const targetH = it.targetHeight > 0 ? it.targetHeight : nativeH;
              const nextBitrate = it.bitrateLocked
                ? it.renderOptions.bitrateMbps
                : computeRecommendedBitrateMbps(
                    srcW,
                    nativeH,
                    targetH,
                    inspected.videoInfo.fps || 60,
                    it.aspectRatio
                  );

              const nextFirmware =
                !hadActiveTemplateOnCreation &&
                newlyResolvedOsd?.detectedFirmware &&
                !it.osdTimeline
                  ? newlyResolvedOsd.detectedFirmware
                  : it.firmware;
              resolvedFirmware = nextFirmware;

              return {
                ...it,
                videoInfo: inspected.videoInfo,
                osdTimeline: nextOsd,
                srtTimeline: nextSrt,
                embeddedOsd: inspected.embeddedOsd ?? null,
                embeddedSrt: inspected.embeddedSrt ?? null,
                firmware: nextFirmware,
                osdOptions: {
                  ...it.osdOptions,
                  osdEnabled: nextOsd
                    ? newlyResolvedOsd
                      ? true
                      : it.osdOptions.osdEnabled
                    : false,
                  srtEnabled: nextSrt
                    ? newlyResolvedSrt
                      ? true
                      : it.osdOptions.srtEnabled
                    : false,
                },
                targetHeight: targetH,
                renderOptions: {
                  ...it.renderOptions,
                  bitrateMbps: nextBitrate,
                },
              };
            })
          );

          if (activePlaylistIdRef.current === itemId) {
            setVideoInfo((prev) => prev ?? inspected.videoInfo);
            if (newlyResolvedOsd) {
              osdTimelineRef.current = newlyResolvedOsd;
              setOsdTimeline(newlyResolvedOsd);
              const updatedOpts = { ...osdOptionsRef.current, osdEnabled: true };
              osdOptionsRef.current = updatedOpts;
              setOsdOptions(updatedOpts);
              if (resolvedFirmware && resolvedFirmware !== firmwareRef.current) {
                firmwareRef.current = resolvedFirmware;
                setFirmware(resolvedFirmware);
              }
            }
            if (newlyResolvedSrt) {
              srtTimelineRef.current = newlyResolvedSrt;
              setSrtTimeline(newlyResolvedSrt);
              const updatedOpts = { ...osdOptionsRef.current, srtEnabled: true };
              osdOptionsRef.current = updatedOpts;
              setOsdOptions(updatedOpts);
            }
          }
        } catch {
          // ignore inspection error for background item
        }

        enqueuePlaylistPrebuffer(file, {
          includeThumbnail: true,
          includeStartChunk: true,
          onComplete: async (res) => {
            if (playerSessionRef.current !== sessionToken) return;
            if (res.thumbnailUrl) {
              setPlaylistItems((prev) =>
                prev.map((it) =>
                  it.id === itemId
                    ? { ...it, thumbnailUrl: res.thumbnailUrl, inspecting: false }
                    : it
                )
              );
              return;
            }
            try {
              const thumb = await extractFirstVideoFrameThumbnail(file, detectedFps);
              if (playerSessionRef.current !== sessionToken) return;
              setPlaylistItems((prev) =>
                prev.map((it) =>
                  it.id === itemId
                    ? { ...it, thumbnailUrl: thumb ?? it.thumbnailUrl, inspecting: false }
                    : it
                )
              );
            } catch {
              if (playerSessionRef.current !== sessionToken) return;
              setPlaylistItems((prev) =>
                prev.map((it) => (it.id === itemId ? { ...it, inspecting: false } : it))
              );
            }
          },
        });
      });
    },
    []
  );

  // Creates a brand-new PlaylistItem initialized from current active video settings (or last-used defaults when empty)
  const buildNewPlaylistItem = useCallback(
    (
      file: File,
      companionOsd: OsdTimeline | null,
      companionSrt: SrtTimeline | null,
      sourceDirHandle?: FsDirectoryHandle | null
    ): { item: PlaylistItem; hadActiveTemplate: boolean } => {
      const hadActiveVideo =
        Boolean(activePlaylistIdRef.current) && playlistItemsRef.current.length > 0;

      const templateOptions = cloneOsdOptions(osdOptionsRef.current);
      const templateFirmware =
        !hadActiveVideo && companionOsd?.detectedFirmware
          ? companionOsd.detectedFirmware
          : firmwareRef.current;
      const templateAspectRatio = aspectRatioRef.current;
      const templateCustomFont = customFontRef.current;
      const templateRender = { ...renderOptionsRef.current };

      if (templateCustomFont?.isCustom) {
        retainFontAsset(templateCustomFont);
      }

      const nextOsdEnabled = companionOsd
        ? true
        : hadActiveVideo
          ? templateOptions.osdEnabled
          : false;
      const nextSrtEnabled = companionSrt
        ? true
        : hadActiveVideo
          ? templateOptions.srtEnabled
          : false;

      const item: PlaylistItem = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        addedAt: Date.now(),
        file,
        sourceDirHandle: sourceDirHandle ?? null,
        titleStem: getFileTitleStem(file.name),
        videoInfo: null,
        osdTimeline: companionOsd,
        srtTimeline: companionSrt,
        embeddedOsd: null,
        embeddedSrt: null,
        firmware: templateFirmware,
        aspectRatio: templateAspectRatio,
        clipStartSec: null,
        clipEndSec: null,
        osdOptions: {
          ...templateOptions,
          osdEnabled: nextOsdEnabled,
          srtEnabled: nextSrtEnabled,
        },
        customFont: templateCustomFont,
        renderOptions: {
          ...templateRender,
        },
        targetHeight: 0,
        bitrateLocked: false,
        thumbnailUrl: null,
        inspecting: true,
        progress: { ...INITIAL_RENDER_PROGRESS },
      };

      return { item, hadActiveTemplate: hadActiveVideo };
    },
    []
  );

  const loadMp4File = useCallback(
    async (file: File, autoPlay = true) => {
      try {
        const existing = playlistItemsRef.current.find(
          (it) =>
            it.file.name === file.name &&
            it.file.size === file.size &&
            it.file.lastModified === file.lastModified
        );
        if (existing) {
          activatePlaylistItem(existing, { autoPlay, showBanner: false });
          return;
        }

        const stem = getFileTitleStem(file.name);
        const pendingOsd = findBestCompanionInMap(pendingCompanionsRef.current.osd, stem);
        const pendingSrt = findBestCompanionInMap(pendingCompanionsRef.current.srt, stem);

        const { item: newItem, hadActiveTemplate } = buildNewPlaylistItem(
          file,
          pendingOsd,
          pendingSrt
        );

        setPlaylistItems((prev) =>
          playlistSortModeRef.current === 'automatic'
            ? sortPlaylistAlphabetically([...prev, newItem])
            : [...prev, newItem]
        );
        activatePlaylistItem(newItem, { autoPlay, showBanner: false });
        enqueuePlaylistInspection(newItem.id, file, playerSessionRef.current, hadActiveTemplate);
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to load MP4 file.');
      }
    },
    [activatePlaylistItem, buildNewPlaylistItem, enqueuePlaylistInspection]
  );

  const attachOsdToItemId = useCallback(
    async (itemId: string | null, file: File) => {
      const ab = await file.arrayBuffer();
      const parsed = parseOsdBuffer(ab, file.name, 'external-osd');

      if (!itemId) {
        const stem = getFileTitleStem(file.name);
        setBoundedCompanion(pendingCompanionsRef.current.osd, stem, parsed);
        osdTimelineRef.current = parsed;
        setOsdTimeline(parsed);
        updateOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
        if (parsed.detectedFirmware) {
          updateFirmware(parsed.detectedFirmware);
        }
        return;
      }

      let updatedFirmwareForItem: FirmwareType | null = null;
      setPlaylistItems((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status !== 'idle') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          const nextFw = parsed.detectedFirmware ?? it.firmware;
          updatedFirmwareForItem = nextFw;
          return {
            ...it,
            osdTimeline: parsed,
            firmware: nextFw,
            osdOptions: {
              ...it.osdOptions,
              osdEnabled: true,
            },
            progress: nextProgress,
          };
        })
      );

      if (activePlaylistIdRef.current === itemId) {
        osdTimelineRef.current = parsed;
        setOsdTimeline(parsed);
        const nextOpts = { ...osdOptionsRef.current, osdEnabled: true };
        osdOptionsRef.current = nextOpts;
        setOsdOptions(nextOpts);
        if (updatedFirmwareForItem && updatedFirmwareForItem !== firmwareRef.current) {
          firmwareRef.current = updatedFirmwareForItem;
          setFirmware(updatedFirmwareForItem);
        }
      }
    },
    [updateFirmware, updateOsdOptions]
  );

  const attachSrtToItemId = useCallback(
    async (itemId: string | null, file: File) => {
      const ab = await file.arrayBuffer();
      const rawBytes = new Uint8Array(ab);
      const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(rawBytes);
      const parsed = parseSrtText(text, file.name, 'external-srt', rawBytes);
      if (parsed.cues.length === 0) {
        throw new Error('SRT file contained no valid subtitle telemetry cues.');
      }

      if (!itemId) {
        const stem = getFileTitleStem(file.name);
        setBoundedCompanion(pendingCompanionsRef.current.srt, stem, parsed);
        srtTimelineRef.current = parsed;
        setSrtTimeline(parsed);
        updateOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
        return;
      }

      setPlaylistItems((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status !== 'idle') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          return {
            ...it,
            srtTimeline: parsed,
            osdOptions: {
              ...it.osdOptions,
              srtEnabled: true,
            },
            progress: nextProgress,
          };
        })
      );

      if (activePlaylistIdRef.current === itemId) {
        srtTimelineRef.current = parsed;
        setSrtTimeline(parsed);
        const nextOpts = { ...osdOptionsRef.current, srtEnabled: true };
        osdOptionsRef.current = nextOpts;
        setOsdOptions(nextOpts);
      }
    },
    [updateOsdOptions]
  );

  const loadOsdFile = useCallback(
    async (file: File) => {
      try {
        await attachOsdToItemId(activePlaylistIdRef.current, file);
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to parse OSD file.');
      }
    },
    [attachOsdToItemId]
  );

  const loadSrtFile = useCallback(
    async (file: File) => {
      try {
        await attachSrtToItemId(activePlaylistIdRef.current, file);
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to parse SRT file.');
      }
    },
    [attachSrtToItemId]
  );

  const loadPngFontFile = useCallback(async (file: File, targetItemId?: string | null) => {
    try {
      const seq = ++fontRequestSeqRef.current;
      const asset = await loadCustomPngFont(file, file.name);
      await saveCachedCustomFont(file, file.name);
      clearOsdGlyphMipCache();

      const itemToUpdate = targetItemId !== undefined ? targetItemId : activePlaylistIdRef.current;
      if (itemToUpdate) {
        setPlaylistItems((prev) =>
          prev.map((it) => {
            if (it.id !== itemToUpdate) return it;
            if (it.customFont?.isCustom && it.customFont !== asset) {
              releaseFontAsset(it.customFont);
            }
            retainFontAsset(asset);
            const isActivelyRendering =
              it.progress.status === 'preparing' ||
              it.progress.status === 'rendering' ||
              it.progress.status === 'muxing';
            let nextProgress = it.progress;
            if (!isActivelyRendering && it.progress.status === 'done') {
              if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
              nextProgress = { ...INITIAL_RENDER_PROGRESS };
            }
            return {
              ...it,
              customFont: asset,
              progress: nextProgress,
            };
          })
        );
      }

      if (
        (targetItemId === undefined || targetItemId === activePlaylistIdRef.current) &&
        seq === fontRequestSeqRef.current
      ) {
        customFontRef.current = asset;
        setActiveFont(asset);
        setHasCustomFont(true);
      }
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to load PNG font sheet.');
    }
  }, []);

  const handleVideoMetadata = useCallback(
    (meta: { width: number; height: number; durationSec: number }) => {
      const mergeInfo = (prev: VideoInfo | null): VideoInfo | null => {
        if (!prev) return prev;
        const nextWidth = prev.width > 0 ? prev.width : meta.width;
        const nextHeight = prev.height > 0 ? prev.height : meta.height;
        const nextDuration = prev.durationSec > 0 ? prev.durationSec : meta.durationSec;
        const nextBitrate =
          prev.bitrateBps > 0
            ? prev.bitrateBps
            : nextDuration > 0
              ? Math.round((prev.fileSize * 8) / nextDuration)
              : 0;
        if (
          nextWidth === prev.width &&
          nextHeight === prev.height &&
          nextDuration === prev.durationSec &&
          nextBitrate === prev.bitrateBps
        ) {
          return prev;
        }
        return {
          ...prev,
          width: nextWidth,
          height: nextHeight,
          durationSec: nextDuration,
          bitrateBps: nextBitrate,
        };
      };

      setVideoInfo(mergeInfo);
      const activeId = activePlaylistIdRef.current;
      if (activeId) {
        setPlaylistItems((prev) =>
          prev.map((it) => {
            if (it.id !== activeId || !it.videoInfo) return it;
            const updated = mergeInfo(it.videoInfo);
            return updated === it.videoInfo ? it : { ...it, videoInfo: updated };
          })
        );
      }
    },
    []
  );

  const handleClearCustomFont = useCallback(async () => {
    const seq = ++fontRequestSeqRef.current;
    await clearCachedCustomFont();
    clearOsdGlyphMipCache();
    customFontRef.current = null;
    setHasCustomFont(false);

    const activeId = activePlaylistIdRef.current;
    if (activeId) {
      setPlaylistItems((prev) =>
        prev.map((it) => {
          if (it.id !== activeId) return it;
          if (it.customFont?.isCustom) {
            releaseFontAsset(it.customFont);
          }
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status === 'done') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          return {
            ...it,
            customFont: null,
            progress: nextProgress,
          };
        })
      );
    }

    const opts = osdOptionsRef.current;
    const fw = firmwareRef.current;
    const builtIn =
      getCachedBuiltInFontAsset(opts.fontPreset, fw, opts.fontResolution, opts.fontVariant) ??
      (await generateBuiltInFontAsset(opts.fontPreset, fw, opts.fontResolution, opts.fontVariant));
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, []);

  const handleResetToDefaultFont = useCallback(async () => {
    const seq = ++fontRequestSeqRef.current;
    await clearCachedCustomFont();
    clearOsdGlyphMipCache();
    customFontRef.current = null;
    setHasCustomFont(false);

    const nextOpts: OsdOptions = {
      ...osdOptionsRef.current,
      fontPreset: 'europa',
      fontVariant: 'regular',
      fontResolution: '1080p',
    };
    osdOptionsRef.current = nextOpts;
    setOsdOptions(nextOpts);

    const activeId = activePlaylistIdRef.current;
    if (activeId) {
      setPlaylistItems((prev) =>
        prev.map((it) => {
          if (it.id !== activeId) return it;
          if (it.customFont?.isCustom) {
            releaseFontAsset(it.customFont);
          }
          const isActivelyRendering =
            it.progress.status === 'preparing' ||
            it.progress.status === 'rendering' ||
            it.progress.status === 'muxing';
          let nextProgress = it.progress;
          if (!isActivelyRendering && it.progress.status === 'done') {
            if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
            nextProgress = { ...INITIAL_RENDER_PROGRESS };
          }
          return {
            ...it,
            customFont: null,
            osdOptions: cloneOsdOptions(nextOpts),
            progress: nextProgress,
          };
        })
      );
    }

    const fw = firmwareRef.current;
    const builtIn =
      getCachedBuiltInFontAsset('europa', fw, '1080p', 'regular') ??
      (await generateBuiltInFontAsset('europa', fw, '1080p', 'regular'));
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, []);

  const handleResetAll = useCallback(async () => {
    if (batchAbortRef.current) {
      batchAbortRef.current.abort();
      batchAbortRef.current = null;
    }
    setIsBatchRendering(false);
    const seq = ++fontRequestSeqRef.current;

    playerSessionRef.current += 1;
    pendingCompanionsRef.current.osd.clear();
    pendingCompanionsRef.current.srt.clear();
    if (trackBannerTimerRef.current !== null) {
      window.clearTimeout(trackBannerTimerRef.current);
      trackBannerTimerRef.current = null;
    }
    for (const tid of downloadTimersRef.current) {
      window.clearTimeout(tid);
    }
    downloadTimersRef.current.clear();
    setTrackBannerName(null);

    for (const item of playlistItemsRef.current) {
      releaseItemResources(item);
    }
    setPlaylistItems([]);
    setActivePlaylistId(null);
    activePlaylistIdRef.current = null;
    isPlayerPlayingRef.current = false;

    clearOsdGlyphMipCache();
    clearBuiltInFontCache();

    setVideoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    prevVideoNameRef.current = null;
    setVideoFile(null);
    setVideoInfo(null);
    osdTimelineRef.current = null;
    srtTimelineRef.current = null;
    setOsdTimeline(null);
    setSrtTimeline(null);
    setAddingMask(false);
    setShowMasks(false);
    setInfoOpen(false);
    setOptionsOpen(false);
    setCreditsOpen(false);
    setShortcutsOpen(false);
    setPlaylistOpen(false);
    setToastError(null);
    if (mp4InputRef.current) mp4InputRef.current.value = '';
    if (osdInputRef.current) osdInputRef.current.value = '';
    if (srtInputRef.current) srtInputRef.current.value = '';
    if (fontInputRef.current) fontInputRef.current.value = '';

    await resetAllPersistedSettings();
    customFontRef.current = null;
    aspectRatioRef.current = 'native';
    clipRangeRef.current = { startSec: null, endSec: null };
    firmwareRef.current = 'betaflight';
    osdOptionsRef.current = DEFAULT_OSD_OPTIONS;
    renderOptionsRef.current = DEFAULT_RENDER_OPTIONS;

    setTheme('dark');
    setAspectRatio('native');
    setClipStartSec(null);
    setClipEndSec(null);
    setPlaylistSortMode('automatic');
    setFirmware('betaflight');
    setOsdOptions(DEFAULT_OSD_OPTIONS);
    setRenderOptions(DEFAULT_RENDER_OPTIONS);
    setPlaybackSpeed(1);
    setHasCustomFont(false);
    setResetVersion((v) => v + 1);

    const builtIn =
      getCachedBuiltInFontAsset('europa', 'betaflight', '1080p', 'regular') ??
      (await generateBuiltInFontAsset('europa', 'betaflight', '1080p', 'regular'));
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, []);

  const handleSelectPlaylistItem = useCallback(
    (id: string) => {
      if (activePlaylistIdRef.current === id) return;
      const target = playlistItemsRef.current.find((it) => it.id === id);
      if (!target) return;
      activatePlaylistItem(target, { autoPlay: false, showBanner: true });
    },
    [activatePlaylistItem]
  );

  const handleRemovePlaylistItem = useCallback(
    (id: string) => {
      const prevItems = playlistItemsRef.current;
      const idx = prevItems.findIndex((it) => it.id === id);
      if (idx < 0) return;
      const target = prevItems[idx];
      const activeRender =
        target.progress.status === 'preparing' ||
        target.progress.status === 'rendering' ||
        target.progress.status === 'muxing';
      if (activeRender) return;

      releaseItemResources(target);
      const nextItems = prevItems.filter((it) => it.id !== id);
      playlistItemsRef.current = nextItems;
      setPlaylistItems(nextItems);

      if (activePlaylistIdRef.current === id) {
        if (nextItems.length > 0) {
          const nextTarget = nextItems[Math.min(idx, nextItems.length - 1)];
          activatePlaylistItem(nextTarget, {
            autoPlay: isPlayerPlayingRef.current,
            showBanner: true,
          });
        } else {
          activePlaylistIdRef.current = null;
          setActivePlaylistId(null);
          isPlayerPlayingRef.current = false;
          setVideoUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return null;
          });
          prevVideoNameRef.current = null;
          setVideoFile(null);
          setVideoInfo(null);
          osdTimelineRef.current = null;
          srtTimelineRef.current = null;
          setOsdTimeline(null);
          setSrtTimeline(null);
        }
      }
    },
    [activatePlaylistItem]
  );

  const handleRemoveItemOsd = useCallback((itemId: string) => {
    if (isBatchRendering) return;
    const currentItem = playlistItemsRef.current.find((it) => it.id === itemId);
    if (!currentItem || !currentItem.osdTimeline || currentItem.osdTimeline.source === 'embedded-mp4') {
      return;
    }
    const removedFileName = currentItem.osdTimeline.fileName;
    for (const [stem, timeline] of pendingCompanionsRef.current.osd.entries()) {
      if (timeline.fileName === removedFileName) {
        pendingCompanionsRef.current.osd.delete(stem);
      }
    }

    const fallbackOsd = currentItem.embeddedOsd ?? null;
    setPlaylistItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const isActivelyRendering =
          it.progress.status === 'preparing' ||
          it.progress.status === 'rendering' ||
          it.progress.status === 'muxing';
        if (isActivelyRendering) return it;
        let nextProgress = it.progress;
        if (it.progress.status !== 'idle') {
          if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
          nextProgress = { ...INITIAL_RENDER_PROGRESS };
        }
        const nextFallback = it.embeddedOsd ?? null;
        return {
          ...it,
          osdTimeline: nextFallback,
          osdOptions: {
            ...it.osdOptions,
            osdEnabled: Boolean(nextFallback) && it.osdOptions.osdEnabled,
          },
          progress: nextProgress,
        };
      })
    );

    if (activePlaylistIdRef.current === itemId) {
      osdTimelineRef.current = fallbackOsd;
      setOsdTimeline(fallbackOsd);
      const nextOpts = {
        ...osdOptionsRef.current,
        osdEnabled: Boolean(fallbackOsd) && osdOptionsRef.current.osdEnabled,
      };
      osdOptionsRef.current = nextOpts;
      setOsdOptions(nextOpts);
    }
  }, [isBatchRendering]);

  const handleRemoveItemSrt = useCallback((itemId: string) => {
    if (isBatchRendering) return;
    const currentItem = playlistItemsRef.current.find((it) => it.id === itemId);
    if (!currentItem || !currentItem.srtTimeline || currentItem.srtTimeline.source === 'embedded-mp4') {
      return;
    }
    const removedFileName = currentItem.srtTimeline.fileName;
    for (const [stem, timeline] of pendingCompanionsRef.current.srt.entries()) {
      if (timeline.fileName === removedFileName) {
        pendingCompanionsRef.current.srt.delete(stem);
      }
    }

    const fallbackSrt = currentItem.embeddedSrt ?? null;
    setPlaylistItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const isActivelyRendering =
          it.progress.status === 'preparing' ||
          it.progress.status === 'rendering' ||
          it.progress.status === 'muxing';
        if (isActivelyRendering) return it;
        let nextProgress = it.progress;
        if (it.progress.status !== 'idle') {
          if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
          nextProgress = { ...INITIAL_RENDER_PROGRESS };
        }
        const nextFallback = it.embeddedSrt ?? null;
        return {
          ...it,
          srtTimeline: nextFallback,
          osdOptions: {
            ...it.osdOptions,
            srtEnabled: Boolean(nextFallback) && it.osdOptions.srtEnabled,
          },
          progress: nextProgress,
        };
      })
    );

    if (activePlaylistIdRef.current === itemId) {
      srtTimelineRef.current = fallbackSrt;
      setSrtTimeline(fallbackSrt);
      const nextOpts = {
        ...osdOptionsRef.current,
        srtEnabled: Boolean(fallbackSrt) && osdOptionsRef.current.srtEnabled,
      };
      osdOptionsRef.current = nextOpts;
      setOsdOptions(nextOpts);
    }
  }, [isBatchRendering]);

  const handleClearPlaylist = useCallback(() => {
    if (isBatchRendering) return;
    playerSessionRef.current += 1;
    pendingCompanionsRef.current.osd.clear();
    pendingCompanionsRef.current.srt.clear();
    for (const tid of downloadTimersRef.current) {
      window.clearTimeout(tid);
    }
    downloadTimersRef.current.clear();
    for (const it of playlistItemsRef.current) {
      releaseItemResources(it);
    }
    clearOsdGlyphMipCache();
    setPlaylistItems([]);
    setActivePlaylistId(null);
    activePlaylistIdRef.current = null;
    isPlayerPlayingRef.current = false;
    setVideoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    prevVideoNameRef.current = null;
    setVideoFile(null);
    setVideoInfo(null);
    osdTimelineRef.current = null;
    srtTimelineRef.current = null;
    setOsdTimeline(null);
    setSrtTimeline(null);
  }, [isBatchRendering]);

  const handleReorderPlaylistItems = useCallback((fromIndex: number, toIndex: number) => {
    setPlaylistSortMode('custom');
    setPlaylistItems((prev) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const handleChangePlaylistSortMode = useCallback((mode: PlaylistSortMode) => {
    setPlaylistSortMode(mode);
    if (mode === 'automatic') {
      setPlaylistItems((prev) => sortPlaylistAlphabetically(prev));
    }
  }, []);

  const handlePrevVideo = useCallback(() => {
    const items = playlistItemsRef.current;
    if (items.length === 0) return;
    const curIdx = items.findIndex((it) => it.id === activePlaylistIdRef.current);
    if (curIdx > 0) {
      activatePlaylistItem(items[curIdx - 1], {
        autoPlay: isPlayerPlayingRef.current,
        showBanner: true,
      });
    } else {
      showTrackBanner('No previous video in playlist');
    }
  }, [activatePlaylistItem, showTrackBanner]);

  const handleNextVideo = useCallback(() => {
    const items = playlistItemsRef.current;
    if (items.length === 0) return;
    const curIdx = items.findIndex((it) => it.id === activePlaylistIdRef.current);
    if (curIdx >= 0 && curIdx + 1 < items.length) {
      activatePlaylistItem(items[curIdx + 1], {
        autoPlay: isPlayerPlayingRef.current,
        showBanner: true,
      });
    } else {
      showTrackBanner('No next video in playlist');
    }
  }, [activatePlaylistItem, showTrackBanner]);

  const handleVideoEnded = useCallback(() => {
    const items = playlistItemsRef.current;
    if (items.length === 0) return;
    const curIdx = items.findIndex((it) => it.id === activePlaylistIdRef.current);
    if (curIdx >= 0 && curIdx + 1 < items.length) {
      activatePlaylistItem(items[curIdx + 1], {
        autoPlay: true,
        showBanner: true,
      });
    } else {
      isPlayerPlayingRef.current = false;
    }
  }, [activatePlaylistItem]);

  // Unified drop handler: adds new MP4s (inheriting active/last settings), matches companions by name or falls back to active item
  const handleIncomingFiles = useCallback(
    async (
      files: FileList | File[],
      meta?: {
        hadDirectory?: boolean;
        directoryBlocked?: boolean;
        sourceDirByFile?: Map<File, FsDirectoryHandle>;
      }
    ) => {
      const sortByName = (items: File[]) =>
        [...items].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        );

      const list = Array.from(files).filter((f) => !f.name.startsWith('.'));
      const mp4Files = sortByName(list.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name)));
      const osdFiles = sortByName(list.filter((f) => /\.osd$/i.test(f.name)));
      const srtFiles = sortByName(list.filter((f) => /\.srt$/i.test(f.name)));
      const pngFiles = meta?.hadDirectory
        ? []
        : sortByName(list.filter((f) => /\.png$/i.test(f.name)));

      if (
        mp4Files.length === 0 &&
        osdFiles.length === 0 &&
        srtFiles.length === 0 &&
        pngFiles.length === 0
      ) {
        if (meta?.directoryBlocked) {
          setToastError(
            'Browser or preview iframe blocked reading the dropped folder. Please drop individual files, use "load file", or open the app in a standalone tab.'
          );
        } else if (meta?.hadDirectory) {
          setToastError('No supported .mp4, .osd, or .srt files were found in the folder.');
        } else {
          setToastError('Unsupported file type. Please load .mp4, .osd, .srt, or .png files.');
        }
        return;
      }

      if (pngFiles[0]) {
        await loadPngFontFile(pngFiles[0]);
      }

      const parsedOsdByStem = new Map<string, OsdTimeline>();
      for (const f of osdFiles) {
        try {
          const ab = await f.arrayBuffer();
          const parsed = parseOsdBuffer(ab, f.name, 'external-osd');
          parsedOsdByStem.set(getFileTitleStem(f.name), parsed);
        } catch (err) {
          setToastError(err instanceof Error ? err.message : `Failed to parse ${f.name}`);
        }
      }

      const parsedSrtByStem = new Map<string, SrtTimeline>();
      for (const f of srtFiles) {
        try {
          const ab = await f.arrayBuffer();
          const rawBytes = new Uint8Array(ab);
          const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(rawBytes);
          const parsed = parseSrtText(text, f.name, 'external-srt', rawBytes);
          if (parsed.cues.length > 0) {
            parsedSrtByStem.set(getFileTitleStem(f.name), parsed);
          }
        } catch (err) {
          setToastError(err instanceof Error ? err.message : `Failed to parse ${f.name}`);
        }
      }

      const sessionToken = playerSessionRef.current;
      const addedEntries: Array<{ item: PlaylistItem; hadActiveTemplate: boolean }> = [];
      const existing = playlistItemsRef.current;

      for (const [stem, parsed] of parsedOsdByStem) {
        setBoundedCompanion(pendingCompanionsRef.current.osd, stem, parsed);
      }
      for (const [stem, parsed] of parsedSrtByStem) {
        setBoundedCompanion(pendingCompanionsRef.current.srt, stem, parsed);
      }

      // Attach any companions to existing playlist items matching title
      let updatedExisting = existing.map((it) => {
        const exactOsd = parsedOsdByStem.get(it.titleStem);
        const hasExactExistingOsd =
          it.osdTimeline?.source === 'external-osd' &&
          getFileTitleStem(it.osdTimeline.fileName) === it.titleStem;
        const matchedOsd =
          exactOsd ??
          (hasExactExistingOsd ? null : findBestCompanionInMap(parsedOsdByStem, it.titleStem));

        const exactSrt = parsedSrtByStem.get(it.titleStem);
        const hasExactExistingSrt =
          it.srtTimeline?.source === 'external-srt' &&
          getFileTitleStem(it.srtTimeline.fileName) === it.titleStem;
        const matchedSrt =
          exactSrt ??
          (hasExactExistingSrt ? null : findBestCompanionInMap(parsedSrtByStem, it.titleStem));

        if (!matchedOsd && !matchedSrt) return it;

        const isActivelyRendering =
          it.progress.status === 'preparing' ||
          it.progress.status === 'rendering' ||
          it.progress.status === 'muxing';
        let nextProgress = it.progress;
        if (!isActivelyRendering && it.progress.status !== 'idle') {
          if (it.progress.outputUrl) URL.revokeObjectURL(it.progress.outputUrl);
          nextProgress = { ...INITIAL_RENDER_PROGRESS };
        }

        return {
          ...it,
          osdTimeline: matchedOsd ?? it.osdTimeline,
          srtTimeline: matchedSrt ?? it.srtTimeline,
          osdOptions: {
            ...it.osdOptions,
            osdEnabled: matchedOsd ? true : it.osdOptions.osdEnabled,
            srtEnabled: matchedSrt ? true : it.osdOptions.srtEnabled,
          },
          progress: nextProgress,
        };
      });

      // Fallback when only OSD/SRT files were dropped with no matching existing playlist video
      if (mp4Files.length === 0 && activePlaylistIdRef.current) {
        const activeId = activePlaylistIdRef.current;
        const matchedAnyOsd =
          parsedOsdByStem.size > 0 &&
          existing.some(
            (it) =>
              findMatchingPlaylistItemsByTitle(
                [it],
                getFileTitleStem(it.file.name),
                () => false
              ).length > 0 && findBestCompanionInMap(parsedOsdByStem, it.titleStem) !== null
          );
        const matchedAnySrt =
          parsedSrtByStem.size > 0 &&
          existing.some((it) => findBestCompanionInMap(parsedSrtByStem, it.titleStem) !== null);

        if (!matchedAnyOsd && osdFiles[0]) {
          await attachOsdToItemId(activeId, osdFiles[0]);
        }
        if (!matchedAnySrt && srtFiles[0]) {
          await attachSrtToItemId(activeId, srtFiles[0]);
        }
      }

      // Create new playlist entries for newly dropped videos
      for (const f of mp4Files) {
        const videoDirHandle = meta?.sourceDirByFile?.get(f) ?? null;
        const dup = updatedExisting.find(
          (it) =>
            it.file.name === f.name &&
            it.file.size === f.size &&
            it.file.lastModified === f.lastModified
        );
        if (dup) {
          if (!dup.sourceDirHandle && videoDirHandle) {
            updatedExisting = updatedExisting.map((it) =>
              it.id === dup.id ? { ...it, sourceDirHandle: videoDirHandle } : it
            );
          }
          continue;
        }

        const stem = getFileTitleStem(f.name);
        const osdFromBatch =
          findBestCompanionInMap(parsedOsdByStem, stem) ??
          findBestCompanionInMap(pendingCompanionsRef.current.osd, stem);
        const srtFromBatch =
          findBestCompanionInMap(parsedSrtByStem, stem) ??
          findBestCompanionInMap(pendingCompanionsRef.current.srt, stem);

        const created = buildNewPlaylistItem(f, osdFromBatch, srtFromBatch, videoDirHandle);
        addedEntries.push(created);
        updatedExisting = [...updatedExisting, created.item];
      }

      const nextSorted =
        playlistSortModeRef.current === 'automatic'
          ? sortPlaylistAlphabetically(updatedExisting)
          : updatedExisting;
      setPlaylistItems(nextSorted);

      // Sync active video if it received matching companions from this batch
      if (activePlaylistIdRef.current) {
        const activeUpdated = nextSorted.find((it) => it.id === activePlaylistIdRef.current);
        if (activeUpdated) {
          const stem = activeUpdated.titleStem;
          if (findBestCompanionInMap(parsedOsdByStem, stem) && activeUpdated.osdTimeline) {
            osdTimelineRef.current = activeUpdated.osdTimeline;
            setOsdTimeline(activeUpdated.osdTimeline);
            updateOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
            if (activeUpdated.osdTimeline.detectedFirmware) {
              updateFirmware(activeUpdated.osdTimeline.detectedFirmware);
            }
          }
          if (findBestCompanionInMap(parsedSrtByStem, stem) && activeUpdated.srtTimeline) {
            srtTimelineRef.current = activeUpdated.srtTimeline;
            setSrtTimeline(activeUpdated.srtTimeline);
            updateOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
          }
        }
      } else if (nextSorted.length > 0) {
        activatePlaylistItem(nextSorted[0], { autoPlay: false, showBanner: false });
      }

      for (const entry of addedEntries) {
        enqueuePlaylistInspection(
          entry.item.id,
          entry.item.file,
          sessionToken,
          entry.hadActiveTemplate
        );
      }
    },
    [
      activatePlaylistItem,
      attachOsdToItemId,
      attachSrtToItemId,
      buildNewPlaylistItem,
      enqueuePlaylistInspection,
      loadPngFontFile,
      updateFirmware,
      updateOsdOptions,
    ]
  );

  // Direct .osd / .srt attachment onto a specific Playlist row (no filename matching required)
  const handleDropFilesOnPlaylistItem = useCallback(
    async (
      itemId: string,
      files: FileList | File[],
      meta?: {
        hadDirectory?: boolean;
        directoryBlocked?: boolean;
        sourceDirByFile?: Map<File, FsDirectoryHandle>;
      }
    ) => {
      const list = Array.from(files).filter((f) => !f.name.startsWith('.'));
      const osdFiles = list.filter((f) => /\.osd$/i.test(f.name));
      const srtFiles = list.filter((f) => /\.srt$/i.test(f.name));
      const pngFiles = meta?.hadDirectory ? [] : list.filter((f) => /\.png$/i.test(f.name));
      const mp4Files = list.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name));

      if (osdFiles.length === 0 && srtFiles.length === 0 && pngFiles.length === 0) {
        if (mp4Files.length > 0 || meta?.hadDirectory || meta?.directoryBlocked) {
          await handleIncomingFiles(files, meta);
          return;
        }
        setToastError('Drop .osd or .srt files onto a playlist item to attach them to that video.');
        return;
      }

      try {
        if (osdFiles[0]) {
          await attachOsdToItemId(itemId, osdFiles[0]);
        }
        if (srtFiles[0]) {
          await attachSrtToItemId(itemId, srtFiles[0]);
        }
        if (pngFiles[0]) {
          await loadPngFontFile(pngFiles[0], itemId);
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to attach file to video.');
      }

      if (mp4Files.length > 0) {
        await handleIncomingFiles(mp4Files);
      }
    },
    [attachOsdToItemId, attachSrtToItemId, handleIncomingFiles, loadPngFontFile]
  );

  const handleInputChange =
    (handler: (file: File) => Promise<void>) => async (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      if (files.length === 0) return;
      if (files.length > 1) {
        await handleIncomingFiles(files);
        return;
      }
      await handler(files[0]);
    };

  // Playlist per-item resolution / bitrate / batch rendering controls
  const handleChangeItemTargetHeight = useCallback((id: string, targetHeight: number) => {
    setPlaylistItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const srcW = it.videoInfo?.width || 1920;
        const srcH = it.videoInfo?.height || 1080;
        const fps = it.videoInfo?.fps || 60;
        const nextBitrate = it.bitrateLocked
          ? it.renderOptions.bitrateMbps
          : computeRecommendedBitrateMbps(srcW, srcH, targetHeight, fps, it.aspectRatio);
        return {
          ...it,
          targetHeight,
          renderOptions: {
            ...it.renderOptions,
            bitrateMbps: nextBitrate,
          },
        };
      })
    );
  }, []);

  const handleChangeItemBitrate = useCallback((id: string, bitrateMbps: number) => {
    setPlaylistItems((prev) =>
      prev.map((it) =>
        it.id === id
          ? {
              ...it,
              bitrateLocked: true,
              renderOptions: { ...it.renderOptions, bitrateMbps },
            }
          : it
      )
    );
  }, []);

  const handleUnlockItemBitrate = useCallback((id: string) => {
    setPlaylistItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const srcW = it.videoInfo?.width || 1920;
        const srcH = it.videoInfo?.height || 1080;
        const targetH = it.targetHeight > 0 ? it.targetHeight : Math.round(srcH) || 1080;
        const fps = it.videoInfo?.fps || 60;
        const recomputed = computeRecommendedBitrateMbps(
          srcW,
          srcH,
          targetH,
          fps,
          it.aspectRatio
        );
        return {
          ...it,
          bitrateLocked: false,
          renderOptions: { ...it.renderOptions, bitrateMbps: recomputed },
        };
      })
    );
  }, []);

  const handleChangePlaylistRenderOptions = useCallback((next: RenderOptions) => {
    renderOptionsRef.current = next;
    setRenderOptions(next);
    setPlaylistItems((prev) =>
      prev.map((it) =>
        it.progress.status === 'idle' || it.progress.status === 'error'
          ? {
              ...it,
              renderOptions: {
                ...next,
                bitrateMbps: it.renderOptions.bitrateMbps,
              },
            }
          : it
      )
    );
  }, []);

  const handleApplyCurrentSettingsToAll = useCallback(() => {
    if (isBatchRendering) return;
    const templateOpts = cloneOsdOptions(osdOptionsRef.current);
    const templateFw = firmwareRef.current;
    const templateAr = aspectRatioRef.current;
    const templateCustomFont = customFontRef.current;
    const templateRender = { ...renderOptionsRef.current };

    setPlaylistItems((prev) =>
      prev.map((it) => {
        const isActivelyRendering =
          it.progress.status === 'preparing' ||
          it.progress.status === 'rendering' ||
          it.progress.status === 'muxing';
        if (isActivelyRendering) return it;

        if (it.customFont?.isCustom && it.customFont !== templateCustomFont) {
          releaseFontAsset(it.customFont);
        }
        if (templateCustomFont?.isCustom && it.customFont !== templateCustomFont) {
          retainFontAsset(templateCustomFont);
        }

        if (it.progress.outputUrl) {
          URL.revokeObjectURL(it.progress.outputUrl);
        }

        const nativeH = Math.round(it.videoInfo?.height || 0) || 1080;
        const targetH = it.targetHeight > 0 ? it.targetHeight : nativeH;
        const nextBitrate = it.bitrateLocked
          ? it.renderOptions.bitrateMbps
          : it.videoInfo
            ? computeRecommendedBitrateMbps(
                it.videoInfo.width,
                it.videoInfo.height,
                targetH,
                it.videoInfo.fps || 60,
                templateAr
              )
            : templateRender.bitrateMbps;

        return {
          ...it,
          firmware: templateFw,
          aspectRatio: templateAr,
          osdOptions: cloneOsdOptions({
            ...templateOpts,
            osdEnabled: Boolean(it.osdTimeline) && templateOpts.osdEnabled,
            srtEnabled: Boolean(it.srtTimeline) && templateOpts.srtEnabled,
          }),
          customFont: templateCustomFont,
          renderOptions: {
            ...templateRender,
            bitrateMbps: nextBitrate,
          },
          progress: { ...INITIAL_RENDER_PROGRESS },
        };
      })
    );
  }, [isBatchRendering]);

  const triggerDownload = useCallback((url: string, fileName: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, []);

  const runPlaylistRenderItems = useCallback(
    async (
      itemIds: string[],
      opts?: {
        autoDownload?: boolean;
        chime?: 'single' | 'batch';
        allowStreamCopy?: boolean;
        forceStreamCopyWithoutOsd?: boolean;
      }
    ) => {
      if (isBatchRendering || itemIds.length === 0) return;
      const controller = new AbortController();
      batchAbortRef.current = controller;
      setIsBatchRendering(true);
      let completedCount = 0;

      try {
        for (const itemId of itemIds) {
          if (controller.signal.aborted) break;
          let current = playlistItemsRef.current.find((it) => it.id === itemId);
          if (!current) continue;

          if (current.progress.outputUrl) {
            savedRenderOutputUrlsRef.current.delete(current.progress.outputUrl);
            inFlightDiskSaveUrlsRef.current.delete(current.progress.outputUrl);
            URL.revokeObjectURL(current.progress.outputUrl);
          }

          setPlaylistItems((prev) =>
            prev.map((it) =>
              it.id === itemId
                ? {
                    ...it,
                    progress: { ...INITIAL_RENDER_PROGRESS, status: 'preparing' },
                  }
                : it
            )
          );

          // Ensure video metadata is available if inspection hadn't finished yet
          let resolvedInfo = current.videoInfo;
          let resolvedOsd = current.osdTimeline;
          let resolvedSrt = current.srtTimeline;
          if (!resolvedInfo) {
            const inspected = await inspectMp4File(current.file);
            resolvedInfo = inspected.videoInfo;
            resolvedOsd = current.osdTimeline ?? inspected.embeddedOsd;
            resolvedSrt = current.srtTimeline ?? inspected.embeddedSrt;
            const nativeH = Math.round(resolvedInfo.height) || 1080;
            const targetH = current.targetHeight > 0 ? current.targetHeight : nativeH;
            const nextBitrate = current.bitrateLocked
              ? current.renderOptions.bitrateMbps
              : computeRecommendedBitrateMbps(
                  resolvedInfo.width,
                  resolvedInfo.height,
                  targetH,
                  resolvedInfo.fps || 60,
                  current.aspectRatio
                );
            current = {
              ...current,
              videoInfo: resolvedInfo,
              osdTimeline: resolvedOsd,
              srtTimeline: resolvedSrt,
              embeddedOsd: inspected.embeddedOsd ?? null,
              embeddedSrt: inspected.embeddedSrt ?? null,
              targetHeight: targetH,
              renderOptions: {
                ...current.renderOptions,
                bitrateMbps: nextBitrate,
              },
            };
            setPlaylistItems((prev) =>
              prev.map((it) =>
                it.id === itemId
                  ? {
                      ...it,
                      videoInfo: resolvedInfo,
                      osdTimeline: resolvedOsd,
                      srtTimeline: resolvedSrt,
                      embeddedOsd: inspected.embeddedOsd ?? null,
                      embeddedSrt: inspected.embeddedSrt ?? null,
                      targetHeight: targetH,
                      renderOptions: current!.renderOptions,
                    }
                  : it
              )
            );
          }

          // Resolve item's own font (custom PNG snapshot or built-in preset + firmware)
          let resolvedFont = current.customFont;
          if (!resolvedFont || !resolvedFont.isCustom) {
            resolvedFont = await generateBuiltInFontAsset(
              current.osdOptions.fontPreset,
              current.firmware,
              current.osdOptions.fontResolution,
              current.osdOptions.fontVariant
            );
          }

          retainFontAsset(resolvedFont);
          try {
            const nativeH = Math.round(resolvedInfo.height) || 1080;
            const targetH = current.targetHeight > 0 ? current.targetHeight : nativeH;

            const result = await exportVideoWithOsd({
              file: current.file,
              videoInfo: resolvedInfo,
              osdTimeline: resolvedOsd,
              srtTimeline: resolvedSrt,
              font: resolvedFont,
              firmware: current.firmware,
              osdOptions: current.osdOptions,
              renderOptions: current.renderOptions,
              targetHeight: targetH,
              aspectRatio: current.aspectRatio,
              clipStartSec: current.clipStartSec,
              clipEndSec: current.clipEndSec,
              allowStreamCopy: Boolean(opts?.allowStreamCopy),
              forceStreamCopyWithoutOsd: Boolean(opts?.forceStreamCopyWithoutOsd),
              signal: controller.signal,
              onProgress: (p) => {
                setPlaylistItems((prev) =>
                  prev.map((it) => (it.id === itemId ? { ...it, progress: p } : it))
                );
              },
            });
            if (result.outputUrl && result.outputFileName) {
              completedCount += 1;
            }
            if (opts?.autoDownload && result.outputUrl && result.outputFileName) {
              triggerDownload(result.outputUrl, result.outputFileName);
              const isCopy = result.encoderUsed.toLowerCase().includes('stream copy');
              showTrackBanner(
                `${isCopy ? 'Quick copy saved' : 'Quick render saved'}: ${result.outputFileName}`
              );
            } else if (
              diskAccessEnabledRef.current &&
              result.outputUrl &&
              result.outputFileName &&
              savePlaylistArtifactRef.current &&
              !savedRenderOutputUrlsRef.current.has(result.outputUrl) &&
              !inFlightDiskSaveUrlsRef.current.has(result.outputUrl)
            ) {
              inFlightDiskSaveUrlsRef.current.add(result.outputUrl);
              try {
                const res = await fetch(result.outputUrl);
                const blob = await res.blob();
                const saved = await savePlaylistArtifactRef.current(
                  current,
                  result.outputFileName,
                  blob,
                  result.outputUrl
                );
                if (saved.savedToDisk) {
                  savedRenderOutputUrlsRef.current.add(result.outputUrl);
                  showTrackBanner(`Saved to disk: ${saved.fileName}`);
                }
              } catch (saveErr) {
                setToastError(
                  saveErr instanceof Error
                    ? saveErr.message
                    : `Failed to save ${result.outputFileName} to disk.`
                );
              } finally {
                inFlightDiskSaveUrlsRef.current.delete(result.outputUrl);
              }
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Render failed.';
            setPlaylistItems((prev) =>
              prev.map((it) =>
                it.id === itemId
                  ? {
                      ...it,
                      progress: {
                        ...it.progress,
                        status: controller.signal.aborted ? 'idle' : 'error',
                        errorMessage: controller.signal.aborted ? null : msg,
                      },
                    }
                  : it
              )
            );
            if (!controller.signal.aborted && opts?.autoDownload) {
              showTrackBanner(`Quick render failed: ${msg}`);
            }
            if (controller.signal.aborted) break;
          } finally {
            releaseFontAsset(resolvedFont);
          }
        }
        if (
          !controller.signal.aborted &&
          completedCount > 0 &&
          opts?.chime &&
          renderChimeEnabledRef.current
        ) {
          playRenderCompleteChime(opts.chime);
        }
      } finally {
        batchAbortRef.current = null;
        setIsBatchRendering(false);
      }
    },
    [isBatchRendering, showTrackBanner, triggerDownload]
  );

  const handleStartBatchRender = useCallback(() => {
    const snapshotIds = playlistItemsRef.current
      .filter((it) => it.progress.status === 'idle' || it.progress.status === 'error')
      .map((it) => it.id);
    if (snapshotIds.length === 0) return;
    if (renderChimeEnabledRef.current) {
      unlockChimeAudio();
    }
    void runPlaylistRenderItems(snapshotIds, { chime: 'batch' });
  }, [runPlaylistRenderItems]);

  const handleStartSingleItemRender = useCallback(
    (itemId: string) => {
      if (renderChimeEnabledRef.current) {
        unlockChimeAudio();
      }
      void runPlaylistRenderItems([itemId], { chime: 'single' });
    },
    [runPlaylistRenderItems]
  );

  const handleCancelBatchRender = useCallback(() => {
    batchAbortRef.current?.abort();
  }, []);

  const handleQuickRender = useCallback(
    (withoutOsd = false) => {
      if (isBatchRendering) {
        showTrackBanner('Render already in progress');
        return;
      }
      const activeId = activePlaylistIdRef.current;
      if (!activeId) return;
      const item = playlistItemsRef.current.find((it) => it.id === activeId);
      if (!item) return;
      showTrackBanner(
        withoutOsd
          ? `Quick copy (no OSD) started: ${item.file.name}`
          : `Quick render started: ${item.file.name}`
      );
      if (renderChimeEnabledRef.current) {
        unlockChimeAudio();
      }
      void runPlaylistRenderItems([activeId], {
        autoDownload: true,
        chime: 'single',
        allowStreamCopy: true,
        forceStreamCopyWithoutOsd: withoutOsd,
      });
    },
    [isBatchRendering, runPlaylistRenderItems, showTrackBanner]
  );

  const handleToggleDiskAccess = useCallback(async () => {
    if (diskAccessEnabledRef.current) {
      diskAccessEnabledRef.current = false;
      setDiskAccessEnabled(false);
      showTrackBanner('Disk access disabled (browser downloads)');
      return;
    }

    if (!isFileSystemAccessSupported()) {
      setToastError(
        'Direct disk access requires a Chromium browser (Chrome, Edge, Opera) supporting the File System Access API.'
      );
      return;
    }

    try {
      const items = playlistItemsRef.current;
      const uniqueDirs = new Set<FsDirectoryHandle>();
      let hasItemsWithoutDir = false;
      for (const it of items) {
        if (it.sourceDirHandle) {
          uniqueDirs.add(it.sourceDirHandle);
        } else {
          hasItemsWithoutDir = true;
        }
      }

      let grantedCount = 0;
      for (const dir of uniqueDirs) {
        const ok = await ensureDirectoryWritePermission(dir);
        if (ok) grantedCount += 1;
      }

      if ((hasItemsWithoutDir || uniqueDirs.size === 0) && !fallbackDiskDirRef.current) {
        const picked = await pickWritableDirectory();
        if (picked) {
          fallbackDiskDirRef.current = picked;
          grantedCount += 1;
        } else if (grantedCount === 0) {
          return;
        }
      }

      if (grantedCount === 0 && !fallbackDiskDirRef.current) {
        setToastError('Write permission was not granted for any source folder.');
        return;
      }

      diskAccessEnabledRef.current = true;
      setDiskAccessEnabled(true);

      const unsavedDoneItems = playlistItemsRef.current.filter(
        (it) =>
          it.progress.status === 'done' &&
          Boolean(it.progress.outputUrl) &&
          Boolean(it.progress.outputFileName) &&
          !savedRenderOutputUrlsRef.current.has(it.progress.outputUrl!) &&
          !inFlightDiskSaveUrlsRef.current.has(it.progress.outputUrl!)
      );

      if (unsavedDoneItems.length === 0 || !savePlaylistArtifactRef.current) {
        showTrackBanner('Disk access enabled (saving to video source folders)');
        return;
      }

      let savedCount = 0;
      let lastFileName = '';
      let firstError: string | null = null;
      for (const item of unsavedDoneItems) {
        if (!diskAccessEnabledRef.current) break;
        const url = item.progress.outputUrl;
        const fileName = item.progress.outputFileName;
        if (!url || !fileName) continue;
        if (
          savedRenderOutputUrlsRef.current.has(url) ||
          inFlightDiskSaveUrlsRef.current.has(url)
        ) {
          continue;
        }
        inFlightDiskSaveUrlsRef.current.add(url);
        try {
          const res = await fetch(url);
          const blob = await res.blob();
          const saved = await savePlaylistArtifactRef.current(item, fileName, blob, url);
          if (saved.savedToDisk) {
            savedRenderOutputUrlsRef.current.add(url);
            savedCount += 1;
            lastFileName = saved.fileName;
          }
        } catch (saveErr) {
          if (!firstError) {
            firstError =
              saveErr instanceof Error
                ? saveErr.message
                : `Failed to save ${fileName} to disk.`;
          }
        } finally {
          inFlightDiskSaveUrlsRef.current.delete(url);
        }
      }

      if (firstError) {
        setToastError(firstError);
      }
      if (savedCount === 1) {
        showTrackBanner(`Disk access enabled — saved: ${lastFileName}`);
      } else if (savedCount > 1) {
        showTrackBanner(`Disk access enabled — saved ${savedCount} rendered videos to disk`);
      } else {
        showTrackBanner('Disk access enabled (saving to video source folders)');
      }
    } catch (err) {
      setToastError(
        err instanceof Error
          ? err.message
          : 'Could not enable direct disk access in this browser or iframe.'
      );
    }
  }, [showTrackBanner]);

  const savePlaylistArtifact = useCallback(
    async (
      item: PlaylistItem,
      desiredFileName: string,
      blob: Blob,
      existingUrl?: string
    ): Promise<{ savedToDisk: boolean; fileName: string }> => {
      if (!diskAccessEnabledRef.current) {
        if (existingUrl) {
          triggerDownload(existingUrl, desiredFileName);
        } else {
          const url = URL.createObjectURL(blob);
          triggerDownload(url, desiredFileName);
          const tid = window.setTimeout(() => {
            downloadTimersRef.current.delete(tid);
            URL.revokeObjectURL(url);
          }, 60_000);
          downloadTimersRef.current.add(tid);
        }
        return { savedToDisk: false, fileName: desiredFileName };
      }

      const latest = playlistItemsRef.current.find((it) => it.id === item.id) ?? item;
      let targetDir = latest.sourceDirHandle ?? null;

      if (!targetDir) {
        if (!fallbackDiskDirRef.current) {
          const picked = await pickWritableDirectory();
          if (!picked) {
            throw new Error('Folder selection cancelled.');
          }
          fallbackDiskDirRef.current = picked;
        }
        // Always resolve folder by matching the VIDEO file (never OSD/SRT)
        const matchedSub = await findDirectoryContainingFile(
          fallbackDiskDirRef.current,
          latest.file.name,
          latest.file.size
        );
        targetDir = matchedSub ?? fallbackDiskDirRef.current;
        setPlaylistItems((prev) =>
          prev.map((it) => (it.id === latest.id ? { ...it, sourceDirHandle: targetDir } : it))
        );
      }

      const writtenName = await writeBlobToDirectory(targetDir, desiredFileName, blob);
      return { savedToDisk: true, fileName: writtenName };
    },
    [triggerDownload]
  );
  savePlaylistArtifactRef.current = savePlaylistArtifact;

  const handleDownloadPlaylistItem = useCallback(
    async (item: PlaylistItem) => {
      if (!item.progress.outputUrl || !item.progress.outputFileName) return;
      if (!diskAccessEnabledRef.current) {
        triggerDownload(item.progress.outputUrl, item.progress.outputFileName);
        return;
      }
      try {
        const res = await fetch(item.progress.outputUrl);
        const blob = await res.blob();
        const saved = await savePlaylistArtifact(
          item,
          item.progress.outputFileName,
          blob,
          item.progress.outputUrl
        );
        if (saved.savedToDisk) {
          showTrackBanner(`Saved to disk: ${saved.fileName}`);
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to save video to disk.');
      }
    },
    [savePlaylistArtifact, showTrackBanner, triggerDownload]
  );

  const handleDownloadAllDone = useCallback(async () => {
    for (const tid of downloadTimersRef.current) {
      window.clearTimeout(tid);
    }
    downloadTimersRef.current.clear();

    const doneItems = playlistItemsRef.current.filter(
      (it) => it.progress.status === 'done' && it.progress.outputUrl && it.progress.outputFileName
    );
    if (doneItems.length === 0) return;

    if (!diskAccessEnabledRef.current) {
      doneItems.forEach((item, index) => {
        const tid = window.setTimeout(() => {
          downloadTimersRef.current.delete(tid);
          if (item.progress.outputUrl && item.progress.outputFileName) {
            triggerDownload(item.progress.outputUrl, item.progress.outputFileName);
          }
        }, index * 350);
        downloadTimersRef.current.add(tid);
      });
      return;
    }

    let savedCount = 0;
    try {
      for (const item of doneItems) {
        if (!item.progress.outputUrl || !item.progress.outputFileName) continue;
        const res = await fetch(item.progress.outputUrl);
        const blob = await res.blob();
        await savePlaylistArtifact(
          item,
          item.progress.outputFileName,
          blob,
          item.progress.outputUrl
        );
        savedCount += 1;
      }
      if (savedCount > 0) {
        showTrackBanner(`Saved ${savedCount} rendered video(s) to disk`);
      }
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to save videos to disk.');
    }
  }, [savePlaylistArtifact, showTrackBanner, triggerDownload]);

  const handleDownloadMetadataCopy = useCallback(
    async (item: PlaylistItem) => {
      if (embeddingMetadataItemId || downloadingAllCopies) return;
      const latest = playlistItemsRef.current.find((it) => it.id === item.id) ?? item;
      if (!latest.osdTimeline && !latest.srtTimeline) {
        setToastError('Attach an .osd or .srt file first to embed metadata.');
        return;
      }

      setEmbeddingMetadataItemId(latest.id);
      try {
        const topBoxes = await readTopLevelBoxes(latest.file);
        const { blob, fileName } = await buildMp4CopyWithEmbeddedMetadata({
          videoFile: latest.file,
          topBoxes,
          osdTimeline: latest.osdTimeline,
          srtTimeline: latest.srtTimeline,
          firmware: latest.firmware,
        });
        const saved = await savePlaylistArtifact(latest, fileName, blob);
        if (saved.savedToDisk) {
          showTrackBanner(`Saved to disk: ${saved.fileName}`);
        }
      } catch (err) {
        setToastError(
          err instanceof Error ? err.message : 'Failed to create MP4 copy with embedded metadata.'
        );
      } finally {
        setEmbeddingMetadataItemId((prev) => (prev === latest.id ? null : prev));
      }
    },
    [downloadingAllCopies, embeddingMetadataItemId, savePlaylistArtifact, showTrackBanner]
  );

  const handleDownloadAllMetadataCopies = useCallback(async () => {
    if (embeddingMetadataItemId || downloadingAllCopies) return;
    const targets = playlistItemsRef.current.filter(
      (it) =>
        it.osdTimeline?.source === 'external-osd' || it.srtTimeline?.source === 'external-srt'
    );
    if (targets.length === 0) return;

    if (renderChimeEnabledRef.current) {
      unlockChimeAudio();
    }
    setDownloadingAllCopies(true);
    let savedCount = 0;
    let completedCount = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        const current = playlistItemsRef.current.find((it) => it.id === targets[i].id);
        if (!current) continue;
        if (
          current.osdTimeline?.source !== 'external-osd' &&
          current.srtTimeline?.source !== 'external-srt'
        ) {
          continue;
        }
        setEmbeddingMetadataItemId(current.id);
        const topBoxes = await readTopLevelBoxes(current.file);
        const { blob, fileName } = await buildMp4CopyWithEmbeddedMetadata({
          videoFile: current.file,
          topBoxes,
          osdTimeline: current.osdTimeline,
          srtTimeline: current.srtTimeline,
          firmware: current.firmware,
        });
        const saved = await savePlaylistArtifact(current, fileName, blob);
        completedCount += 1;
        if (saved.savedToDisk) {
          savedCount += 1;
        } else if (i + 1 < targets.length) {
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        }
      }
      if (savedCount > 0) {
        showTrackBanner(`Saved ${savedCount} metadata copy file(s) to disk`);
      }
      if (completedCount > 0 && renderChimeEnabledRef.current) {
        playRenderCompleteChime('batch');
      }
    } catch (err) {
      setToastError(
        err instanceof Error
          ? err.message
          : 'Failed to create MP4 copies with embedded metadata.'
      );
    } finally {
      setEmbeddingMetadataItemId(null);
      setDownloadingAllCopies(false);
    }
  }, [downloadingAllCopies, embeddingMetadataItemId, savePlaylistArtifact, showTrackBanner]);

  const handleDownloadEmbeddedOsd = useCallback(
    async (item: PlaylistItem) => {
      const targetOsd =
        item.osdTimeline?.source === 'embedded-mp4' ? item.osdTimeline : item.embeddedOsd;
      if (!targetOsd) return;
      try {
        const osdBytes = serializeOsdTimelineToMspOsd(targetOsd, item.firmware);
        if (osdBytes.byteLength < 8) {
          throw new Error('Embedded OSD contains no exportable frames.');
        }
        const exactBytes = new Uint8Array(osdBytes.byteLength);
        exactBytes.set(osdBytes);
        const blob = new Blob([exactBytes.buffer], { type: 'application/octet-stream' });
        const stem =
          item.file.name
            .replace(/\.[^/.]+$/, '')
            .replace(/_metadata_added$/i, '')
            .trim() || 'osd_metadata';
        const saved = await savePlaylistArtifact(item, `${stem}.osd`, blob);
        if (saved.savedToDisk) {
          showTrackBanner(`Saved to disk: ${saved.fileName}`);
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to extract OSD metadata.');
      }
    },
    [savePlaylistArtifact, showTrackBanner]
  );

  const handleDownloadEmbeddedSrt = useCallback(
    async (item: PlaylistItem) => {
      const targetSrt =
        item.srtTimeline?.source === 'embedded-mp4' ? item.srtTimeline : item.embeddedSrt;
      if (!targetSrt) return;
      try {
        let blob: Blob;
        if (targetSrt.rawBytes && targetSrt.rawBytes.byteLength > 0) {
          const exactBytes = new Uint8Array(targetSrt.rawBytes.byteLength);
          exactBytes.set(targetSrt.rawBytes);
          blob = new Blob([exactBytes.buffer], { type: 'application/x-subrip;charset=utf-8' });
        } else {
          const srtText = serializeSrtTimeline(targetSrt);
          if (!srtText.trim()) {
            throw new Error('Embedded SRT contains no exportable subtitle cues.');
          }
          blob = new Blob([srtText], { type: 'application/x-subrip;charset=utf-8' });
        }
        const stem =
          item.file.name
            .replace(/\.[^/.]+$/, '')
            .replace(/_metadata_added$/i, '')
            .trim() || 'srt_metadata';
        const saved = await savePlaylistArtifact(item, `${stem}.srt`, blob);
        if (saved.savedToDisk) {
          showTrackBanner(`Saved to disk: ${saved.fileName}`);
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to extract SRT metadata.');
      }
    },
    [savePlaylistArtifact, showTrackBanner]
  );

  const hasActiveModal = creditsOpen || shortcutsOpen;
  const activePlaylistIndex = activePlaylistId
    ? playlistItems.findIndex((it) => it.id === activePlaylistId)
    : -1;
  const hasPrevVideo = activePlaylistIndex > 0;
  const hasNextVideo = activePlaylistIndex >= 0 && activePlaylistIndex + 1 < playlistItems.length;

  const hasVideoInfo = Boolean(videoInfo);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }
      const keyLower = e.key.toLowerCase();
      if (keyLower === 'l') {
        e.preventDefault();
        setPlaylistOpen((prev) => !prev);
        return;
      }
      if (keyLower === 'i' && !e.shiftKey && hasVideoInfo) {
        e.preventDefault();
        setInfoOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasVideoInfo]);

  const playlistTimelineStats = useMemo(() => {
    const count = playlistItems.length;
    if (count === 0) return null;
    let totalDurationSec = 0;
    let precedingDurationSec = 0;
    for (let i = 0; i < count; i++) {
      const dur = playlistItems[i].videoInfo?.durationSec;
      const safeDur = typeof dur === 'number' && Number.isFinite(dur) && dur > 0 ? dur : 0;
      totalDurationSec += safeDur;
      if (activePlaylistIndex >= 0 && i < activePlaylistIndex) {
        precedingDurationSec += safeDur;
      }
    }
    return {
      index: activePlaylistIndex >= 0 ? activePlaylistIndex + 1 : 0,
      count,
      precedingDurationSec,
      totalDurationSec,
    };
  }, [activePlaylistIndex, playlistItems]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#0B0D10] text-slate-900 dark:text-slate-100">
      <TopBar
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        aspectRatio={aspectRatio}
        onChangeAspectRatio={updateAspectRatio}
        playbackEngine={playbackEngine}
        onChangePlaybackEngine={setPlaybackEngine}
        playlistCount={playlistItems.length}
        isBatchRendering={isBatchRendering}
        onOpenPlaylist={() => setPlaylistOpen((prev) => !prev)}
        hasVideo={Boolean(videoFile)}
        hasOsd={Boolean(osdTimeline)}
        hasSrt={Boolean(srtTimeline)}
        osdEnabled={Boolean(osdTimeline) && osdOptions.osdEnabled}
        onToggleOsd={() => {
          if (!osdTimeline) return;
          updateOsdOptions((prev) => ({ ...prev, osdEnabled: !prev.osdEnabled }));
        }}
        srtEnabled={Boolean(srtTimeline) && osdOptions.srtEnabled}
        onToggleSrt={() => {
          if (!srtTimeline) return;
          updateOsdOptions((prev) => ({ ...prev, srtEnabled: !prev.srtEnabled }));
        }}
        addingMask={addingMask}
        onToggleAddingMask={() => setAddingMask((prev) => !prev)}
        showMasks={showMasks}
        onToggleShowMasks={() => setShowMasks((prev) => !prev)}
        maskCount={osdOptions.masks.length}
        onRemoveAllMasks={() => {
          setAddingMask(false);
          updateOsdOptions((prev) => ({ ...prev, masks: [] }));
        }}
        onOpenMp4={() => mp4InputRef.current?.click()}
        onOpenOsd={() => osdInputRef.current?.click()}
        onOpenSrt={() => srtInputRef.current?.click()}
        onLoadFont={() => fontInputRef.current?.click()}
        onOpenInfo={() => setInfoOpen((prev) => !prev)}
        onOpenOptions={() => setOptionsOpen(true)}
        onResetAll={handleResetAll}
        onOpenCredits={() => setCreditsOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        clipStartActive={clipStartSec !== null}
        clipEndActive={clipEndSec !== null}
        onSetClipStart={() => {
          const dur = videoInfo?.durationSec || 0;
          if (dur <= 0) return;
          const cur = playerViewportRef.current?.getCurrentTimeSec() ?? 0;
          updateClipRange(resolveClipStart(cur, clipRangeRef.current.endSec, dur));
        }}
        onSetClipEnd={() => {
          const dur = videoInfo?.durationSec || 0;
          if (dur <= 0) return;
          const cur = playerViewportRef.current?.getCurrentTimeSec() ?? 0;
          updateClipRange(resolveClipEnd(cur, clipRangeRef.current.startSec, dur));
        }}
        onResetClip={() => updateClipRange({ startSec: null, endSec: null })}
      />

      <PlayerViewport
        ref={playerViewportRef}
        videoFile={videoFile}
        videoUrl={videoUrl}
        videoInfo={videoInfo}
        osdTimeline={osdTimeline}
        srtTimeline={srtTimeline}
        activeFont={activeFont}
        firmware={firmware}
        osdOptions={osdOptions}
        onChangeOsdOptions={updateOsdOptions}
        addingMask={addingMask}
        onFinishAddingMask={() => {
          setAddingMask(false);
          setShowMasks(true);
        }}
        showMasks={showMasks}
        playbackSpeed={playbackSpeed}
        onPlaybackSpeedChange={setPlaybackSpeed}
        onVideoMetadata={handleVideoMetadata}
        hasActiveModal={hasActiveModal}
        autoPlayOnLoad={autoPlayOnLoad}
        resetVersion={resetVersion}
        onOpenMp4={() => mp4InputRef.current?.click()}
        onFilesDropped={handleIncomingFiles}
        showPlaylistNav={playlistItems.length > 1}
        aspectRatio={aspectRatio}
        playbackEngine={playbackEngine}
        hasPrevVideo={hasPrevVideo}
        hasNextVideo={hasNextVideo}
        onPrevVideo={handlePrevVideo}
        onNextVideo={handleNextVideo}
        onVideoEnded={handleVideoEnded}
        onPlayStateChange={(playing) => {
          isPlayerPlayingRef.current = playing;
        }}
        trackBannerName={trackBannerName}
        playlistTimeline={playlistTimelineStats}
        clipStartSec={clipStartSec}
        clipEndSec={clipEndSec}
        onChangeClipRange={updateClipRange}
        onQuickRender={handleQuickRender}
      />

      <PlaylistModal
        open={playlistOpen}
        onClose={() => setPlaylistOpen(false)}
        items={playlistItems}
        activeItemId={activePlaylistId}
        sortMode={playlistSortMode}
        onChangeSortMode={handleChangePlaylistSortMode}
        onReorderItems={handleReorderPlaylistItems}
        onSelectItem={handleSelectPlaylistItem}
        onRemoveItem={handleRemovePlaylistItem}
        onRemoveItemOsd={handleRemoveItemOsd}
        onRemoveItemSrt={handleRemoveItemSrt}
        onClearPlaylist={handleClearPlaylist}
        onFilesDropped={handleIncomingFiles}
        onFilesDroppedOnItem={handleDropFilesOnPlaylistItem}
        renderOptions={renderOptions}
        onChangeRenderOptions={handleChangePlaylistRenderOptions}
        onChangeItemTargetHeight={handleChangeItemTargetHeight}
        onChangeItemBitrate={handleChangeItemBitrate}
        onUnlockItemBitrate={handleUnlockItemBitrate}
        isBatchRendering={isBatchRendering}
        onRenderItem={handleStartSingleItemRender}
        onStartBatchRender={handleStartBatchRender}
        onCancelBatchRender={handleCancelBatchRender}
        onDownloadItem={handleDownloadPlaylistItem}
        onDownloadAllDone={handleDownloadAllDone}
        embeddingMetadataItemId={embeddingMetadataItemId}
        downloadingAllCopies={downloadingAllCopies}
        onDownloadMetadataCopy={handleDownloadMetadataCopy}
        onDownloadAllMetadataCopies={handleDownloadAllMetadataCopies}
        onDownloadEmbeddedOsd={handleDownloadEmbeddedOsd}
        onDownloadEmbeddedSrt={handleDownloadEmbeddedSrt}
        onApplyCurrentSettingsToAll={handleApplyCurrentSettingsToAll}
        diskAccessEnabled={diskAccessEnabled}
        onToggleDiskAccess={() => {
          void handleToggleDiskAccess();
        }}
        renderChimeEnabled={renderChimeEnabled}
        onToggleRenderChime={() => setRenderChimeEnabled((prev) => !prev)}
      />

      {toastError && (
        <div
          role="alert"
          className="fixed bottom-16 right-4 z-50 max-w-sm px-4 py-2.5 rounded-md border border-red-400/50 bg-red-950/95 text-xs text-red-100 shadow-lg"
        >
          {toastError}
        </div>
      )}

      {/* Hidden File Inputs */}
      <input
        ref={mp4InputRef}
        type="file"
        multiple
        accept="video/mp4,.mp4,.mov,.m4v"
        onChange={handleInputChange(loadMp4File)}
        className="hidden"
      />
      <input
        ref={osdInputRef}
        type="file"
        multiple
        accept=".osd"
        onChange={handleInputChange(loadOsdFile)}
        className="hidden"
      />
      <input
        ref={srtInputRef}
        type="file"
        multiple
        accept=".srt"
        onChange={handleInputChange(loadSrtFile)}
        className="hidden"
      />
      <input
        ref={fontInputRef}
        type="file"
        accept="image/png,.png"
        onChange={handleInputChange(loadPngFontFile)}
        className="hidden"
      />

      {/* Dialogs */}
      <InfoModal
        open={infoOpen}
        onClose={() => setInfoOpen(false)}
        videoInfo={videoInfo}
        osdTimeline={osdTimeline}
        srtTimeline={srtTimeline}
        activeFont={activeFont}
      />

      <OsdOptionsModal
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        options={osdOptions}
        onChange={updateOsdOptions}
        firmware={firmware}
        onFirmwareChange={updateFirmware}
        activeFont={activeFont}
        hasCustomFont={hasCustomFont}
        onResetCustomFont={handleClearCustomFont}
        onResetFont={handleResetToDefaultFont}
        srtTimeline={srtTimeline}
        onFilesDropped={handleIncomingFiles}
      />

      <CreditsModal open={creditsOpen} onClose={() => setCreditsOpen(false)} />
      <KeyShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
