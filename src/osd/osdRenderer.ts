import {
  buildSrtRenderTokens,
  getSrtTokenDisplayText,
  getSrtTokenSlotKey,
  type SrtRenderToken,
} from '../parsers/srtParser';
import type {
  FirmwareType,
  LoadedFontAsset,
  OsdFrame,
  OsdMask,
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
  srtMaxFieldTexts?: Record<string, string>;
  font: LoadedFontAsset | null;
  firmware: FirmwareType;
  options: OsdOptions;
}

const srtWidthInertiaCache = new WeakMap<object, Map<string, number>>();

type GlyphSurface = HTMLCanvasElement | OffscreenCanvas;

const mipCacheBuckets = new Map<string, Map<string, GlyphSurface>>();
const outlineCacheBuckets = new Map<string, Map<string, GlyphSurface>>();
const MAX_MIP_BUCKETS = 16;
const MAX_OUTLINE_BUCKETS = 8;
let outlineLayerSurface: GlyphSurface | null = null;
const fontEdgeMaskCache = new WeakMap<LoadedFontAsset, Map<string, number>>();
let edgeProbeSurface: GlyphSurface | null = null;

function createScratchSurface(w: number, h: number): GlyphSurface {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function disposeGlyphSurface(surface: GlyphSurface | null | undefined): void {
  if (!surface) return;
  try {
    surface.width = 0;
    surface.height = 0;
  } catch {
    // ignore
  }
}

function disposeMipBucket(bucket: Map<string, GlyphSurface>): void {
  for (const surface of bucket.values()) {
    disposeGlyphSurface(surface);
  }
  bucket.clear();
}

export function clearOsdGlyphMipCache(): void {
  for (const bucket of mipCacheBuckets.values()) {
    disposeMipBucket(bucket);
  }
  mipCacheBuckets.clear();
  for (const bucket of outlineCacheBuckets.values()) {
    disposeMipBucket(bucket);
  }
  outlineCacheBuckets.clear();
  disposeGlyphSurface(outlineLayerSurface);
  outlineLayerSurface = null;
  disposeGlyphSurface(edgeProbeSurface);
  edgeProbeSurface = null;
}

function getOrCreateBucket(
  buckets: Map<string, Map<string, GlyphSurface>>,
  maxBuckets: number,
  cacheKey: string
): Map<string, GlyphSurface> {
  let bucket = buckets.get(cacheKey);
  if (bucket) {
    // Refresh insertion order for LRU
    buckets.delete(cacheKey);
    buckets.set(cacheKey, bucket);
    return bucket;
  }
  if (buckets.size >= maxBuckets) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestBucket = buckets.get(oldestKey);
      buckets.delete(oldestKey);
      if (oldestBucket) {
        disposeMipBucket(oldestBucket);
      }
    }
  }
  bucket = new Map();
  buckets.set(cacheKey, bucket);
  return bucket;
}

function getOrCreateMipBucket(cacheKey: string): Map<string, GlyphSurface> {
  return getOrCreateBucket(mipCacheBuckets, MAX_MIP_BUCKETS, cacheKey);
}

function getOrCreateOutlineBucket(cacheKey: string): Map<string, GlyphSurface> {
  return getOrCreateBucket(outlineCacheBuckets, MAX_OUTLINE_BUCKETS, cacheKey);
}

function parseHexRgb(hex: string | undefined): [number, number, number] {
  if (typeof hex !== 'string') return [0, 0, 0];
  const m = /^#?([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex.trim());
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function edt1d(
  f: Float64Array,
  n: number,
  out: Float64Array,
  v: Int32Array,
  z: Float64Array
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -1e15;
  z[1] = 1e15;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e15;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const d = q - v[k];
    out[q] = f[v[k]] + d * d;
  }
}

let edtGridBuf = new Float64Array(0);
let edtLineInBuf = new Float64Array(0);
let edtLineOutBuf = new Float64Array(0);
let edtVBuf = new Int32Array(0);
let edtZBuf = new Float64Array(0);

function getOutlineCachedGlyph(
  font: LoadedFontAsset,
  smoothGlyph: GlyphSurface,
  slotKey: string,
  targetW: number,
  targetH: number,
  radiusPx: number,
  pad: number,
  rgb: [number, number, number]
): GlyphSurface {
  const cacheKey = `${font.id}:${font.imageWidth}x${font.imageHeight}:${targetW}x${targetH}:r${radiusPx.toFixed(2)}:${rgb[0]},${rgb[1]},${rgb[2]}`;
  const bucket = getOrCreateOutlineBucket(cacheKey);
  const existing = bucket.get(slotKey);
  if (existing) return existing;

  const outW = targetW + pad * 2;
  const outH = targetH + pad * 2;
  const outSurface = createScratchSurface(outW, outH);
  const outCtx = outSurface.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  const srcCtx = smoothGlyph.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;

  if (outCtx && srcCtx) {
    const srcData = srcCtx.getImageData(0, 0, targetW, targetH).data;
    const totalPixels = outW * outH;
    const maxDim = Math.max(outW, outH);

    if (edtGridBuf.length < totalPixels) edtGridBuf = new Float64Array(totalPixels);
    if (edtLineInBuf.length < maxDim) edtLineInBuf = new Float64Array(maxDim);
    if (edtLineOutBuf.length < maxDim) edtLineOutBuf = new Float64Array(maxDim);
    if (edtVBuf.length < maxDim) edtVBuf = new Int32Array(maxDim);
    if (edtZBuf.length < maxDim + 1) edtZBuf = new Float64Array(maxDim + 1);

    edtGridBuf.fill(1e9, 0, totalPixels);

    for (let y = 0; y < targetH; y++) {
      const dstRow = (y + pad) * outW + pad;
      const srcRow = y * targetW;
      for (let x = 0; x < targetW; x++) {
        const a = srcData[(srcRow + x) * 4 + 3];
        if (a >= 252) {
          edtGridBuf[dstRow + x] = 0;
        } else if (a >= 40) {
          const e = 1 - a / 255;
          edtGridBuf[dstRow + x] = e * e;
        }
      }
    }

    for (let x = 0; x < outW; x++) {
      for (let y = 0; y < outH; y++) edtLineInBuf[y] = edtGridBuf[y * outW + x];
      edt1d(edtLineInBuf, outH, edtLineOutBuf, edtVBuf, edtZBuf);
      for (let y = 0; y < outH; y++) edtGridBuf[y * outW + x] = edtLineOutBuf[y];
    }

    for (let y = 0; y < outH; y++) {
      const rowOff = y * outW;
      for (let x = 0; x < outW; x++) edtLineInBuf[x] = edtGridBuf[rowOff + x];
      edt1d(edtLineInBuf, outW, edtLineOutBuf, edtVBuf, edtZBuf);
      for (let x = 0; x < outW; x++) edtGridBuf[rowOff + x] = edtLineOutBuf[x];
    }

    const outImg = outCtx.createImageData(outW, outH);
    const dst = outImg.data;
    const [cr, cg, cb] = rgb;
    const thresh = radiusPx + 0.5;
    for (let i = 0; i < totalPixels; i++) {
      const d = Math.sqrt(edtGridBuf[i]);
      const cov = thresh - d;
      if (cov > 0) {
        const outIdx = i * 4;
        dst[outIdx] = cr;
        dst[outIdx + 1] = cg;
        dst[outIdx + 2] = cb;
        dst[outIdx + 3] = cov >= 1 ? 255 : Math.round(cov * 255);
      }
    }
    outCtx.putImageData(outImg, 0, 0);
  }

  if (bucket.size > 800) {
    disposeMipBucket(bucket);
  }
  bucket.set(slotKey, outSurface);
  return outSurface;
}

function getOutlineLayerContext(
  width: number,
  height: number
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  if (
    !outlineLayerSurface ||
    outlineLayerSurface.width !== width ||
    outlineLayerSurface.height !== height
  ) {
    disposeGlyphSurface(outlineLayerSurface);
    outlineLayerSurface = createScratchSurface(width, height);
  }
  const layerCtx = outlineLayerSurface.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (layerCtx) {
    layerCtx.clearRect(0, 0, width, height);
  }
  return layerCtx;
}

function downsampleGlyphGammaAware(
  srcCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): GlyphSurface | null {
  try {
    const src = srcCtx.getImageData(0, 0, srcW, srcH).data;
    const dstSurface = createScratchSurface(dstW, dstH);
    const dstCtx = dstSurface.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!dstCtx) return null;

    const dstImg = dstCtx.createImageData(dstW, dstH);
    const dst = dstImg.data;
    const scaleX = srcW / dstW;
    const scaleY = srcH / dstH;

    for (let oy = 0; oy < dstH; oy++) {
      const sy0 = oy * scaleY;
      const sy1 = (oy + 1) * scaleY;
      const iy0 = Math.max(0, Math.floor(sy0));
      const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1);

      for (let ox = 0; ox < dstW; ox++) {
        const sx0 = ox * scaleX;
        const sx1 = (ox + 1) * scaleX;
        const ix0 = Math.max(0, Math.floor(sx0));
        const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1);

        let sumW = 0;
        let sumA = 0;
        let sumR2 = 0;
        let sumG2 = 0;
        let sumB2 = 0;

        for (let iy = iy0; iy <= iy1; iy++) {
          const wy = Math.min(sy1, iy + 1) - Math.max(sy0, iy);
          if (wy <= 0) continue;
          const rowOff = iy * srcW;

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

        const outIdx = (oy * dstW + ox) * 4;
        if (sumW <= 0 || sumA <= 0) {
          dst[outIdx] = 0;
          dst[outIdx + 1] = 0;
          dst[outIdx + 2] = 0;
          dst[outIdx + 3] = 0;
        } else {
          const invA = 1 / sumA;
          dst[outIdx] = Math.min(255, Math.round(Math.sqrt(sumR2 * invA)));
          dst[outIdx + 1] = Math.min(255, Math.round(Math.sqrt(sumG2 * invA)));
          dst[outIdx + 2] = Math.min(255, Math.round(Math.sqrt(sumB2 * invA)));
          dst[outIdx + 3] = Math.min(255, Math.round((sumA / sumW) * 255));
        }
      }
    }

    dstCtx.putImageData(dstImg, 0, 0);
    return dstSurface;
  } catch {
    return null;
  }
}

const EDGE_LEFT = 1;
const EDGE_RIGHT = 2;
const EDGE_TOP = 4;
const EDGE_BOTTOM = 8;

function getGlyphEdgeMask(
  font: LoadedFontAsset,
  sourceBitmap: ImageBitmap,
  sx: number,
  sampleSy: number,
  slotKey: string
): number {
  let map = fontEdgeMaskCache.get(font);
  if (!map) {
    map = new Map<string, number>();
    fontEdgeMaskCache.set(font, map);
  }
  const cached = map.get(slotKey);
  if (cached !== undefined) return cached;

  const gw = font.glyphWidth;
  const gh = font.glyphHeight;
  if (!edgeProbeSurface || edgeProbeSurface.width !== gw || edgeProbeSurface.height !== gh) {
    disposeGlyphSurface(edgeProbeSurface);
    edgeProbeSurface = createScratchSurface(gw, gh);
  }
  const pCtx = edgeProbeSurface.getContext('2d', { willReadFrequently: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  let mask = 0;
  if (pCtx && gw > 0 && gh > 0) {
    pCtx.clearRect(0, 0, gw, gh);
    pCtx.imageSmoothingEnabled = false;
    pCtx.drawImage(sourceBitmap, sx, sampleSy, gw, gh, 0, 0, gw, gh);
    const data = pCtx.getImageData(0, 0, gw, gh).data;
    for (let y = 0; y < gh; y++) {
      const rowOff = y * gw;
      if (data[rowOff * 4 + 3] >= 64) mask |= EDGE_LEFT;
      if (data[(rowOff + gw - 1) * 4 + 3] >= 64) mask |= EDGE_RIGHT;
      if ((mask & (EDGE_LEFT | EDGE_RIGHT)) === (EDGE_LEFT | EDGE_RIGHT)) break;
    }
    const topOff = 0;
    const botOff = (gh - 1) * gw;
    for (let x = 0; x < gw; x++) {
      if (data[(topOff + x) * 4 + 3] >= 64) mask |= EDGE_TOP;
      if (data[(botOff + x) * 4 + 3] >= 64) mask |= EDGE_BOTTOM;
      if ((mask & (EDGE_TOP | EDGE_BOTTOM)) === (EDGE_TOP | EDGE_BOTTOM)) break;
    }
  }
  map.set(slotKey, mask);
  return mask;
}

function drawSurfaceEdgeClamped(
  srcSurface: GlyphSurface,
  srcW: number,
  srcH: number,
  dstCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  dstW: number,
  dstH: number,
  clampMask: number
): void {
  if (clampMask === 0) {
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(srcSurface, 0, 0, srcW, srcH, 0, 0, dstW, dstH);
    return;
  }

  const srcCtx = srcSurface.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!srcCtx) {
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(srcSurface, 0, 0, srcW, srcH, 0, 0, dstW, dstH);
    return;
  }

  const pad = 2;
  const paddedW = srcW + pad * 2;
  const paddedH = srcH + pad * 2;
  const paddedSurface = createScratchSurface(paddedW, paddedH);
  try {
    const pCtx = paddedSurface.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!pCtx) {
      dstCtx.imageSmoothingEnabled = true;
      dstCtx.imageSmoothingQuality = 'high';
      dstCtx.drawImage(srcSurface, 0, 0, srcW, srcH, 0, 0, dstW, dstH);
      return;
    }

    const srcData = srcCtx.getImageData(0, 0, srcW, srcH).data;
    const pImg = pCtx.createImageData(paddedW, paddedH);
    const pData = pImg.data;
    const pRowBytes = paddedW * 4;
    const doLeft = (clampMask & EDGE_LEFT) !== 0;
    const doRight = (clampMask & EDGE_RIGHT) !== 0;
    const doTop = (clampMask & EDGE_TOP) !== 0;
    const doBottom = (clampMask & EDGE_BOTTOM) !== 0;

    for (let sy = 0; sy < srcH; sy++) {
      const sRowBase = sy * srcW * 4;
      const dRowBase = (sy + pad) * pRowBytes;
      for (let sx = 0; sx < srcW; sx++) {
        const sOff = sRowBase + sx * 4;
        const dOff = dRowBase + (sx + pad) * 4;
        pData[dOff] = srcData[sOff];
        pData[dOff + 1] = srcData[sOff + 1];
        pData[dOff + 2] = srcData[sOff + 2];
        pData[dOff + 3] = srcData[sOff + 3];
      }
      if (doLeft) {
        const leftOff = dRowBase + pad * 4;
        for (let px = 0; px < pad; px++) {
          const lPad = dRowBase + px * 4;
          pData[lPad] = pData[leftOff];
          pData[lPad + 1] = pData[leftOff + 1];
          pData[lPad + 2] = pData[leftOff + 2];
          pData[lPad + 3] = pData[leftOff + 3];
        }
      }
      if (doRight) {
        const rightOff = dRowBase + (pad + srcW - 1) * 4;
        for (let px = 0; px < pad; px++) {
          const rPad = dRowBase + (pad + srcW + px) * 4;
          pData[rPad] = pData[rightOff];
          pData[rPad + 1] = pData[rightOff + 1];
          pData[rPad + 2] = pData[rightOff + 2];
          pData[rPad + 3] = pData[rightOff + 3];
        }
      }
    }

    if (doTop) {
      const topRowBase = pad * pRowBytes;
      for (let py = 0; py < pad; py++) {
        const topDst = py * pRowBytes;
        for (let b = 0; b < pRowBytes; b++) {
          pData[topDst + b] = pData[topRowBase + b];
        }
      }
    }
    if (doBottom) {
      const botRowBase = (pad + srcH - 1) * pRowBytes;
      for (let py = 0; py < pad; py++) {
        const botDst = (pad + srcH + py) * pRowBytes;
        for (let b = 0; b < pRowBytes; b++) {
          pData[botDst + b] = pData[botRowBase + b];
        }
      }
    }

    pCtx.putImageData(pImg, 0, 0);
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.imageSmoothingQuality = 'high';
    dstCtx.drawImage(paddedSurface, pad, pad, srcW, srcH, 0, 0, dstW, dstH);
  } finally {
    disposeGlyphSurface(paddedSurface);
  }
}

function getSmoothCachedGlyph(
  font: LoadedFontAsset,
  sourceBitmap: ImageBitmap,
  sx: number,
  sy: number,
  slotKey: string,
  targetW: number,
  targetH: number,
  clampMask: number
): GlyphSurface {
  const cacheKey = `${font.id}:${font.imageWidth}x${font.imageHeight}:${targetW}x${targetH}`;
  const bucket = getOrCreateMipBucket(cacheKey);
  const fullSlotKey = clampMask !== 0 ? `${slotKey}:c${clampMask}` : slotKey;

  const existing = bucket.get(fullSlotKey);
  if (existing) return existing;

  let curW = font.glyphWidth;
  let curH = font.glyphHeight;
  let current = createScratchSurface(curW, curH);
  const c0 = current.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (c0) {
    c0.imageSmoothingEnabled = false;
    c0.clearRect(0, 0, curW, curH);
    c0.drawImage(
      sourceBitmap,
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

  if (c0 && targetW < curW && targetH < curH) {
    const gammaDown = downsampleGlyphGammaAware(c0, curW, curH, targetW, targetH);
    if (gammaDown) {
      disposeGlyphSurface(current);
      current = gammaDown;
      curW = targetW;
      curH = targetH;
    }
  }

  while (curW * 0.55 > targetW && curH * 0.55 > targetH && curW > 4 && curH > 4) {
    const nextW = Math.max(targetW, Math.round(curW / 2));
    const nextH = Math.max(targetH, Math.round(curH / 2));
    const next = createScratchSurface(nextW, nextH);
    const cn = next.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (cn) {
      drawSurfaceEdgeClamped(current, curW, curH, cn, nextW, nextH, clampMask);
    }
    disposeGlyphSurface(current);
    current = next;
    curW = nextW;
    curH = nextH;
  }

  if (curW !== targetW || curH !== targetH) {
    const finalSurface = createScratchSurface(targetW, targetH);
    const cf = finalSurface.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (cf) {
      drawSurfaceEdgeClamped(current, curW, curH, cf, targetW, targetH, clampMask);
    }
    disposeGlyphSurface(current);
    current = finalSurface;
  }

  if (bucket.size > 800) {
    disposeMipBucket(bucket);
  }
  bucket.set(fullSlotKey, current);
  return current;
}

interface PixelRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function buildMaskPixelRects(
  masks: OsdMask[] | undefined,
  canvasWidth: number,
  canvasHeight: number
): PixelRect[] {
  if (!masks || masks.length === 0) return [];
  return masks.map((m) => ({
    x1: m.x * canvasWidth,
    y1: m.y * canvasHeight,
    x2: (m.x + m.width) * canvasWidth,
    y2: (m.y + m.height) * canvasHeight,
  }));
}

function cellTouchesMask(
  dx: number,
  dy: number,
  cellW: number,
  cellH: number,
  maskRects: PixelRect[]
): boolean {
  const cx2 = dx + cellW;
  const cy2 = dy + cellH;
  for (let i = 0; i < maskRects.length; i++) {
    const m = maskRects[i];
    if (dx < m.x2 && cx2 > m.x1 && dy < m.y2 && cy2 > m.y1) {
      return true;
    }
  }
  return false;
}

/**
 * Renders an OSD glyph frame and SRT telemetry bar onto a 2D or OffscreenCanvas context.
 * Respects `osdEnabled`, `srtEnabled`, and `masks` across both playback and export.
 */
export function renderOsdAndSrtOverlay({
  ctx,
  canvasWidth,
  canvasHeight,
  osdFrame,
  srtCue,
  srtMaxFieldTexts,
  font,
  firmware,
  options,
}: RenderOverlayParams): void {
  if (canvasWidth <= 0 || canvasHeight <= 0) return;

  // 1. Render OSD Character Grid (when OSD toggle is ON and frame+font exist)
  if (options.osdEnabled && osdFrame && font) {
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

    const maskRects = buildMaskPixelRects(options.masks, canvasWidth, canvasHeight);

    const outlineThickness =
      typeof options.osdOutlineThickness === 'number' && Number.isFinite(options.osdOutlineThickness)
        ? Math.max(1, Math.min(15, options.osdOutlineThickness))
        : 3;
    const outlineOpacity =
      typeof options.osdOutlineOpacity === 'number' && Number.isFinite(options.osdOutlineOpacity)
        ? Math.max(0, Math.min(1, options.osdOutlineOpacity))
        : 1;
    const outlineActive = Boolean(options.osdOutlineEnabled) && outlineOpacity > 0;
    const outlineRadiusPx = outlineActive ? Math.max(0.5, outlineThickness * heightScale) : 0;
    const outlinePad = outlineActive ? Math.ceil(outlineRadiusPx) + 1 : 0;
    const outlineRgb = outlineActive ? parseHexRgb(options.osdOutlineColor) : ([0, 0, 0] as [number, number, number]);

    // Snap grid lines to exact integer pixel coordinates so adjacent multi-tile glyphs
    // (e.g. satellite/GPS icons, horizon bars) meet flush with zero subpixel alpha seams.
    const snappedColX: number[] = new Array(cols + 1);
    for (let c = 0; c <= cols; c++) {
      snappedColX[c] = Math.round(originX + c * cellW);
    }
    const snappedRowY: number[] = new Array(rows + 1);
    for (let r = 0; r <= rows; r++) {
      snappedRowY[r] = Math.round(originY + r * cellH);
    }

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    interface PlacedCell {
      r: number;
      c: number;
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
      sx: number;
      sampleSy: number;
      sourceBitmap: ImageBitmap;
      slotKey: string;
      edgeMask: number;
      smoothGlyph: GlyphSurface | null;
    }

    const placedCells: PlacedCell[] = [];
    const placedGrid: Array<PlacedCell | null> = new Array(rows * cols).fill(null);

    const cells = osdFrame.cells;
    for (let r = 0; r < rows; r++) {
      const rowOffset = r * cols;
      const dy = snappedRowY[r];
      const drawH = Math.max(1, snappedRowY[r + 1] - dy);
      for (let c = 0; c < cols; c++) {
        const rawCode = cells[rowOffset + c];
        if (rawCode === 0 || (rawCode & 0xff) === 32) continue;

        const dx = snappedColX[c];
        const drawW = Math.max(1, snappedColX[c + 1] - dx);
        if (maskRects.length > 0 && cellTouchesMask(dx, dy, drawW, drawH, maskRects)) {
          continue;
        }

        const { glyphIndex, colorPage } = mapGlyphForFirmware(rawCode, firmware, font);

        let sx = 0;
        let sy = 0;
        let sRow = glyphIndex;
        if (sheetCols > 1) {
          const sCol = glyphIndex % sheetCols;
          sRow = Math.floor(glyphIndex / sheetCols);
          sx = (sCol + colorPage * sheetCols) * font.glyphWidth;
          sy = sRow * font.glyphHeight;
        } else {
          sx = colorPage * font.glyphWidth;
          sy = glyphIndex * font.glyphHeight;
        }

        if (sx + font.glyphWidth > font.imageWidth || sy + font.glyphHeight > font.imageHeight) {
          continue;
        }

        let sourceBitmap: ImageBitmap | null = font.imageBitmap;
        let sampleSy = sy;
        if (font.strips && font.strips.length > 0 && sheetCols === 1) {
          const strip = font.strips[Math.floor(sRow / 32)];
          if (strip && sRow >= strip.startRow && sRow < strip.startRow + strip.rows) {
            sourceBitmap = strip.bitmap;
            sampleSy = (sRow - strip.startRow) * font.glyphHeight;
          }
        }
        if (!sourceBitmap) continue;

        const slotKey = `${sx},${sy}`;
        const edgeMask = getGlyphEdgeMask(font, sourceBitmap, sx, sampleSy, slotKey);
        const placed: PlacedCell = {
          r,
          c,
          dx,
          dy,
          drawW,
          drawH,
          sx,
          sampleSy,
          sourceBitmap,
          slotKey,
          edgeMask,
          smoothGlyph: null,
        };
        placedCells.push(placed);
        placedGrid[rowOffset + c] = placed;
      }
    }

    const pendingGlyphs: Array<{
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
      slotKey: string;
      smoothGlyph: GlyphSurface;
    }> = [];

    for (let i = 0; i < placedCells.length; i++) {
      const cell = placedCells[i];
      let clampMask = 0;
      if (cell.edgeMask !== 0) {
        if ((cell.edgeMask & EDGE_LEFT) !== 0 && cell.c > 0) {
          const left = placedGrid[cell.r * cols + (cell.c - 1)];
          if (left && (left.edgeMask & EDGE_RIGHT) !== 0) clampMask |= EDGE_LEFT;
        }
        if ((cell.edgeMask & EDGE_RIGHT) !== 0 && cell.c + 1 < cols) {
          const right = placedGrid[cell.r * cols + (cell.c + 1)];
          if (right && (right.edgeMask & EDGE_LEFT) !== 0) clampMask |= EDGE_RIGHT;
        }
        if ((cell.edgeMask & EDGE_TOP) !== 0 && cell.r > 0) {
          const top = placedGrid[(cell.r - 1) * cols + cell.c];
          if (top && (top.edgeMask & EDGE_BOTTOM) !== 0) clampMask |= EDGE_TOP;
        }
        if ((cell.edgeMask & EDGE_BOTTOM) !== 0 && cell.r + 1 < rows) {
          const bottom = placedGrid[(cell.r + 1) * cols + cell.c];
          if (bottom && (bottom.edgeMask & EDGE_TOP) !== 0) clampMask |= EDGE_BOTTOM;
        }
      }

      const fullSlotKey = clampMask !== 0 ? `${cell.slotKey}:c${clampMask}` : cell.slotKey;
      const smoothGlyph = getSmoothCachedGlyph(
        font,
        cell.sourceBitmap,
        cell.sx,
        cell.sampleSy,
        cell.slotKey,
        cell.drawW,
        cell.drawH,
        clampMask
      );
      pendingGlyphs.push({
        dx: cell.dx,
        dy: cell.dy,
        drawW: cell.drawW,
        drawH: cell.drawH,
        slotKey: fullSlotKey,
        smoothGlyph,
      });
    }

    // Pass 1: Draw outlines strictly BEHIND all glyphs (composite via scratch layer when opacity < 1 to avoid overlap seams)
    if (outlineActive && pendingGlyphs.length > 0) {
      const useCompositeLayer = outlineOpacity < 0.999;
      const layerCtx = useCompositeLayer ? getOutlineLayerContext(canvasWidth, canvasHeight) : null;
      const targetOutlineCtx = layerCtx ?? ctx;

      if (layerCtx) {
        layerCtx.save();
        layerCtx.imageSmoothingEnabled = false;
      } else if (outlineOpacity < 1) {
        ctx.globalAlpha = outlineOpacity;
      }

      for (let i = 0; i < pendingGlyphs.length; i++) {
        const item = pendingGlyphs[i];
        const outlineGlyph = getOutlineCachedGlyph(
          font,
          item.smoothGlyph,
          item.slotKey,
          item.drawW,
          item.drawH,
          outlineRadiusPx,
          outlinePad,
          outlineRgb
        );
        targetOutlineCtx.drawImage(
          outlineGlyph,
          item.dx - outlinePad,
          item.dy - outlinePad,
          item.drawW + outlinePad * 2,
          item.drawH + outlinePad * 2
        );
      }

      if (layerCtx && outlineLayerSurface) {
        layerCtx.restore();
        ctx.globalAlpha = outlineOpacity;
        ctx.drawImage(outlineLayerSurface, 0, 0);
      }
      ctx.globalAlpha = 1;
    }

    // Pass 2: Draw crisp OSD glyphs cleanly on top at exact 1:1 integer pixel bounds
    for (let i = 0; i < pendingGlyphs.length; i++) {
      const item = pendingGlyphs[i];
      ctx.drawImage(item.smoothGlyph, item.dx, item.dy, item.drawW, item.drawH);
    }
    ctx.restore();
  }

  // 2. Render SRT Telemetry Bar (if SRT toggle is ON and active cue exists)
  if (options.srtEnabled && srtCue) {
    const tokens = buildSrtRenderTokens(srtCue, options.hiddenSrtFields, options.srtFieldOrder);
    if (tokens.length === 0) return;

    const basePx = Math.round((canvasHeight / 1080) * 20 * (options.srtScale || 1));
    let fontSize = Math.max(11, Math.min(48, basePx));

    ctx.save();
    const setFontForSize = (fs: number) => {
      ctx.font = `600 ${fs}px "JetBrains Mono", ui-monospace, monospace`;
    };
    setFontForSize(fontSize);

    // Compute natural width; if wider than canvas margin, scale down proportionally so nothing overflows
    const maxBoxW = Math.max(120, canvasWidth - 28);
    const srtMargin =
      typeof options.srtMargin === 'number' && Number.isFinite(options.srtMargin)
        ? options.srtMargin
        : 28;
    const surfaceKey: object = ctx.canvas ?? ctx;
    let inertiaRatios = srtWidthInertiaCache.get(surfaceKey);
    if (!inertiaRatios) {
      inertiaRatios = new Map<string, number>();
      srtWidthInertiaCache.set(surfaceKey, inertiaRatios);
    }

    let layout = measureSrtTokensLayout(
      ctx,
      tokens,
      fontSize,
      srtMargin,
      srtMaxFieldTexts,
      inertiaRatios
    );
    if (layout.boxW > maxBoxW && layout.boxW > 0) {
      const shrink = Math.max(0.55, maxBoxW / layout.boxW);
      fontSize = Math.max(10, Math.floor(fontSize * shrink));
      setFontForSize(fontSize);
      layout = measureSrtTokensLayout(
        ctx,
        tokens,
        fontSize,
        srtMargin,
        srtMaxFieldTexts,
        inertiaRatios
      );
    }

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';

    const boxW = Math.min(maxBoxW, layout.boxW);
    const boxH = layout.boxH;
    const centerX = canvasWidth / 2;
    const rawEdgeMargin =
      typeof options.srtEdgeMargin === 'number' && Number.isFinite(options.srtEdgeMargin)
        ? Math.max(0, Math.min(200, options.srtEdgeMargin))
        : 12;
    const edgeGapPx = Math.round(rawEdgeMargin * (canvasHeight / 1080));
    const minCy = boxH / 2;
    const maxCy = Math.max(minCy, canvasHeight - boxH / 2);
    const rawCy =
      options.srtPosition === 'top'
        ? edgeGapPx + boxH / 2
        : canvasHeight - edgeGapPx - boxH / 2;
    const cy = Math.max(minCy, Math.min(maxCy, rawCy));

    // Background pill container
    const bgOpacity =
      typeof options.srtBgOpacity === 'number' && Number.isFinite(options.srtBgOpacity)
        ? Math.max(0, Math.min(1, options.srtBgOpacity))
        : 0.72;
    if (bgOpacity > 0.001) {
      ctx.fillStyle = `rgba(11, 13, 16, ${bgOpacity.toFixed(3)})`;
      roundRect(ctx, centerX - boxW / 2, cy - boxH / 2, boxW, boxH, 6);
      ctx.fill();
    }

    let cursorX = centerX - layout.contentW / 2;
    const strokeW = Math.max(1.8, fontSize * 0.14);

    for (let i = 0; i < layout.items.length; i++) {
      const item = layout.items[i];
      drawSrtToken(ctx, item, cursorX, cy, fontSize, strokeW);
      cursorX += item.width + (i + 1 < layout.items.length ? layout.tokenGap : 0);
    }

    ctx.restore();
  }
}

interface MeasuredToken {
  token: SrtRenderToken;
  width: number;
  iconW: number;
  iconGap: number;
  text: string;
}

function measureSrtTokensLayout(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  tokens: SrtRenderToken[],
  fontSize: number,
  srtMargin: number,
  srtMaxFieldTexts?: Record<string, string>,
  inertiaRatios?: Map<string, number>
): {
  items: MeasuredToken[];
  contentW: number;
  tokenGap: number;
  boxW: number;
  boxH: number;
} {
  const tokenGap = Math.max(2, Math.round((fontSize / 20) * srtMargin));
  const iconGap = Math.round(fontSize * 0.28);
  const items: MeasuredToken[] = [];

  const measureWithInertia = (token: SrtRenderToken, liveText: string): number => {
    const slotKey = getSrtTokenSlotKey(token);
    const liveW = ctx.measureText(liveText).width;
    const maxSample = srtMaxFieldTexts?.[slotKey];
    const maxSampleW = maxSample ? ctx.measureText(maxSample).width : 0;
    const prevRatio = inertiaRatios?.get(slotKey) ?? 0;
    const nextRatio = Math.max(prevRatio, liveW / fontSize, maxSampleW / fontSize);
    if (inertiaRatios && nextRatio > prevRatio) {
      inertiaRatios.set(slotKey, nextRatio);
    }
    return Math.max(liveW, maxSampleW, prevRatio * fontSize);
  };

  for (const token of tokens) {
    switch (token.kind) {
      case 'signal': {
        const barW = Math.max(3, Math.round(fontSize * 0.22));
        const barGap = Math.max(2, Math.round(fontSize * 0.12));
        const meterW = 4 * barW + 3 * barGap;
        items.push({ token, width: meterW, iconW: meterW, iconGap: 0, text: '' });
        break;
      }
      case 'ch': {
        const iconW = Math.round(fontSize * 0.96);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'flighttime': {
        const iconW = Math.round(fontSize * 0.96);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'delay': {
        const iconW = Math.round(fontSize * 1.04);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'bitrate': {
        const iconW = Math.round(fontSize * 0.92);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'distance': {
        const iconW = Math.round(fontSize * 0.88);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'gbat':
      case 'sbat': {
        const iconW = Math.round(fontSize * 1.48);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'airtemp':
      case 'gndtemp': {
        const iconW = Math.round(fontSize * 1.48);
        const textW = measureWithInertia(token, token.value);
        items.push({
          token,
          width: iconW + iconGap + textW,
          iconW,
          iconGap,
          text: token.value,
        });
        break;
      }
      case 'field': {
        const text = getSrtTokenDisplayText(token);
        const textW = measureWithInertia(token, text);
        items.push({ token, width: textW, iconW: 0, iconGap: 0, text });
        break;
      }
      case 'raw': {
        const textW = measureWithInertia(token, token.text);
        items.push({ token, width: textW, iconW: 0, iconGap: 0, text: token.text });
        break;
      }
    }
  }

  let contentW = 0;
  for (let i = 0; i < items.length; i++) {
    contentW += items[i].width;
    if (i + 1 < items.length) contentW += tokenGap;
  }

  const padX = Math.round(fontSize * 0.72);
  const padY = Math.round(fontSize * 0.42);
  const boxH = Math.round(fontSize * 1.0 + padY * 2);

  return {
    items,
    contentW,
    tokenGap,
    boxW: contentW + padX * 2,
    boxH,
  };
}

function drawOutlinedText(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  strokeW: number,
  color = '#F8FAFC'
): void {
  ctx.lineWidth = strokeW;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function drawSrtToken(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  item: MeasuredToken,
  x: number,
  cy: number,
  fontSize: number,
  strokeW: number
): void {
  const { token, iconW, iconGap, text } = item;

  if (token.kind === 'signal') {
    drawSignalBarsIcon(ctx, x, cy, fontSize, token.level);
    return;
  }

  if (token.kind === 'ch') {
    drawAntennaIcon(ctx, x, cy, iconW);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'flighttime') {
    drawStopwatchIcon(ctx, x, cy, iconW);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'delay') {
    drawBouncingWaveIcon(ctx, x, cy, iconW);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'bitrate') {
    drawUpDownArrowsIcon(ctx, x, cy, iconW);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'distance') {
    drawHomePinIcon(ctx, x, cy, iconW);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'gbat') {
    drawStackedGogglesBatteryIcon(ctx, x, cy, iconW, fontSize);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'sbat') {
    drawStackedDroneBatteryIcon(ctx, x, cy, iconW, fontSize);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'airtemp') {
    drawAirTempIcon(ctx, x, cy, iconW, fontSize);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  if (token.kind === 'gndtemp') {
    drawGndTempIcon(ctx, x, cy, iconW, fontSize);
    drawOutlinedText(ctx, text, x + iconW + iconGap, cy, strokeW);
    return;
  }

  drawOutlinedText(ctx, text, x, cy, strokeW);
}

/** Radio antenna icon for CH */
function drawAntennaIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  size: number
): void {
  const cx = x + size / 2;
  const topY = cy - size * 0.24;
  const botY = cy + size * 0.48;
  const lw = Math.max(1.3, size * 0.1);

  ctx.save();
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.fillStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineWidth = pass === 'halo' ? lw * 1.95 : lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Vertical mast + small tripod legs
    ctx.beginPath();
    ctx.moveTo(cx, topY);
    ctx.lineTo(cx, botY);
    ctx.moveTo(cx - size * 0.2, botY);
    ctx.lineTo(cx + size * 0.2, botY);
    ctx.stroke();

    // Top emitter dot
    ctx.beginPath();
    ctx.arc(cx, topY, Math.max(1.3, size * 0.09), 0, Math.PI * 2);
    ctx.fill();

    // Inner & outer radio wave arcs on left & right sides
    for (const rScale of [0.22, 0.4]) {
      const r = size * rScale;
      ctx.beginPath();
      ctx.arc(cx, topY, r, -Math.PI * 0.28, Math.PI * 0.28, false);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, topY, r, Math.PI * 0.72, Math.PI * 1.28, false);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Bouncing / reflected wave icon for Delay */
function drawBouncingWaveIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  size: number
): void {
  const leftX = x + size * 0.1;
  const bounceX = x + size * 0.48;
  const rightX = x + size * 0.9;
  const floorY = cy + size * 0.36;
  const topY = cy - size * 0.34;
  const midY = cy - size * 0.08;
  const lw = Math.max(1.3, size * 0.095);

  ctx.save();
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineWidth = pass === 'halo' ? lw * 1.95 : lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Reflecting surface baseline
    ctx.beginPath();
    ctx.moveTo(leftX, floorY);
    ctx.lineTo(rightX, floorY);
    ctx.stroke();

    // Incoming sinusoidal wave dropping to bounce point, then reflecting upward with arrowhead
    ctx.beginPath();
    ctx.moveTo(leftX + size * 0.02, topY + size * 0.06);
    ctx.quadraticCurveTo(x + size * 0.28, topY - size * 0.08, bounceX, floorY - lw * 0.4);
    ctx.quadraticCurveTo(x + size * 0.68, topY + size * 0.04, rightX - size * 0.02, midY);
    ctx.stroke();

    // Small arrowhead at reflected wave tip
    const ax = rightX - size * 0.02;
    const ay = midY;
    const hs = size * 0.14;
    ctx.beginPath();
    ctx.moveTo(ax - hs * 0.95, ay - hs * 0.35);
    ctx.lineTo(ax, ay);
    ctx.lineTo(ax - hs * 0.35, ay + hs * 0.95);
    ctx.stroke();
  }
  ctx.restore();
}

/** Dual up/down transfer arrows icon for Bitrate */
function drawUpDownArrowsIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  size: number
): void {
  const upX = x + size * 0.3;
  const downX = x + size * 0.7;
  const topY = cy - size * 0.38;
  const botY = cy + size * 0.38;
  const head = size * 0.17;
  const lw = Math.max(1.3, size * 0.105);

  ctx.save();
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineWidth = pass === 'halo' ? lw * 1.95 : lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Up arrow (left)
    ctx.beginPath();
    ctx.moveTo(upX, botY);
    ctx.lineTo(upX, topY);
    ctx.moveTo(upX - head, topY + head);
    ctx.lineTo(upX, topY);
    ctx.lineTo(upX + head, topY + head);
    ctx.stroke();

    // Down arrow (right)
    ctx.beginPath();
    ctx.moveTo(downX, topY);
    ctx.lineTo(downX, botY);
    ctx.moveTo(downX - head, botY - head);
    ctx.lineTo(downX, botY);
    ctx.lineTo(downX + head, botY - head);
    ctx.stroke();
  }
  ctx.restore();
}

/** Stopwatch icon for FlightTime */
function drawStopwatchIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  size: number
): void {
  const cx = x + size / 2;
  const r = size * 0.36;
  const clockY = cy + size * 0.08;
  const lw = Math.max(1.4, size * 0.1);

  ctx.save();
  // Dark halo then crisp white stroke
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.fillStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineWidth = pass === 'halo' ? lw * 1.9 : lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Top crown button + neck
    ctx.beginPath();
    ctx.moveTo(cx - size * 0.13, clockY - r - size * 0.16);
    ctx.lineTo(cx + size * 0.13, clockY - r - size * 0.16);
    ctx.moveTo(cx, clockY - r - size * 0.15);
    ctx.lineTo(cx, clockY - r);
    // Side pusher
    ctx.moveTo(cx + r * 0.72, clockY - r * 0.72);
    ctx.lineTo(cx + r * 1.02, clockY - r * 1.02);
    ctx.stroke();

    // Main circular face
    ctx.beginPath();
    ctx.arc(cx, clockY, r, 0, Math.PI * 2);
    ctx.stroke();

    // Hands
    ctx.beginPath();
    ctx.moveTo(cx, clockY);
    ctx.lineTo(cx, clockY - r * 0.56);
    ctx.moveTo(cx, clockY);
    ctx.lineTo(cx + r * 0.45, clockY + r * 0.14);
    ctx.stroke();
  }
  ctx.restore();
}

/** Map pin with embedded "H" (Home) for Distance */
function drawHomePinIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  size: number
): void {
  const cx = x + size / 2;
  const topY = cy - size * 0.56;
  const botY = cy + size * 0.56;
  const r = size * 0.42;
  const circleCy = topY + r;

  ctx.save();
  const buildPinPath = () => {
    ctx.beginPath();
    ctx.arc(cx, circleCy, r, Math.PI * 0.84, Math.PI * 0.16, false);
    ctx.quadraticCurveTo(cx + r * 0.55, botY - size * 0.25, cx, botY);
    ctx.quadraticCurveTo(cx - r * 0.55, botY - size * 0.25, cx - r * Math.cos(Math.PI * 0.16), circleCy + r * Math.sin(Math.PI * 0.16));
    ctx.closePath();
  };

  ctx.lineWidth = Math.max(2, size * 0.18);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
  buildPinPath();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  buildPinPath();
  ctx.fill();

  // Crisp "H" inside the pin head
  ctx.fillStyle = '#0B0D10';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${Math.max(7, Math.round(size * 0.52))}px "Plus Jakarta Sans", ui-sans-serif, sans-serif`;
  ctx.fillText('H', cx, circleCy + 0.5);
  ctx.restore();
}

/** Crisp zig-zag lightning bolt glyph for GBat and SBat/VBat */
function drawLightningBoltIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number
): void {
  const traceBolt = () => {
    ctx.beginPath();
    ctx.moveTo(cx + w * 0.14, cy - h * 0.5);
    ctx.lineTo(cx - w * 0.42, cy + h * 0.06);
    ctx.lineTo(cx - w * 0.02, cy + h * 0.06);
    ctx.lineTo(cx - w * 0.18, cy + h * 0.5);
    ctx.lineTo(cx + w * 0.42, cy - h * 0.06);
    ctx.lineTo(cx + w * 0.02, cy - h * 0.06);
    ctx.closePath();
  };

  ctx.save();
  ctx.lineWidth = Math.max(1.8, h * 0.14);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
  traceBolt();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  traceBolt();
  ctx.fill();
  ctx.restore();
}

/** FPV Goggles + Lightning Bolt icon (for GBat) */
function drawStackedGogglesBatteryIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  iconW: number,
  fontSize: number
): void {
  const gw = iconW * 0.58;
  const gh = fontSize * 0.56;
  const gx = x + iconW * 0.02;
  const gy = cy - gh / 2;
  const gCx = gx + gw / 2;

  ctx.save();
  const traceGoggles = () => {
    ctx.beginPath();
    ctx.moveTo(gx + 2, gy);
    ctx.lineTo(gx + gw - 2, gy);
    ctx.quadraticCurveTo(gx + gw, gy, gx + gw, gy + 2);
    ctx.lineTo(gx + gw, gy + gh - 2);
    ctx.quadraticCurveTo(gx + gw, gy + gh, gx + gw - 2, gy + gh);
    ctx.lineTo(gCx + gw * 0.16, gy + gh);
    ctx.lineTo(gCx, gy + gh * 0.68);
    ctx.lineTo(gCx - gw * 0.16, gy + gh);
    ctx.lineTo(gx + 2, gy + gh);
    ctx.quadraticCurveTo(gx, gy + gh, gx, gy + gh - 2);
    ctx.lineTo(gx, gy + 2);
    ctx.quadraticCurveTo(gx, gy, gx + 2, gy);
    ctx.closePath();
  };

  ctx.lineWidth = Math.max(2, fontSize * 0.13);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
  traceGoggles();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  traceGoggles();
  ctx.fill();

  // Left & right lens cutouts inside visor
  ctx.fillStyle = '#0B0D10';
  const lensW = gw * 0.28;
  const lensH = gh * 0.42;
  roundRect(ctx, gx + gw * 0.13, gy + gh * 0.24, lensW, lensH, 1.2);
  ctx.fill();
  roundRect(ctx, gx + gw * 0.59, gy + gh * 0.24, lensW, lensH, 1.2);
  ctx.fill();
  ctx.restore();

  drawLightningBoltIcon(ctx, x + iconW * 0.81, cy, iconW * 0.32, fontSize * 0.96);
}

/** Quadcopter Drone + Lightning Bolt icon (for SBat / VBat) */
function drawStackedDroneBatteryIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  iconW: number,
  fontSize: number
): void {
  const cx = x + iconW * 0.31;
  const spanX = iconW * 0.22;
  const spanY = fontSize * 0.24;
  const propR = Math.max(2, fontSize * 0.14);

  ctx.save();
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.fillStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineWidth =
      pass === 'halo' ? Math.max(2.6, fontSize * 0.16) : Math.max(1.3, fontSize * 0.085);
    ctx.lineCap = 'round';

    // X arms
    ctx.beginPath();
    ctx.moveTo(cx - spanX, cy - spanY);
    ctx.lineTo(cx + spanX, cy + spanY);
    ctx.moveTo(cx + spanX, cy - spanY);
    ctx.lineTo(cx - spanX, cy + spanY);
    ctx.stroke();

    // Prop circles at 4 arm tips
    const tips: Array<[number, number]> = [
      [cx - spanX, cy - spanY],
      [cx + spanX, cy - spanY],
      [cx - spanX, cy + spanY],
      [cx + spanX, cy + spanY],
    ];
    for (const [tx, ty] of tips) {
      ctx.beginPath();
      ctx.arc(tx, ty, propR, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Center fuselage pod
    const bodyW = Math.max(3, fontSize * 0.22);
    const bodyH = Math.max(4, fontSize * 0.3);
    roundRect(ctx, cx - bodyW / 2, cy - bodyH / 2, bodyW, bodyH, 1.5);
    ctx.fill();
  }
  ctx.restore();

  drawLightningBoltIcon(ctx, x + iconW * 0.81, cy, iconW * 0.32, fontSize * 0.96);
}

/** Vertical thermometer glyph shared by AirTemp and GndTemp */
function drawThermometerIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  cx: number,
  cy: number,
  h: number
): void {
  const topY = cy - h * 0.44;
  const bulbCy = cy + h * 0.28;
  const bulbR = Math.max(2.1, h * 0.19);
  const stemLw = Math.max(1.5, h * 0.14);
  const tickLen = Math.max(1.8, h * 0.14);

  ctx.save();
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.fillStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Vertical tube
    ctx.lineWidth = pass === 'halo' ? stemLw + Math.max(1.6, h * 0.14) : stemLw;
    ctx.beginPath();
    ctx.moveTo(cx, topY);
    ctx.lineTo(cx, bulbCy);
    ctx.stroke();

    // Bottom bulb
    ctx.beginPath();
    ctx.arc(cx, bulbCy, pass === 'halo' ? bulbR + Math.max(0.9, h * 0.08) : bulbR, 0, Math.PI * 2);
    ctx.fill();

    // Two subtle scale tick marks on the right
    const tickLw = Math.max(1, h * 0.075);
    ctx.lineWidth = pass === 'halo' ? tickLw * 2 : tickLw;
    ctx.beginPath();
    ctx.moveTo(cx + stemLw * 0.7, cy - h * 0.26);
    ctx.lineTo(cx + stemLw * 0.7 + tickLen, cy - h * 0.26);
    ctx.moveTo(cx + stemLw * 0.7, cy - h * 0.06);
    ctx.lineTo(cx + stemLw * 0.7 + tickLen, cy - h * 0.06);
    ctx.stroke();
  }
  ctx.restore();
}

/** Air/wind flow icon on left + thermometer on right (for AirTemp) */
function drawAirTempIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  iconW: number,
  fontSize: number
): void {
  const windLeft = x + iconW * 0.04;
  const windRight = x + iconW * 0.54;
  const curlR = Math.max(1.8, fontSize * 0.14);
  const lw = Math.max(1.25, fontSize * 0.095);

  ctx.save();
  for (const pass of ['halo', 'fg'] as const) {
    ctx.strokeStyle = pass === 'halo' ? 'rgba(0,0,0,0.9)' : '#F8FAFC';
    ctx.lineWidth = pass === 'halo' ? lw * 1.95 : lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Top streamline curling upward
    const yTop = cy - fontSize * 0.23;
    ctx.beginPath();
    ctx.moveTo(windLeft, yTop);
    ctx.lineTo(windRight - curlR * 0.6, yTop);
    ctx.arc(windRight - curlR * 0.6, yTop - curlR, curlR, Math.PI * 0.5, -Math.PI * 0.9, true);
    ctx.stroke();

    // Middle streamline
    ctx.beginPath();
    ctx.moveTo(windLeft + iconW * 0.05, cy);
    ctx.lineTo(windRight + iconW * 0.04, cy);
    ctx.stroke();

    // Bottom streamline curling downward
    const yBot = cy + fontSize * 0.23;
    ctx.beginPath();
    ctx.moveTo(windLeft, yBot);
    ctx.lineTo(windRight - curlR * 1.2, yBot);
    ctx.arc(windRight - curlR * 1.2, yBot + curlR, curlR, -Math.PI * 0.5, Math.PI * 0.9, false);
    ctx.stroke();
  }
  ctx.restore();

  drawThermometerIcon(ctx, x + iconW * 0.8, cy, fontSize * 0.98);
}

/** FPV Goggles icon on left + thermometer on right (for GndTemp) */
function drawGndTempIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  iconW: number,
  fontSize: number
): void {
  const gw = iconW * 0.58;
  const gh = fontSize * 0.56;
  const gx = x + iconW * 0.02;
  const gy = cy - gh / 2;
  const gCx = gx + gw / 2;

  ctx.save();
  const traceGoggles = () => {
    ctx.beginPath();
    ctx.moveTo(gx + 2, gy);
    ctx.lineTo(gx + gw - 2, gy);
    ctx.quadraticCurveTo(gx + gw, gy, gx + gw, gy + 2);
    ctx.lineTo(gx + gw, gy + gh - 2);
    ctx.quadraticCurveTo(gx + gw, gy + gh, gx + gw - 2, gy + gh);
    ctx.lineTo(gCx + gw * 0.16, gy + gh);
    ctx.lineTo(gCx, gy + gh * 0.68);
    ctx.lineTo(gCx - gw * 0.16, gy + gh);
    ctx.lineTo(gx + 2, gy + gh);
    ctx.quadraticCurveTo(gx, gy + gh, gx, gy + gh - 2);
    ctx.lineTo(gx, gy + 2);
    ctx.quadraticCurveTo(gx, gy, gx + 2, gy);
    ctx.closePath();
  };

  ctx.lineWidth = Math.max(2, fontSize * 0.13);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
  traceGoggles();
  ctx.stroke();

  ctx.fillStyle = '#F8FAFC';
  traceGoggles();
  ctx.fill();

  ctx.fillStyle = '#0B0D10';
  const lensW = gw * 0.28;
  const lensH = gh * 0.42;
  roundRect(ctx, gx + gw * 0.13, gy + gh * 0.24, lensW, lensH, 1.2);
  ctx.fill();
  roundRect(ctx, gx + gw * 0.59, gy + gh * 0.24, lensW, lensH, 1.2);
  ctx.fill();
  ctx.restore();

  drawThermometerIcon(ctx, x + iconW * 0.81, cy, fontSize * 0.98);
}

function drawSignalBarsIcon(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  cy: number,
  fontSize: number,
  level: number
): void {
  const barCount = 4;
  const barW = Math.max(2.5, Math.round(fontSize * 0.22));
  const barGap = Math.max(1.5, Math.round(fontSize * 0.12));
  const maxBarH = Math.round(fontSize * 0.95);
  const minBarH = Math.max(4, Math.round(maxBarH * 0.28));
  const barBottomY = cy + maxBarH * 0.44;
  const activeColor = level >= 3 ? '#4ADE80' : level === 2 ? '#FBBF24' : '#EF4444';

  for (let i = 0; i < barCount; i++) {
    const barH = Math.round(minBarH + ((maxBarH - minBarH) * i) / (barCount - 1));
    const bx = Math.round(x + i * (barW + barGap));
    const by = Math.round(barBottomY - barH);
    const isLit = i < level;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    roundRect(ctx, bx - 1, by - 1, barW + 2, barH + 2, 1.5);
    ctx.fill();

    ctx.fillStyle = isLit ? activeColor : 'rgba(255, 255, 255, 0.22)';
    roundRect(ctx, bx, by, barW, barH, 1);
    ctx.fill();
  }
}

export function hasSrtFieldIcon(fieldName: string): boolean {
  const key = fieldName.toLowerCase();
  return (
    key === 'signal' ||
    key === 'ch' ||
    key === 'flighttime' ||
    key === 'delay' ||
    key === 'bitrate' ||
    key === 'distance' ||
    key === 'gbat' ||
    key === 'sbat' ||
    key === 'vbat' ||
    key === 'airtemp' ||
    key === 'gndtemp' ||
    key === 'gtemp'
  );
}

/**
 * Draws the exact renderer icon for a given SRT field name onto a small UI preview canvas.
 */
export function drawSrtFieldPreviewIcon(
  ctx: CanvasRenderingContext2D,
  fieldName: string,
  width: number,
  height: number
): void {
  ctx.clearRect(0, 0, width, height);
  const key = fieldName.toLowerCase();
  const fontSize = Math.round(height * 0.62);
  const cy = height / 2;

  if (key === 'signal') {
    const barW = Math.max(2.5, Math.round(fontSize * 0.22));
    const barGap = Math.max(1.5, Math.round(fontSize * 0.12));
    const meterW = 4 * barW + 3 * barGap;
    drawSignalBarsIcon(ctx, (width - meterW) / 2, cy, fontSize, 4);
  } else if (key === 'ch') {
    const iconW = Math.round(fontSize * 0.96);
    drawAntennaIcon(ctx, (width - iconW) / 2, cy, iconW);
  } else if (key === 'flighttime') {
    const iconW = Math.round(fontSize * 0.96);
    drawStopwatchIcon(ctx, (width - iconW) / 2, cy, iconW);
  } else if (key === 'delay') {
    const iconW = Math.round(fontSize * 1.04);
    drawBouncingWaveIcon(ctx, (width - iconW) / 2, cy, iconW);
  } else if (key === 'bitrate') {
    const iconW = Math.round(fontSize * 0.92);
    drawUpDownArrowsIcon(ctx, (width - iconW) / 2, cy, iconW);
  } else if (key === 'distance') {
    const iconW = Math.round(fontSize * 0.88);
    drawHomePinIcon(ctx, (width - iconW) / 2, cy, iconW);
  } else if (key === 'gbat') {
    const iconW = Math.round(fontSize * 1.48);
    drawStackedGogglesBatteryIcon(ctx, (width - iconW) / 2, cy, iconW, fontSize);
  } else if (key === 'sbat' || key === 'vbat') {
    const iconW = Math.round(fontSize * 1.48);
    drawStackedDroneBatteryIcon(ctx, (width - iconW) / 2, cy, iconW, fontSize);
  } else if (key === 'airtemp') {
    const iconW = Math.round(fontSize * 1.48);
    drawAirTempIcon(ctx, (width - iconW) / 2, cy, iconW, fontSize);
  } else if (key === 'gndtemp' || key === 'gtemp') {
    const iconW = Math.round(fontSize * 1.48);
    drawGndTempIcon(ctx, (width - iconW) / 2, cy, iconW, fontSize);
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
