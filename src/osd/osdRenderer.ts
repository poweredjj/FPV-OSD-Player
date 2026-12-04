import { extractSrtSignalAndText } from '../parsers/srtParser';
import type {
  FirmwareType,
  LoadedFontAsset,
  OsdFrame,
  OsdOptions,
  SrtCue,
} from '../types/osd';
import { mapGlyphForFirmware } from './fontEngine';

export interface RenderOverlayParams {
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  canvasWidth: number;
  canvasHeight: number;
  osdFrame: OsdFrame | null;
  srtCue: SrtCue | null;
  font: LoadedFontAsset | null;
  firmware: FirmwareType;
  options: OsdOptions;
}

type GlyphSurface = HTMLCanvasElement | OffscreenCanvas;

interface GlyphMipCache {
  key: string;
  glyphs: Map<string, GlyphSurface>;
}

let activeMipCache: GlyphMipCache = { key: '', glyphs: new Map() };

function createScratchSurface(w: number, h: number): GlyphSurface {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Generates an antialiased, neighbor-isolated glyph canvas using progressive 2x step-down
 * mipmapping whenever downscaling HD (1080p / 1440p / 2160p) font sheets onto smaller viewports.
 */
function getSmoothCachedGlyph(
  font: LoadedFontAsset,
  sx: number,
  sy: number,
  targetW: number,
  targetH: number
): GlyphSurface {
  const cacheKey = `${font.id}:${font.imageWidth}x${font.imageHeight}:${targetW}x${targetH}`;
  if (activeMipCache.key !== cacheKey) {
    activeMipCache = { key: cacheKey, glyphs: new Map() };
  }

  const slotKey = `${sx},${sy}`;
  const existing = activeMipCache.glyphs.get(slotKey);
  if (existing) return existing;

  // Step 1: Isolate single glyph onto its own surface so bilinear filtering never bleeds adjacent atlas rows
  let curW = font.glyphWidth;
  let curH = font.glyphHeight;
  let current = createScratchSurface(curW, curH);
  const c0 = current.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (c0) {
    c0.clearRect(0, 0, curW, curH);
    c0.drawImage(
      font.imageBitmap,
      sx,
      sy,
      font.glyphWidth,
      font.glyphHeight,
      0,
      0,
      curW,
      curH
    );
  }

  // Step 2: Progressive 2x halving pass (multisampled downsampling) when shrinking > 1.7x
  while (curW * 0.55 > targetW && curH * 0.55 > targetH && curW > 4 && curH > 4) {
    const nextW = Math.max(targetW, Math.round(curW / 2));
    const nextH = Math.max(targetH, Math.round(curH / 2));
    const next = createScratchSurface(nextW, nextH);
    const cn = next.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (cn) {
      cn.imageSmoothingEnabled = true;
      cn.imageSmoothingQuality = 'high';
      cn.drawImage(current, 0, 0, curW, curH, 0, 0, nextW, nextH);
    }
    current = next;
    curW = nextW;
    curH = nextH;
  }

  // Step 3: Final high-quality resample onto exact target cell size
  if (curW !== targetW || curH !== targetH) {
    const finalSurface = createScratchSurface(targetW, targetH);
    const cf = finalSurface.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (cf) {
      cf.imageSmoothingEnabled = true;
      cf.imageSmoothingQuality = 'high';
      cf.drawImage(current, 0, 0, curW, curH, 0, 0, targetW, targetH);
    }
    current = finalSurface;
  }

  if (activeMipCache.glyphs.size > 1500) {
    activeMipCache.glyphs.clear();
  }
  activeMipCache.glyphs.set(slotKey, current);
  return current;
}

/**
 * Renders an OSD glyph frame and SRT telemetry bar onto a 2D or OffscreenCanvas context.
 * Shared identically between real-time playback and GPU-accelerated video export.
 */
export function renderOsdAndSrtOverlay({
  ctx,
  canvasWidth,
  canvasHeight,
  osdFrame,
  srtCue,
  font,
  firmware,
  options,
}: RenderOverlayParams): void {
  if (canvasWidth <= 0 || canvasHeight <= 0) return;

  // 1. Render OSD Character Grid
  if (osdFrame && font) {
    const cols = osdFrame.cols;
    const rows = osdFrame.rows;
    const sheetCols = Math.max(1, Math.floor(font.imageWidth / (font.glyphWidth * font.pages)));

    const naturalGridW = cols * font.glyphWidth;
    const naturalGridH = rows * font.glyphHeight;

    const scaleX = canvasWidth / naturalGridW;
    const scaleY = canvasHeight / naturalGridH;
    const uniformScale = Math.min(scaleX, scaleY);

    const drawGridW = naturalGridW * uniformScale;
    const drawGridH = naturalGridH * uniformScale;

    const heightScale = canvasHeight / 1080;
    const originX = (canvasWidth - drawGridW) / 2 + options.offsetX * heightScale;
    const originY = (canvasHeight - drawGridH) / 2 + options.offsetY * heightScale;

    const cellW = font.glyphWidth * uniformScale;
    const cellH = font.glyphHeight * uniformScale;
    const targetCellW = Math.max(1, Math.round(cellW));
    const targetCellH = Math.max(1, Math.round(cellH));

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const cells = osdFrame.cells;
    for (let r = 0; r < rows; r++) {
      const rowOffset = r * cols;
      const dy = originY + r * cellH;
      for (let c = 0; c < cols; c++) {
        const rawCode = cells[rowOffset + c];
        if (rawCode === 0 || (rawCode & 0xff) === 32) continue;

        const { glyphIndex, colorPage } = mapGlyphForFirmware(rawCode, firmware, font);

        let sx = 0;
        let sy = 0;
        if (sheetCols > 1) {
          const sCol = glyphIndex % sheetCols;
          const sRow = Math.floor(glyphIndex / sheetCols);
          sx = (sCol + colorPage * sheetCols) * font.glyphWidth;
          sy = sRow * font.glyphHeight;
        } else {
          sx = colorPage * font.glyphWidth;
          sy = glyphIndex * font.glyphHeight;
        }

        if (sx + font.glyphWidth > font.imageWidth || sy + font.glyphHeight > font.imageHeight) {
          continue;
        }

        const dx = originX + c * cellW;
        const smoothGlyph = getSmoothCachedGlyph(font, sx, sy, targetCellW, targetCellH);
        ctx.drawImage(smoothGlyph, dx, dy, cellW, cellH);
      }
    }
    ctx.restore();
  }

  // 2. Render SRT Telemetry Bar (if enabled and active cue exists)
  if (options.srtEnabled && srtCue) {
    const { signalLevel, text } = extractSrtSignalAndText(srtCue, options.hiddenSrtFields);
    if (signalLevel === null && !text) return;

    const basePx = Math.round((canvasHeight / 1080) * 20 * (options.srtScale || 1));
    const fontSize = Math.max(12, Math.min(48, basePx));
    ctx.save();
    ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textBaseline = 'middle';

    const padX = Math.round(fontSize * 0.75);
    const padY = Math.round(fontSize * 0.45);
    const boxH = fontSize + padY * 2;
    const maxContentW = Math.max(64, canvasWidth - 32 - padX * 2);

    const topMarginY = Math.round(canvasHeight * 0.045);
    const bottomEdgeGap = Math.max(6, Math.round(canvasHeight * 0.008));
    const y =
      options.srtPosition === 'top'
        ? topMarginY
        : canvasHeight - bottomEdgeGap - boxH / 2;
    const centerX = canvasWidth / 2;

    const strokeW = Math.max(2, Math.round(fontSize * 0.15));
    ctx.lineJoin = 'round';

    if (signalLevel !== null) {
      const barCount = 4;
      const barW = Math.max(3, Math.round(fontSize * 0.22));
      const barGap = Math.max(2, Math.round(fontSize * 0.12));
      const meterW = barCount * barW + (barCount - 1) * barGap;
      const maxBarH = Math.round(fontSize * 0.9);
      const minBarH = Math.max(4, Math.round(maxBarH * 0.28));

      const signalLabel = 'Signal';
      const signalLabelW = ctx.measureText(signalLabel).width;
      const labelToBarsGap = Math.round(fontSize * 0.65);
      const signalGroupW = signalLabelW + labelToBarsGap + meterW;
      const groupToTextGap = text ? Math.round(fontSize * 0.75) : 0;
      const rawTextW = text ? ctx.measureText(text).width : 0;
      const availableTextW = Math.max(0, maxContentW - signalGroupW - groupToTextGap);
      const renderedTextW = text ? Math.min(rawTextW, availableTextW) : 0;
      const totalContentW = signalGroupW + (text ? groupToTextGap + renderedTextW : 0);

      const boxW = Math.min(canvasWidth - 32, totalContentW + padX * 2);

      ctx.fillStyle = 'rgba(11, 13, 16, 0.72)';
      roundRect(ctx, centerX - boxW / 2, y - boxH / 2, boxW, boxH, 6);
      ctx.fill();

      const startX = centerX - totalContentW / 2;
      ctx.textAlign = 'left';

      // "Signal" label
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.strokeText(signalLabel, startX, y);
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(signalLabel, startX, y);

      // 4 ascending vertical signal bars (shortest left -> tallest right)
      const barsStartX = startX + signalLabelW + labelToBarsGap;
      const barBottomY = y + maxBarH * 0.44;
      const activeColor =
        signalLevel >= 3 ? '#4ADE80' : signalLevel === 2 ? '#FBBF24' : '#EF4444';

      for (let i = 0; i < barCount; i++) {
        const barH = Math.round(minBarH + ((maxBarH - minBarH) * i) / (barCount - 1));
        const bx = Math.round(barsStartX + i * (barW + barGap));
        const by = Math.round(barBottomY - barH);
        const isLit = i < signalLevel;

        ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
        roundRect(ctx, bx - 1, by - 1, barW + 2, barH + 2, 1.5);
        ctx.fill();

        ctx.fillStyle = isLit ? activeColor : 'rgba(255, 255, 255, 0.22)';
        roundRect(ctx, bx, by, barW, barH, 1);
        ctx.fill();
      }

      if (text && availableTextW > 12) {
        const textX = startX + signalGroupW + groupToTextGap;
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.strokeText(text, textX, y, availableTextW);
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(text, textX, y, availableTextW);
      }
    } else {
      ctx.textAlign = 'center';
      const metrics = ctx.measureText(text);
      const boxW = Math.min(canvasWidth - 32, metrics.width + padX * 2);

      ctx.fillStyle = 'rgba(11, 13, 16, 0.72)';
      roundRect(ctx, centerX - boxW / 2, y - boxH / 2, boxW, boxH, 6);
      ctx.fill();

      ctx.lineWidth = strokeW;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.strokeText(text, centerX, y, maxContentW);

      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(text, centerX, y, maxContentW);
    }

    ctx.restore();
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
