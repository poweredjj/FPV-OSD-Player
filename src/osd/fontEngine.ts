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

export type FontResolutionCategory = 'high-res' | 'low-res';

export const BUILTIN_FONT_PRESETS: Array<{
  id: FontPresetId;
  label: string;
  author: string;
  category: FontResolutionCategory;
}> = [
  { id: 'ascent', label: 'Ascent', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'wtf-classic', label: 'Betaflight Classic (WTFOS)', author: 'fpv-wtf', category: 'low-res' },
  { id: 'bf-betaflight', label: 'Betaflight Official', author: 'Betaflight', category: 'low-res' },
  { id: 'blinder', label: 'Blinder', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'bf-bold', label: 'Bold (Analog)', author: 'Betaflight / INAV', category: 'low-res' },
  { id: 'retro-boxy-bold', label: 'Boxy Bold', author: 'Clint Bellanger', category: 'low-res' },
  { id: 'bf-clarity', label: 'Clarity', author: 'Betaflight / INAV', category: 'low-res' },
  { id: 'clash', label: 'Clash', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'conthrax', label: 'Conthrax', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'retro-cozette', label: 'Cozette', author: 'slavfox', category: 'low-res' },
  { id: 'bf-digital', label: 'Digital (7-Segment)', author: 'Betaflight', category: 'low-res' },
  { id: 'dji', label: 'DJI', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'emuflight', label: 'EmuFlight Stock', author: 'EmuFlight', category: 'high-res' },
  { id: 'europa', label: 'Europa (Default)', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'evilm1', label: 'EVilm1 OSD', author: 'EVilm1', category: 'high-res' },
  { id: 'bf-extra-large', label: 'Extra Large', author: 'Betaflight', category: 'low-res' },
  { id: 'slappy-graffiti', label: 'Graffiti', author: 'slappyfpv', category: 'high-res' },
  { id: 'hemi', label: 'Hemi', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'retro-ibm-bios', label: 'IBM BIOS', author: 'VileR', category: 'low-res' },
  { id: 'retro-ibm-vga', label: 'IBM VGA 8x16', author: 'VileR', category: 'low-res' },
  { id: 'bf-impact', label: 'Impact', author: 'Betaflight / INAV', category: 'low-res' },
  { id: 'bf-impact-mini', label: 'Impact Mini', author: 'Betaflight / INAV', category: 'low-res' },
  { id: 'retro-kenpixel', label: 'KenPixel', author: 'Kenney', category: 'low-res' },
  { id: 'bf-large', label: 'Large (Analog)', author: 'Betaflight / INAV', category: 'low-res' },
  { id: 'ligen-rainbow', label: 'Ligen Rainbow', author: 'Ligen', category: 'high-res' },
  { id: 'mainframe', label: 'Mainframe', author: 'dukeflipchart', category: 'low-res' },
  { id: 'material-osd', label: 'Material OSD', author: 'Knifa', category: 'high-res' },
  { id: 'retro-mbf-big', label: 'MBF Big', author: 'OpenGameArt', category: 'low-res' },
  { id: 'ondrascz-minimal', label: 'Minimal (Plain)', author: 'ondrascz', category: 'high-res' },
  { id: 'bkleiner-minimal', label: 'Minimal 512 (Quicksilver)', author: 'bkleiner', category: 'high-res' },
  { id: 'ondrascz-synthwave', label: 'Minimal Synthwave', author: 'ondrascz', category: 'high-res' },
  { id: 'retro-monocraft', label: 'Monocraft', author: 'IdreesInc', category: 'low-res' },
  { id: 'neue', label: 'Neue', author: 'Kw0ngk4n', category: 'high-res' },
  { id: 'nexus', label: 'Nexus', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'retro-public-pixel', label: 'Public Pixel', author: 'GGBotNet', category: 'low-res' },
  { id: 'scribble', label: 'Scribble', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'sphere', label: 'Sphere', author: 'SNEAKY_FPV', category: 'high-res' },
  { id: 'retro-spleen', label: 'Spleen 8x16', author: 'Frederic Cambus', category: 'low-res' },
  { id: 'team-bbl', label: 'Team BBL', author: 'johhngoblin', category: 'high-res' },
  { id: 'retro-terminus', label: 'Terminus 16', author: 'Dimitar Zhekov', category: 'low-res' },
  { id: 'openipc-ubuntumono', label: 'UbuntuMono HD', author: 'OpenIPC', category: 'high-res' },
  { id: 'retro-unscii', label: 'Unscii 8', author: 'viznut', category: 'low-res' },
  { id: 'vicewize', label: 'Vicewize Colorized', author: 'vicewize', category: 'high-res' },
  { id: 'retro-victoria-bold', label: 'Victoria Bold', author: 'GrafX2', category: 'low-res' },
  { id: 'bf-vision', label: 'Vision (Analog)', author: 'Betaflight / INAV', category: 'low-res' },
  { id: 'visionplus', label: 'VisionPlus', author: 'gjs / TSP', category: 'high-res' },
  { id: 'walksnail-stock', label: 'Walksnail Stock', author: 'Caddx / Walksnail', category: 'high-res' },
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

const COMMUNITY_FONT_STEMS: Partial<Record<FontPresetId, string>> = {
  evilm1: 'EVilm1_OSD',
  mainframe: 'Mainframe',
  'material-osd': 'Material_OSD',
  neue: 'WS_Neue',
  vicewize: 'Vicewize',
  'wtf-classic': 'WTFOS_Classic',
  'bf-betaflight': 'BF_betaflight',
  'bf-digital': 'BF_digital',
  'bf-extra-large': 'BF_extra_large',
  'retro-ibm-vga': 'Retro_IBM_VGA',
  'retro-ibm-bios': 'Retro_IBM_BIOS',
  'retro-terminus': 'Retro_Terminus',
  'retro-spleen': 'Retro_Spleen',
  'retro-monocraft': 'Retro_Monocraft',
  'retro-boxy-bold': 'Retro_BoxyBold',
  'retro-public-pixel': 'Retro_PublicPixel',
  'retro-kenpixel': 'Retro_KenPixel',
  'retro-victoria-bold': 'Retro_VictoriaBold',
  'retro-unscii': 'Retro_Unscii',
  'retro-cozette': 'Retro_Cozette',
  'retro-mbf-big': 'Retro_MBF_Big',
};

const INAV_ANALOG_STEMS: Partial<Record<FontPresetId, string>> = {
  'bf-bold': 'bold',
  'bf-clarity': 'clarity',
  'bf-impact': 'impact',
  'bf-impact-mini': 'impact_mini',
  'bf-large': 'large',
  'bf-vision': 'vision',
};

const HDZERO_SINGLE_RES_FILES: Partial<Record<FontPresetId, string>> = {
  'ligen-rainbow': 'HDZ_Ligen_Rainbow_24.png',
  'team-bbl': 'HDZ_TeamBBL_24.png',
  'slappy-graffiti': 'HDZ_Slappy_Graffiti_24.png',
  'ondrascz-minimal': 'HDZ_Ondrascz_Minimal_24.png',
  'ondrascz-synthwave': 'HDZ_Ondrascz_Synthwave_24.png',
  'bkleiner-minimal': 'HDZ_Bkleiner_Minimal_24.png',
  emuflight: 'HDZ_EmuFlight_24.png',
};

const RESOLUTION_SUFFIX: Record<FontResolution, string> = {
  '720p': '720p',
  '1080p': '1080p',
  '1440p': 'Moonlight_1440p',
  '2160p': 'Moonlight_2160p',
};

const MAX_CACHED_FONTS = 6;
const resolvedFontCache = new Map<string, LoadedFontAsset>();
const pendingFontCache = new Map<string, Promise<LoadedFontAsset>>();
const fontPinCounts = new Map<LoadedFontAsset, number>();
const pendingDisposalAssets = new Set<LoadedFontAsset>();

export function disposeFontAsset(asset: LoadedFontAsset | null | undefined): void {
  if (!asset) return;
  if (asset.imageBitmap) {
    try {
      asset.imageBitmap.close();
    } catch {
      // ignore
    }
    asset.imageBitmap = null;
  }
  if (asset.strips) {
    for (const strip of asset.strips) {
      try {
        strip.bitmap.close();
      } catch {
        // ignore
      }
    }
    asset.strips = undefined;
  }
}

export function retainFontAsset(asset: LoadedFontAsset | null | undefined): void {
  if (!asset) return;
  pendingDisposalAssets.delete(asset);
  fontPinCounts.set(asset, (fontPinCounts.get(asset) ?? 0) + 1);
}

export function releaseFontAsset(asset: LoadedFontAsset | null | undefined): void {
  if (!asset) return;
  const cur = fontPinCounts.get(asset) ?? 0;
  if (cur <= 1) {
    fontPinCounts.delete(asset);
    if (pendingDisposalAssets.has(asset) || asset.isCustom) {
      pendingDisposalAssets.delete(asset);
      disposeFontAsset(asset);
    }
  } else {
    fontPinCounts.set(asset, cur - 1);
  }
}

function scheduleOrDisposeFontAsset(asset: LoadedFontAsset): void {
  if ((fontPinCounts.get(asset) ?? 0) > 0) {
    pendingDisposalAssets.add(asset);
  } else {
    pendingDisposalAssets.delete(asset);
    disposeFontAsset(asset);
  }
}

export function clearBuiltInFontCache(): void {
  for (const asset of resolvedFontCache.values()) {
    scheduleOrDisposeFontAsset(asset);
  }
  resolvedFontCache.clear();
  pendingFontCache.clear();
}

function buildFontCacheKey(
  preset: FontPresetId,
  firmware: FirmwareType,
  resolution: FontResolution,
  variant: FontVariant
): {
  cacheKey: string;
  sheetUrl: string;
  needsSyntheticNightTint: boolean;
  effectiveResolution: FontResolution;
} {
  const { url: sheetUrl, needsSyntheticNightTint, effectiveResolution } = resolveFontSheetUrl(
    preset,
    firmware,
    resolution,
    variant
  );
  return {
    cacheKey: `${preset}:${effectiveResolution}:${variant}:${firmware}:${sheetUrl}`,
    sheetUrl,
    needsSyntheticNightTint,
    effectiveResolution,
  };
}

function touchResolvedFontCache(cacheKey: string, asset: LoadedFontAsset): void {
  if (resolvedFontCache.has(cacheKey)) {
    resolvedFontCache.delete(cacheKey);
  }
  resolvedFontCache.set(cacheKey, asset);

  while (resolvedFontCache.size > MAX_CACHED_FONTS) {
    const oldestKey = resolvedFontCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = resolvedFontCache.get(oldestKey);
    resolvedFontCache.delete(oldestKey);
    pendingFontCache.delete(oldestKey);
    if (evicted) {
      scheduleOrDisposeFontAsset(evicted);
    }
  }
}

const TARGET_GLYPH_DIMS: Record<FontResolution, { gw: number; gh: number }> = {
  '720p': { gw: 24, gh: 36 },
  '1080p': { gw: 36, gh: 54 },
  '1440p': { gw: 48, gh: 72 },
  '2160p': { gw: 72, gh: 108 },
};

export function getSupportedFontResolutions(
  _preset: FontPresetId,
  _firmware: FirmwareType
): FontResolution[] {
  return ['720p', '1080p', '1440p', '2160p'];
}

export function resolveEffectiveFontResolution(
  _preset: FontPresetId,
  _firmware: FirmwareType,
  requested: FontResolution
): FontResolution {
  return requested in TARGET_GLYPH_DIMS ? requested : '1080p';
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

  if (preset === 'walksnail-stock') {
    const tag = isNight ? 'WS_Stock_BTFL_Night' : 'WS_Stock_BTFL';
    return {
      url: `/fonts/community/${tag}_${sizeNum}.png`,
      needsSyntheticNightTint: false,
      effectiveResolution,
    };
  }

  if (preset === 'openipc-ubuntumono') {
    const fwTag = firmware === 'inav' ? 'INAV' : firmware === 'ardupilot' ? 'ARDU' : 'BTFL';
    return {
      url: `/fonts/community/OpenIPC_UbuntuMono_${fwTag}_${sizeNum}.png`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }

  if (preset === 'visionplus') {
    const fwTag = firmware === 'inav' ? 'INAV' : firmware === 'ardupilot' ? 'ARDU' : 'BTFL';
    return {
      url: `/fonts/community/HDZ_VisionPlus_${fwTag}_24.png`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }

  const hdZeroFile = HDZERO_SINGLE_RES_FILES[preset];
  if (hdZeroFile) {
    return {
      url: `/fonts/community/${hdZeroFile}`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }

  const inavAnalogStem = INAV_ANALOG_STEMS[preset];
  if (inavAnalogStem) {
    const prefix = firmware === 'inav' ? 'INAV' : 'BF';
    return {
      url: `/fonts/community/${prefix}_${inavAnalogStem}_${sizeNum}.png`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }

  const communityStem = COMMUNITY_FONT_STEMS[preset];
  if (communityStem) {
    return {
      url: `/fonts/community/${communityStem}_${sizeNum}.png`,
      needsSyntheticNightTint: isNight,
      effectiveResolution,
    };
  }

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
  try {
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
    return await createImageBitmap(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

const STRIP_CHUNK_ROWS = 32;

async function resizeStripBitmap(
  stripBitmap: ImageBitmap,
  srcGlyphW: number,
  srcGlyphH: number,
  targetGlyphW: number,
  targetGlyphH: number,
  cols: number,
  rows: number
): Promise<ImageBitmap> {
  const srcW = stripBitmap.width;
  const srcH = stripBitmap.height;
  const targetStripWidth = cols * targetGlyphW;
  const targetStripHeight = rows * targetGlyphH;
  if (srcW === targetStripWidth && srcH === targetStripHeight) {
    return stripBitmap;
  }

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = targetStripWidth;
  dstCanvas.height = targetStripHeight;
  let cellSrcCanvas: HTMLCanvasElement | null = null;
  let cellDstCanvas: HTMLCanvasElement | null = null;

  try {
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!srcCtx) return stripBitmap;
    srcCtx.imageSmoothingEnabled = false;
    srcCtx.drawImage(stripBitmap, 0, 0);
    const src = srcCtx.getImageData(0, 0, srcW, srcH).data;

    const dstCtx = dstCanvas.getContext('2d');
    if (!dstCtx) return stripBitmap;

  if (targetGlyphW < srcGlyphW && targetGlyphH < srcGlyphH) {
    const dstImg = dstCtx.createImageData(targetStripWidth, targetStripHeight);
    const dst = dstImg.data;
    const scaleX = srcGlyphW / targetGlyphW;
    const scaleY = srcGlyphH / targetGlyphH;

    for (let row = 0; row < rows; row++) {
      const baseSrcY = row * srcGlyphH;
      const baseDstY = row * targetGlyphH;

      for (let col = 0; col < cols; col++) {
        const baseSrcX = col * srcGlyphW;
        const baseDstX = col * targetGlyphW;

        let hasInk = false;
        for (let sy = 0; sy < srcGlyphH && !hasInk; sy++) {
          const rowOff = (baseSrcY + sy) * srcW + baseSrcX;
          for (let sx = 0; sx < srcGlyphW; sx++) {
            if (src[(rowOff + sx) * 4 + 3] > 0) {
              hasInk = true;
              break;
            }
          }
        }
        if (!hasInk) continue;

        for (let oy = 0; oy < targetGlyphH; oy++) {
          const sy0 = oy * scaleY;
          const sy1 = (oy + 1) * scaleY;
          const iy0 = Math.max(0, Math.floor(sy0));
          const iy1 = Math.min(srcGlyphH - 1, Math.ceil(sy1) - 1);

          for (let ox = 0; ox < targetGlyphW; ox++) {
            const sx0 = ox * scaleX;
            const sx1 = (ox + 1) * scaleX;
            const ix0 = Math.max(0, Math.floor(sx0));
            const ix1 = Math.min(srcGlyphW - 1, Math.ceil(sx1) - 1);

            let sumW = 0;
            let sumA = 0;
            let sumR2 = 0;
            let sumG2 = 0;
            let sumB2 = 0;

            for (let iy = iy0; iy <= iy1; iy++) {
              const wy = Math.min(sy1, iy + 1) - Math.max(sy0, iy);
              if (wy <= 0) continue;
              const rowOff = (baseSrcY + iy) * srcW + baseSrcX;

              for (let ix = ix0; ix <= ix1; ix++) {
                const wx = Math.min(sx1, ix + 1) - Math.max(sx0, ix);
                if (wx <= 0) continue;
                const w = wx * wy;
                const idx = (rowOff + ix) * 4;
                const a = src[idx + 3] / 255;
                const aw = a * w;
                sumW += w;
                sumA += aw;
                if (aw > 0) {
                  const r = src[idx];
                  const g = src[idx + 1];
                  const b = src[idx + 2];
                  sumR2 += r * r * aw;
                  sumG2 += g * g * aw;
                  sumB2 += b * b * aw;
                }
              }
            }

            const outIdx = ((baseDstY + oy) * targetStripWidth + (baseDstX + ox)) * 4;
            if (sumW > 0 && sumA > 0) {
              const invA = 1 / sumA;
              dst[outIdx] = Math.min(255, Math.round(Math.sqrt(sumR2 * invA)));
              dst[outIdx + 1] = Math.min(255, Math.round(Math.sqrt(sumG2 * invA)));
              dst[outIdx + 2] = Math.min(255, Math.round(Math.sqrt(sumB2 * invA)));
              dst[outIdx + 3] = Math.min(255, Math.round((sumA / sumW) * 255));
            }
          }
        }
      }
    }

    dstCtx.putImageData(dstImg, 0, 0);
    return await createImageBitmap(dstCanvas);
  }

  // Isolate each glyph cell onto its own scratch canvas with a 2px edge-clamped border
  // before upscaling so bicubic filtering never samples transparent out-of-bounds pixels
  // and never leaves vertical/horizontal seams between adjacent multi-tile OSD glyphs.
  const pad = 2;
  const paddedW = srcGlyphW + pad * 2;
  const paddedH = srcGlyphH + pad * 2;
  cellSrcCanvas = document.createElement('canvas');
  cellSrcCanvas.width = paddedW;
  cellSrcCanvas.height = paddedH;
  const cellSrcCtx = cellSrcCanvas.getContext('2d');
  cellDstCanvas = document.createElement('canvas');
  cellDstCanvas.width = targetGlyphW;
  cellDstCanvas.height = targetGlyphH;
  const cellDstCtx = cellDstCanvas.getContext('2d');

  if (!cellSrcCtx || !cellDstCtx) return stripBitmap;

  const cellSrcImg = cellSrcCtx.createImageData(paddedW, paddedH);
  const cellSrcData = cellSrcImg.data;
  const paddedRowBytes = paddedW * 4;
  cellDstCtx.imageSmoothingEnabled = true;
  cellDstCtx.imageSmoothingQuality = 'high';
  dstCtx.imageSmoothingEnabled = false;

  for (let row = 0; row < rows; row++) {
    const baseSrcY = row * srcGlyphH;
    const baseDstY = row * targetGlyphH;

    for (let col = 0; col < cols; col++) {
      const baseSrcX = col * srcGlyphW;
      const baseDstX = col * targetGlyphW;

      let hasInk = false;
      let clampLeft = false;
      let clampRight = false;
      let clampTop = false;
      let clampBottom = false;

      for (let sy = 0; sy < srcGlyphH; sy++) {
        const srcRowBase = ((baseSrcY + sy) * srcW + baseSrcX) * 4;
        for (let sx = 0; sx < srcGlyphW; sx++) {
          const a = src[srcRowBase + sx * 4 + 3];
          if (a > 0) {
            hasInk = true;
            if (a >= 64) {
              if (sx === 0) clampLeft = true;
              if (sx === srcGlyphW - 1) clampRight = true;
              if (sy === 0) clampTop = true;
              if (sy === srcGlyphH - 1) clampBottom = true;
            }
          }
        }
      }
      if (!hasInk) continue;

      cellSrcData.fill(0);

      for (let sy = 0; sy < srcGlyphH; sy++) {
        const srcRowBase = ((baseSrcY + sy) * srcW + baseSrcX) * 4;
        const dstRowBase = (sy + pad) * paddedRowBytes;
        for (let sx = 0; sx < srcGlyphW; sx++) {
          const sOff = srcRowBase + sx * 4;
          const dOff = dstRowBase + (sx + pad) * 4;
          cellSrcData[dOff] = src[sOff];
          cellSrcData[dOff + 1] = src[sOff + 1];
          cellSrcData[dOff + 2] = src[sOff + 2];
          cellSrcData[dOff + 3] = src[sOff + 3];
        }
        if (clampLeft) {
          const leftOff = dstRowBase + pad * 4;
          for (let px = 0; px < pad; px++) {
            const lPadOff = dstRowBase + px * 4;
            cellSrcData[lPadOff] = cellSrcData[leftOff];
            cellSrcData[lPadOff + 1] = cellSrcData[leftOff + 1];
            cellSrcData[lPadOff + 2] = cellSrcData[leftOff + 2];
            cellSrcData[lPadOff + 3] = cellSrcData[leftOff + 3];
          }
        }
        if (clampRight) {
          const rightOff = dstRowBase + (pad + srcGlyphW - 1) * 4;
          for (let px = 0; px < pad; px++) {
            const rPadOff = dstRowBase + (pad + srcGlyphW + px) * 4;
            cellSrcData[rPadOff] = cellSrcData[rightOff];
            cellSrcData[rPadOff + 1] = cellSrcData[rightOff + 1];
            cellSrcData[rPadOff + 2] = cellSrcData[rightOff + 2];
            cellSrcData[rPadOff + 3] = cellSrcData[rightOff + 3];
          }
        }
      }

      if (clampTop) {
        const topSrcRowBase = pad * paddedRowBytes;
        for (let py = 0; py < pad; py++) {
          const topDstRowBase = py * paddedRowBytes;
          for (let b = 0; b < paddedRowBytes; b++) {
            cellSrcData[topDstRowBase + b] = cellSrcData[topSrcRowBase + b];
          }
        }
      }
      if (clampBottom) {
        const botSrcRowBase = (pad + srcGlyphH - 1) * paddedRowBytes;
        for (let py = 0; py < pad; py++) {
          const botDstRowBase = (pad + srcGlyphH + py) * paddedRowBytes;
          for (let b = 0; b < paddedRowBytes; b++) {
            cellSrcData[botDstRowBase + b] = cellSrcData[botSrcRowBase + b];
          }
        }
      }

      cellSrcCtx.putImageData(cellSrcImg, 0, 0);
      cellDstCtx.clearRect(0, 0, targetGlyphW, targetGlyphH);
      cellDstCtx.drawImage(
        cellSrcCanvas,
        pad,
        pad,
        srcGlyphW,
        srcGlyphH,
        0,
        0,
        targetGlyphW,
        targetGlyphH
      );
      dstCtx.drawImage(cellDstCanvas, baseDstX, baseDstY);
    }
  }

  return await createImageBitmap(dstCanvas);
  } finally {
    srcCanvas.width = 0;
    srcCanvas.height = 0;
    dstCanvas.width = 0;
    dstCanvas.height = 0;
    if (cellSrcCanvas) {
      cellSrcCanvas.width = 0;
      cellSrcCanvas.height = 0;
    }
    if (cellDstCanvas) {
      cellDstCanvas.width = 0;
      cellDstCanvas.height = 0;
    }
  }
}

/**
 * Slices tall vertical strip PNG sheets (1440p=18432px, 2160p=27648px, Quicksilver=55296px)
 * into <=3456px ImageBitmap strips so GPU texture limits (e.g. 16384px) never clip or corrupt glyphs,
 * and resizes strips cleanly when a preset lacks a dedicated PNG at the requested resolution.
 */
async function buildSafeFontStrips(
  blob: Blob,
  rawBitmap: ImageBitmap,
  geom: FontAtlasGeometry,
  needsNightTint: boolean,
  targetGlyphW = geom.glyphWidth,
  targetGlyphH = geom.glyphHeight
): Promise<FontAtlasStrip[] | undefined> {
  const needsResize = targetGlyphW !== geom.glyphWidth || targetGlyphH !== geom.glyphHeight;
  if (
    geom.colsInSheet !== geom.pages ||
    (!needsResize && rawBitmap.height <= 4096)
  ) {
    return undefined;
  }

  const strips: FontAtlasStrip[] = [];
  try {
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

      if (needsResize) {
        const resized = await resizeStripBitmap(
          stripBitmap,
          geom.glyphWidth,
          geom.glyphHeight,
          targetGlyphW,
          targetGlyphH,
          geom.pages,
          rows
        );
        if (resized !== stripBitmap) {
          stripBitmap.close();
          stripBitmap = resized;
        }
      }

      strips.push({ startRow, rows, bitmap: stripBitmap });
    }

    return strips;
  } catch (err) {
    for (const s of strips) {
      try {
        s.bitmap.close();
      } catch {
        // ignore
      }
    }
    throw err;
  }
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
  const rawBitmap = await createImageBitmap(blob);
  const imageWidth = rawBitmap.width;
  const imageHeight = rawBitmap.height;
  try {
    const geom = detectFontAtlasGeometry(imageWidth, imageHeight);
    const strips = await buildSafeFontStrips(blob, rawBitmap, geom, false);
    if (strips && strips.length > 0) {
      rawBitmap.close();
    }
    return {
      id: `custom-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      isCustom: true,
      imageBitmap: strips && strips.length > 0 ? null : rawBitmap,
      strips,
      imageWidth,
      imageHeight,
      glyphWidth: geom.glyphWidth,
      glyphHeight: geom.glyphHeight,
      glyphCount: geom.glyphCount,
      pages: geom.pages,
      colorMode: geom.colorMode,
    };
  } catch (err) {
    try {
      rawBitmap.close();
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Synchronous in-memory cache lookup for a previously loaded built-in font.
 * Updates LRU recency when found so recently used fonts stay hot for instant switching.
 */
export function getCachedBuiltInFontAsset(
  preset: FontPresetId,
  firmware: FirmwareType,
  resolution: FontResolution = '1080p',
  variant: FontVariant = 'regular'
): LoadedFontAsset | null {
  const { cacheKey } = buildFontCacheKey(preset, firmware, resolution, variant);
  const cached = resolvedFontCache.get(cacheKey);
  if (!cached) return null;
  touchResolvedFontCache(cacheKey, cached);
  return cached;
}

/**
 * Loads the active SNEAKY_FPV HD PNG font sheet (defaulting to Europa 1080p Regular)
 * for the selected firmware, resolution, and Regular/Night variant, keeping up to
 * MAX_CACHED_FONTS recently loaded fonts buffered in memory.
 */
export async function generateBuiltInFontAsset(
  preset: FontPresetId,
  firmware: FirmwareType,
  resolution: FontResolution = '1080p',
  variant: FontVariant = 'regular'
): Promise<LoadedFontAsset> {
  const {
    cacheKey,
    sheetUrl,
    needsSyntheticNightTint,
    effectiveResolution,
  } = buildFontCacheKey(preset, firmware, resolution, variant);

  const cached = resolvedFontCache.get(cacheKey);
  if (cached) {
    touchResolvedFontCache(cacheKey, cached);
    return cached;
  }

  let pending = pendingFontCache.get(cacheKey);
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
      const rawW = rawBitmap.width;
      const rawH = rawBitmap.height;
      try {
        const geom = detectFontAtlasGeometry(rawW, rawH);
        const targetDims = TARGET_GLYPH_DIMS[effectiveResolution] ?? {
          gw: geom.glyphWidth,
          gh: geom.glyphHeight,
        };
        const isStripSheet = geom.colsInSheet === geom.pages;
        const finalGlyphW = isStripSheet ? targetDims.gw : geom.glyphWidth;
        const finalGlyphH = isStripSheet ? targetDims.gh : geom.glyphHeight;
        const strips = await buildSafeFontStrips(
          blob,
          rawBitmap,
          geom,
          needsSyntheticNightTint,
          finalGlyphW,
          finalGlyphH
        );
        let imageBitmap: ImageBitmap | null = null;
        if (strips && strips.length > 0) {
          rawBitmap.close();
        } else if (needsSyntheticNightTint) {
          imageBitmap = await applyNightVisionTint(rawBitmap);
          if (imageBitmap !== rawBitmap) {
            rawBitmap.close();
          }
        } else {
          imageBitmap = rawBitmap;
        }
        const rawLabel =
          BUILTIN_FONT_PRESETS.find((p) => p.id === preset)?.label ?? 'Europa';
        const cleanLabel = rawLabel.replace(/\s*\(Default\)$/, '');
        const variantSuffix = variant === 'night' ? ' · Night' : '';
        const asset: LoadedFontAsset = {
          id: `${preset}-${effectiveResolution}-${variant}-${firmware}`,
          name: `${cleanLabel} (${effectiveResolution})${variantSuffix}`,
          isCustom: false,
          imageBitmap,
          strips,
          imageWidth: isStripSheet ? finalGlyphW * geom.pages : rawW,
          imageHeight: isStripSheet ? finalGlyphH * geom.rowsInSheet : rawH,
          glyphWidth: finalGlyphW,
          glyphHeight: finalGlyphH,
          glyphCount: geom.glyphCount,
          pages: geom.pages,
          colorMode: geom.colorMode,
        };
        touchResolvedFontCache(cacheKey, asset);
        pendingFontCache.delete(cacheKey);
        return asset;
      } catch (err) {
        try {
          rawBitmap.close();
        } catch {
          // ignore
        }
        throw err;
      }
    })();
    pendingFontCache.set(cacheKey, pending);
  }

  try {
    return await pending;
  } catch (err) {
    pendingFontCache.delete(cacheKey);
    throw err;
  }
}

/**
 * Low-priority sequential background pre-warmer for fonts adjacent to the active preset
 * so fast keyboard/mouse switching stays instant without blocking active playback.
 */
export function prefetchAdjacentBuiltInFonts(
  activePreset: FontPresetId,
  firmware: FirmwareType,
  resolution: FontResolution = '1080p',
  variant: FontVariant = 'regular',
  radius = 2
): () => void {
  const activeIdx = BUILTIN_FONT_PRESETS.findIndex((p) => p.id === activePreset);
  const centerIdx = activeIdx >= 0 ? activeIdx : 0;

  const candidateIds: FontPresetId[] = [];
  const maxStep = Math.min(radius, BUILTIN_FONT_PRESETS.length - 1);
  for (let delta = 1; delta <= maxStep; delta++) {
    const nextIdx = centerIdx + delta;
    if (nextIdx < BUILTIN_FONT_PRESETS.length) {
      candidateIds.push(BUILTIN_FONT_PRESETS[nextIdx].id);
    }
    const prevIdx = centerIdx - delta;
    if (prevIdx >= 0) {
      candidateIds.push(BUILTIN_FONT_PRESETS[prevIdx].id);
    }
  }

  let cancelled = false;
  let timerId: number | null = null;
  let idleId: number | null = null;
  let cursor = 0;

  const scheduleNext = (delayMs: number) => {
    if (cancelled || cursor >= candidateIds.length) return;
    timerId = window.setTimeout(() => {
      timerId = null;
      if (cancelled) return;
      const run = () => {
        idleId = null;
        if (cancelled) return;
        void step();
      };
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(run, { timeout: 600 });
      } else {
        run();
      }
    }, delayMs);
  };

  const step = async () => {
    while (!cancelled && cursor < candidateIds.length) {
      const presetId = candidateIds[cursor++];
      const { cacheKey } = buildFontCacheKey(presetId, firmware, resolution, variant);
      if (resolvedFontCache.has(cacheKey) || pendingFontCache.has(cacheKey)) {
        continue;
      }
      try {
        await generateBuiltInFontAsset(presetId, firmware, resolution, variant);
      } catch {
        // Ignore background prefetch errors
      }
      if (!cancelled && cursor < candidateIds.length) {
        scheduleNext(30);
      }
      return;
    }
  };

  scheduleNext(160);

  return () => {
    cancelled = true;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleId);
      idleId = null;
    }
  };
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
