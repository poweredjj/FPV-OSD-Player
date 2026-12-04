import type { FirmwareType, FontPresetId, FontVariant, LoadedFontAsset } from '../types/osd';

export interface FontAtlasGeometry {
  glyphWidth: number;
  glyphHeight: number;
  colsInSheet: number;
  rowsInSheet: number;
  glyphCount: number;
  pages: number;
  colorMode: '4-color' | '2-color' | 'mono';
}

export const BUILTIN_FONT_PRESETS: Array<{ id: FontPresetId; label: string; description: string }> = [
  {
    id: 'europa',
    label: 'Europa — SNEAKY_FPV (Default)',
    description: 'Clean legible HD font with Betaflight / INAV / ArduPilot / Quicksilver support',
  },
  {
    id: 'ascent',
    label: 'Ascent — SNEAKY_FPV',
    description: '4-color Betaflight HD font tuned for Ascent / ArtLynk / Walksnail',
  },
  {
    id: 'blinder',
    label: 'Blinder — SNEAKY_FPV',
    description: 'Bold condensed 4-color HD OSD font',
  },
  {
    id: 'clash',
    label: 'Clash — SNEAKY_FPV',
    description: 'Geometric high-contrast 4-color HD OSD font',
  },
  {
    id: 'conthrax',
    label: 'Conthrax — SNEAKY_FPV',
    description: 'Technical futuristic 4-color HD OSD font',
  },
  {
    id: 'dji',
    label: 'DJI Style — SNEAKY_FPV',
    description: 'Classic DJI-inspired 4-color HD OSD font',
  },
  {
    id: 'hemi',
    label: 'Hemi — SNEAKY_FPV',
    description: 'Sport italic-styled 4-color HD OSD font',
  },
  {
    id: 'neue',
    label: 'Neue — SNEAKY_FPV',
    description: 'Crisp single-page minimalist HD OSD font',
  },
  {
    id: 'nexus',
    label: 'Nexus — SNEAKY_FPV',
    description: 'Sharp angular 4-color HD OSD font',
  },
  {
    id: 'scribble',
    label: 'Scribble — SNEAKY_FPV',
    description: 'Handwritten-style 4-color HD OSD font',
  },
  {
    id: 'sphere',
    label: 'Sphere — SNEAKY_FPV',
    description: 'Rounded wide-visibility 4-color HD OSD font',
  },
  {
    id: 'betaflight-mono',
    label: 'Classic Mono (Procedural Fallback)',
    description: 'Built-in offline monochrome bitmap glyph fallback',
  },
];

export const FIRMWARE_LABELS: Record<FirmwareType, string> = {
  betaflight: 'Betaflight',
  inav: 'INAV',
  ardupilot: 'ArduPilot',
  kiss: 'KISS',
  quicksilver: 'Quicksilver',
};

const SNEAKY_FONT_FILES: Record<Exclude<FontPresetId, 'betaflight-mono'>, string> = {
  europa: '/fonts/sneaky-fpv/WS_BTFL_Europa_1080p.png',
  ascent: '/fonts/sneaky-fpv/WS_BTFL_Ascent_1080p.png',
  blinder: '/fonts/sneaky-fpv/WS_BTFL_Blinder_1080p.png',
  clash: '/fonts/sneaky-fpv/WS_BTFL_Clash_1080p.png',
  conthrax: '/fonts/sneaky-fpv/WS_BTFL_Conthrax_1080p.png',
  dji: '/fonts/sneaky-fpv/WS_BTFL_4_DJI_1080p.png',
  hemi: '/fonts/sneaky-fpv/WS_BFx4_Hemi_36.png',
  neue: '/fonts/sneaky-fpv/WS_BTFL_Neue_36.png',
  nexus: '/fonts/sneaky-fpv/WS_BTFL_Nexus_1080p.png',
  scribble: '/fonts/sneaky-fpv/WS_BFx4_Scribble_36.png',
  sphere: '/fonts/sneaky-fpv/WS_BTFL_Sphere_1080p.png',
};

const SNEAKY_NIGHT_FONT_FILES: Partial<Record<Exclude<FontPresetId, 'betaflight-mono'>, string>> = {
  europa: '/fonts/sneaky-fpv/WS_BTFL_Europa_Night_1080p.png',
  ascent: '/fonts/sneaky-fpv/WS_BTFL_Ascent_Night_1080p.png',
  blinder: '/fonts/sneaky-fpv/WS_BTFL_Blinder_Night_1080p.png',
  clash: '/fonts/sneaky-fpv/WS_BTFL_Clash_Night_1080p.png',
  conthrax: '/fonts/sneaky-fpv/WS_BTFL_Conthrax_Night_1080p.png',
  dji: '/fonts/sneaky-fpv/WS_BTFL_4_DJI_Night_1080p.png',
  nexus: '/fonts/sneaky-fpv/WS_BTFL_Nexus_Night_1080p.png',
  sphere: '/fonts/sneaky-fpv/WS_BTFL_Sphere_Night_1080p.png',
};

const fontAssetCache = new Map<string, Promise<LoadedFontAsset>>();

function resolveFontSheetUrl(
  preset: FontPresetId,
  firmware: FirmwareType,
  variant: FontVariant
): { url: string | null; needsSyntheticNightTint: boolean } {
  if (preset === 'betaflight-mono') {
    return { url: null, needsSyntheticNightTint: variant === 'night' };
  }

  if (variant === 'night') {
    if (preset === 'europa') {
      if (firmware === 'inav') {
        return {
          url: '/fonts/sneaky-fpv/WS_INAV9_Europa_Night_1080p.png',
          needsSyntheticNightTint: false,
        };
      }
      if (firmware === 'ardupilot') {
        return {
          url: '/fonts/sneaky-fpv/WS_ARDU_Europa_Night_1080p.png',
          needsSyntheticNightTint: false,
        };
      }
      if (firmware === 'quicksilver') {
        return {
          url: '/fonts/sneaky-fpv/WS_QS_EUROPA_36.png',
          needsSyntheticNightTint: true,
        };
      }
    }

    const nativeNightUrl = SNEAKY_NIGHT_FONT_FILES[preset];
    if (nativeNightUrl) {
      return { url: nativeNightUrl, needsSyntheticNightTint: false };
    }
    return {
      url: SNEAKY_FONT_FILES[preset] ?? SNEAKY_FONT_FILES.europa,
      needsSyntheticNightTint: true,
    };
  }

  if (preset === 'europa') {
    if (firmware === 'inav') {
      return { url: '/fonts/sneaky-fpv/WS_INAV9_Europa_1080p.png', needsSyntheticNightTint: false };
    }
    if (firmware === 'ardupilot') {
      return { url: '/fonts/sneaky-fpv/WS_ARDU_Europa_36.png', needsSyntheticNightTint: false };
    }
    if (firmware === 'quicksilver') {
      return { url: '/fonts/sneaky-fpv/WS_QS_EUROPA_36.png', needsSyntheticNightTint: false };
    }
  }
  return {
    url: SNEAKY_FONT_FILES[preset] ?? SNEAKY_FONT_FILES.europa,
    needsSyntheticNightTint: false,
  };
}

/**
 * Applies SNEAKY_FPV-matched night-vision phosphor green tinting for fonts
 * that do not publish an official dedicated Night PNG sheet (e.g., Hemi, Neue, Scribble, Quicksilver).
 */
async function applyNightVisionTint(source: ImageBitmap): Promise<ImageBitmap> {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source;

  ctx.drawImage(source, 0, 0);
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    d[i] = Math.max(0, Math.round(d[i] * 0.62 - 12));
    d[i + 2] = Math.max(0, Math.round(d[i + 2] * 0.62 - 12));
  }
  ctx.putImageData(imgData, 0, 0);
  return createImageBitmap(canvas);
}

/**
 * Inspects a loaded PNG font sheet and detects Walksnail/Betaflight/INAV grid dimensions,
 * matching ksielick/walksnail-osd-tool's `dimensions.rs` slicing rules:
 * - Vertical strips across 1, 2, 3, or 4 pages for 540p (18x27), 720p (24x36), 1080p (36x54),
 *   2.7K (48x72), and 4K (72x108), with glyph counts divisible by 256 (256, 512, 1024).
 * - 16-column grids: (16 * glyphWidth) × (16 * glyphHeight) or (16 * glyphWidth) × (32 * glyphHeight).
 */
export function detectFontAtlasGeometry(width: number, height: number): FontAtlasGeometry {
  const charSizes = [
    { gw: 24, gh: 36 },
    { gw: 36, gh: 54 },
    { gw: 48, gh: 72 },
    { gw: 72, gh: 108 },
    { gw: 18, gh: 27 },
  ];

  // Check 1..4 page vertical strips matching dimensions.rs order
  for (const pages of [1, 2, 3, 4]) {
    for (const { gw, gh } of charSizes) {
      if (width === gw * pages && height % gh === 0) {
        const glyphCount = height / gh;
        if (glyphCount > 0 && glyphCount % 256 === 0) {
          return {
            glyphWidth: gw,
            glyphHeight: gh,
            colsInSheet: pages,
            rowsInSheet: glyphCount,
            glyphCount,
            pages,
            colorMode: pages === 4 ? '4-color' : pages >= 2 ? '2-color' : 'mono',
          };
        }
      }
    }
  }

  // Generic vertical strip fallback (e.g. non-standard 2:3 custom strips)
  for (const glyphCount of [1024, 512, 256]) {
    if (height % glyphCount === 0) {
      const gh = height / glyphCount;
      if (width <= 128 && gh >= 12 && gh <= 128) {
        return {
          glyphWidth: width,
          glyphHeight: gh,
          colsInSheet: 1,
          rowsInSheet: glyphCount,
          glyphCount,
          pages: 1,
          colorMode: 'mono',
        };
      }
    }
  }

  // Check 16-column grid layouts (MCM / Betaflight Configurator PNG export)
  if (width % 16 === 0) {
    const gw = width / 16;
    for (const rows of [32, 16]) {
      if (height % rows === 0) {
        const gh = height / rows;
        if (gh >= 12 && gh <= 128) {
          return {
            glyphWidth: gw,
            glyphHeight: gh,
            colsInSheet: 16,
            rowsInSheet: rows,
            glyphCount: 16 * rows,
            pages: 1,
            colorMode: 'mono',
          };
        }
      }
    }
  }

  // Fallback safe assumption (Walksnail 36x54 vertical strip)
  const fallbackRows = Math.max(1, Math.floor(height / 54));
  return {
    glyphWidth: Math.min(width, 36),
    glyphHeight: 54,
    colsInSheet: 1,
    rowsInSheet: fallbackRows,
    glyphCount: fallbackRows,
    pages: 1,
    colorMode: 'mono',
  };
}

export async function loadCustomPngFont(blob: Blob, name: string): Promise<LoadedFontAsset> {
  const imageBitmap = await createImageBitmap(blob);
  const geom = detectFontAtlasGeometry(imageBitmap.width, imageBitmap.height);
  return {
    id: `custom-${name}`,
    name,
    isCustom: true,
    imageBitmap,
    imageWidth: imageBitmap.width,
    imageHeight: imageBitmap.height,
    glyphWidth: geom.glyphWidth,
    glyphHeight: geom.glyphHeight,
    glyphCount: geom.glyphCount,
    pages: geom.pages,
    colorMode: geom.colorMode,
  };
}

/**
 * Loads the active SNEAKY_FPV HD PNG font sheet (defaulting to Europa) for the selected firmware,
 * or falls back cleanly to the procedural monochrome sheet when selected or offline.
 */
export async function generateBuiltInFontAsset(
  preset: FontPresetId,
  firmware: FirmwareType,
  videoHeight = 1080,
  variant: FontVariant = 'regular'
): Promise<LoadedFontAsset> {
  const { url: sheetUrl, needsSyntheticNightTint } = resolveFontSheetUrl(
    preset,
    firmware,
    variant
  );
  if (sheetUrl) {
    const cacheKey = `${preset}:${variant}:${firmware}:${sheetUrl}`;
    let pending = fontAssetCache.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const res = await fetch(sheetUrl);
        if (!res.ok) {
          throw new Error(`Failed to load font asset: ${sheetUrl}`);
        }
        const blob = await res.blob();
        const rawBitmap = await createImageBitmap(blob);
        const imageBitmap = needsSyntheticNightTint
          ? await applyNightVisionTint(rawBitmap)
          : rawBitmap;
        if (needsSyntheticNightTint && imageBitmap !== rawBitmap) {
          rawBitmap.close();
        }
        const geom = detectFontAtlasGeometry(imageBitmap.width, imageBitmap.height);
        const presetLabel =
          BUILTIN_FONT_PRESETS.find((p) => p.id === preset)?.label ?? 'Europa — SNEAKY_FPV';
        const variantSuffix = variant === 'night' ? ' · Night' : '';
        return {
          id: `${preset}-${variant}-${firmware}`,
          name: `${presetLabel}${variantSuffix} (${FIRMWARE_LABELS[firmware]})`,
          isCustom: false,
          imageBitmap,
          imageWidth: imageBitmap.width,
          imageHeight: imageBitmap.height,
          glyphWidth: geom.glyphWidth,
          glyphHeight: geom.glyphHeight,
          glyphCount: geom.glyphCount,
          pages: geom.pages,
          colorMode: geom.colorMode,
        } satisfies LoadedFontAsset;
      })();
      fontAssetCache.set(cacheKey, pending);
    }

    try {
      return await pending;
    } catch {
      fontAssetCache.delete(cacheKey);
    }
  }

  return generateProceduralMonoFont(firmware, videoHeight, variant);
}

async function generateProceduralMonoFont(
  firmware: FirmwareType,
  videoHeight = 1080,
  variant: FontVariant = 'regular'
): Promise<LoadedFontAsset> {
  const is720 = videoHeight > 0 && videoHeight <= 800;
  const gw = is720 ? 24 : 36;
  const gh = is720 ? 36 : 54;
  const colsInSheet = 16;
  const rowsInSheet = 32;
  const canvas = document.createElement('canvas');
  canvas.width = gw * colsInSheet;
  canvas.height = gh * rowsInSheet;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const fontPx = Math.round(gh * 0.64);
  ctx.font = `700 ${fontPx}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, Math.round(gw * 0.14));

  for (let code = 0; code < 512; code++) {
    const col = code % colsInSheet;
    const row = Math.floor(code / colsInSheet);
    const cx = col * gw + gw / 2;
    const cy = row * gh + gh / 2;
    const x0 = col * gw;
    const y0 = row * gh;

    if (code === 0 || code === 32) continue;

    const baseCode = code & 0xff;
    if (baseCode >= 33 && baseCode <= 126) {
      const ch = String.fromCharCode(baseCode);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      ctx.strokeText(ch, cx, cy + 1);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(ch, cx, cy + 1);
      continue;
    }

    drawFallbackGlyph(ctx, code, x0, y0, gw, gh);
  }

  const rawBitmap = await createImageBitmap(canvas);
  const imageBitmap = variant === 'night' ? await applyNightVisionTint(rawBitmap) : rawBitmap;
  if (variant === 'night' && imageBitmap !== rawBitmap) {
    rawBitmap.close();
  }
  return {
    id: `betaflight-mono-${variant}-${firmware}`,
    name: `Classic Mono${variant === 'night' ? ' · Night' : ''} (${FIRMWARE_LABELS[firmware]})`,
    isCustom: false,
    imageBitmap,
    imageWidth: canvas.width,
    imageHeight: canvas.height,
    glyphWidth: gw,
    glyphHeight: gh,
    glyphCount: 512,
    pages: 1,
    colorMode: 'mono',
  };
}

function drawFallbackGlyph(
  ctx: CanvasRenderingContext2D,
  code: number,
  x: number,
  y: number,
  gw: number,
  gh: number
): void {
  const cx = x + gw / 2;
  const cy = y + gh / 2;
  const base = code & 0xff;
  ctx.save();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
  ctx.lineWidth = Math.max(2, Math.round(gw * 0.12));

  const unitSymbolMap: Record<number, string> = {
    0x06: 'V',
    0x07: 'm',
    0x08: 'A',
    0x09: 'h',
    0x0a: 'W',
    0x0b: '°',
    0x0c: 'C',
    0x0d: 'F',
    0x0e: 'S',
    0x1e: '▲',
    0x1f: '▼',
    0x72: '+',
  };

  const label = unitSymbolMap[base];
  if (label) {
    ctx.font = `700 ${Math.round(gh * 0.54)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText(label, cx, cy);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(label, cx, cy);
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.strokeRect(cx - gw * 0.14, cy - gh * 0.1, gw * 0.28, gh * 0.2);
    ctx.fillRect(cx - gw * 0.14, cy - gh * 0.1, gw * 0.28, gh * 0.2);
  }
  ctx.restore();
}

/**
 * Maps a raw OSD cell character index to `(glyphIndex, colorPage)` on the active sheet,
 * matching ksielick/walksnail-osd-tool's `FontFile::split_characters` + `get_character` layout:
 * - Multi-page strips (e.g. 4-color 144×13824 or 2-page INAV 72×13824):
 *   bits 8..9 (`floor(code / glyphCount)`) select the horizontal color/page column.
 * - Single-page 512/1024 vertical strips (e.g. Quicksilver 36×55296):
 *   `colorPage = 0` and `glyphIndex = code % glyphCount`.
 */
export function mapGlyphForFirmware(
  rawCode: number,
  firmware: FirmwareType,
  font: LoadedFontAsset
): { glyphIndex: number; colorPage: number } {
  const masked = firmware === 'kiss' ? rawCode & 0x00ff : rawCode & 0x03ff;
  const totalSlots = Math.max(1, font.pages * font.glyphCount);
  const slot = masked % totalSlots;
  const colorPage = Math.floor(slot / font.glyphCount);
  const glyphIndex = slot % font.glyphCount;
  return { glyphIndex, colorPage };
}
