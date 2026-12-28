import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { computeTargetDimensions } from '../export/videoExporter';
import { renderOsdAndSrtOverlay } from '../osd/osdRenderer';
import { findOsdFrameAtTime } from '../parsers/osdParser';
import { findSrtCueAtTime } from '../parsers/srtParser';
import { WebCodecsVideoPlayer } from '../player/webcodecsPlayer';
import {
  loadAudioPrefs,
  PLAYBACK_SPEED_OPTIONS,
  saveAudioPrefs,
} from '../storage/persistence';
import { extractDroppedFiles } from '../utils/droppedFiles';
import {
  formatClipTimecode,
  getEffectiveClipRange,
  isClipTrimmed,
  resolveClipEnd,
  resolveClipStart,
} from '../utils/clipRange';
import type {
  FirmwareType,
  LoadedFontAsset,
  OsdFrame,
  OsdMask,
  OsdOptions,
  OsdTimeline,
  PlaybackEngine,
  PlayerAspectRatio,
  SrtCue,
  SrtTimeline,
  VideoInfo,
} from '../types/osd';

export interface PlayerViewportHandle {
  captureThumbnailDataUrl: () => string | null;
  getCurrentTimeSec: () => number;
}

interface PlayerViewportProps {
  videoFile: File | null;
  videoUrl: string | null;
  videoInfo: VideoInfo | null;
  osdTimeline: OsdTimeline | null;
  srtTimeline: SrtTimeline | null;
  activeFont: LoadedFontAsset | null;
  firmware: FirmwareType;
  osdOptions: OsdOptions;
  onChangeOsdOptions: (next: OsdOptions | ((prev: OsdOptions) => OsdOptions)) => void;
  addingMask: boolean;
  onFinishAddingMask: () => void;
  showMasks: boolean;
  playbackSpeed: number;
  onPlaybackSpeedChange: (speed: number) => void;
  onVideoMetadata: (meta: { width: number; height: number; durationSec: number }) => void;
  hasActiveModal: boolean;
  autoPlayOnLoad?: boolean;
  resetVersion?: number;
  onOpenMp4: () => void;
  onFilesDropped: (
    files: FileList | File[],
    meta?: {
      hadDirectory?: boolean;
      directoryBlocked?: boolean;
      sourceDirByFile?: Map<File, import('../utils/diskAccess').FsDirectoryHandle>;
    }
  ) => void;
  showPlaylistNav?: boolean;
  aspectRatio?: PlayerAspectRatio;
  playbackEngine?: PlaybackEngine;
  hasPrevVideo?: boolean;
  hasNextVideo?: boolean;
  onPrevVideo?: () => void;
  onNextVideo?: () => void;
  onVideoEnded?: () => void;
  onPlayStateChange?: (playing: boolean) => void;
  trackBannerName?: string | null;
  playlistTimeline?: {
    index: number;
    count: number;
    precedingDurationSec: number;
    totalDurationSec: number;
  } | null;
  clipStartSec?: number | null;
  clipEndSec?: number | null;
  onChangeClipRange?: (next: { startSec: number | null; endSec: number | null }) => void;
  onQuickRender?: (withoutOsd?: boolean) => void;
}

type HandleCorner = 'nw' | 'ne' | 'sw' | 'se';

interface MaskDragState {
  mode: 'create' | 'move' | HandleCorner;
  maskId?: string;
  startNormX: number;
  startNormY: number;
  origMask?: OsdMask;
}

function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const totalSec = Math.floor(sec);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const PlayerViewport = forwardRef<PlayerViewportHandle, PlayerViewportProps>(function PlayerViewport(
  {
    videoFile,
    videoUrl,
    videoInfo,
    osdTimeline,
    srtTimeline,
    activeFont,
    firmware,
    osdOptions,
    onChangeOsdOptions,
    addingMask,
    onFinishAddingMask,
    showMasks,
    playbackSpeed,
    onPlaybackSpeedChange,
    onVideoMetadata,
    hasActiveModal,
    autoPlayOnLoad = true,
    resetVersion = 0,
    onOpenMp4,
    onFilesDropped,
    showPlaylistNav = false,
    aspectRatio = 'native',
    playbackEngine = 'webcodecs-single',
    hasPrevVideo = false,
    hasNextVideo = false,
    onPrevVideo,
    onNextVideo,
    onVideoEnded,
    onPlayStateChange,
    trackBannerName = null,
    playlistTimeline = null,
    clipStartSec = null,
    clipEndSec = null,
    onChangeClipRange,
    onQuickRender,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrubTrackRef = useRef<HTMLDivElement | null>(null);
  const maskLayerRef = useRef<HTMLDivElement | null>(null);

  const wcPlayerRef = useRef<WebCodecsVideoPlayer | null>(null);
  const mediaDimsRef = useRef({ width: 0, height: 0 });
  const latestMediaMsRef = useRef(0);

  const hideTimerRef = useRef<number | null>(null);
  const isScrubbingRef = useRef(false);
  const wasPlayingBeforeScrubRef = useRef(false);

  // Overlay incremental-redraw cache refs
  const lastDrawnOsdRef = useRef<OsdFrame | null>(null);
  const lastDrawnSrtRef = useRef<SrtCue | null>(null);
  const overlayDirtyRef = useRef(true);

  const [useFallbackVideo, setUseFallbackVideo] = useState(playbackEngine === 'native');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const prevEngineRef = useRef<PlaybackEngine>(playbackEngine);
  const prevVideoUrlRef = useRef<string | null>(videoUrl);
  const engineSwitchResumeRef = useRef<{
    timeSec: number;
    wasPlaying: boolean;
    forUrl: string;
  } | null>(null);
  const lastEngineStateRef = useRef<{
    timeSec: number;
    wasPlaying: boolean;
    forUrl: string;
  } | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(() => loadAudioPrefs().volume);
  const [muted, setMuted] = useState(() => loadAudioPrefs().muted);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoveringControls, setHoveringControls] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const [draftMask, setDraftMask] = useState<OsdMask | null>(null);
  const maskDragRef = useRef<MaskDragState | null>(null);

  const [draggingClipEdge, setDraggingClipEdge] = useState<'start' | 'end' | null>(null);
  const draggingClipEdgeRef = useRef<'start' | 'end' | null>(null);
  const wasPlayingBeforeClipDragRef = useRef(false);
  const clipRangeRef = useRef({ startSec: clipStartSec, endSec: clipEndSec });
  clipRangeRef.current = { startSec: clipStartSec, endSec: clipEndSec };
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const [canvasRect, setCanvasRect] = useState({ left: 0, top: 0, width: 0, height: 0 });

  useImperativeHandle(
    ref,
    () => ({
      getCurrentTimeSec: () => {
        if (!useFallbackVideo && wcPlayerRef.current) {
          return wcPlayerRef.current.getCurrentTimeSec();
        }
        return videoRef.current?.currentTime ?? currentTime;
      },
      captureThumbnailDataUrl: () => {
        const videoSource = useFallbackVideo ? videoRef.current : videoCanvasRef.current;
        const overlayCanvas = canvasRef.current;

        const srcW =
          useFallbackVideo
            ? videoRef.current?.videoWidth || videoInfo?.width || 0
            : videoCanvasRef.current?.width || videoInfo?.width || 0;
        const srcH =
          useFallbackVideo
            ? videoRef.current?.videoHeight || videoInfo?.height || 0
            : videoCanvasRef.current?.height || videoInfo?.height || 0;

        if (!videoSource || srcW <= 0 || srcH <= 0) return null;

        const thumbW = 240;
        const thumbH = Math.max(50, Math.round((srcH / srcW) * thumbW));
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = thumbW;
        thumbCanvas.height = thumbH;
        try {
          const tCtx = thumbCanvas.getContext('2d', { alpha: false });
          if (!tCtx) return null;

          tCtx.fillStyle = '#000000';
          tCtx.fillRect(0, 0, thumbW, thumbH);
          tCtx.imageSmoothingEnabled = true;
          tCtx.imageSmoothingQuality = 'high';

          tCtx.drawImage(videoSource, 0, 0, thumbW, thumbH);
          if (overlayCanvas && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
            tCtx.drawImage(overlayCanvas, 0, 0, thumbW, thumbH);
          }
          return thumbCanvas.toDataURL('image/jpeg', 0.82);
        } catch {
          return null;
        } finally {
          thumbCanvas.width = 0;
          thumbCanvas.height = 0;
        }
      },
    }),
    [currentTime, useFallbackVideo, videoInfo?.height, videoInfo?.width]
  );

  useEffect(() => {
    if (resetVersion <= 0) return;
    setVolume(1);
    setMuted(false);
    wcPlayerRef.current?.setVolume(1, false);
    wcPlayerRef.current?.setSpeed(1);
    if (videoRef.current) {
      videoRef.current.volume = 1;
      videoRef.current.muted = false;
      videoRef.current.playbackRate = 1;
    }
  }, [resetVersion]);

  // Apply playback speed dynamically without interrupting playback
  useEffect(() => {
    wcPlayerRef.current?.setSpeed(playbackSpeed);
    const v = videoRef.current;
    if (v) {
      v.playbackRate = playbackSpeed;
      v.preservesPitch = false;
    }
  }, [playbackSpeed, videoUrl]);

  // Apply volume & mute dynamically
  useEffect(() => {
    wcPlayerRef.current?.setVolume(volume, muted);
    const v = videoRef.current;
    if (v) {
      v.volume = volume;
      v.muted = muted;
    }
  }, [muted, volume]);

  // Sync canvas dimensions accurately over the video's rendered letterbox/pillarbox bounds
  const updateCanvasBounds = useCallback(
    (explicitW?: number, explicitH?: number) => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const video = videoRef.current;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      const vw =
        explicitW ||
        mediaDimsRef.current.width ||
        video?.videoWidth ||
        videoInfo?.width ||
        1920;
      const vh =
        explicitH ||
        mediaDimsRef.current.height ||
        video?.videoHeight ||
        videoInfo?.height ||
        1080;

      if (cw <= 0 || ch <= 0 || vw <= 0 || vh <= 0) return;

      const containerRatio = cw / ch;
      const videoRatio =
        aspectRatio === '4:3'
          ? 4 / 3
          : aspectRatio === '16:9'
            ? 16 / 9
            : vw / vh;

      let drawW = cw;
      let drawH = ch;
      let left = 0;
      let top = 0;

      if (containerRatio > videoRatio) {
        drawH = ch;
        drawW = ch * videoRatio;
        left = (cw - drawW) / 2;
      } else {
        drawW = cw;
        drawH = cw / videoRatio;
        top = (ch - drawH) / 2;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(drawW * dpr));
      const targetH = Math.max(1, Math.round(drawH * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
        overlayDirtyRef.current = true;
      }

      setCanvasRect({ left, top, width: drawW, height: drawH });
    },
    [aspectRatio, videoInfo?.height, videoInfo?.width]
  );

  const drawCurrentOverlay = useCallback(
    (mediaTimeSec?: number, skipIfUnchanged = false) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const timeMs =
        typeof mediaTimeSec === 'number'
          ? mediaTimeSec * 1000
          : !useFallbackVideo && wcPlayerRef.current
            ? latestMediaMsRef.current
            : (video?.currentTime ?? 0) * 1000;

      const osdFrame = osdOptions.osdEnabled ? findOsdFrameAtTime(osdTimeline, timeMs) : null;
      const srtCue = osdOptions.srtEnabled ? findSrtCueAtTime(srtTimeline, timeMs) : null;

      if (
        skipIfUnchanged &&
        !overlayDirtyRef.current &&
        osdFrame === lastDrawnOsdRef.current &&
        srtCue === lastDrawnSrtRef.current
      ) {
        return;
      }

      lastDrawnOsdRef.current = osdFrame;
      lastDrawnSrtRef.current = srtCue;
      overlayDirtyRef.current = false;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      renderOsdAndSrtOverlay({
        ctx,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        osdFrame,
        srtCue,
        srtMaxFieldTexts: srtTimeline?.maxFieldTexts,
        font: activeFont,
        firmware,
        options: osdOptions,
      });
    },
    [activeFont, firmware, osdOptions, osdTimeline, srtTimeline, useFallbackVideo]
  );

  const drawCurrentOverlayRef = useRef(drawCurrentOverlay);
  drawCurrentOverlayRef.current = drawCurrentOverlay;
  const updateCanvasBoundsRef = useRef(updateCanvasBounds);
  updateCanvasBoundsRef.current = updateCanvasBounds;
  const onVideoMetadataRef = useRef(onVideoMetadata);
  onVideoMetadataRef.current = onVideoMetadata;
  const latestAudioRef = useRef({ volume, muted, speed: playbackSpeed, autoPlay: autoPlayOnLoad });
  latestAudioRef.current = { volume, muted, speed: playbackSpeed, autoPlay: autoPlayOnLoad };
  const isFullscreenRef = useRef(isFullscreen);
  isFullscreenRef.current = isFullscreen;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const onVideoEndedRef = useRef(onVideoEnded);
  onVideoEndedRef.current = onVideoEnded;
  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;

  // ResizeObserver for responsive viewport tracking
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => {
      updateCanvasBounds();
      drawCurrentOverlay();
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [drawCurrentOverlay, updateCanvasBounds]);

  // Redraw overlay immediately when OSD, SRT, font, firmware, masks, or offset options change
  useEffect(() => {
    overlayDirtyRef.current = true;
    updateCanvasBounds();
    drawCurrentOverlay();
  }, [drawCurrentOverlay, updateCanvasBounds, videoUrl]);

  // Auto-hide controls cleanly without unrelated effect cleanups canceling fullscreen timers
  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearHideTimer();
    };
  }, [clearHideTimer]);

  const scheduleFullscreenHide = useCallback(
    (delayMs: number) => {
      clearHideTimer();
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setControlsVisible(false);
        setHoveringControls(false);
      }, delayMs);
    },
    [clearHideTimer]
  );

  // Release high-res GPU canvas backing stores and native video decoder buffers on video switch/clear/unmount
  useLayoutEffect(() => {
    const vc = videoCanvasRef.current;
    const oc = canvasRef.current;
    const vid = videoRef.current;
    return () => {
      if (vc) {
        vc.width = 0;
        vc.height = 0;
      }
      if (oc) {
        oc.width = 0;
        oc.height = 0;
      }
      if (vid && !vid.isConnected) {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      }
    };
  }, [videoUrl, useFallbackVideo]);

  // Primary WebCodecs playback engine for dropped/loaded MP4 files (or native <video> when selected)
  useEffect(() => {
    const engineChanged = prevEngineRef.current !== playbackEngine;
    const urlChanged = prevVideoUrlRef.current !== videoUrl;
    prevEngineRef.current = playbackEngine;
    prevVideoUrlRef.current = videoUrl;

    if (urlChanged) {
      engineSwitchResumeRef.current = null;
      lastEngineStateRef.current = null;
    } else if (engineChanged && videoUrl) {
      const snap =
        lastEngineStateRef.current && lastEngineStateRef.current.forUrl === videoUrl
          ? lastEngineStateRef.current
          : null;
      const prevTime = wcPlayerRef.current
        ? wcPlayerRef.current.getCurrentTimeSec()
        : snap
          ? snap.timeSec
          : videoRef.current
            ? videoRef.current.currentTime
            : latestMediaMsRef.current / 1000;
      const wasPlaying = wcPlayerRef.current
        ? wcPlayerRef.current.getIsPlaying()
        : snap
          ? snap.wasPlaying
          : videoRef.current
            ? !videoRef.current.paused && !videoRef.current.ended
            : false;
      engineSwitchResumeRef.current = {
        timeSec: Number.isFinite(prevTime) && prevTime > 0 ? prevTime : 0,
        wasPlaying,
        forUrl: videoUrl,
      };
      lastEngineStateRef.current = null;
    }

    if (wcPlayerRef.current) {
      wcPlayerRef.current.destroy();
      wcPlayerRef.current = null;
    }

    mediaDimsRef.current = { width: 0, height: 0 };
    latestMediaMsRef.current = 0;
    overlayDirtyRef.current = true;
    setPlaybackError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);

    if (playbackEngine === 'native') {
      setIsLoading(Boolean(videoUrl));
      setUseFallbackVideo(Boolean(videoUrl));
      return;
    }

    setUseFallbackVideo(false);

    if (!videoFile || !videoUrl) {
      if (videoUrl && !videoFile) {
        setIsLoading(true);
        setUseFallbackVideo(true);
      } else {
        setIsLoading(false);
      }
      return;
    }

    setIsLoading(true);
    let gotFirstFrame = false;

    const pendingResume =
      engineSwitchResumeRef.current && engineSwitchResumeRef.current.forUrl === videoUrl
        ? engineSwitchResumeRef.current
        : null;
    const { speed, volume: initVol, muted: initMuted, autoPlay } = latestAudioRef.current;
    const player = new WebCodecsVideoPlayer(
      videoFile,
      {
        speed,
        volume: initVol,
        muted: initMuted,
        autoPlay: pendingResume ? pendingResume.wasPlaying : autoPlay,
        queueMode: playbackEngine === 'webcodecs-buffered' ? 'buffered' : 'single',
      },
      {
        onReady: (meta) => {
          mediaDimsRef.current = { width: meta.width, height: meta.height };
          setDuration(meta.durationSec);
          onVideoMetadataRef.current({
            width: meta.width,
            height: meta.height,
            durationSec: meta.durationSec,
          });
          updateCanvasBoundsRef.current(meta.width, meta.height);
          const r = engineSwitchResumeRef.current;
          if (r && r.forUrl === videoUrl) {
            engineSwitchResumeRef.current = null;
            if (r.timeSec > 0) {
              player.seek(Math.min(meta.durationSec || r.timeSec, r.timeSec), true);
            }
          }
        },
        onFrame: (frame, timestampMs) => {
          if (!gotFirstFrame) {
            gotFirstFrame = true;
            setIsLoading(false);
          }
          const vc = videoCanvasRef.current;
          if (vc) {
            const fw = frame.displayWidth || mediaDimsRef.current.width || 1920;
            const fh = frame.displayHeight || mediaDimsRef.current.height || 1080;
            if (vc.width !== fw || vc.height !== fh) {
              vc.width = fw;
              vc.height = fh;
              if (fw !== mediaDimsRef.current.width || fh !== mediaDimsRef.current.height) {
                mediaDimsRef.current = { width: fw, height: fh };
                updateCanvasBoundsRef.current(fw, fh);
              }
            }
            const vctx = vc.getContext('2d', { alpha: false });
            if (vctx) {
              vctx.drawImage(frame, 0, 0, fw, fh);
            }
          }
          latestMediaMsRef.current = timestampMs;
          drawCurrentOverlayRef.current(timestampMs / 1000, true);
        },
        onTimeUpdate: (timeSec) => {
          if (!isScrubbingRef.current) {
            setCurrentTime(timeSec);
          }
        },
        onPlayStateChange: (playing) => {
          setIsPlaying(playing);
          onPlayStateChangeRef.current?.(playing);
          if (isFullscreenRef.current) {
            if (playing) {
              scheduleFullscreenHide(2000);
            } else {
              clearHideTimer();
              setControlsVisible(true);
            }
          } else if (!playing) {
            setControlsVisible(true);
          }
        },
        onEnded: () => {
          setIsPlaying(false);
          setIsLoading(false);
          onPlayStateChangeRef.current?.(false);
          if (isFullscreenRef.current) {
            setControlsVisible(true);
            scheduleFullscreenHide(2000);
          } else {
            setControlsVisible(true);
          }
          onVideoEndedRef.current?.();
        },
        onFallbackRequired: () => {
          wcPlayerRef.current = null;
          setIsLoading(true);
          setUseFallbackVideo(true);
        },
      }
    );

    player.setClipRange(clipRangeRef.current.startSec, clipRangeRef.current.endSec);
    wcPlayerRef.current = player;

    return () => {
      // Snapshot playback state before destroy() clears wcPlayerRef so the next effect run
      // (e.g. switching to "native" or another WebCodecs mode) resumes seamlessly.
      lastEngineStateRef.current = {
        timeSec: player.getCurrentTimeSec(),
        wasPlaying: player.getIsPlaying(),
        forUrl: videoUrl,
      };
      player.destroy();
      if (wcPlayerRef.current === player) {
        wcPlayerRef.current = null;
      }
    };
  }, [clearHideTimer, playbackEngine, scheduleFullscreenHide, videoFile, videoUrl]);

  useEffect(() => {
    wcPlayerRef.current?.setClipRange(clipStartSec, clipEndSec);
  }, [clipStartSec, clipEndSec, videoUrl]);

  // Clean HTML5 <video> fallback sync (only active when WebCodecs cannot decode an exotic codec)
  useEffect(() => {
    if (!useFallbackVideo) return;
    const video = videoRef.current;
    if (!video || !videoUrl) return;

    let rafId = 0;
    let vfcId = 0;
    let cancelled = false;

    const hasRvfc =
      typeof (video as HTMLVideoElement & { requestVideoFrameCallback?: unknown })
        .requestVideoFrameCallback === 'function';

    if (hasRvfc) {
      const rvfcVideo = video as HTMLVideoElement & {
        requestVideoFrameCallback: (
          cb: (now: number, metadata: { mediaTime: number }) => void
        ) => number;
        cancelVideoFrameCallback: (id: number) => void;
      };

      const onVideoFrame = (_now: number, metadata: { mediaTime: number }) => {
        if (cancelled) return;
        const maxDur =
          durationRef.current > 0
            ? durationRef.current
            : Number.isFinite(video.duration)
              ? video.duration
              : 0;
        const { startSec: cs, endSec: ce } = clipRangeRef.current;
        if (maxDur > 0 && isClipTrimmed(cs, ce, maxDur)) {
          const eff = getEffectiveClipRange(cs, ce, maxDur);
          if (metadata.mediaTime >= eff.endSec) {
            video.currentTime = eff.startSec;
            latestMediaMsRef.current = eff.startSec * 1000;
            drawCurrentOverlay(eff.startSec, true);
            vfcId = rvfcVideo.requestVideoFrameCallback(onVideoFrame);
            return;
          }
        }
        latestMediaMsRef.current = metadata.mediaTime * 1000;
        drawCurrentOverlay(metadata.mediaTime, true);
        vfcId = rvfcVideo.requestVideoFrameCallback(onVideoFrame);
      };

      vfcId = rvfcVideo.requestVideoFrameCallback(onVideoFrame);
      return () => {
        cancelled = true;
        rvfcVideo.cancelVideoFrameCallback(vfcId);
      };
    }

    const tick = () => {
      if (cancelled) return;
      const maxDur =
        durationRef.current > 0
          ? durationRef.current
          : Number.isFinite(video.duration)
            ? video.duration
            : 0;
      const { startSec: cs, endSec: ce } = clipRangeRef.current;
      if (maxDur > 0 && isClipTrimmed(cs, ce, maxDur)) {
        const eff = getEffectiveClipRange(cs, ce, maxDur);
        if (video.currentTime >= eff.endSec) {
          video.currentTime = eff.startSec;
          latestMediaMsRef.current = eff.startSec * 1000;
          drawCurrentOverlay(eff.startSec, true);
          if (!video.paused && !video.ended) {
            rafId = requestAnimationFrame(tick);
          }
          return;
        }
      }
      latestMediaMsRef.current = video.currentTime * 1000;
      drawCurrentOverlay(video.currentTime, true);
      if (!video.paused && !video.ended) {
        rafId = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    } else {
      drawCurrentOverlay();
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [drawCurrentOverlay, isPlaying, useFallbackVideo, videoUrl]);

  // Keep fallback <video> volume, mute, and speed synced without retriggering auto-play
  useEffect(() => {
    if (!useFallbackVideo) return;
    const video = videoRef.current;
    if (!video || !videoUrl) return;
    video.volume = volume;
    video.muted = muted;
    video.playbackRate = playbackSpeed;
    video.preservesPitch = false;
  }, [muted, playbackSpeed, useFallbackVideo, videoUrl, volume]);

  // Auto-play fallback <video> if active AND autoPlayOnLoad is requested (respecting engine switch state)
  useEffect(() => {
    if (!useFallbackVideo) return;
    const video = videoRef.current;
    if (!video || !videoUrl) return;

    setPlaybackError(null);
    const pendingResume =
      engineSwitchResumeRef.current && engineSwitchResumeRef.current.forUrl === videoUrl
        ? engineSwitchResumeRef.current
        : null;
    const shouldPlay = pendingResume ? pendingResume.wasPlaying : autoPlayOnLoad;
    if (!shouldPlay) return;

    let unmuteCleanup: (() => void) | null = null;
    const playAttempt = video.play();
    if (playAttempt && typeof playAttempt.catch === 'function') {
      playAttempt.catch(() => {
        if (videoRef.current !== video) return;
        video.muted = true;
        video.play().catch(() => {});

        const restoreOnGesture = () => {
          unmuteCleanup?.();
          unmuteCleanup = null;
          if (videoRef.current === video && !latestAudioRef.current.muted) {
            video.muted = false;
            video.volume = latestAudioRef.current.volume;
          }
        };
        window.addEventListener('pointerdown', restoreOnGesture, { once: true });
        window.addEventListener('keydown', restoreOnGesture, { once: true });
        unmuteCleanup = () => {
          window.removeEventListener('pointerdown', restoreOnGesture);
          window.removeEventListener('keydown', restoreOnGesture);
        };
      });
    }

    return () => {
      unmuteCleanup?.();
    };
  }, [autoPlayOnLoad, useFallbackVideo, videoUrl]);

  const resetDesktopHideTimer = useCallback(() => {
    if (isFullscreenRef.current) return;
    setControlsVisible(true);
    clearHideTimer();
    if (isPlaying && !hoveringControls && !isScrubbingRef.current) {
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        if (!isFullscreenRef.current) {
          setControlsVisible(false);
        }
      }, 2200);
    }
  }, [clearHideTimer, hoveringControls, isPlaying]);

  useEffect(() => {
    if (!isFullscreen) {
      resetDesktopHideTimer();
    }
  }, [isFullscreen, resetDesktopHideTimer]);

  // Fullscreen state listener: hide bottom darkening & controls after 2000ms
  useEffect(() => {
    const onFsChange = () => {
      const fs = Boolean(document.fullscreenElement);
      isFullscreenRef.current = fs;
      setIsFullscreen(fs);
      clearHideTimer();
      if (fs) {
        const blurActive = () => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && active !== document.body) {
            active.blur();
          }
        };
        blurActive();
        requestAnimationFrame(blurActive);
        setHoveringControls(false);
        setControlsVisible(true);
        scheduleFullscreenHide(2000);
      } else {
        setControlsVisible(true);
      }
      updateCanvasBounds();
      drawCurrentOverlay();
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [clearHideTimer, drawCurrentOverlay, scheduleFullscreenHide, updateCanvasBounds]);

  const togglePlay = useCallback(() => {
    if (!videoUrl) return;

    if (!useFallbackVideo && wcPlayerRef.current) {
      wcPlayerRef.current.unlockAudio();
      if (isPlaying) {
        wcPlayerRef.current.pause();
      } else {
        wcPlayerRef.current.play();
        if (isFullscreenRef.current) {
          scheduleFullscreenHide(2000);
        }
      }
      return;
    }

    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      const maxDur =
        durationRef.current > 0
          ? durationRef.current
          : Number.isFinite(video.duration)
            ? video.duration
            : 0;
      const { startSec: cs, endSec: ce } = clipRangeRef.current;
      if (maxDur > 0 && isClipTrimmed(cs, ce, maxDur)) {
        const eff = getEffectiveClipRange(cs, ce, maxDur);
        if (video.currentTime < eff.startSec - 0.02 || video.currentTime >= eff.endSec - 0.02) {
          video.currentTime = eff.startSec;
        }
      }
      video.playbackRate = playbackSpeed;
      video.preservesPitch = false;
      video.play().catch(() => {});
      if (isFullscreenRef.current) {
        scheduleFullscreenHide(2000);
      }
    } else {
      video.pause();
    }
  }, [isPlaying, playbackSpeed, scheduleFullscreenHide, useFallbackVideo, videoUrl]);

  const handleVideoSurfaceClick = useCallback(() => {
    if (addingMask) return;
    wcPlayerRef.current?.unlockAudio();

    if (isFullscreenRef.current) {
      if (!controlsVisible) {
        setControlsVisible(true);
        scheduleFullscreenHide(isPlayingRef.current ? 2000 : 3000);
        return;
      }
      const willPlay = !isPlayingRef.current;
      togglePlay();
      scheduleFullscreenHide(willPlay ? 2000 : 3000);
      return;
    }

    togglePlay();
    resetDesktopHideTimer();
  }, [
    addingMask,
    controlsVisible,
    resetDesktopHideTimer,
    scheduleFullscreenHide,
    togglePlay,
  ]);

  const toggleMute = useCallback(() => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    saveAudioPrefs({ volume, muted: nextMuted });
    wcPlayerRef.current?.setVolume(volume, nextMuted);
    if (!nextMuted) {
      wcPlayerRef.current?.unlockAudio();
    }
    const video = videoRef.current;
    if (video) {
      video.muted = nextMuted;
    }
  }, [muted, volume]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!document.fullscreenElement) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) {
        active.blur();
      }
      container.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const seekToTime = useCallback(
    (nextTimeSec: number, exact = true) => {
      const clamped = Math.max(0, Math.min(duration || 0, nextTimeSec));
      latestMediaMsRef.current = clamped * 1000;
      setCurrentTime(clamped);
      overlayDirtyRef.current = true;

      if (!useFallbackVideo && wcPlayerRef.current) {
        wcPlayerRef.current.seek(clamped, exact);
        drawCurrentOverlay(clamped);
        return;
      }

      const video = videoRef.current;
      if (video) {
        video.currentTime = clamped;
        drawCurrentOverlay(clamped);
      }
    },
    [drawCurrentOverlay, duration, useFallbackVideo]
  );

  const stepFrame = useCallback(
    (deltaFrames: number) => {
      if (!videoUrl) return;
      if (!useFallbackVideo && wcPlayerRef.current) {
        wcPlayerRef.current.stepFrame(deltaFrames);
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      if (!video.paused) {
        video.pause();
      }
      const fps = videoInfo?.fps && videoInfo.fps > 0 ? videoInfo.fps : 30;
      const frameDurSec = 1 / fps;
      seekToTime(video.currentTime + deltaFrames * frameDurSec, true);
    },
    [seekToTime, useFallbackVideo, videoInfo?.fps, videoUrl]
  );

  const seekToBoundary = useCallback(
    (edge: 'start' | 'end') => {
      if (!videoUrl) return;
      if (!useFallbackVideo && wcPlayerRef.current) {
        wcPlayerRef.current.seekToBoundary(edge);
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      if (!video.paused) {
        video.pause();
      }
      if (edge === 'start') {
        seekToTime(0, true);
        return;
      }
      const maxDur =
        duration > 0 ? duration : Number.isFinite(video.duration) ? video.duration : 0;
      const fps = videoInfo?.fps && videoInfo.fps > 0 ? videoInfo.fps : 30;
      const lastFrameEpsilon = Math.min(0.005, 0.5 / fps);
      seekToTime(Math.max(0, maxDur - lastFrameEpsilon), true);
    },
    [duration, seekToTime, useFallbackVideo, videoInfo?.fps, videoUrl]
  );

  const captureScreenshot = useCallback(
    (includeOverlay: boolean) => {
      if (!videoUrl) return;
      const videoSource = useFallbackVideo ? videoRef.current : videoCanvasRef.current;
      const srcW = useFallbackVideo
        ? videoRef.current?.videoWidth || videoInfo?.width || 0
        : videoCanvasRef.current?.width || videoInfo?.width || 0;
      const srcH = useFallbackVideo
        ? videoRef.current?.videoHeight || videoInfo?.height || 0
        : videoCanvasRef.current?.height || videoInfo?.height || 0;

      if (!videoSource || srcW <= 0 || srcH <= 0) return;

      const { width: outWidth, height: outHeight } = includeOverlay
        ? computeTargetDimensions(srcW, srcH, srcH, aspectRatio)
        : { width: srcW, height: srcH };

      let frameNumber = 1;
      let timeMs = latestMediaMsRef.current;
      if (!useFallbackVideo && wcPlayerRef.current) {
        const info = wcPlayerRef.current.getCurrentFrameInfo();
        if (info) {
          frameNumber = info.frameNumber;
          timeMs = info.timestampMs;
        }
      } else {
        const curSec = videoRef.current?.currentTime ?? currentTime;
        const fps = videoInfo?.fps && videoInfo.fps > 0 ? videoInfo.fps : 30;
        timeMs = curSec * 1000;
        frameNumber = Math.max(1, Math.round(curSec * fps) + 1);
      }

      const shotCanvas = document.createElement('canvas');
      shotCanvas.width = outWidth;
      shotCanvas.height = outHeight;
      const ctx = shotCanvas.getContext('2d', { alpha: false });
      if (!ctx) {
        shotCanvas.width = 0;
        shotCanvas.height = 0;
        return;
      }

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, outWidth, outHeight);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(videoSource, 0, 0, outWidth, outHeight);

      if (includeOverlay) {
        const osdFrame = osdOptions.osdEnabled ? findOsdFrameAtTime(osdTimeline, timeMs) : null;
        const srtCue = osdOptions.srtEnabled ? findSrtCueAtTime(srtTimeline, timeMs) : null;
        renderOsdAndSrtOverlay({
          ctx,
          canvasWidth: outWidth,
          canvasHeight: outHeight,
          osdFrame,
          srtCue,
          srtMaxFieldTexts: srtTimeline?.maxFieldTexts,
          font: activeFont,
          firmware,
          options: osdOptions,
        });
      }

      const baseName = (videoFile?.name || 'video').replace(/\.[^.]+$/, '');
      const fileName = includeOverlay
        ? `${baseName}_screenshot_${frameNumber}.png`
        : `${baseName}_screenshot_raw_${frameNumber}.png`;

      try {
        shotCanvas.toBlob((blob) => {
          shotCanvas.width = 0;
          shotCanvas.height = 0;
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        }, 'image/png');
      } catch {
        shotCanvas.width = 0;
        shotCanvas.height = 0;
      }
    },
    [
      activeFont,
      aspectRatio,
      currentTime,
      firmware,
      osdOptions,
      osdTimeline,
      srtTimeline,
      useFallbackVideo,
      videoFile?.name,
      videoInfo?.fps,
      videoInfo?.height,
      videoInfo?.width,
      videoUrl,
    ]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hasActiveModal || !videoUrl) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') {
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const keyLower = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (keyLower === 'z') {
        e.preventDefault();
        onPrevVideo?.();
      } else if (keyLower === 'x') {
        e.preventDefault();
        onNextVideo?.();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const stepSec = e.shiftKey ? 15 : 5;
        const cur =
          !useFallbackVideo && wcPlayerRef.current
            ? wcPlayerRef.current.getCurrentTimeSec()
            : videoRef.current?.currentTime ?? currentTime;
        seekToTime(cur - stepSec, true);
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const stepSec = e.shiftKey ? 15 : 5;
        const cur =
          !useFallbackVideo && wcPlayerRef.current
            ? wcPlayerRef.current.getCurrentTimeSec()
            : videoRef.current?.currentTime ?? currentTime;
        seekToTime(cur + stepSec, true);
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (e.key === ',') {
        e.preventDefault();
        stepFrame(-1);
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (e.key === '.') {
        e.preventDefault();
        stepFrame(1);
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (e.code === 'Home') {
        e.preventDefault();
        seekToBoundary('start');
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (e.code === 'End') {
        e.preventDefault();
        seekToBoundary('end');
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (keyLower === 'q') {
        e.preventDefault();
        const maxDur =
          durationRef.current > 0
            ? durationRef.current
            : videoRef.current?.duration || 0;
        if (maxDur > 0 && onChangeClipRange) {
          const cur =
            !useFallbackVideo && wcPlayerRef.current
              ? wcPlayerRef.current.getCurrentTimeSec()
              : videoRef.current?.currentTime ?? currentTime;
          onChangeClipRange(resolveClipStart(cur, clipRangeRef.current.endSec, maxDur));
        }
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (keyLower === 'w') {
        e.preventDefault();
        const maxDur =
          durationRef.current > 0
            ? durationRef.current
            : videoRef.current?.duration || 0;
        if (maxDur > 0 && onChangeClipRange) {
          const cur =
            !useFallbackVideo && wcPlayerRef.current
              ? wcPlayerRef.current.getCurrentTimeSec()
              : videoRef.current?.currentTime ?? currentTime;
          onChangeClipRange(resolveClipEnd(cur, clipRangeRef.current.startSec, maxDur));
        }
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      } else if (keyLower === 'r') {
        e.preventDefault();
        onQuickRender?.(e.shiftKey);
      } else if (keyLower === 'p') {
        e.preventDefault();
        captureScreenshot(!e.shiftKey);
      } else if (keyLower === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (keyLower === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key >= '1' && e.key <= '5') {
        e.preventDefault();
        onPlaybackSpeedChange(Number(e.key));
        if (isFullscreen) {
          setControlsVisible(true);
          scheduleFullscreenHide(3000);
        } else {
          resetDesktopHideTimer();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    captureScreenshot,
    currentTime,
    hasActiveModal,
    isFullscreen,
    onChangeClipRange,
    onNextVideo,
    onPlaybackSpeedChange,
    onPrevVideo,
    onQuickRender,
    resetDesktopHideTimer,
    scheduleFullscreenHide,
    seekToBoundary,
    seekToTime,
    stepFrame,
    toggleFullscreen,
    toggleMute,
    togglePlay,
    useFallbackVideo,
    videoUrl,
  ]);

  // Custom PointerEvents scrub bar handlers: click anywhere to jump + smooth paused live scrub + resume
  const seekFromClientX = useCallback(
    (clientX: number, exact: boolean) => {
      const track = scrubTrackRef.current;
      if (!track) return;
      const maxDur =
        duration > 0
          ? duration
          : videoRef.current?.duration || 0;
      if (maxDur <= 0) return;

      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      seekToTime(ratio * maxDur, exact);
    },
    [duration, seekToTime]
  );

  const handleScrubPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!videoUrl) return;
    wcPlayerRef.current?.unlockAudio();

    e.currentTarget.setPointerCapture(e.pointerId);
    isScrubbingRef.current = true;

    if (!useFallbackVideo && wcPlayerRef.current) {
      wasPlayingBeforeScrubRef.current = isPlaying;
      if (isPlaying) {
        wcPlayerRef.current.pause();
      }
    } else if (videoRef.current) {
      wasPlayingBeforeScrubRef.current = !videoRef.current.paused && !videoRef.current.ended;
      if (wasPlayingBeforeScrubRef.current) {
        videoRef.current.pause();
      }
    }

    seekFromClientX(e.clientX, false);

    if (isFullscreen) {
      clearHideTimer();
      setControlsVisible(true);
    }
  };

  const handleScrubPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    e.stopPropagation();
    seekFromClientX(e.clientX, false);
  };

  const finishScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    isScrubbingRef.current = false;
    seekFromClientX(e.clientX, true);

    if (!useFallbackVideo && wcPlayerRef.current) {
      if (wasPlayingBeforeScrubRef.current) {
        wcPlayerRef.current.play();
      }
    } else if (videoRef.current && wasPlayingBeforeScrubRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
      videoRef.current.preservesPitch = false;
      videoRef.current.play().catch(() => {});
    }
    wasPlayingBeforeScrubRef.current = false;

    if (isFullscreen) {
      scheduleFullscreenHide(3000);
    } else {
      resetDesktopHideTimer();
    }
  };

  // Interactive OSD Mask drawing & corner resizing
  const toNormCoords = (clientX: number, clientY: number): { nx: number; ny: number } => {
    const layer = maskLayerRef.current;
    if (!layer) return { nx: 0, ny: 0 };
    const rect = layer.getBoundingClientRect();
    return {
      nx: Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))),
      ny: Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const handleMaskLayerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!addingMask) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { nx, ny } = toNormCoords(e.clientX, e.clientY);
    const created: OsdMask = {
      id: `mask-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      x: nx,
      y: ny,
      width: 0,
      height: 0,
    };
    maskDragRef.current = {
      mode: 'create',
      startNormX: nx,
      startNormY: ny,
    };
    setDraftMask(created);
  };

  const startMaskBoxDrag = (
    e: ReactPointerEvent<HTMLDivElement>,
    mask: OsdMask,
    mode: 'move' | HandleCorner
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const layer = maskLayerRef.current;
    if (!layer) return;
    layer.setPointerCapture(e.pointerId);
    const { nx, ny } = toNormCoords(e.clientX, e.clientY);
    maskDragRef.current = {
      mode,
      maskId: mask.id,
      startNormX: nx,
      startNormY: ny,
      origMask: { ...mask },
    };
  };

  const handleMaskLayerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = maskDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const { nx, ny } = toNormCoords(e.clientX, e.clientY);

    if (drag.mode === 'create') {
      const x1 = Math.min(drag.startNormX, nx);
      const y1 = Math.min(drag.startNormY, ny);
      const x2 = Math.max(drag.startNormX, nx);
      const y2 = Math.max(drag.startNormY, ny);
      setDraftMask((prev) =>
        prev
          ? {
              ...prev,
              x: x1,
              y: y1,
              width: x2 - x1,
              height: y2 - y1,
            }
          : null
      );
      return;
    }

    if (!drag.maskId || !drag.origMask) return;
    const orig = drag.origMask;
    const dx = nx - drag.startNormX;
    const dy = ny - drag.startNormY;
    const minSize = 0.015;

    let nextX = orig.x;
    let nextY = orig.y;
    let nextW = orig.width;
    let nextH = orig.height;

    if (drag.mode === 'move') {
      nextX = Math.max(0, Math.min(1 - orig.width, orig.x + dx));
      nextY = Math.max(0, Math.min(1 - orig.height, orig.y + dy));
    } else {
      const origRight = orig.x + orig.width;
      const origBottom = orig.y + orig.height;
      if (drag.mode === 'nw') {
        nextX = Math.max(0, Math.min(origRight - minSize, orig.x + dx));
        nextY = Math.max(0, Math.min(origBottom - minSize, orig.y + dy));
        nextW = origRight - nextX;
        nextH = origBottom - nextY;
      } else if (drag.mode === 'ne') {
        const right = Math.min(1, Math.max(orig.x + minSize, origRight + dx));
        nextY = Math.max(0, Math.min(origBottom - minSize, orig.y + dy));
        nextW = right - orig.x;
        nextH = origBottom - nextY;
      } else if (drag.mode === 'sw') {
        nextX = Math.max(0, Math.min(origRight - minSize, orig.x + dx));
        const bottom = Math.min(1, Math.max(orig.y + minSize, origBottom + dy));
        nextW = origRight - nextX;
        nextH = bottom - orig.y;
      } else if (drag.mode === 'se') {
        const right = Math.min(1, Math.max(orig.x + minSize, origRight + dx));
        const bottom = Math.min(1, Math.max(orig.y + minSize, origBottom + dy));
        nextW = right - orig.x;
        nextH = bottom - orig.y;
      }
    }

    const maskId = drag.maskId;
    onChangeOsdOptions((prev) => ({
      ...prev,
      masks: prev.masks.map((m) =>
        m.id === maskId ? { ...m, x: nextX, y: nextY, width: nextW, height: nextH } : m
      ),
    }));
  };

  const handleMaskLayerPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = maskDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (drag.mode === 'create' && draftMask) {
      if (draftMask.width >= 0.01 && draftMask.height >= 0.01) {
        onChangeOsdOptions((prev) => ({
          ...prev,
          masks: [...prev.masks, draftMask],
        }));
      }
      setDraftMask(null);
      onFinishAddingMask();
    }

    maskDragRef.current = null;
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const nativeDt = e.nativeEvent.dataTransfer ?? e.dataTransfer;
    void extractDroppedFiles(nativeDt, true).then((res) => {
      if (res.files.length > 0 || res.hadDirectory || res.directoryBlocked) {
        onFilesDropped(res.files, {
          hadDirectory: res.hadDirectory,
          directoryBlocked: res.directoryBlocked,
          sourceDirByFile: res.sourceDirByFile,
        });
      }
    });
  };

  const showBottomBar =
    Boolean(videoUrl) &&
    (draggingClipEdge !== null ||
      (isFullscreen ? controlsVisible : controlsVisible || !isPlaying || hoveringControls));

  const progressRatio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  const effClip = getEffectiveClipRange(clipStartSec, clipEndSec, duration);
  const clipStartRatio = duration > 0 ? Math.max(0, Math.min(1, effClip.startSec / duration)) : 0;
  const clipEndRatio = duration > 0 ? Math.max(0, Math.min(1, effClip.endSec / duration)) : 1;
  const clipIsActive = isClipTrimmed(clipStartSec, clipEndSec, duration);

  const updateClipFromClientX = (edge: 'start' | 'end', clientX: number, exact: boolean) => {
    const track = scrubTrackRef.current;
    if (!track || !onChangeClipRange) return;
    const maxDur =
      durationRef.current > 0 ? durationRef.current : videoRef.current?.duration || 0;
    if (maxDur <= 0) return;

    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const nextSec = ratio * maxDur;
    const nextRange =
      edge === 'start'
        ? resolveClipStart(nextSec, clipRangeRef.current.endSec, maxDur)
        : resolveClipEnd(nextSec, clipRangeRef.current.startSec, maxDur);
    clipRangeRef.current = nextRange;
    onChangeClipRange(nextRange);

    const previewSec =
      edge === 'start'
        ? nextRange.startSec ?? 0
        : nextRange.endSec ?? maxDur;
    seekToTime(previewSec, exact);
  };

  const handleClipMarkerPointerDown = (
    edge: 'start' | 'end',
    e: ReactPointerEvent<HTMLDivElement>
  ) => {
    e.stopPropagation();
    if (!videoUrl || duration <= 0 || !onChangeClipRange) return;
    wcPlayerRef.current?.unlockAudio();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingClipEdgeRef.current = edge;
    setDraggingClipEdge(edge);

    if (!useFallbackVideo && wcPlayerRef.current) {
      wasPlayingBeforeClipDragRef.current = isPlaying;
      if (isPlaying) wcPlayerRef.current.pause();
    } else if (videoRef.current) {
      wasPlayingBeforeClipDragRef.current = !videoRef.current.paused && !videoRef.current.ended;
      if (wasPlayingBeforeClipDragRef.current) videoRef.current.pause();
    }

    updateClipFromClientX(edge, e.clientX, false);
  };

  const handleClipMarkerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const edge = draggingClipEdgeRef.current;
    if (!edge) return;
    e.stopPropagation();
    updateClipFromClientX(edge, e.clientX, false);
  };

  const handleClipMarkerPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const edge = draggingClipEdgeRef.current;
    if (!edge) return;
    e.stopPropagation();
    updateClipFromClientX(edge, e.clientX, true);
    draggingClipEdgeRef.current = null;
    setDraggingClipEdge(null);

    if (wasPlayingBeforeClipDragRef.current) {
      wasPlayingBeforeClipDragRef.current = false;
      if (!useFallbackVideo && wcPlayerRef.current) {
        wcPlayerRef.current.play();
      } else if (videoRef.current) {
        videoRef.current.play().catch(() => {});
      }
    }
    if (isFullscreen) {
      setControlsVisible(true);
      scheduleFullscreenHide(isPlayingRef.current ? 2000 : 3000);
    } else {
      resetDesktopHideTimer();
    }
  };

  return (
    <main
      ref={containerRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onMouseMove={resetDesktopHideTimer}
      className={`relative flex-1 w-full h-full overflow-hidden bg-slate-100 dark:bg-[#0B0D10] flex items-center justify-center select-none ${
        isFullscreen && !showBottomBar && !addingMask ? 'cursor-none' : ''
      }`}
    >
      {/* Zero-State Dropzone */}
      {!videoUrl && (
        <div className="w-full max-w-2xl mx-6 p-10 rounded-xl border border-dashed border-slate-300 dark:border-white/15 bg-white/80 dark:bg-[#12161D]/90 flex flex-col items-center text-center gap-5 transition-colors">
          <div className="w-12 h-12 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#1A2029] flex items-center justify-center text-amber-500">
            <Upload className="w-5 h-5" />
          </div>

          <div className="space-y-2 max-w-md">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Drop FPV DVR files to start playback
            </h1>
            <p className="text-xs leading-relaxed font-medium text-emerald-600 dark:text-emerald-400">
              All processing is done locally, nothing is uploaded to server.
            </p>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              Supports Walksnail Avatar, Caddx Ascent, and BetaFPV P1 / ArtLynk MP4 recordings with
              embedded or companion OSD streams, SRT telemetry, and custom PNG font sheets.
            </p>
            <p className="text-xs leading-relaxed font-medium text-slate-600 dark:text-slate-300">
              You can drop all needed files at once. You can also drop a directory with files in it.
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenMp4}
            className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 transition-colors cursor-pointer"
          >
            Open MP4 file
          </button>

          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <span>.MP4</span>
            <span aria-hidden="true">·</span>
            <span>.OSD</span>
            <span aria-hidden="true">·</span>
            <span>.SRT</span>
            <span aria-hidden="true">·</span>
            <span>.PNG</span>
          </div>

          {(osdTimeline || srtTimeline || activeFont?.isCustom) && (
            <div className="pt-2 border-t border-slate-200 dark:border-white/10 w-full flex flex-wrap items-center justify-center gap-3 text-[11px] font-mono text-slate-600 dark:text-slate-300">
              {osdTimeline && <span>OSD ready: {osdTimeline.fileName}</span>}
              {srtTimeline && <span>SRT ready: {srtTimeline.fileName}</span>}
              {activeFont?.isCustom && <span>Font cached: {activeFont.name}</span>}
            </div>
          )}
        </div>
      )}

      {/* Active Video Stage & Synchronized GPU OSD Canvas */}
      {videoUrl && (
        <>
          {!useFallbackVideo ? (
            <div
              onClick={handleVideoSurfaceClick}
              className={`relative w-full h-full bg-black ${
                isFullscreen && !showBottomBar ? 'cursor-none' : 'cursor-pointer'
              }`}
            >
              <canvas
                ref={videoCanvasRef}
                style={{
                  left: `${canvasRect.left}px`,
                  top: `${canvasRect.top}px`,
                  width: `${canvasRect.width}px`,
                  height: `${canvasRect.height}px`,
                }}
                className="absolute pointer-events-none"
              />
            </div>
          ) : (
            <div
              onClick={handleVideoSurfaceClick}
              className={`relative w-full h-full bg-black ${
                isFullscreen && !showBottomBar ? 'cursor-none' : 'cursor-pointer'
              }`}
            >
              <video
                key={videoUrl}
                ref={videoRef}
                src={videoUrl}
                playsInline
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  const dur = Number.isFinite(v.duration) ? v.duration : 0;
                  mediaDimsRef.current = {
                    width: v.videoWidth || 0,
                    height: v.videoHeight || 0,
                  };
                  setDuration(dur);
                  v.playbackRate = playbackSpeed;
                  v.preservesPitch = false;
                  onVideoMetadata({
                    width: v.videoWidth || 0,
                    height: v.videoHeight || 0,
                    durationSec: dur,
                  });
                  updateCanvasBounds(v.videoWidth || 0, v.videoHeight || 0);
                  const r = engineSwitchResumeRef.current;
                  if (r && r.forUrl === videoUrl) {
                    engineSwitchResumeRef.current = null;
                    if (r.timeSec > 0 && dur > 0) {
                      const target = Math.min(dur, r.timeSec);
                      v.currentTime = target;
                      setCurrentTime(target);
                      latestMediaMsRef.current = target * 1000;
                      drawCurrentOverlay(target);
                    } else {
                      drawCurrentOverlay(0);
                    }
                    if (r.wasPlaying && v.paused) {
                      v.volume = latestAudioRef.current.volume;
                      v.muted = latestAudioRef.current.muted;
                      const playRes = v.play();
                      if (playRes && typeof playRes.catch === 'function') {
                        playRes.catch(() => {
                          if (videoRef.current === v) {
                            v.muted = true;
                            v.play().catch(() => {});
                          }
                        });
                      }
                    }
                    return;
                  }
                  drawCurrentOverlay(0);
                }}
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  lastEngineStateRef.current = {
                    timeSec: v.currentTime,
                    wasPlaying: !v.paused && !v.ended,
                    forUrl: videoUrl,
                  };
                  if (!isScrubbingRef.current) {
                    setCurrentTime(v.currentTime);
                  }
                  if (v.paused) {
                    latestMediaMsRef.current = v.currentTime * 1000;
                    drawCurrentOverlay(v.currentTime, true);
                  }
                }}
                onSeeked={(e) => {
                  const v = e.currentTarget;
                  lastEngineStateRef.current = {
                    timeSec: v.currentTime,
                    wasPlaying: !v.paused && !v.ended,
                    forUrl: videoUrl,
                  };
                  latestMediaMsRef.current = v.currentTime * 1000;
                  drawCurrentOverlay(v.currentTime);
                }}
                onPlay={(e) => {
                  const v = e.currentTarget;
                  v.playbackRate = playbackSpeed;
                  v.preservesPitch = false;
                  lastEngineStateRef.current = {
                    timeSec: v.currentTime,
                    wasPlaying: true,
                    forUrl: videoUrl,
                  };
                  setIsPlaying(true);
                  onPlayStateChangeRef.current?.(true);
                  if (isFullscreenRef.current) {
                    scheduleFullscreenHide(2000);
                  }
                }}
                onPause={(e) => {
                  const v = e.currentTarget;
                  // Ignore synthetic pause fired while React detaches the element during engine switch
                  if (v.isConnected) {
                    lastEngineStateRef.current = {
                      timeSec: v.currentTime,
                      wasPlaying: false,
                      forUrl: videoUrl,
                    };
                  }
                  setIsPlaying(false);
                  onPlayStateChangeRef.current?.(false);
                  if (!isFullscreenRef.current) {
                    setControlsVisible(true);
                  } else {
                    clearHideTimer();
                    setControlsVisible(true);
                  }
                }}
                onEnded={() => {
                  const maxDur =
                    durationRef.current > 0
                      ? durationRef.current
                      : Number.isFinite(videoRef.current?.duration)
                        ? videoRef.current!.duration
                        : 0;
                  const { startSec: cs, endSec: ce } = clipRangeRef.current;
                  if (maxDur > 0 && isClipTrimmed(cs, ce, maxDur) && videoRef.current) {
                    const eff = getEffectiveClipRange(cs, ce, maxDur);
                    videoRef.current.currentTime = eff.startSec;
                    videoRef.current.play().catch(() => {});
                    return;
                  }
                  setIsPlaying(false);
                  onPlayStateChangeRef.current?.(false);
                  if (isFullscreenRef.current) {
                    setControlsVisible(true);
                    scheduleFullscreenHide(2000);
                  } else {
                    setControlsVisible(true);
                  }
                  onVideoEndedRef.current?.();
                }}
                onWaiting={() => {
                  setIsLoading(true);
                }}
                onLoadedData={() => {
                  setIsLoading(false);
                }}
                onCanPlay={() => {
                  setIsLoading(false);
                }}
                onPlaying={() => {
                  setIsLoading(false);
                }}
                onError={() => {
                  setIsLoading(false);
                  setPlaybackError(
                    'Browser video element could not decode this MP4 codec natively (e.g. HEVC in an unsupported browser).'
                  );
                }}
                style={
                  canvasRect.width > 0 && canvasRect.height > 0
                    ? {
                        left: `${canvasRect.left}px`,
                        top: `${canvasRect.top}px`,
                        width: `${canvasRect.width}px`,
                        height: `${canvasRect.height}px`,
                      }
                    : undefined
                }
                className={
                  canvasRect.width > 0 && canvasRect.height > 0
                    ? 'absolute object-fill bg-black pointer-events-none'
                    : 'w-full h-full object-contain bg-black pointer-events-none'
                }
              />
            </div>
          )}

          <canvas
            ref={canvasRef}
            style={{
              left: `${canvasRect.left}px`,
              top: `${canvasRect.top}px`,
              width: `${canvasRect.width}px`,
              height: `${canvasRect.height}px`,
            }}
            className="absolute pointer-events-none"
          />

          {isLoading && !playbackError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
              <div className="flex flex-col items-center gap-2 rounded-xl bg-black/65 px-5 py-4 text-slate-100 backdrop-blur-sm border border-white/10">
                <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
                <span className="text-xs font-mono tracking-wide">loading...</span>
              </div>
            </div>
          )}

          {/* Interactive OSD Mask Overlay (hidden during clean fullscreen playback) */}
          {(addingMask || (showMasks && (!isFullscreen || showBottomBar) && osdOptions.masks.length > 0)) &&
            canvasRect.width > 0 && (
            <div
              ref={maskLayerRef}
              onPointerDown={handleMaskLayerPointerDown}
              onPointerMove={handleMaskLayerPointerMove}
              onPointerUp={handleMaskLayerPointerUp}
              onPointerCancel={handleMaskLayerPointerUp}
              style={{
                left: `${canvasRect.left}px`,
                top: `${canvasRect.top}px`,
                width: `${canvasRect.width}px`,
                height: `${canvasRect.height}px`,
              }}
              className={`absolute z-10 ${
                addingMask ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              {addingMask && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-md bg-black/80 border border-amber-400/60 text-xs font-medium text-amber-200 pointer-events-none shadow-lg">
                  Drag a rectangle on the video to hide overlapping OSD cells
                </div>
              )}

              {showMasks && (!isFullscreen || showBottomBar) &&
                osdOptions.masks.map((mask) => (
                  <div
                    key={mask.id}
                    onPointerDown={(e) => {
                      if (!addingMask) startMaskBoxDrag(e, mask, 'move');
                    }}
                    style={{
                      left: `${mask.x * 100}%`,
                      top: `${mask.y * 100}%`,
                      width: `${mask.width * 100}%`,
                      height: `${mask.height * 100}%`,
                    }}
                    className={`group absolute border-2 border-amber-400 bg-amber-500/20 ${
                      addingMask ? 'pointer-events-none' : 'pointer-events-auto cursor-move'
                    }`}
                  >
                    {!addingMask && (
                      <>
                        {/* Corner Resize Handles */}
                        <div
                          onPointerDown={(e) => startMaskBoxDrag(e, mask, 'nw')}
                          className="absolute -left-1.5 -top-1.5 w-3 h-3 rounded-xs bg-white border-2 border-amber-500 cursor-nwse-resize"
                        />
                        <div
                          onPointerDown={(e) => startMaskBoxDrag(e, mask, 'ne')}
                          className="absolute -right-1.5 -top-1.5 w-3 h-3 rounded-xs bg-white border-2 border-amber-500 cursor-nesw-resize"
                        />
                        <div
                          onPointerDown={(e) => startMaskBoxDrag(e, mask, 'sw')}
                          className="absolute -left-1.5 -bottom-1.5 w-3 h-3 rounded-xs bg-white border-2 border-amber-500 cursor-nesw-resize"
                        />
                        <div
                          onPointerDown={(e) => startMaskBoxDrag(e, mask, 'se')}
                          className="absolute -right-1.5 -bottom-1.5 w-3 h-3 rounded-xs bg-white border-2 border-amber-500 cursor-nwse-resize"
                        />

                        {/* Individual Mask Delete */}
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onChangeOsdOptions((prev) => ({
                              ...prev,
                              masks: prev.masks.filter((m) => m.id !== mask.id),
                            }));
                          }}
                          aria-label="Delete mask"
                          title="Delete this mask"
                          className="absolute right-1 top-1 p-0.5 rounded bg-black/75 text-white hover:bg-red-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                ))}

              {draftMask && draftMask.width > 0 && draftMask.height > 0 && (
                <div
                  style={{
                    left: `${draftMask.x * 100}%`,
                    top: `${draftMask.y * 100}%`,
                    width: `${draftMask.width * 100}%`,
                    height: `${draftMask.height * 100}%`,
                  }}
                  className="absolute border-2 border-dashed border-amber-300 bg-amber-400/20 pointer-events-none"
                />
              )}
            </div>
          )}

          {trackBannerName && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 max-w-[80%] px-4 py-1.5 rounded-md bg-black/80 border border-white/15 text-xs font-medium text-white shadow-xl backdrop-blur-sm pointer-events-none truncate">
              {trackBannerName}
            </div>
          )}

          {playbackError && (!isFullscreen || showBottomBar) && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 max-w-lg px-4 py-2.5 rounded-md bg-red-950/90 border border-red-500/40 text-xs text-red-100 shadow-lg">
              {playbackError}
            </div>
          )}

          {/* Auto-Hiding Bottom Dark Gradient & Transport Controls */}
          <div
            onMouseEnter={() => {
              if (!isFullscreen) setHoveringControls(true);
            }}
            onMouseLeave={() => {
              if (!isFullscreen) setHoveringControls(false);
            }}
            onPointerDown={() => {
              wcPlayerRef.current?.unlockAudio();
              if (isFullscreen) {
                setControlsVisible(true);
                scheduleFullscreenHide(isPlayingRef.current ? 2000 : 3000);
              }
            }}
            className={`absolute inset-x-0 bottom-0 z-20 transition-opacity duration-200 ${
              showBottomBar ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="bg-gradient-to-t from-black/85 via-black/45 to-transparent pt-10 pb-3 px-4">
              {/* Clip In/Out Marker Lane above Seek Bar */}
              {duration > 0 && (
                <div className="relative h-5 select-none touch-none">
                  {/* Start marker handle ([) */}
                  <div
                    role="slider"
                    aria-label="Clip start marker"
                    aria-valuemin={0}
                    aria-valuemax={duration}
                    aria-valuenow={effClip.startSec}
                    tabIndex={0}
                    title={`Clip start: ${formatClipTimecode(effClip.startSec)} (Q)`}
                    onPointerDown={(e) => handleClipMarkerPointerDown('start', e)}
                    onPointerMove={handleClipMarkerPointerMove}
                    onPointerUp={handleClipMarkerPointerUp}
                    onPointerCancel={handleClipMarkerPointerUp}
                    style={{ left: `${clipStartRatio * 100}%` }}
                    className={`absolute bottom-0 -translate-x-1/2 z-10 flex flex-col items-center cursor-ew-resize group ${
                      draggingClipEdge === 'start' ? 'z-20' : ''
                    }`}
                  >
                    {draggingClipEdge === 'start' && (
                      <div className="absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/90 border border-amber-400/70 text-[10px] font-mono tabular-nums text-amber-200 whitespace-nowrap pointer-events-none shadow-md">
                        {formatClipTimecode(effClip.startSec)}
                      </div>
                    )}
                    <div
                      className={`w-3.5 h-3.5 rounded-t-sm border-2 border-r-0 transition-transform shadow-md flex items-center justify-center ${
                        clipStartSec !== null
                          ? 'bg-amber-500 border-white scale-105'
                          : 'bg-slate-200/90 border-white hover:bg-amber-400'
                      } group-hover:scale-110`}
                    >
                      <span className="text-[8px] font-bold leading-none text-slate-950">▸</span>
                    </div>
                    <div
                      className={`w-0.5 h-1.5 ${
                        clipStartSec !== null ? 'bg-amber-400' : 'bg-white/80'
                      }`}
                    />
                  </div>

                  {/* End marker handle (]) */}
                  <div
                    role="slider"
                    aria-label="Clip end marker"
                    aria-valuemin={0}
                    aria-valuemax={duration}
                    aria-valuenow={effClip.endSec}
                    tabIndex={0}
                    title={`Clip end: ${formatClipTimecode(effClip.endSec)} (W)`}
                    onPointerDown={(e) => handleClipMarkerPointerDown('end', e)}
                    onPointerMove={handleClipMarkerPointerMove}
                    onPointerUp={handleClipMarkerPointerUp}
                    onPointerCancel={handleClipMarkerPointerUp}
                    style={{ left: `${clipEndRatio * 100}%` }}
                    className={`absolute bottom-0 -translate-x-1/2 z-10 flex flex-col items-center cursor-ew-resize group ${
                      draggingClipEdge === 'end' ? 'z-20' : ''
                    }`}
                  >
                    {draggingClipEdge === 'end' && (
                      <div className="absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/90 border border-amber-400/70 text-[10px] font-mono tabular-nums text-amber-200 whitespace-nowrap pointer-events-none shadow-md">
                        {formatClipTimecode(effClip.endSec)}
                      </div>
                    )}
                    <div
                      className={`w-3.5 h-3.5 rounded-t-sm border-2 border-l-0 transition-transform shadow-md flex items-center justify-center ${
                        clipEndSec !== null
                          ? 'bg-amber-500 border-white scale-105'
                          : 'bg-slate-200/90 border-white hover:bg-amber-400'
                      } group-hover:scale-110`}
                    >
                      <span className="text-[8px] font-bold leading-none text-slate-950">◂</span>
                    </div>
                    <div
                      className={`w-0.5 h-1.5 ${
                        clipEndSec !== null ? 'bg-amber-400' : 'bg-white/80'
                      }`}
                    />
                  </div>
                </div>
              )}

              {/* Click-anywhere + Live-paused-scrub Visible Track Bar */}
              <div
                ref={scrubTrackRef}
                role="slider"
                aria-label="Seek video timeline"
                aria-valuemin={0}
                aria-valuemax={duration > 0 ? duration : 100}
                aria-valuenow={Math.min(currentTime, duration || 100)}
                tabIndex={0}
                onPointerDown={handleScrubPointerDown}
                onPointerMove={handleScrubPointerMove}
                onPointerUp={finishScrub}
                onPointerCancel={finishScrub}
                className="relative h-5 flex items-center cursor-pointer touch-none group mb-1.5"
              >
                <div className="relative w-full h-1.5 rounded-full bg-white/30 overflow-hidden shadow-inner">
                  {/* Dimmed out-of-range regions when clip markers are active */}
                  {clipIsActive && clipStartRatio > 0 && (
                    <div
                      className="absolute inset-y-0 left-0 bg-black/55 pointer-events-none"
                      style={{ width: `${clipStartRatio * 100}%` }}
                    />
                  )}
                  {clipIsActive && clipEndRatio < 1 && (
                    <div
                      className="absolute inset-y-0 right-0 bg-black/55 pointer-events-none"
                      style={{ width: `${(1 - clipEndRatio) * 100}%` }}
                    />
                  )}
                  {/* Highlighted selected clip range */}
                  {clipIsActive && (
                    <div
                      className="absolute inset-y-0 bg-amber-400/45 pointer-events-none"
                      style={{
                        left: `${clipStartRatio * 100}%`,
                        width: `${Math.max(0, (clipEndRatio - clipStartRatio) * 100)}%`,
                      }}
                    />
                  )}
                  <div
                    className="absolute inset-y-0 bg-amber-500 rounded-full pointer-events-none"
                    style={{
                      left: `${(clipIsActive ? clipStartRatio : 0) * 100}%`,
                      width: `${
                        Math.max(
                          0,
                          (clipIsActive
                            ? Math.min(clipEndRatio, progressRatio) - clipStartRatio
                            : progressRatio) * 100
                        )
                      }%`,
                    }}
                  />
                </div>
                <div
                  style={{ left: `${progressRatio * 100}%` }}
                  className="absolute -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-amber-500 border-2 border-white shadow-md transition-transform group-hover:scale-115 pointer-events-none"
                />
              </div>

              {/* Control Row */}
              <div className="flex items-center justify-between gap-4 text-white">
                <div className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden">
                  {showPlaylistNav && (
                    <button
                      type="button"
                      disabled={!hasPrevVideo}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPrevVideo?.();
                      }}
                      aria-label="Previous video"
                      title="Previous video"
                      className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                    >
                      <SkipBack className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePlay();
                    }}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="p-1.5 rounded-md hover:bg-white/15 transition-colors cursor-pointer shrink-0"
                  >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  </button>

                  {showPlaylistNav && (
                    <button
                      type="button"
                      disabled={!hasNextVideo}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onNextVideo?.();
                      }}
                      aria-label="Next video"
                      title="Next video"
                      className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                    >
                      <SkipForward className="w-4 h-4" />
                    </button>
                  )}

                  <span className="text-xs font-mono tabular-nums text-slate-200 whitespace-nowrap shrink-0">
                    {formatTimecode(currentTime)} <span className="text-slate-400">/</span>{' '}
                    {formatTimecode(duration)}
                    {playlistTimeline && playlistTimeline.index > 0 && (() => {
                      const effectiveTotalSec = Math.max(
                        playlistTimeline.totalDurationSec,
                        playlistTimeline.precedingDurationSec + duration
                      );
                      const cumulativeCurrentSec = Math.min(
                        effectiveTotalSec,
                        playlistTimeline.precedingDurationSec + Math.max(0, currentTime)
                      );
                      return (
                        <span className="text-slate-300/90 ml-1.5">
                          ({formatTimecode(cumulativeCurrentSec)}{' '}
                          <span className="text-slate-400">/</span>{' '}
                          {formatTimecode(effectiveTotalSec)})
                        </span>
                      );
                    })()}
                  </span>

                  {videoFile?.name && (
                    <div className="flex items-center gap-2 min-w-0 overflow-hidden text-xs text-slate-200/90">
                      <span
                        className="truncate min-w-0"
                        title={videoFile.name}
                      >
                        {videoFile.name}
                      </span>
                      {playlistTimeline && playlistTimeline.index > 0 && (
                        <span className="font-mono tabular-nums text-slate-300 shrink-0 whitespace-nowrap">
                          {playlistTimeline.index}/{playlistTimeline.count}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {/* Playback Speed Selector */}
                  <select
                    aria-label="Playback speed"
                    value={playbackSpeed}
                    onChange={(e) => {
                      const spd = Number(e.target.value);
                      onPlaybackSpeedChange(spd);
                      if (isFullscreen) {
                        setControlsVisible(true);
                        scheduleFullscreenHide(3000);
                      }
                    }}
                    className="px-2 py-1 text-xs font-mono tabular-nums rounded-md border border-white/20 bg-black/50 text-white hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer"
                  >
                    {PLAYBACK_SPEED_OPTIONS.map((spd) => (
                      <option key={spd} value={spd} className="bg-[#14181F] text-white">
                        {spd}x
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleMute}
                      disabled={videoInfo ? !videoInfo.hasAudio : false}
                      aria-label={muted ? 'Unmute' : 'Mute'}
                      title={
                        videoInfo && !videoInfo.hasAudio
                          ? 'Video has no audio track'
                          : muted
                            ? 'Unmute'
                            : 'Mute'
                      }
                      className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      {muted || volume === 0 || (videoInfo && !videoInfo.hasAudio) ? (
                        <VolumeX className="w-4 h-4" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>

                    {(!videoInfo || videoInfo.hasAudio) && (
                      <input
                        type="range"
                        aria-label="Volume"
                        min={0}
                        max={1}
                        step={0.05}
                        value={muted ? 0 : volume}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setVolume(val);
                          setMuted(val === 0);
                          saveAudioPrefs({ volume: val, muted: val === 0 });
                          wcPlayerRef.current?.setVolume(val, val === 0);
                          if (val > 0) {
                            wcPlayerRef.current?.unlockAudio();
                          }
                          if (videoRef.current) {
                            videoRef.current.volume = val;
                            videoRef.current.muted = val === 0;
                          }
                        }}
                        className="w-20 fpv-range rounded-full h-1"
                      />
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={toggleFullscreen}
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                    className="p-1.5 rounded-md hover:bg-white/15 transition-colors cursor-pointer"
                  >
                    {isFullscreen ? (
                      <Minimize2 className="w-4 h-4" />
                    ) : (
                      <Maximize2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Drag Overlay */}
      {isDraggingFiles && (
        <div className="absolute inset-0 z-30 bg-amber-500/10 border-2 border-dashed border-amber-500 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-lg bg-white/95 dark:bg-[#14181F]/95 border border-amber-500/40 shadow-xl text-xs font-semibold text-slate-900 dark:text-slate-100">
            Drop MP4, OSD, SRT, PNG font files, or folders
          </div>
        </div>
      )}
    </main>
  );
});
