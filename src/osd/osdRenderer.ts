import { formatVisibleSrtText } from '../parsers/srtParser';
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

    // Compute natural OSD pixel span vs target canvas resolution
    const naturalGridW = cols * font.glyphWidth;
    const naturalGridH = rows * font.glyphHeight;

    // Fit cleanly inside canvas while preserving glyph aspect ratio
    const scaleX = canvasWidth / naturalGridW;
    const scaleY = canvasHeight / naturalGridH;
    const uniformScale = Math.min(scaleX, scaleY);

    const drawGridW = naturalGridW * uniformScale;
    const drawGridH = naturalGridH * uniformScale;

    // Base centered origin + user horizontal/vertical pixel offsets (scaled proportionally to target height)
    const heightScale = canvasHeight / 1080;
    const originX = (canvasWidth - drawGridW) / 2 + options.offsetX * heightScale;
    const originY = (canvasHeight - drawGridH) / 2 + options.offsetY * heightScale;

    const cellW = font.glyphWidth * uniformScale;
    const cellH = font.glyphHeight * uniformScale;

    // Keep pixel-sharp edges when integer/near-integer scaling, smooth only when heavily upscaling
    ctx.imageSmoothingEnabled = uniformScale > 1.4;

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
        ctx.drawImage(
          font.imageBitmap,
          sx,
          sy,
          font.glyphWidth,
          font.glyphHeight,
          dx,
          dy,
          cellW,
          cellH
        );
      }
    }
  }

  // 2. Render SRT Telemetry Bar (if enabled and active cue exists)
  if (options.srtEnabled && srtCue) {
    const visibleText = formatVisibleSrtText(srtCue, options.hiddenSrtFields);
    if (!visibleText) return;

    const basePx = Math.round((canvasHeight / 1080) * 20 * (options.srtScale || 1));
    const fontSize = Math.max(12, Math.min(48, basePx));
    ctx.save();
    ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const marginY = Math.round(canvasHeight * 0.045);
    const y = options.srtPosition === 'top' ? marginY : canvasHeight - marginY;
    const x = canvasWidth / 2;

    const metrics = ctx.measureText(visibleText);
    const padX = Math.round(fontSize * 0.75);
    const padY = Math.round(fontSize * 0.45);
    const boxW = Math.min(canvasWidth - 32, metrics.width + padX * 2);
    const boxH = fontSize + padY * 2;

    // Subtle dark scrim behind SRT telemetry for guaranteed contrast on bright sky
    ctx.fillStyle = 'rgba(11, 13, 16, 0.72)';
    roundRect(ctx, x - boxW / 2, y - boxH / 2, boxW, boxH, 6);
    ctx.fill();

    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.15));
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.strokeText(visibleText, x, y, canvasWidth - 48);

    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(visibleText, x, y, canvasWidth - 48);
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
