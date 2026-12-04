import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CreditsModal } from './components/CreditsModal';
import { InfoModal } from './components/InfoModal';
import { OsdOptionsModal } from './components/OsdOptionsModal';
import { PlayerViewport } from './components/PlayerViewport';
import { RenderModal } from './components/RenderModal';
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
  loadRenderOptions,
  loadThemeMode,
  resetAllPersistedSettings,
  saveCachedCustomFont,
  saveFirmwareChoice,
  saveOsdOptions,
  saveRenderOptions,
  saveThemeMode,
} from './storage/persistence';
import type {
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

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadThemeMode());
  const [firmware, setFirmware] = useState<FirmwareType>(() => loadFirmwareChoice());
  const [osdOptions, setOsdOptions] = useState<OsdOptions>(() => loadOsdOptions());
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => loadRenderOptions());

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [osdTimeline, setOsdTimeline] = useState<OsdTimeline | null>(null);
  const [srtTimeline, setSrtTimeline] = useState<SrtTimeline | null>(null);
  const [activeFont, setActiveFont] = useState<LoadedFontAsset | null>(null);
  const [hasCustomFont, setHasCustomFont] = useState(false);

  const [infoOpen, setInfoOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [renderOpen, setRenderOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  const [renderProgress, setRenderProgress] = useState<RenderProgress>(INITIAL_RENDER_PROGRESS);
  const [resetVersion, setResetVersion] = useState(0);
  const renderAbortRef = useRef<AbortController | null>(null);
  const prevVideoNameRef = useRef<string | null>(null);

  const mp4InputRef = useRef<HTMLInputElement | null>(null);
  const osdInputRef = useRef<HTMLInputElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);
  const fontInputRef = useRef<HTMLInputElement | null>(null);

  // Apply theme class to <html>
  useEffect(() => {
    saveThemeMode(theme);
  }, [theme]);

  // Persist firmware, OSD options, and render options
  useEffect(() => {
    saveFirmwareChoice(firmware);
  }, [firmware]);

  useEffect(() => {
    saveOsdOptions(osdOptions);
  }, [osdOptions]);

  useEffect(() => {
    saveRenderOptions(renderOptions);
  }, [renderOptions]);

  // Initialize cached custom font from IndexedDB or built-in Walksnail Avatar font
  useEffect(() => {
    let cancelled = false;

    async function initFont() {
      const cached = await loadCachedCustomFont();
      if (cached && !cancelled) {
        try {
          const customAsset = await loadCustomPngFont(cached.blob, cached.name);
          if (!cancelled) {
            setActiveFont(customAsset);
            setHasCustomFont(true);
            return;
          }
        } catch {
          await clearCachedCustomFont();
        }
      }

      const builtIn = await generateBuiltInFontAsset(
        osdOptions.fontPreset,
        firmware,
        videoInfo?.height ?? 1080,
        osdOptions.fontVariant
      );
      if (!cancelled) {
        setActiveFont(builtIn);
        setHasCustomFont(false);
      }
    }

    initFont();
    return () => {
      cancelled = true;
    };
  }, []);

  // Re-generate built-in font when firmware, fontPreset, fontVariant, or video resolution changes (unless custom font active)
  useEffect(() => {
    if (hasCustomFont) return;
    let cancelled = false;
    generateBuiltInFontAsset(
      osdOptions.fontPreset,
      firmware,
      videoInfo?.height ?? 1080,
      osdOptions.fontVariant
    ).then((asset) => {
      if (!cancelled) setActiveFont(asset);
    });
    return () => {
      cancelled = true;
    };
  }, [firmware, hasCustomFont, osdOptions.fontPreset, osdOptions.fontVariant, videoInfo?.height]);

  // Auto-dismiss transient error notice
  useEffect(() => {
    if (!toastError) return;
    const t = window.setTimeout(() => setToastError(null), 5000);
    return () => window.clearTimeout(t);
  }, [toastError]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  const loadMp4File = useCallback(async (file: File) => {
    try {
      const isDifferentMp4 =
        prevVideoNameRef.current !== null && prevVideoNameRef.current !== file.name;
      prevVideoNameRef.current = file.name;

      if (isDifferentMp4) {
        setOsdTimeline(null);
        setSrtTimeline(null);
      }

      const nextUrl = URL.createObjectURL(file);
      setVideoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setVideoFile(file);

      // Clear any previous render output when switching videos
      setRenderProgress((prev) => {
        if (prev.outputUrl) URL.revokeObjectURL(prev.outputUrl);
        return INITIAL_RENDER_PROGRESS;
      });

      const inspected = await inspectMp4File(file);
      setVideoInfo(inspected.videoInfo);

      if (inspected.embeddedOsd) {
        setOsdTimeline(inspected.embeddedOsd);
        if (inspected.embeddedOsd.detectedFirmware) {
          setFirmware(inspected.embeddedOsd.detectedFirmware);
        }
      }
      if (inspected.embeddedSrt) {
        setSrtTimeline(inspected.embeddedSrt);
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
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to parse SRT file.');
    }
  }, []);

  const loadPngFontFile = useCallback(async (file: File) => {
    try {
      const asset = await loadCustomPngFont(file, file.name);
      await saveCachedCustomFont(file, file.name);
      setActiveFont(asset);
      setHasCustomFont(true);
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to load PNG font sheet.');
    }
  }, []);

  const handleClearCustomFont = useCallback(async () => {
    await clearCachedCustomFont();
    setHasCustomFont(false);
    const builtIn = await generateBuiltInFontAsset(
      osdOptions.fontPreset,
      firmware,
      videoInfo?.height ?? 1080,
      osdOptions.fontVariant
    );
    setActiveFont(builtIn);
  }, [firmware, osdOptions.fontPreset, osdOptions.fontVariant, videoInfo?.height]);

  const handleResetToDefaultFont = useCallback(async () => {
    await clearCachedCustomFont();
    setHasCustomFont(false);
    setOsdOptions((prev) => ({
      ...prev,
      fontPreset: 'europa',
      fontVariant: 'regular',
    }));
    const builtIn = await generateBuiltInFontAsset(
      'europa',
      firmware,
      videoInfo?.height ?? 1080,
      'regular'
    );
    setActiveFont(builtIn);
  }, [firmware, videoInfo?.height]);

  const handleResetAll = useCallback(async () => {
    if (renderAbortRef.current) {
      renderAbortRef.current.abort();
      renderAbortRef.current = null;
    }
    setVideoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    prevVideoNameRef.current = null;
    setVideoFile(null);
    setVideoInfo(null);
    setOsdTimeline(null);
    setSrtTimeline(null);
    setRenderProgress((prev) => {
      if (prev.outputUrl) URL.revokeObjectURL(prev.outputUrl);
      return INITIAL_RENDER_PROGRESS;
    });
    setInfoOpen(false);
    setOptionsOpen(false);
    setRenderOpen(false);
    setCreditsOpen(false);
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
    setHasCustomFont(false);
    setResetVersion((v) => v + 1);

    const builtIn = await generateBuiltInFontAsset('europa', 'betaflight', 1080, 'regular');
    setActiveFont(builtIn);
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

      // Pick the first file alphabetically for each type; load MP4 first so changing to a new MP4 clears stale OSD/SRT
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

  const handleStartRender = useCallback(async () => {
    if (!videoFile || !videoInfo) return;

    if (renderProgress.outputUrl) {
      URL.revokeObjectURL(renderProgress.outputUrl);
    }

    const controller = new AbortController();
    renderAbortRef.current = controller;

    try {
      await exportVideoWithOsd({
        file: videoFile,
        videoInfo,
        osdTimeline,
        srtTimeline,
        font: activeFont,
        firmware,
        osdOptions,
        renderOptions,
        signal: controller.signal,
        onProgress: (p) => setRenderProgress(p),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Video export failed.';
      setRenderProgress((prev) => ({
        ...prev,
        status: controller.signal.aborted ? 'idle' : 'error',
        errorMessage: controller.signal.aborted ? null : message,
      }));
    } finally {
      renderAbortRef.current = null;
    }
  }, [
    activeFont,
    firmware,
    osdOptions,
    osdTimeline,
    renderOptions,
    renderProgress.outputUrl,
    srtTimeline,
    videoFile,
    videoInfo,
  ]);

  const handleCancelRender = useCallback(() => {
    renderAbortRef.current?.abort();
  }, []);

  const hasActiveModal = infoOpen || optionsOpen || renderOpen || creditsOpen;
  const canResetFont =
    hasCustomFont || osdOptions.fontPreset !== 'europa' || osdOptions.fontVariant !== 'regular';

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#0B0D10] text-slate-900 dark:text-slate-100">
      <TopBar
        firmware={firmware}
        onFirmwareChange={setFirmware}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        hasVideo={Boolean(videoFile)}
        canResetFont={canResetFont}
        onOpenMp4={() => mp4InputRef.current?.click()}
        onOpenOsd={() => osdInputRef.current?.click()}
        onOpenSrt={() => srtInputRef.current?.click()}
        onLoadFont={() => fontInputRef.current?.click()}
        onResetFont={handleResetToDefaultFont}
        onOpenInfo={() => setInfoOpen(true)}
        onOpenOptions={() => setOptionsOpen(true)}
        onOpenRender={() => setRenderOpen(true)}
        onResetAll={handleResetAll}
        onOpenCredits={() => setCreditsOpen(true)}
      />

      <PlayerViewport
        videoUrl={videoUrl}
        videoInfo={videoInfo}
        osdTimeline={osdTimeline}
        srtTimeline={srtTimeline}
        activeFont={activeFont}
        firmware={firmware}
        osdOptions={osdOptions}
        hasActiveModal={hasActiveModal}
        resetVersion={resetVersion}
        onOpenMp4={() => mp4InputRef.current?.click()}
        onFilesDropped={handleIncomingFiles}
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
        activeFont={activeFont}
        hasCustomFont={hasCustomFont}
        onResetCustomFont={handleClearCustomFont}
        srtTimeline={srtTimeline}
        videoWidth={videoInfo?.width ?? 1920}
        videoHeight={videoInfo?.height ?? 1080}
      />

      <RenderModal
        open={renderOpen}
        onClose={() => setRenderOpen(false)}
        videoInfo={videoInfo}
        renderOptions={renderOptions}
        onChangeOptions={setRenderOptions}
        progress={renderProgress}
        onStartRender={handleStartRender}
        onCancelRender={handleCancelRender}
      />

      <CreditsModal open={creditsOpen} onClose={() => setCreditsOpen(false)} />
    </div>
  );
}
