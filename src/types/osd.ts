export type FirmwareType = 'betaflight' | 'inav' | 'ardupilot' | 'kiss' | 'quicksilver';

export type FontPresetId =
  | 'europa'
  | 'ascent'
  | 'blinder'
  | 'clash'
  | 'conthrax'
  | 'dji'
  | 'hemi'
  | 'neue'
  | 'nexus'
  | 'scribble'
  | 'sphere'
  | 'betaflight-mono';

export type FontVariant = 'regular' | 'night';

export type ThemeMode = 'dark' | 'light';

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
  offsetX: number;
  offsetY: number;
  fontPreset: FontPresetId;
  fontVariant: FontVariant;
  srtEnabled: boolean;
  hiddenSrtFields: string[];
  srtPosition: 'bottom' | 'top';
  srtScale: number;
}

export interface LoadedFontAsset {
  id: string;
  name: string;
  isCustom: boolean;
  imageBitmap: ImageBitmap;
  imageWidth: number;
  imageHeight: number;
  glyphWidth: number;
  glyphHeight: number;
  glyphCount: number;
  pages: number;
  colorMode: '4-color' | '2-color' | 'mono';
}

export type RenderEncoderOption =
  | 'auto'
  | 'webcodecs-h264'
  | 'webcodecs-hevc'
  | 'mediarecorder-webm';

export interface RenderOptions {
  encoder: RenderEncoderOption;
  bitrateMbps: number;
  upscale1440p: boolean;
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
