import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CreditsModal } from './components/CreditsModal';
import { InfoModal } from './components/InfoModal';
import { OsdOptionsModal } from './components/OsdOptionsModal';
import { PlayerViewport } from './components/PlayerViewport';
import { QueueModal } from './components/QueueModal';
import { TopBar } from './components/TopBar';
import { exportVideoWithOsd } from './export/videoExporter';
import { generateBuiltInFontAsset, loadCustomPngFont } from './osd/fontEngine';
import { inspectMp4File } from './parsers/mp4Parser';
import { parseOsdBuffer } from './parsers/osdParser';
import { parseSrtText } from './parsers/srtParser';
import {
  clearCachedCustomFont,
  DEFAULT_OSD_OPTIONS,
  DEFAULT_RENDER_OPTIONS,
  loadCachedCustomFont,
  loadFirmwareChoice,
  loadOsdOptions,
  loadPlaybackSpeed,
  loadRenderOptions,
  loadThemeMode,
  resetAllPersistedSettings,
  saveCachedCustomFont,
  saveFirmwareChoice,
  saveOsdOptions,
  savePlaybackSpeed,
  saveRenderOptions,
  saveThemeMode,
} from './storage/persistence';
import type {
  BatchQueueItem,
  FirmwareType,
  LoadedFontAsset,
  OsdOptions,
  OsdTimeline,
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

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadThemeMode());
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

  const [resetVersion, setResetVersion] = useState(0);
  const batchAbortRef = useRef<AbortController | null>(null);
  const queueItemsRef = useRef<BatchQueueItem[]>([]);
  queueItemsRef.current = queueItems;
  const prevVideoNameRef = useRef<string | null>(null);
  const fontRequestSeqRef = useRef(0);
  const activeVideoQueueIdRef = useRef<string | null>(null);

  const mp4InputRef = useRef<HTMLInputElement | null>(null);
  const osdInputRef = useRef<HTMLInputElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);
  const fontInputRef = useRef<HTMLInputElement | null>(null);

  // Apply theme class to <html>
  useEffect(() => {
    saveThemeMode(theme);
  }, [theme]);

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

  // Clean up all queue blob URLs on unmount
  useEffect(() => {
    return () => {
      for (const item of queueItemsRef.current) {
        if (item.progress.outputUrl) {
          URL.revokeObjectURL(item.progress.outputUrl);
        }
      }
    };
  }, []);

  const loadMp4File = useCallback(async (file: File) => {
    try {
      const isDifferentMp4 =
        prevVideoNameRef.current !== null && prevVideoNameRef.current !== file.name;
      prevVideoNameRef.current = file.name;

      if (isDifferentMp4) {
        activeVideoQueueIdRef.current = null;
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
  }, []);

  const loadOsdFile = useCallback(async (file: File) => {
    try {
      const ab = await file.arrayBuffer();
      const parsed = parseOsdBuffer(ab, file.name, 'external-osd');
      setOsdTimeline(parsed);
      // Automatically turn ON OSD toggle when OSD content is loaded
      setOsdOptions((prev) => ({ ...prev, osdEnabled: true }));
      if (parsed.detectedFirmware) {
        setFirmware(parsed.detectedFirmware);
      }
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to parse OSD file.');
    }
  }, []);

  const loadSrtFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseSrtText(text, file.name, 'external-srt');
      if (parsed.cues.length === 0) {
        throw new Error('SRT file contained no valid subtitle telemetry cues.');
      }
      setSrtTimeline(parsed);
      // Automatically turn ON SRT toggle when SRT content is loaded
      setOsdOptions((prev) => ({ ...prev, srtEnabled: true }));
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to parse SRT file.');
    }
  }, []);

  const loadPngFontFile = useCallback(async (file: File) => {
    try {
      const seq = ++fontRequestSeqRef.current;
      const asset = await loadCustomPngFont(file, file.name);
      await saveCachedCustomFont(file, file.name);
      if (seq === fontRequestSeqRef.current) {
        setActiveFont(asset);
        setHasCustomFont(true);
      }
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to load PNG font sheet.');
    }
  }, []);

  const handleVideoMetadata = useCallback(
    (meta: { width: number; height: number; durationSec: number }) => {
      setVideoInfo((prev) => {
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
      });
    },
    []
  );

  const handleClearCustomFont = useCallback(async () => {
    const seq = ++fontRequestSeqRef.current;
    await clearCachedCustomFont();
    setHasCustomFont(false);
    const builtIn = await generateBuiltInFontAsset(
      osdOptions.fontPreset,
      firmware,
      osdOptions.fontResolution,
      osdOptions.fontVariant
    );
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, [firmware, osdOptions.fontPreset, osdOptions.fontResolution, osdOptions.fontVariant]);

  const handleResetToDefaultFont = useCallback(async () => {
    const seq = ++fontRequestSeqRef.current;
    await clearCachedCustomFont();
    setHasCustomFont(false);
    setOsdOptions((prev) => ({
      ...prev,
      fontPreset: 'europa',
      fontVariant: 'regular',
      fontResolution: '1080p',
    }));
    const builtIn = await generateBuiltInFontAsset('europa', firmware, '1080p', 'regular');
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
    activeVideoQueueIdRef.current = null;
    const seq = ++fontRequestSeqRef.current;

    setQueueItems((prev) => {
      for (const item of prev) {
        if (item.progress.outputUrl) URL.revokeObjectURL(item.progress.outputUrl);
      }
      return [];
    });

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
    setToastError(null);
    if (mp4InputRef.current) mp4InputRef.current.value = '';
    if (osdInputRef.current) osdInputRef.current.value = '';
    if (srtInputRef.current) srtInputRef.current.value = '';
    if (fontInputRef.current) fontInputRef.current.value = '';

    await resetAllPersistedSettings();
    setTheme('dark');
    setFirmware('betaflight');
    setOsdOptions(DEFAULT_OSD_OPTIONS);
    setRenderOptions(DEFAULT_RENDER_OPTIONS);
    setPlaybackSpeed(1);
    setHasCustomFont(false);
    setResetVersion((v) => v + 1);

    const builtIn = await generateBuiltInFontAsset('europa', 'betaflight', '1080p', 'regular');
    if (seq === fontRequestSeqRef.current) {
      setActiveFont(builtIn);
    }
  }, []);

  const handleIncomingFiles = useCallback(
    async (files: FileList | File[]) => {
      const sortByName = (items: File[]) =>
        [...items].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        );

      const list = Array.from(files);
      const mp4Files = sortByName(list.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name)));
      const osdFiles = sortByName(list.filter((f) => /\.osd$/i.test(f.name)));
      const srtFiles = sortByName(list.filter((f) => /\.srt$/i.test(f.name)));
      const pngFiles = sortByName(list.filter((f) => /\.png$/i.test(f.name)));

      if (pngFiles[0]) await loadPngFontFile(pngFiles[0]);
      if (mp4Files[0]) await loadMp4File(mp4Files[0]);
      if (osdFiles[0]) await loadOsdFile(osdFiles[0]);
      if (srtFiles[0]) await loadSrtFile(srtFiles[0]);

      if (
        mp4Files.length === 0 &&
        osdFiles.length === 0 &&
        srtFiles.length === 0 &&
        pngFiles.length === 0
      ) {
        setToastError('Unsupported file type. Please load .mp4, .osd, .srt, or .png files.');
      }
    },
    [loadMp4File, loadOsdFile, loadPngFontFile, loadSrtFile]
  );

  const handleInputChange =
    (handler: (file: File) => Promise<void>) => async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) {
        await handler(file);
      }
    };

  // Keep the active video's queued idle item synchronized with live font/OSD edits so queue matches display
  useEffect(() => {
    const activeId = activeVideoQueueIdRef.current;
    if (!activeId || !videoFile) return;

    setQueueItems((prev) => {
      let changed = false;
      const next = prev.map((it) => {
        if (
          it.id !== activeId ||
          it.file !== videoFile ||
          (it.progress.status !== 'idle' && it.progress.status !== 'error')
        ) {
          return it;
        }
        changed = true;
        return {
          ...it,
          videoInfo: videoInfo ? { ...videoInfo } : it.videoInfo,
          osdTimeline,
          srtTimeline,
          font: activeFont,
          firmware,
          osdOptions: cloneOsdOptions(osdOptions),
        };
      });
      return changed ? next : prev;
    });
  }, [activeFont, firmware, osdOptions, osdTimeline, srtTimeline, videoFile, videoInfo]);

  // Batch Queue Operations
  const handleAddToQueue = useCallback(() => {
    if (!videoFile || !videoInfo) return;
    const itemId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeVideoQueueIdRef.current = itemId;
    const item: BatchQueueItem = {
      id: itemId,
      addedAt: Date.now(),
      file: videoFile,
      videoInfo: { ...videoInfo },
      osdTimeline,
      srtTimeline,
      font: activeFont,
      firmware,
      osdOptions: cloneOsdOptions(osdOptions),
      renderOptions: { ...renderOptions },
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
    if (activeVideoQueueIdRef.current === id) {
      activeVideoQueueIdRef.current = null;
    }
    setQueueItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target?.progress.outputUrl) {
        URL.revokeObjectURL(target.progress.outputUrl);
      }
      return prev.filter((it) => it.id !== id);
    });
  }, []);

  const runQueueItems = useCallback(
    async (
      itemIds: string[],
      overrideRenderOptions?: RenderOptions,
      liveSyncItemId?: string
    ) => {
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

          const shouldSyncLive = Boolean(
            liveSyncItemId === itemId && videoFile && current.file === videoFile
          );

          const effectiveRenderOptions = overrideRenderOptions
            ? { ...overrideRenderOptions }
            : current.renderOptions;
          const effectiveFirmware = shouldSyncLive ? firmware : current.firmware;
          const effectiveOsdOptions = shouldSyncLive
            ? cloneOsdOptions(osdOptions)
            : current.osdOptions;
          const effectiveOsdTimeline = shouldSyncLive ? osdTimeline : current.osdTimeline;
          const effectiveSrtTimeline = shouldSyncLive ? srtTimeline : current.srtTimeline;
          const candidateFont = shouldSyncLive ? activeFont : current.font;

          // Always resolve the exact built-in font asset matching osdOptions + firmware
          // so exported MP4 matches the active font preset, resolution, and Regular/Night mode.
          let resolvedFont = candidateFont;
          if (!resolvedFont || !resolvedFont.isCustom) {
            resolvedFont = await generateBuiltInFontAsset(
              effectiveOsdOptions.fontPreset,
              effectiveFirmware,
              effectiveOsdOptions.fontResolution,
              effectiveOsdOptions.fontVariant
            );
          }

          setQueueItems((prev) =>
            prev.map((it) =>
              it.id === itemId
                ? {
                    ...it,
                    osdTimeline: effectiveOsdTimeline,
                    srtTimeline: effectiveSrtTimeline,
                    font: resolvedFont,
                    firmware: effectiveFirmware,
                    osdOptions: effectiveOsdOptions,
                    renderOptions: effectiveRenderOptions,
                    progress: { ...INITIAL_RENDER_PROGRESS },
                  }
                : it
            )
          );

          try {
            await exportVideoWithOsd({
              file: current.file,
              videoInfo: current.videoInfo,
              osdTimeline: effectiveOsdTimeline,
              srtTimeline: effectiveSrtTimeline,
              font: resolvedFont,
              firmware: effectiveFirmware,
              osdOptions: effectiveOsdOptions,
              renderOptions: effectiveRenderOptions,
              signal: controller.signal,
              onProgress: (p) => {
                setQueueItems((prev) =>
                  prev.map((it) => (it.id === itemId ? { ...it, progress: p } : it))
                );
              },
            });
            if (activeVideoQueueIdRef.current === itemId) {
              activeVideoQueueIdRef.current = null;
            }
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
          }
        }
      } finally {
        batchAbortRef.current = null;
        setIsBatchRendering(false);
      }
    },
    [activeFont, firmware, isBatchRendering, osdOptions, osdTimeline, srtTimeline, videoFile]
  );

  const handleStartBatchRender = useCallback(() => {
    const snapshotIds = queueItemsRef.current
      .filter((it) => it.progress.status === 'idle' || it.progress.status === 'error')
      .map((it) => it.id);
    void runQueueItems(snapshotIds, undefined, activeVideoQueueIdRef.current ?? undefined);
  }, [runQueueItems]);

  const handleStartSingleQueueRender = useCallback(
    (itemId: string) => {
      void runQueueItems([itemId], renderOptions, itemId);
    },
    [renderOptions, runQueueItems]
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
    const doneItems = queueItemsRef.current.filter(
      (it) => it.progress.status === 'done' && it.progress.outputUrl && it.progress.outputFileName
    );
    doneItems.forEach((item, index) => {
      window.setTimeout(() => {
        if (item.progress.outputUrl && item.progress.outputFileName) {
          triggerDownload(item.progress.outputUrl, item.progress.outputFileName);
        }
      }, index * 350);
    });
  }, [triggerDownload]);

  const handleChangeQueueRenderOptions = useCallback((next: RenderOptions) => {
    setRenderOptions(next);
    setQueueItems((prev) =>
      prev.map((it) =>
        it.progress.status === 'idle' || it.progress.status === 'error'
          ? { ...it, renderOptions: { ...next } }
          : it
      )
    );
  }, []);

  const hasActiveModal = infoOpen || creditsOpen;
  const canResetFont =
    hasCustomFont ||
    osdOptions.fontPreset !== 'europa' ||
    osdOptions.fontVariant !== 'regular' ||
    osdOptions.fontResolution !== '1080p';

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#0B0D10] text-slate-900 dark:text-slate-100">
      <TopBar
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        hasVideo={Boolean(videoFile)}
        hasOsd={Boolean(osdTimeline)}
        hasSrt={Boolean(srtTimeline)}
        canResetFont={canResetFont}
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
        onResetFont={handleResetToDefaultFont}
        onOpenInfo={() => setInfoOpen(true)}
        onOpenOptions={() => setOptionsOpen(true)}
        onResetAll={handleResetAll}
        onOpenCredits={() => setCreditsOpen(true)}
      />

      <PlayerViewport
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
        resetVersion={resetVersion}
        onOpenMp4={() => mp4InputRef.current?.click()}
        onFilesDropped={handleIncomingFiles}
      />

      <QueueModal
        open={queueOpen}
        onClose={() => setQueueOpen(false)}
        items={queueItems}
        renderOptions={renderOptions}
        onChangeRenderOptions={handleChangeQueueRenderOptions}
        isBatchRendering={isBatchRendering}
        onRemoveItem={handleRemoveQueueItem}
        onRenderItem={handleStartSingleQueueRender}
        onStartBatchRender={handleStartBatchRender}
        onCancelBatchRender={handleCancelBatchRender}
        onDownloadItem={handleDownloadQueueItem}
        onDownloadAllDone={handleDownloadAllDone}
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
        accept="video/mp4,.mp4,.mov,.m4v"
        onChange={handleInputChange(loadMp4File)}
        className="hidden"
      />
      <input
        ref={osdInputRef}
        type="file"
        accept=".osd"
        onChange={handleInputChange(loadOsdFile)}
        className="hidden"
      />
      <input
        ref={srtInputRef}
        type="file"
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
        srtTimeline={srtTimeline}
      />

      <CreditsModal open={creditsOpen} onClose={() => setCreditsOpen(false)} />
    </div>
  );
}
