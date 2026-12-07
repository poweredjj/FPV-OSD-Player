import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CreditsModal } from './components/CreditsModal';
import { InfoModal } from './components/InfoModal';
import { OsdOptionsModal } from './components/OsdOptionsModal';
import { PlayerViewport, type PlayerViewportHandle } from './components/PlayerViewport';
import { PlaylistModal } from './components/PlaylistModal';
import { QueueModal } from './components/QueueModal';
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
import { inspectMp4File } from './parsers/mp4Parser';
import { parseOsdBuffer } from './parsers/osdParser';
import { parseSrtText } from './parsers/srtParser';
import { extractFirstVideoFrameThumbnail } from './parsers/videoThumbnail';
import {
  clearCachedCustomFont,
  DEFAULT_OSD_OPTIONS,
  DEFAULT_RENDER_OPTIONS,
  loadAspectRatio,
  loadCachedCustomFont,
  loadFirmwareChoice,
  loadOsdOptions,
  loadPlaybackSpeed,
  loadPlayerMode,
  loadPlaylistSortMode,
  loadRenderOptions,
  loadThemeMode,
  resetAllPersistedSettings,
  saveAspectRatio,
  saveCachedCustomFont,
  saveFirmwareChoice,
  saveOsdOptions,
  savePlaybackSpeed,
  savePlayerMode,
  savePlaylistSortMode,
  saveRenderOptions,
  saveThemeMode,
} from './storage/persistence';
import type {
  BatchQueueItem,
  FirmwareType,
  LoadedFontAsset,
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

function stripBuiltInFontBitmaps(font: LoadedFontAsset | null): LoadedFontAsset | null {
  if (!font || font.isCustom) return font;
  return {
    ...font,
    imageBitmap: null,
    strips: undefined,
  };
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadThemeMode());
  const [playerMode, setPlayerMode] = useState<boolean>(() => loadPlayerMode());
  const [aspectRatio, setAspectRatio] = useState<PlayerAspectRatio>(() => loadAspectRatio());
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
  const [queueOpen, setQueueOpen] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  const [queueItems, setQueueItems] = useState<BatchQueueItem[]>([]);
  const [isBatchRendering, setIsBatchRendering] = useState(false);

  const [playlistItems, setPlaylistItems] = useState<PlaylistItem[]>([]);
  const [playlistSortMode, setPlaylistSortMode] = useState<PlaylistSortMode>(() =>
    loadPlaylistSortMode()
  );
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [trackBannerName, setTrackBannerName] = useState<string | null>(null);

  const [resetVersion, setResetVersion] = useState(0);
  const [autoPlayOnLoad, setAutoPlayOnLoad] = useState(true);
  const batchAbortRef = useRef<AbortController | null>(null);
  const playerViewportRef = useRef<PlayerViewportHandle | null>(null);
  const queueItemsRef = useRef<BatchQueueItem[]>([]);
  queueItemsRef.current = queueItems;
  const playlistItemsRef = useRef<PlaylistItem[]>([]);
  playlistItemsRef.current = playlistItems;
  const playlistSortModeRef = useRef<PlaylistSortMode>(playlistSortMode);
  playlistSortModeRef.current = playlistSortMode;
  const activePlaylistIdRef = useRef<string | null>(null);
  activePlaylistIdRef.current = activePlaylistId;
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

  // Apply theme class to <html>
  useEffect(() => {
    saveThemeMode(theme);
  }, [theme]);

  useEffect(() => {
    savePlayerMode(playerMode);
  }, [playerMode]);

  useEffect(() => {
    saveAspectRatio(aspectRatio);
  }, [aspectRatio]);

  useEffect(() => {
    savePlaylistSortMode(playlistSortMode);
  }, [playlistSortMode]);

  // Pin activeFont ImageBitmap while in use so evicted/replaced fonts dispose only once unpinned
  useEffect(() => {
    if (!activeFont) return;
    retainFontAsset(activeFont);
    return () => {
      releaseFontAsset(activeFont);
    };
  }, [activeFont]);

  // Persist firmware, OSD options, render options, and playback speed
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
    ).then((asset) => {
      if (!cancelled && seq === fontRequestSeqRef.current) {
        setActiveFont(asset);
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
      for (const item of queueItemsRef.current) {
        if (item.progress.outputUrl) {
          URL.revokeObjectURL(item.progress.outputUrl);
        }
        if (item.font?.isCustom) {
          releaseFontAsset(item.font);
        }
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
    }, 1000);
  }, []);

  const activatePlaylistItem = useCallback(
    (item: PlaylistItem, opts: { autoPlay: boolean; showBanner: boolean }) => {
      activePlaylistIdRef.current = item.id;
      setActivePlaylistId(item.id);
      setAutoPlayOnLoad(opts.autoPlay);
      prevVideoNameRef.current = item.file.name;

      const nextUrl = URL.createObjectURL(item.file);
      setVideoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setVideoFile(item.file);
      setVideoInfo(item.videoInfo);
      setOsdTimeline(item.osdTimeline);
      setSrtTimeline(item.srtTimeline);
      setOsdOptions((prev) => ({
        ...prev,
        osdEnabled: Boolean(item.osdTimeline),
        srtEnabled: Boolean(item.srtTimeline),
      }));
      if (item.osdTimeline?.detectedFirmware) {
        setFirmware(item.osdTimeline.detectedFirmware);
      }
      if (opts.showBanner) {
        showTrackBanner(item.file.name);
      }
    },
    [showTrackBanner]
  );

  const enqueuePlaylistInspection = useCallback(
    (itemId: string, file: File, sessionToken: number) => {
      inspectionChainRef.current = inspectionChainRef.current.then(async () => {
        if (playerSessionRef.current !== sessionToken) return;
        try {
          const inspected = await inspectMp4File(file);
          if (playerSessionRef.current !== sessionToken) return;

          const stem =
            playlistItemsRef.current.find((it) => it.id === itemId)?.titleStem ??
            getFileTitleStem(file.name);
          const pendingOsd = findBestCompanionInMap(pendingCompanionsRef.current.osd, stem);
          const pendingSrt = findBestCompanionInMap(pendingCompanionsRef.current.srt, stem);

          setPlaylistItems((prev) =>
            prev.map((it) => {
              if (it.id !== itemId) return it;
              const externalOsd =
                it.osdTimeline?.source === 'external-osd' ? it.osdTimeline : null;
              const nextOsd = externalOsd ?? pendingOsd ?? inspected.embeddedOsd ?? null;

              const externalSrt =
                it.srtTimeline?.source === 'external-srt' ? it.srtTimeline : null;
              const nextSrt = externalSrt ?? pendingSrt ?? inspected.embeddedSrt ?? null;

              return {
                ...it,
                videoInfo: inspected.videoInfo,
                osdTimeline: nextOsd,
                srtTimeline: nextSrt,
              };
            })
          );

          if (activePlaylistIdRef.current === itemId) {
            setVideoInfo((prev) => prev ?? inspected.videoInfo);
            const matchedItem = playlistItemsRef.current.find((it) => it.id === itemId);
            const hasExternalOsd = matchedItem?.osdTimeline?.source === 'external-osd';
            const resolvedOsd = hasExternalOsd
              ? null
              : (pendingOsd ?? (!matchedItem?.osdTimeline ? inspected.embeddedOsd : null));
            if (resolvedOsd) {
              setOsdTimeline(resolvedOsd);
              setOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
              if (resolvedOsd.detectedFirmware) {
                setFirmware(resolvedOsd.detectedFirmware);
              }
            }
            const hasExternalSrt = matchedItem?.srtTimeline?.source === 'external-srt';
            const resolvedSrt = hasExternalSrt
              ? null
              : (pendingSrt ?? (!matchedItem?.srtTimeline ? inspected.embeddedSrt : null));
            if (resolvedSrt) {
              setSrtTimeline(resolvedSrt);
              setOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
            }
          }
        } catch {
          // ignore inspection error for background item
        }

        try {
          const thumb = await extractFirstVideoFrameThumbnail(file);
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
      });
    },
    []
  );

  const loadMp4File = useCallback(
    async (file: File, autoPlay = true) => {
      try {
        if (playerMode) {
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

          const newItem: PlaylistItem = {
            id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            file,
            titleStem: stem,
            videoInfo: null,
            osdTimeline: pendingOsd,
            srtTimeline: pendingSrt,
            thumbnailUrl: null,
            inspecting: true,
          };

          setPlaylistItems((prev) =>
            playlistSortModeRef.current === 'automatic'
              ? sortPlaylistAlphabetically([...prev, newItem])
              : [...prev, newItem]
          );
          activatePlaylistItem(newItem, { autoPlay, showBanner: false });
          enqueuePlaylistInspection(newItem.id, file, playerSessionRef.current);
          return;
        }

        setAutoPlayOnLoad(autoPlay);
        const isDifferentMp4 =
          prevVideoNameRef.current !== null && prevVideoNameRef.current !== file.name;
        prevVideoNameRef.current = file.name;

        if (isDifferentMp4) {
          setOsdTimeline(null);
          setSrtTimeline(null);
          setOsdOptions((prev) => ({ ...prev, osdEnabled: false, srtEnabled: false }));
        }

        const nextUrl = URL.createObjectURL(file);
        setVideoUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return nextUrl;
        });
        setVideoFile(file);

        const inspected = await inspectMp4File(file);
        setVideoInfo(inspected.videoInfo);

        if (inspected.embeddedOsd) {
          setOsdTimeline(inspected.embeddedOsd);
          setOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
          if (inspected.embeddedOsd.detectedFirmware) {
            setFirmware(inspected.embeddedOsd.detectedFirmware);
          }
        }
        if (inspected.embeddedSrt) {
          setSrtTimeline(inspected.embeddedSrt);
          setOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to parse MP4 container.');
      }
    },
    [activatePlaylistItem, enqueuePlaylistInspection, playerMode]
  );

  const loadOsdFile = useCallback(
    async (file: File) => {
      try {
        const ab = await file.arrayBuffer();
        const parsed = parseOsdBuffer(ab, file.name, 'external-osd');

        if (playerMode) {
          const stem = getFileTitleStem(file.name);
          setBoundedCompanion(pendingCompanionsRef.current.osd, stem, parsed);
          const curItems = playlistItemsRef.current;
          const matchingByTitle = findMatchingPlaylistItemsByTitle(
            curItems,
            stem,
            (it) =>
              it.osdTimeline?.source === 'external-osd' &&
              getFileTitleStem(it.osdTimeline.fileName) === it.titleStem
          );
          const targets =
            matchingByTitle.length > 0
              ? matchingByTitle
              : activePlaylistIdRef.current
                ? curItems.filter((it) => it.id === activePlaylistIdRef.current)
                : [];

          if (targets.length > 0) {
            const targetIds = new Set(targets.map((t) => t.id));
            setPlaylistItems((prev) =>
              prev.map((it) => (targetIds.has(it.id) ? { ...it, osdTimeline: parsed } : it))
            );
            if (activePlaylistIdRef.current && targetIds.has(activePlaylistIdRef.current)) {
              setOsdTimeline(parsed);
              setOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
              if (parsed.detectedFirmware) {
                setFirmware(parsed.detectedFirmware);
              }
            }
          }
          return;
        }

        setOsdTimeline(parsed);
        // Automatically turn ON OSD toggle when OSD content is loaded
        setOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
        if (parsed.detectedFirmware) {
          setFirmware(parsed.detectedFirmware);
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to parse OSD file.');
      }
    },
    [playerMode]
  );

  const loadSrtFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = parseSrtText(text, file.name, 'external-srt');
        if (parsed.cues.length === 0) {
          throw new Error('SRT file contained no valid subtitle telemetry cues.');
        }

        if (playerMode) {
          const stem = getFileTitleStem(file.name);
          setBoundedCompanion(pendingCompanionsRef.current.srt, stem, parsed);
          const curItems = playlistItemsRef.current;
          const matchingByTitle = findMatchingPlaylistItemsByTitle(
            curItems,
            stem,
            (it) =>
              it.srtTimeline?.source === 'external-srt' &&
              getFileTitleStem(it.srtTimeline.fileName) === it.titleStem
          );
          const targets =
            matchingByTitle.length > 0
              ? matchingByTitle
              : activePlaylistIdRef.current
                ? curItems.filter((it) => it.id === activePlaylistIdRef.current)
                : [];

          if (targets.length > 0) {
            const targetIds = new Set(targets.map((t) => t.id));
            setPlaylistItems((prev) =>
              prev.map((it) => (targetIds.has(it.id) ? { ...it, srtTimeline: parsed } : it))
            );
            if (activePlaylistIdRef.current && targetIds.has(activePlaylistIdRef.current)) {
              setSrtTimeline(parsed);
              setOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
            }
          }
          return;
        }

        setSrtTimeline(parsed);
        // Automatically turn ON SRT toggle when SRT content is loaded
        setOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
      } catch (err) {
        setToastError(err instanceof Error ? err.message : 'Failed to parse SRT file.');
      }
    },
    [playerMode]
  );

  const loadPngFontFile = useCallback(async (file: File) => {
    try {
      const seq = ++fontRequestSeqRef.current;
      const asset = await loadCustomPngFont(file, file.name);
      await saveCachedCustomFont(file, file.name);
      if (seq === fontRequestSeqRef.current) {
        clearOsdGlyphMipCache();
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
    setHasCustomFont(false);
    const builtIn =
      getCachedBuiltInFontAsset(
        osdOptions.fontPreset,
        firmware,
        osdOptions.fontResolution,
        osdOptions.fontVariant
      ) ??
      (await generateBuiltInFontAsset(
        osdOptions.fontPreset,
        firmware,
        osdOptions.fontResolution,
        osdOptions.fontVariant
      ));
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, [firmware, osdOptions.fontPreset, osdOptions.fontResolution, osdOptions.fontVariant]);

  const handleResetToDefaultFont = useCallback(async () => {
    const seq = ++fontRequestSeqRef.current;
    await clearCachedCustomFont();
    clearOsdGlyphMipCache();
    setHasCustomFont(false);
    setOsdOptions((prev) => ({
      ...prev,
      fontPreset: 'europa',
      fontVariant: 'regular',
      fontResolution: '1080p',
    }));
    const builtIn =
      getCachedBuiltInFontAsset('europa', firmware, '1080p', 'regular') ??
      (await generateBuiltInFontAsset('europa', firmware, '1080p', 'regular'));
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, [firmware]);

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
    setPlaylistItems([]);
    setActivePlaylistId(null);
    activePlaylistIdRef.current = null;
    isPlayerPlayingRef.current = false;

    for (const item of queueItemsRef.current) {
      if (item.progress.outputUrl) URL.revokeObjectURL(item.progress.outputUrl);
      if (item.font?.isCustom) releaseFontAsset(item.font);
    }
    setQueueItems([]);

    clearOsdGlyphMipCache();
    clearBuiltInFontCache();

    setVideoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    prevVideoNameRef.current = null;
    setVideoFile(null);
    setVideoInfo(null);
    setOsdTimeline(null);
    setSrtTimeline(null);
    setAddingMask(false);
    setShowMasks(false);
    setInfoOpen(false);
    setOptionsOpen(false);
    setCreditsOpen(false);
    setQueueOpen(false);
    setPlaylistOpen(false);
    setToastError(null);
    if (mp4InputRef.current) mp4InputRef.current.value = '';
    if (osdInputRef.current) osdInputRef.current.value = '';
    if (srtInputRef.current) srtInputRef.current.value = '';
    if (fontInputRef.current) fontInputRef.current.value = '';

    await resetAllPersistedSettings();
    setTheme('dark');
    setAspectRatio('native');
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

  const handleTogglePlayerMode = useCallback(() => {
    setPlayerMode((prev) => {
      const next = !prev;
      if (next) {
        setQueueOpen(false);
        setAddingMask(false);
        setShowMasks(false);
        if (videoFile && playlistItemsRef.current.length === 0) {
          const thumb = playerViewportRef.current?.captureThumbnailDataUrl() ?? null;
          const seeded: PlaylistItem = {
            id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            file: videoFile,
            titleStem: getFileTitleStem(videoFile.name),
            videoInfo,
            osdTimeline,
            srtTimeline,
            thumbnailUrl: thumb,
            inspecting: !thumb || !videoInfo,
          };
          setPlaylistItems([seeded]);
          setActivePlaylistId(seeded.id);
          activePlaylistIdRef.current = seeded.id;
          if (!thumb || !videoInfo) {
            enqueuePlaylistInspection(seeded.id, videoFile, playerSessionRef.current);
          }
        }
      } else {
        pendingCompanionsRef.current.osd.clear();
        pendingCompanionsRef.current.srt.clear();
        setPlaylistOpen(false);
      }
      return next;
    });
  }, [enqueuePlaylistInspection, osdTimeline, srtTimeline, videoFile, videoInfo]);

  const handleSelectPlaylistItem = useCallback(
    (id: string) => {
      const target = playlistItemsRef.current.find((it) => it.id === id);
      if (!target) return;
      activatePlaylistItem(target, { autoPlay: true, showBanner: true });
    },
    [activatePlaylistItem]
  );

  const handleRemovePlaylistItem = useCallback(
    (id: string) => {
      const prevItems = playlistItemsRef.current;
      const idx = prevItems.findIndex((it) => it.id === id);
      if (idx < 0) return;
      const nextItems = prevItems.filter((it) => it.id !== id);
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
          setOsdTimeline(null);
          setSrtTimeline(null);
        }
      }
    },
    [activatePlaylistItem]
  );

  const handleClearPlaylist = useCallback(() => {
    playerSessionRef.current += 1;
    pendingCompanionsRef.current.osd.clear();
    pendingCompanionsRef.current.srt.clear();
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
    setOsdTimeline(null);
    setSrtTimeline(null);
  }, []);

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
    }
  }, [activatePlaylistItem]);

  const handleNextVideo = useCallback(() => {
    const items = playlistItemsRef.current;
    if (items.length === 0) return;
    const curIdx = items.findIndex((it) => it.id === activePlaylistIdRef.current);
    if (curIdx >= 0 && curIdx + 1 < items.length) {
      activatePlaylistItem(items[curIdx + 1], {
        autoPlay: isPlayerPlayingRef.current,
        showBanner: true,
      });
    }
  }, [activatePlaylistItem]);

  const handleVideoEnded = useCallback(() => {
    if (!playerMode) return;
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
  }, [activatePlaylistItem, playerMode]);

  const handleIncomingFiles = useCallback(
    async (
      files: FileList | File[],
      meta?: { hadDirectory?: boolean; directoryBlocked?: boolean }
    ) => {
      const sortByName = (items: File[]) =>
        [...items].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        );

      const list = Array.from(files).filter((f) => !f.name.startsWith('.'));
      const mp4Files = sortByName(list.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name)));
      const osdFiles = sortByName(list.filter((f) => /\.osd$/i.test(f.name)));
      const srtFiles = sortByName(list.filter((f) => /\.srt$/i.test(f.name)));
      const pngFiles = sortByName(list.filter((f) => /\.png$/i.test(f.name)));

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
          setToastError('No supported .mp4, .osd, .srt, or .png files were found in the folder.');
        } else {
          setToastError('Unsupported file type. Please load .mp4, .osd, .srt, or .png files.');
        }
        return;
      }

      if (pngFiles[0]) {
        await loadPngFontFile(pngFiles[0]);
      }

      if (playerMode) {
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
            const text = await f.text();
            const parsed = parseSrtText(text, f.name, 'external-srt');
            if (parsed.cues.length > 0) {
              parsedSrtByStem.set(getFileTitleStem(f.name), parsed);
            }
          } catch (err) {
            setToastError(err instanceof Error ? err.message : `Failed to parse ${f.name}`);
          }
        }

        const sessionToken = playerSessionRef.current;
        const addedItems: PlaylistItem[] = [];
        const existing = playlistItemsRef.current;

        for (const [stem, parsed] of parsedOsdByStem) {
          setBoundedCompanion(pendingCompanionsRef.current.osd, stem, parsed);
        }
        for (const [stem, parsed] of parsedSrtByStem) {
          setBoundedCompanion(pendingCompanionsRef.current.srt, stem, parsed);
        }

        // First attach any companions to existing playlist items matching title (ignoring -NNN segment suffixes unless item has an exact match)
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
          return {
            ...it,
            osdTimeline: matchedOsd ?? it.osdTimeline,
            srtTimeline: matchedSrt ?? it.srtTimeline,
          };
        });

        // Create new playlist entries for newly dropped videos
        for (const f of mp4Files) {
          const dup = updatedExisting.find(
            (it) =>
              it.file.name === f.name &&
              it.file.size === f.size &&
              it.file.lastModified === f.lastModified
          );
          if (dup) continue;

          const stem = getFileTitleStem(f.name);
          const osdFromBatch =
            findBestCompanionInMap(parsedOsdByStem, stem) ??
            findBestCompanionInMap(pendingCompanionsRef.current.osd, stem);
          const srtFromBatch =
            findBestCompanionInMap(parsedSrtByStem, stem) ??
            findBestCompanionInMap(pendingCompanionsRef.current.srt, stem);

          const item: PlaylistItem = {
            id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            file: f,
            titleStem: stem,
            videoInfo: null,
            osdTimeline: osdFromBatch,
            srtTimeline: srtFromBatch,
            thumbnailUrl: null,
            inspecting: true,
          };
          addedItems.push(item);
          updatedExisting = [...updatedExisting, item];
        }

        const nextSorted =
          playlistSortModeRef.current === 'automatic'
            ? sortPlaylistAlphabetically(updatedExisting)
            : updatedExisting;
        setPlaylistItems(nextSorted);

        // If the currently playing item received a companion OSD or SRT, apply it immediately
        if (activePlaylistIdRef.current) {
          const activeUpdated = nextSorted.find((it) => it.id === activePlaylistIdRef.current);
          if (activeUpdated) {
            const stem = activeUpdated.titleStem;
            if (findBestCompanionInMap(parsedOsdByStem, stem) && activeUpdated.osdTimeline) {
              setOsdTimeline(activeUpdated.osdTimeline);
              setOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
              if (activeUpdated.osdTimeline.detectedFirmware) {
                setFirmware(activeUpdated.osdTimeline.detectedFirmware);
              }
            }
            if (findBestCompanionInMap(parsedSrtByStem, stem) && activeUpdated.srtTimeline) {
              setSrtTimeline(activeUpdated.srtTimeline);
              setOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
            }
          }
        } else if (nextSorted.length > 0) {
          // Nothing loaded yet — load the first alphabetical track into the player
          activatePlaylistItem(nextSorted[0], { autoPlay: false, showBanner: false });
        }

        for (const item of addedItems) {
          enqueuePlaylistInspection(item.id, item.file, sessionToken);
        }
        return;
      }

      if (mp4Files[0]) await loadMp4File(mp4Files[0], false);
      if (osdFiles[0]) await loadOsdFile(osdFiles[0]);
      if (srtFiles[0]) await loadSrtFile(srtFiles[0]);
    },
    [
      activatePlaylistItem,
      enqueuePlaylistInspection,
      loadMp4File,
      loadOsdFile,
      loadPngFontFile,
      loadSrtFile,
      playerMode,
    ]
  );

  const handleInputChange =
    (handler: (file: File) => Promise<void>) => async (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      if (files.length === 0) return;
      if (playerMode && files.length > 1) {
        await handleIncomingFiles(files);
        return;
      }
      await handler(files[0]);
    };

  // Batch Queue Operations (each entry snapshots its own independent settings)
  const handleAddToQueue = useCallback(() => {
    if (!videoFile || !videoInfo) return;
    const itemId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const snapshotOptions = cloneOsdOptions({
      ...osdOptions,
      osdEnabled: Boolean(osdTimeline) && osdOptions.osdEnabled,
      srtEnabled: Boolean(srtTimeline) && osdOptions.srtEnabled,
    });
    const srcW = Math.round(videoInfo.width) || 1920;
    const nativeH = Math.round(videoInfo.height) || 1080;
    const recommendedBitrate = computeRecommendedBitrateMbps(
      srcW,
      nativeH,
      nativeH,
      videoInfo.fps || 60
    );
    const thumbnailUrl = playerViewportRef.current?.captureThumbnailDataUrl() ?? null;
    const queuedFont = activeFont?.isCustom
      ? activeFont
      : stripBuiltInFontBitmaps(activeFont);
    if (queuedFont?.isCustom) {
      retainFontAsset(queuedFont);
    }
    const item: BatchQueueItem = {
      id: itemId,
      addedAt: Date.now(),
      file: videoFile,
      videoInfo: { ...videoInfo },
      osdTimeline,
      srtTimeline,
      font: queuedFont,
      firmware,
      osdOptions: snapshotOptions,
      renderOptions: {
        ...renderOptions,
        bitrateMbps: recommendedBitrate,
      },
      targetHeight: nativeH,
      bitrateLocked: false,
      thumbnailUrl,
      progress: { ...INITIAL_RENDER_PROGRESS },
    };
    setQueueItems((prev) => [...prev, item]);
    setQueueOpen(true);
  }, [
    activeFont,
    firmware,
    osdOptions,
    osdTimeline,
    renderOptions,
    srtTimeline,
    videoFile,
    videoInfo,
  ]);

  const handleRemoveQueueItem = useCallback((id: string) => {
    const target = queueItemsRef.current.find((it) => it.id === id);
    if (target?.progress.outputUrl) {
      URL.revokeObjectURL(target.progress.outputUrl);
    }
    if (target?.font?.isCustom) {
      releaseFontAsset(target.font);
    }
    setQueueItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  const handleClearQueue = useCallback(() => {
    if (isBatchRendering) return;
    for (const tid of downloadTimersRef.current) {
      window.clearTimeout(tid);
    }
    downloadTimersRef.current.clear();
    for (const it of queueItemsRef.current) {
      if (it.progress.outputUrl) {
        URL.revokeObjectURL(it.progress.outputUrl);
      }
      if (it.font?.isCustom) {
        releaseFontAsset(it.font);
      }
    }
    setQueueItems([]);
  }, [isBatchRendering]);

  const handleChangeQueueItemTargetHeight = useCallback((id: string, targetHeight: number) => {
    setQueueItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const nextBitrate = it.bitrateLocked
          ? it.renderOptions.bitrateMbps
          : computeRecommendedBitrateMbps(
              it.videoInfo.width,
              it.videoInfo.height,
              targetHeight,
              it.videoInfo.fps
            );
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

  const handleChangeQueueItemBitrate = useCallback((id: string, bitrateMbps: number) => {
    setQueueItems((prev) =>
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

  const handleUnlockQueueItemBitrate = useCallback((id: string) => {
    setQueueItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const recomputed = computeRecommendedBitrateMbps(
          it.videoInfo.width,
          it.videoInfo.height,
          it.targetHeight,
          it.videoInfo.fps
        );
        return {
          ...it,
          bitrateLocked: false,
          renderOptions: { ...it.renderOptions, bitrateMbps: recomputed },
        };
      })
    );
  }, []);

  const runQueueItems = useCallback(
    async (itemIds: string[]) => {
      if (isBatchRendering || itemIds.length === 0) return;
      const controller = new AbortController();
      batchAbortRef.current = controller;
      setIsBatchRendering(true);

      try {
        for (const itemId of itemIds) {
          if (controller.signal.aborted) break;
          const current = queueItemsRef.current.find((it) => it.id === itemId);
          if (!current) continue;

          if (current.progress.outputUrl) {
            URL.revokeObjectURL(current.progress.outputUrl);
          }

          // Always resolve the exact built-in font asset matching the item's own saved
          // osdOptions + firmware snapshot (or preserve its custom PNG font).
          let resolvedFont = current.font;
          if (!resolvedFont || !resolvedFont.isCustom) {
            resolvedFont = await generateBuiltInFontAsset(
              current.osdOptions.fontPreset,
              current.firmware,
              current.osdOptions.fontResolution,
              current.osdOptions.fontVariant
            );
          }

          setQueueItems((prev) =>
            prev.map((it) =>
              it.id === itemId
                ? {
                    ...it,
                    progress: { ...INITIAL_RENDER_PROGRESS },
                  }
                : it
            )
          );

          retainFontAsset(resolvedFont);
          try {
            await exportVideoWithOsd({
              file: current.file,
              videoInfo: current.videoInfo,
              osdTimeline: current.osdTimeline,
              srtTimeline: current.srtTimeline,
              font: resolvedFont,
              firmware: current.firmware,
              osdOptions: current.osdOptions,
              renderOptions: current.renderOptions,
              targetHeight: current.targetHeight,
              signal: controller.signal,
              onProgress: (p) => {
                setQueueItems((prev) =>
                  prev.map((it) => (it.id === itemId ? { ...it, progress: p } : it))
                );
              },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Render failed.';
            setQueueItems((prev) =>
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
            if (controller.signal.aborted) break;
          } finally {
            releaseFontAsset(resolvedFont);
          }
        }
      } finally {
        batchAbortRef.current = null;
        setIsBatchRendering(false);
      }
    },
    [isBatchRendering]
  );

  const handleStartBatchRender = useCallback(() => {
    const snapshotIds = queueItemsRef.current
      .filter((it) => it.progress.status === 'idle' || it.progress.status === 'error')
      .map((it) => it.id);
    void runQueueItems(snapshotIds);
  }, [runQueueItems]);

  const handleStartSingleQueueRender = useCallback(
    (itemId: string) => {
      void runQueueItems([itemId]);
    },
    [runQueueItems]
  );

  const handleCancelBatchRender = useCallback(() => {
    batchAbortRef.current?.abort();
  }, []);

  const triggerDownload = useCallback((url: string, fileName: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, []);

  const handleDownloadQueueItem = useCallback(
    (item: BatchQueueItem) => {
      if (item.progress.outputUrl && item.progress.outputFileName) {
        triggerDownload(item.progress.outputUrl, item.progress.outputFileName);
      }
    },
    [triggerDownload]
  );

  const handleDownloadAllDone = useCallback(() => {
    for (const tid of downloadTimersRef.current) {
      window.clearTimeout(tid);
    }
    downloadTimersRef.current.clear();

    const doneItems = queueItemsRef.current.filter(
      (it) => it.progress.status === 'done' && it.progress.outputUrl && it.progress.outputFileName
    );
    doneItems.forEach((item, index) => {
      const tid = window.setTimeout(() => {
        downloadTimersRef.current.delete(tid);
        if (item.progress.outputUrl && item.progress.outputFileName) {
          triggerDownload(item.progress.outputUrl, item.progress.outputFileName);
        }
      }, index * 350);
      downloadTimersRef.current.add(tid);
    });
  }, [triggerDownload]);

  const handleChangeQueueRenderOptions = useCallback((next: RenderOptions) => {
    setRenderOptions(next);
    setQueueItems((prev) =>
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

  const hasActiveModal = infoOpen || creditsOpen;
  const activePlaylistIndex =
    playerMode && activePlaylistId
      ? playlistItems.findIndex((it) => it.id === activePlaylistId)
      : -1;
  const hasPrevVideo = playerMode && activePlaylistIndex > 0;
  const hasNextVideo =
    playerMode && activePlaylistIndex >= 0 && activePlaylistIndex + 1 < playlistItems.length;

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#0B0D10] text-slate-900 dark:text-slate-100">
      <TopBar
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        playerMode={playerMode}
        onTogglePlayerMode={handleTogglePlayerMode}
        aspectRatio={aspectRatio}
        onChangeAspectRatio={setAspectRatio}
        playlistCount={playlistItems.length}
        onOpenPlaylist={() => setPlaylistOpen((prev) => !prev)}
        hasVideo={Boolean(videoFile)}
        hasOsd={Boolean(osdTimeline)}
        hasSrt={Boolean(srtTimeline)}
        osdEnabled={Boolean(osdTimeline) && osdOptions.osdEnabled}
        onToggleOsd={() => {
          if (!osdTimeline) return;
          setOsdOptions((prev) => ({ ...prev, osdEnabled: !prev.osdEnabled }));
        }}
        srtEnabled={Boolean(srtTimeline) && osdOptions.srtEnabled}
        onToggleSrt={() => {
          if (!srtTimeline) return;
          setOsdOptions((prev) => ({ ...prev, srtEnabled: !prev.srtEnabled }));
        }}
        addingMask={addingMask}
        onToggleAddingMask={() => setAddingMask((prev) => !prev)}
        showMasks={showMasks}
        onToggleShowMasks={() => setShowMasks((prev) => !prev)}
        maskCount={osdOptions.masks.length}
        onRemoveAllMasks={() => {
          setAddingMask(false);
          setOsdOptions((prev) => ({ ...prev, masks: [] }));
        }}
        queueCount={queueItems.length}
        isBatchRendering={isBatchRendering}
        onAddToQueue={handleAddToQueue}
        onOpenQueue={() => setQueueOpen((prev) => !prev)}
        onOpenMp4={() => mp4InputRef.current?.click()}
        onOpenOsd={() => osdInputRef.current?.click()}
        onOpenSrt={() => srtInputRef.current?.click()}
        onLoadFont={() => fontInputRef.current?.click()}
        onOpenInfo={() => setInfoOpen(true)}
        onOpenOptions={() => setOptionsOpen(true)}
        onResetAll={handleResetAll}
        onOpenCredits={() => setCreditsOpen(true)}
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
        onChangeOsdOptions={setOsdOptions}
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
        playerMode={playerMode}
        aspectRatio={aspectRatio}
        hasPrevVideo={hasPrevVideo}
        hasNextVideo={hasNextVideo}
        onPrevVideo={handlePrevVideo}
        onNextVideo={handleNextVideo}
        onVideoEnded={handleVideoEnded}
        onPlayStateChange={(playing) => {
          isPlayerPlayingRef.current = playing;
        }}
        trackBannerName={trackBannerName}
      />

      {!playerMode && (
        <QueueModal
          open={queueOpen}
          onClose={() => setQueueOpen(false)}
          items={queueItems}
          renderOptions={renderOptions}
          onChangeRenderOptions={handleChangeQueueRenderOptions}
          onChangeItemTargetHeight={handleChangeQueueItemTargetHeight}
          onChangeItemBitrate={handleChangeQueueItemBitrate}
          onUnlockItemBitrate={handleUnlockQueueItemBitrate}
          isBatchRendering={isBatchRendering}
          onRemoveItem={handleRemoveQueueItem}
          onClearQueue={handleClearQueue}
          onRenderItem={handleStartSingleQueueRender}
          onStartBatchRender={handleStartBatchRender}
          onCancelBatchRender={handleCancelBatchRender}
          onDownloadItem={handleDownloadQueueItem}
          onDownloadAllDone={handleDownloadAllDone}
        />
      )}

      {playerMode && (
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
          onClearPlaylist={handleClearPlaylist}
          onFilesDropped={handleIncomingFiles}
        />
      )}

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
        multiple={playerMode}
        accept="video/mp4,.mp4,.mov,.m4v"
        onChange={handleInputChange(loadMp4File)}
        className="hidden"
      />
      <input
        ref={osdInputRef}
        type="file"
        multiple={playerMode}
        accept=".osd"
        onChange={handleInputChange(loadOsdFile)}
        className="hidden"
      />
      <input
        ref={srtInputRef}
        type="file"
        multiple={playerMode}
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
        onChange={setOsdOptions}
        firmware={firmware}
        onFirmwareChange={setFirmware}
        activeFont={activeFont}
        hasCustomFont={hasCustomFont}
        onResetCustomFont={handleClearCustomFont}
        onResetFont={handleResetToDefaultFont}
        srtTimeline={srtTimeline}
        onFilesDropped={handleIncomingFiles}
      />

      <CreditsModal open={creditsOpen} onClose={() => setCreditsOpen(false)} />
    </div>
  );
}
