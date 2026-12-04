import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { renderOsdAndSrtOverlay } from '../osd/osdRenderer';
import { findOsdFrameAtTime } from '../parsers/osdParser';
import { findSrtCueAtTime } from '../parsers/srtParser';
import { loadAudioPrefs, saveAudioPrefs } from '../storage/persistence';
import type {
  FirmwareType,
  LoadedFontAsset,
  OsdOptions,
  OsdTimeline,
  SrtTimeline,
  VideoInfo,
} from '../types/osd';

interface PlayerViewportProps {
  videoUrl: string | null;
  videoInfo: VideoInfo | null;
  osdTimeline: OsdTimeline | null;
  srtTimeline: SrtTimeline | null;
  activeFont: LoadedFontAsset | null;
  firmware: FirmwareType;
  osdOptions: OsdOptions;
  hasActiveModal: boolean;
  resetVersion?: number;
  onOpenMp4: () => void;
  onFilesDropped: (files: FileList | File[]) => void;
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

export function PlayerViewport({
  videoUrl,
  videoInfo,
  osdTimeline,
  srtTimeline,
  activeFont,
  firmware,
  osdOptions,
  hasActiveModal,
  resetVersion = 0,
  onOpenMp4,
  onFilesDropped,
}: PlayerViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(() => loadAudioPrefs().volume);
  const [muted, setMuted] = useState(() => loadAudioPrefs().muted);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoveringControls, setHoveringControls] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => {
    if (resetVersion <= 0) return;
    setVolume(1);
    setMuted(false);
    if (videoRef.current) {
      videoRef.current.volume = 1;
      videoRef.current.muted = false;
    }
  }, [resetVersion]);

  const [canvasRect, setCanvasRect] = useState({ left: 0, top: 0, width: 0, height: 0 });

  // Sync canvas dimensions accurately over the video's rendered letterbox/pillarbox bounds
  const updateCanvasBounds = useCallback(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!container || !video || !canvas) return;

    const cw = container.clientWidth;
    const ch = container.clientHeight;
    const vw = video.videoWidth || videoInfo?.width || 1920;
    const vh = video.videoHeight || videoInfo?.height || 1080;

    if (cw <= 0 || ch <= 0 || vw <= 0 || vh <= 0) return;

    const containerRatio = cw / ch;
    const videoRatio = vw / vh;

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
    }

    setCanvasRect({ left, top, width: drawW, height: drawH });
  }, [videoInfo?.height, videoInfo?.width]);

  const drawCurrentOverlay = useCallback(
    (mediaTimeSec?: number) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const timeMs =
        (typeof mediaTimeSec === 'number' ? mediaTimeSec : video?.currentTime ?? 0) * 1000;
      const osdFrame = findOsdFrameAtTime(osdTimeline, timeMs);
      const srtCue = findSrtCueAtTime(srtTimeline, timeMs);

      renderOsdAndSrtOverlay({
        ctx,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        osdFrame,
        srtCue,
        font: activeFont,
        firmware,
        options: osdOptions,
      });
    },
    [activeFont, firmware, osdOptions, osdTimeline, srtTimeline]
  );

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

  // Redraw immediately when OSD, SRT, font, firmware, or offset options change
  useEffect(() => {
    updateCanvasBounds();
    drawCurrentOverlay();
  }, [drawCurrentOverlay, updateCanvasBounds, videoUrl]);

  // Frame-accurate synchronization loop using requestVideoFrameCallback with rAF fallback
  useEffect(() => {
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
        drawCurrentOverlay(metadata.mediaTime);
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
      drawCurrentOverlay();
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
  }, [drawCurrentOverlay, isPlaying, videoUrl]);

  // Auto-play newly dropped/loaded MP4 file
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) {
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      setPlaybackError(null);
      return;
    }

    setPlaybackError(null);
    video.volume = volume;
    video.muted = muted;

    const playAttempt = video.play();
    if (playAttempt && typeof playAttempt.catch === 'function') {
      playAttempt.catch(() => {
        // Browser autoplay restriction with sound: try muted fallback so video starts cleanly
        video.muted = true;
        setMuted(true);
        video.play().catch(() => {});
      });
    }
  }, [videoUrl]);

  // Auto-hide bottom playback controls during active playback
  const resetHideTimer = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (isPlaying && !hoveringControls) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2200);
    }
  }, [hoveringControls, isPlaying]);

  useEffect(() => {
    resetHideTimer();
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, [resetHideTimer]);

  // Fullscreen state listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      updateCanvasBounds();
      drawCurrentOverlay();
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [drawCurrentOverlay, updateCanvasBounds]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return;
    if (video.paused || video.ended) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [videoUrl]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !muted;
    video.muted = nextMuted;
    setMuted(nextMuted);
    saveAudioPrefs({ volume, muted: nextMuted });
  }, [muted, volume]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!document.fullscreenElement) {
      container.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hasActiveModal || !videoUrl) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') {
        return;
      }
      const video = videoRef.current;
      if (!video) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 5);
        drawCurrentOverlay(video.currentTime);
        resetHideTimer();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        video.currentTime = Math.min(video.duration || 0, video.currentTime + 5);
        drawCurrentOverlay(video.currentTime);
        resetHideTimer();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    drawCurrentOverlay,
    hasActiveModal,
    resetHideTimer,
    toggleFullscreen,
    toggleMute,
    togglePlay,
    videoUrl,
  ]);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onFilesDropped(e.dataTransfer.files);
    }
  };

  const showBottomBar = Boolean(videoUrl) && (controlsVisible || !isPlaying || hoveringControls);

  return (
    <main
      ref={containerRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onMouseMove={resetHideTimer}
      className="relative flex-1 w-full h-full overflow-hidden bg-slate-100 dark:bg-[#0B0D10] flex items-center justify-center select-none"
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
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              Supports Walksnail Avatar, Caddx Ascent, and BetaFPV P1 / ArtLynk MP4 recordings with
              embedded or companion OSD streams, SRT telemetry, and custom PNG font sheets.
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

      {/* Active Video & Synchronized GPU OSD Canvas */}
      {videoUrl && (
        <>
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            onClick={togglePlay}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setDuration(v.duration || 0);
              updateCanvasBounds();
              drawCurrentOverlay(0);
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              setCurrentTime(v.currentTime);
              if (v.paused) drawCurrentOverlay(v.currentTime);
            }}
            onSeeked={(e) => {
              drawCurrentOverlay(e.currentTarget.currentTime);
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => {
              setIsPlaying(false);
              setControlsVisible(true);
            }}
            onEnded={() => {
              setIsPlaying(false);
              setControlsVisible(true);
            }}
            onError={() => {
              setPlaybackError(
                'Browser video element could not decode this MP4 codec natively (e.g. HEVC in an unsupported browser).'
              );
            }}
            className="w-full h-full object-contain bg-black cursor-pointer"
          />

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

          {playbackError && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 max-w-lg px-4 py-2.5 rounded-md bg-red-950/90 border border-red-500/40 text-xs text-red-100 shadow-lg">
              {playbackError}
            </div>
          )}

          {/* Auto-Hiding Bottom Transport Controls */}
          <div
            onMouseEnter={() => setHoveringControls(true)}
            onMouseLeave={() => setHoveringControls(false)}
            className={`absolute inset-x-0 bottom-0 z-20 transition-opacity duration-200 ${
              showBottomBar ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="bg-gradient-to-t from-black/85 via-black/45 to-transparent pt-10 pb-3 px-4">
              {/* Scrub Bar */}
              <div className="mb-2.5 flex items-center gap-3">
                <input
                  type="range"
                  aria-label="Seek video timeline"
                  min={0}
                  max={duration > 0 ? duration : 100}
                  step={0.01}
                  value={Math.min(currentTime, duration || 100)}
                  onChange={(e) => {
                    const nextTime = Number(e.target.value);
                    const v = videoRef.current;
                    if (v) {
                      v.currentTime = nextTime;
                      setCurrentTime(nextTime);
                      drawCurrentOverlay(nextTime);
                    }
                  }}
                  className="w-full fpv-range bg-white/25 rounded-full h-1"
                />
              </div>

              {/* Control Row */}
              <div className="flex items-center justify-between gap-4 text-white">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="p-1.5 rounded-md hover:bg-white/15 transition-colors cursor-pointer"
                  >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  </button>

                  <span className="text-xs font-mono tabular-nums text-slate-200">
                    {formatTimecode(currentTime)} <span className="text-slate-400">/</span>{' '}
                    {formatTimecode(duration)}
                  </span>
                </div>

                <div className="flex items-center gap-3">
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
                          if (videoRef.current) {
                            videoRef.current.volume = val;
                            videoRef.current.muted = val === 0;
                          }
                        }}
                        className="w-20 fpv-range bg-white/25 rounded-full h-1"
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
      {isDragging && (
        <div className="absolute inset-0 z-30 bg-amber-500/10 border-2 border-dashed border-amber-500 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-lg bg-white/95 dark:bg-[#14181F]/95 border border-amber-500/40 shadow-xl text-xs font-semibold text-slate-900 dark:text-slate-100">
            Drop MP4, OSD, SRT, or PNG font files
          </div>
        </div>
      )}
    </main>
  );
}
