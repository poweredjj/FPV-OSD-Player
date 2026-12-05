import type {
  FirmwareType,
  FontAtlasStrip,
  FontPresetId,
  FontResolution,
  FontVariant,
  LoadedFontAsset,
} from '../types/osd';

export interface FontAtlasGeometry {
  glyphWidth: number;
  glyphHeight: number;
  colsInSheet: number;
  rowsInSheet: number;
  glyphCount: number;
  pages: number;
  colorMode: '4-color' | '2-color' | 'mono';
}

export const BUILTIN_FONT_PRESETS: Array<{ id: FontPresetId; label: string }> = [
  { id: 'europa', label: 'Europa (Default)' },
  { id: 'ascent', label: 'Ascent' },
  { id: 'blinder', label: 'Blinder' },
  { id: 'clash', label: 'Clash' },
  { id: 'conthrax', label: 'Conthrax' },
  { id: 'dji', label: 'DJI' },
  { id: 'hemi', label: 'Hemi' },
  { id: 'neue', label: 'Neue' },
  { id: 'nexus', label: 'Nexus' },
  { id: 'scribble', label: 'Scribble' },
  { id: 'sphere', label: 'Sphere' },
];

export const FONT_RESOLUTIONS: Array<{ id: FontResolution; label: string }> = [
  { id: '720p', label: '720p' },
  { id: '1080p', label: '1080p' },
  { id: '1440p', label: '1440p' },
  { id: '2160p', label: '2160p' },
];

export const FIRMWARE_LABELS: Record<FirmwareType, string> = {
  betaflight: 'Betaflight',
  inav: 'INAV',
  ardupilot: 'ArduPilot',
  kiss: 'KISS',
  quicksilver: 'Quicksilver',
};

const MULTI_RES_STEMS: Partial<Record<FontPresetId, string>> = {
  europa: 'WS_BTFL_Europa',
  ascent: 'WS_BTFL_Ascent',
  blinder: 'WS_BTFL_Blinder',
  clash: 'WS_BTFL_Clash',
  conthrax: 'WS_BTFL_Conthrax',
  dji: 'WS_BTFL_4_DJI',
  nexus: 'WS_BTFL_Nexus',
  sphere: 'WS_BTFL_Sphere',
};

const RESOLUTION_SUFFIX: Record<FontResolution, string> = {
  '720p': '720p',
  '1080p': '1080p',
  '1440p': 'Moonlight_1440p',
  '2160p': 'Moonlight_2160p',
};

const fontAssetCache = new Map<string, Promise<LoadedFontAsset>>();

export function getSupportedFontResolutions(
  preset: FontPresetId,
  firmware: FirmwareType
): FontResolution[] {
  if (preset === 'neue') {
    return ['1080p'];
  }
  if (
    preset === 'hemi' ||
    preset === 'scribble' ||
    (preset === 'europa' && firmware === 'quicksilver')
  ) {
    return ['720p', '1080p'];
  }
  return ['720p', '1080p', '1440p', '2160p'];
}

export function resolveEffectiveFontResolution(
  preset: FontPresetId,
  firmware: FirmwareType,
  requested: FontResolution
): FontResolution {
  const supported = getSupportedFontResolutions(preset, firmware);
  if (supported.includes(requested)) return requested;
  return supported.includes('1080p') ? '1080p' : supported[0];
}

function resolveFontSheetUrl(
  preset: FontPresetId,
  firmware: FirmwareType,
  resolution: FontResolution,
  variant: FontVariant
): { url: string; needsSyntheticNightTint: boolean; effectiveResolution: FontResolution } {
  const effectiveResolution = resolveEffectiveFontResolution(preset, firmware, resolution);
  const resSuffix = RESOLUTION_SUFFIX[effectiveResolution] ?? '1080p';
  const sizeNum = effectiveResolution === '720p' ? 24 : 36;
  const isNight = variant === 'night';

  if (preset === 'europa') {
    if (firmware === 'inav') {
      const tag = isNight ? 'WS_INAV9_Europa_Night' : 'WS_INAV9_Europa';
      return {
        url: `/fonts/sneaky-fpv/${tag}_${resSuffix}.png`,
        needsSyntheticNightTint: false,
        effectiveResolution,
      };
    }
    if (firmware === 'ardupilot') {
      const tag = isNight ? 'WS_ARDU_Europa_Night' : 'WS_ARDU_Europa';
      return {
        url: `/fonts/sneaky-fpv/${tag}_${resSuffix}.png`,
        needsSyntheticNightTint: false,
        effectiveResolution,
      };
    }
    if (firmware === 'quicksilver') {
      return {
        url: `/fonts/sneaky-fpv/WS_QS_EUROPA_${sizeNum}.png`,
        needsSyntheticNightTint: isNight,
        effectiveResolution,
      };
    }
  }

  const stem = MULTI_RES_STEMS[preset];
  if (stem) {
    const tag = isNight ? `${stem}_Night` : stem;
    return {
      url: `/fonts/sneaky-fpv/${tag}_${resSuffix}.png`,
      needsSyntheticNightTint: false,
      effectiveResolution,
    };
  }

  if (preset === 'hemi') {
    return {
      url: `/fonts/sneaky-fpv/WS_BFx4_Hemi_${sizeNum}.png`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }
  if (preset === 'scribble') {
    return {
      url: `/fonts/sneaky-fpv/WS_BFx4_Scribble_${sizeNum}.png`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }
  if (preset === 'neue') {
    return {
      url: '/fonts/sneaky-fpv/WS_BTFL_Neue_36.png',
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }

  return {
    url: `/fonts/sneaky-fpv/${isNight ? 'WS_BTFL_Europa_Night' : 'WS_BTFL_Europa'}_${resSuffix}.png`,
    needsSyntheticNightTint: false,
    effectiveResolution,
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

const STRIP_CHUNK_ROWS = 32;

/**
 * Slices tall vertical strip PNG sheets (1440p=18432px, 2160p=27648px, Quicksilver=55296px)
 * into <=3456px ImageBitmap strips so GPU texture limits (e.g. 16384px) never clip or corrupt glyphs.
 */
async function buildSafeFontStrips(
  blob: Blob,
  rawBitmap: ImageBitmap,
  geom: FontAtlasGeometry,
  needsNightTint: boolean
): Promise<FontAtlasStrip[] | undefined> {
  if (rawBitmap.height <= 4096 || geom.colsInSheet !== geom.pages) {
    return undefined;
  }

  const strips: FontAtlasStrip[] = [];
  for (let startRow = 0; startRow < geom.rowsInSheet; startRow += STRIP_CHUNK_ROWS) {
    const rows = Math.min(STRIP_CHUNK_ROWS, geom.rowsInSheet - startRow);
    const sy = startRow * geom.glyphHeight;
    const sh = rows * geom.glyphHeight;

    let stripBitmap: ImageBitmap;
    try {
      stripBitmap = await createImageBitmap(blob, 0, sy, rawBitmap.width, sh);
    } catch {
      stripBitmap = await createImageBitmap(rawBitmap, 0, sy, rawBitmap.width, sh);
    }

    if (needsNightTint) {
      const tinted = await applyNightVisionTint(stripBitmap);
      if (tinted !== stripBitmap) {
        stripBitmap.close();
        stripBitmap = tinted;
      }
    }

    strips.push({ startRow, rows, bitmap: stripBitmap });
  }

  return strips;
}

/**
 * Inspects a loaded PNG font sheet and detects Walksnail/Betaflight/INAV grid dimensions,
 * matching ksielick/walksnail-osd-tool's `dimensions.rs` slicing rules.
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
  const strips = await buildSafeFontStrips(blob, imageBitmap, geom, false);
  return {
    id: `custom-${name}`,
    name,
    isCustom: true,
    imageBitmap,
    strips,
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
 * Loads the active SNEAKY_FPV HD PNG font sheet (defaulting to Europa 1080p Regular)
 * for the selected firmware, resolution, and Regular/Night variant.
 */
export async function generateBuiltInFontAsset(
  preset: FontPresetId,
  firmware: FirmwareType,
  resolution: FontResolution = '1080p',
  variant: FontVariant = 'regular'
): Promise<LoadedFontAsset> {
  const {
    url: sheetUrl,
    needsSyntheticNightTint,
    effectiveResolution,
  } = resolveFontSheetUrl(preset, firmware, resolution, variant);

  const cacheKey = `${preset}:${effectiveResolution}:${variant}:${firmware}:${sheetUrl}`;
  let pending = fontAssetCache.get(cacheKey);

  if (!pending) {
    pending = (async () => {
      let res = await fetch(sheetUrl);
      if (!res.ok) {
        // Fallback cleanly to default Europa 1080p if a specific pack combination was missing
        res = await fetch('/fonts/sneaky-fpv/WS_BTFL_Europa_1080p.png');
        if (!res.ok) {
          throw new Error(`Failed to load font asset: ${sheetUrl}`);
        }
      }
      const blob = await res.blob();
      const rawBitmap = await createImageBitmap(blob);
      const geom = detectFontAtlasGeometry(rawBitmap.width, rawBitmap.height);
      const strips = await buildSafeFontStrips(blob, rawBitmap, geom, needsSyntheticNightTint);
      const imageBitmap =
        needsSyntheticNightTint && !strips
          ? await applyNightVisionTint(rawBitmap)
          : rawBitmap;
      if (imageBitmap !== rawBitmap) {
        rawBitmap.close();
      }
      const rawLabel =
        BUILTIN_FONT_PRESETS.find((p) => p.id === preset)?.label ?? 'Europa';
      const cleanLabel = rawLabel.replace(/\s*\(Default\)$/, '');
      const variantSuffix = variant === 'night' ? ' · Night' : '';
      return {
        id: `${preset}-${effectiveResolution}-${variant}-${firmware}`,
        name: `${cleanLabel} (${effectiveResolution})${variantSuffix}`,
        isCustom: false,
        imageBitmap,
        strips,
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
  } catch (err) {
    fontAssetCache.delete(cacheKey);
    throw err;
  }
}

/**
 * Maps a raw OSD cell character index to `(glyphIndex, colorPage)` on the active sheet.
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
