import type { FsDirectoryHandle } from '../utils/diskAccess';

export type FirmwareType = 'betaflight' | 'inav' | 'ardupilot' | 'kiss' | 'quicksilver';

export type FontPresetId =
  | 'ascent'
  | 'bf-betaflight'
  | 'bf-bold'
  | 'bf-clarity'
  | 'bf-digital'
  | 'bf-extra-large'
  | 'bf-impact'
  | 'bf-impact-mini'
  | 'bf-large'
  | 'bf-vision'
  | 'bkleiner-minimal'
  | 'blinder'
  | 'clash'
  | 'conthrax'
  | 'dji'
  | 'emuflight'
  | 'europa'
  | 'evilm1'
  | 'hemi'
  | 'ligen-rainbow'
  | 'mainframe'
  | 'material-osd'
  | 'neue'
  | 'nexus'
  | 'ondrascz-minimal'
  | 'ondrascz-synthwave'
  | 'openipc-ubuntumono'
  | 'retro-boxy-bold'
  | 'retro-cozette'
  | 'retro-ibm-bios'
  | 'retro-ibm-vga'
  | 'retro-kenpixel'
  | 'retro-mbf-big'
  | 'retro-monocraft'
  | 'retro-public-pixel'
  | 'retro-spleen'
  | 'retro-terminus'
  | 'retro-unscii'
  | 'retro-victoria-bold'
  | 'scribble'
  | 'slappy-graffiti'
  | 'sphere'
  | 'team-bbl'
  | 'vicewize'
  | 'visionplus'
  | 'walksnail-stock'
  | 'wtf-classic';

export type FontVariant = 'regular' | 'night';

export type FontResolution = '720p' | '1080p' | '1440p' | '2160p';

export type ThemeMode = 'dark' | 'light';

export type PlayerAspectRatio = 'native' | '4:3' | '16:9';

export type PlaybackEngine = 'webcodecs-single' | 'webcodecs-buffered' | 'native';

export type PlaylistSortMode = 'automatic' | 'custom';

export interface OsdMask {
  id: string;
  /** Normalized 0..1 coordinates relative to the video canvas */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OsdFrame {
  timestampMs: number;
  cols: number;
  rows: number;
  /** Row-major grid of glyph indices (0 or 32 = transparent/blank). */
  cells: Uint16Array;
}

export interface OsdTimeline {
  source: 'external-osd' | 'embedded-mp4';
  fileName: string;
  cols: number;
  rows: number;
  detectedFirmware?: FirmwareType;
  formatLabel: string;
  frames: OsdFrame[];
  durationMs: number;
  /** Optional raw binary bytes retained for lossless MP4 metadata re-embedding. */
  rawBytes?: Uint8Array;
}

export interface SrtCue {
  index: number;
  startMs: number;
  endMs: number;
  rawText: string;
  fields: Record<string, string>;
  fieldOrder: string[];
}

export interface SrtTimeline {
  source: 'external-srt' | 'embedded-mp4';
  fileName: string;
  cues: SrtCue[];
  availableFields: string[];
  /** Worst-case width placeholder text per token slot key across the timeline for stable SRT layout inertia. */
  maxFieldTexts?: Record<string, string>;
  /** Optional original SRT text retained for lossless MP4 metadata embedding. */
  rawText?: string;
  /** Exact raw original .srt bytes (preserves BOM, CRLF/LF, and byte encoding 1:1). */
  rawBytes?: Uint8Array;
}

export interface VideoInfo {
  fileName: string;
  fileSize: number;
  width: number;
  height: number;
  fps: number;
  bitrateBps: number;
  durationSec: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  containerFormat: string;
}

export interface OsdOptions {
  osdEnabled: boolean;
  offsetX: number;
  offsetY: number;
  fontPreset: FontPresetId;
  fontVariant: FontVariant;
  fontResolution: FontResolution;
  osdOutlineEnabled: boolean;
  osdOutlineThickness: number;
  osdOutlineColor: string;
  osdOutlineOpacity: number;
  srtEnabled: boolean;
  hiddenSrtFields: string[];
  srtFieldOrder: string[];
  srtPosition: 'bottom' | 'top';
  srtScale: number;
  srtMargin: number;
  srtEdgeMargin: number;
  srtBgOpacity: number;
  masks: OsdMask[];
}

export interface FontAtlasStrip {
  startRow: number;
  rows: number;
  bitmap: ImageBitmap;
}

export interface LoadedFontAsset {
  id: string;
  name: string;
  isCustom: boolean;
  imageBitmap: ImageBitmap | null;
  strips?: FontAtlasStrip[];
  imageWidth: number;
  imageHeight: number;
  glyphWidth: number;
  glyphHeight: number;
  glyphCount: number;
  pages: number;
  colorMode: '4-color' | '2-color' | 'mono';
}

export type RenderEncoderOption = 'webcodecs-hevc' | 'webcodecs-h264' | 'quicktime-mov';

export type ScalingQuality = 'nearest' | 'bilinear' | 'bicubic' | 'lanczos';

export interface RenderOptions {
  encoder: RenderEncoderOption;
  bitrateMbps: number;
  scalingQuality: ScalingQuality;
  muteAudio: boolean;
}

export interface RenderProgress {
  status: 'idle' | 'preparing' | 'rendering' | 'muxing' | 'done' | 'error';
  progress: number; // 0..100
  currentFrame: number;
  totalFrames: number;
  fpsSpeed: number;
  encoderUsed: string;
  outputUrl: string | null;
  outputFileName: string | null;
  outputSizeBytes: number;
  errorMessage: string | null;
}

export interface PlaylistItem {
  id: string;
  addedAt: number;
  file: File;
  /** Parent directory handle of the video file when loaded from a folder drop (used by Disk Access). */
  sourceDirHandle?: FsDirectoryHandle | null;
  titleStem: string;
  videoInfo: VideoInfo | null;
  osdTimeline: OsdTimeline | null;
  srtTimeline: SrtTimeline | null;
  embeddedOsd: OsdTimeline | null;
  embeddedSrt: SrtTimeline | null;
  firmware: FirmwareType;
  aspectRatio: PlayerAspectRatio;
  /** Per-video clip start marker in seconds (null = beginning of video). Not synced across videos. */
  clipStartSec: number | null;
  /** Per-video clip end marker in seconds (null = end of video). Not synced across videos. */
  clipEndSec: number | null;
  osdOptions: OsdOptions;
  /** Custom PNG font snapshot if loaded for this video (null uses built-in font from osdOptions + firmware). */
  customFont: LoadedFontAsset | null;
  renderOptions: RenderOptions;
  targetHeight: number;
  /** True when the user manually overrode this item's bitrate so resolution/aspect changes preserve it. */
  bitrateLocked: boolean;
  thumbnailUrl: string | null;
  inspecting: boolean;
  progress: RenderProgress;
}
