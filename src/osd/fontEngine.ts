import type { FirmwareType, FontPresetId, LoadedFontAsset } from '../types/osd';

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
    id: 'ascent-p1',
    label: 'BetaFPV P1 / Ascent Clean (Default)',
    description: 'Tuned spacing and crisp stroke for ArtLynk / Ascent',
  },
  {
    id: 'auto-walksnail-avatar',
    label: 'Auto (Walksnail Avatar)',
    description: 'Matches 1080p (36×54) or 720p (24×36) automatically',
  },
  {
    id: 'walksnail-1080p',
    label: 'Walksnail Avatar 1080p (36×54)',
    description: 'Crisp HD 4-color outlined Avatar font sheet',
  },
  {
    id: 'walksnail-720p',
    label: 'Walksnail Avatar 720p (24×36)',
    description: 'Compact 720p Walksnail Avatar glyph grid',
  },
  {
    id: 'betaflight-mono',
    label: 'Classic Betaflight / INAV Mono',
    description: 'High-contrast white-on-black monochrome glyphs',
  },
];

export const FIRMWARE_LABELS: Record<FirmwareType, string> = {
  betaflight: 'Betaflight',
  inav: 'INAV',
  ardupilot: 'ArduPilot',
  kiss: 'KISS',
  quicksilver: 'Quicksilver',
};

/**
 * Inspects a loaded PNG font sheet and detects Walksnail/Betaflight/INAV grid dimensions,
 * matching walksnail-osd-tool's slicing rules:
 * - Vertical strips: 24px / 36px / 48px / 72px / 144px wide × (glyphHeight * 256 or 512)
 * - 16-column grids: (16 * glyphWidth) × (16 * glyphHeight) or (16 * glyphWidth) × (32 * glyphHeight)
 */
export function detectFontAtlasGeometry(width: number, height: number): FontAtlasGeometry {
  // Check standard Walksnail vertical strip layouts first (256 or 512 rows)
  for (const glyphCount of [512, 256]) {
    if (height % glyphCount === 0) {
      const gh = height / glyphCount;
      // Standard Walksnail aspect ratio is 2:3 (24x36 or 36x54) or square-ish
      const expectedGw = Math.round((gh * 2) / 3);
      if (width === expectedGw) {
        return {
          glyphWidth: expectedGw,
          glyphHeight: gh,
          colsInSheet: 1,
          rowsInSheet: glyphCount,
          glyphCount,
          pages: 1,
          colorMode: 'mono',
        };
      }
      if (width === expectedGw * 2) {
        return {
          glyphWidth: expectedGw,
          glyphHeight: gh,
          colsInSheet: 2,
          rowsInSheet: glyphCount,
          glyphCount,
          pages: 2,
          colorMode: '2-color',
        };
      }
      if (width === expectedGw * 4) {
        return {
          glyphWidth: expectedGw,
          glyphHeight: gh,
          colsInSheet: 4,
          rowsInSheet: glyphCount,
          glyphCount,
          pages: 4,
          colorMode: '4-color',
        };
      }
      // Generic 1-column strip (e.g. 24x36, 36x54, 18x27, etc.)
      if (width <= 128 && gh >= 12 && gh <= 108) {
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

  // Check 16-column grid layouts (MCM / Sneaky / Betaflight Configurator PNG export)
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
 * Generates crisp, production-quality built-in Walksnail Avatar / Betaflight / INAV / ArduPilot / KISS / Quicksilver
 * font sheets locally in an offscreen canvas so the app works offline and on Vercel with zero external asset failures.
 */
export async function generateBuiltInFontAsset(
  preset: FontPresetId,
  firmware: FirmwareType,
  videoHeight = 1080
): Promise<LoadedFontAsset> {
  const resolvedPreset: FontPresetId =
    preset === 'auto-walksnail-avatar'
      ? videoHeight > 0 && videoHeight <= 800
        ? 'walksnail-720p'
        : 'walksnail-1080p'
      : preset;

  const is720 = resolvedPreset === 'walksnail-720p';
  const gw = is720 ? 24 : 36;
  const gh = is720 ? 36 : 54;
  const colsInSheet = 16;
  const rowsInSheet = 32; // 512 glyphs (supports 2-page Betaflight 4.x / INAV extended symbols)
  const canvas = document.createElement('canvas');
  canvas.width = gw * colsInSheet;
  canvas.height = gh * rowsInSheet;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const isMono = resolvedPreset === 'betaflight-mono';
  const isAscent = resolvedPreset === 'ascent-p1';
  const accentFill = isMono
    ? '#FFFFFF'
    : firmware === 'inav'
      ? '#38BDF8'
      : firmware === 'ardupilot'
        ? '#34D399'
        : firmware === 'kiss'
          ? '#FBBF24'
          : firmware === 'quicksilver'
            ? '#A7F3D0'
            : isAscent
              ? '#FDE68A'
              : '#F59E0B';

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

    if (code === 0 || code === 32) {
      // Blank / transparent cell
      continue;
    }

    // Printable ASCII characters (33..126) + extended ASCII page (+256)
    const baseCode = code & 0xff;
    if (baseCode >= 33 && baseCode <= 126) {
      const ch = String.fromCharCode(baseCode);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      ctx.strokeText(ch, cx, cy + 1);
      ctx.fillStyle = code >= 256 && !isMono ? accentFill : '#FFFFFF';
      ctx.fillText(ch, cx, cy + 1);
      continue;
    }

    // Common FPV Telemetry Glyphs across Betaflight / INAV / ArduPilot / KISS / Quicksilver
    drawFpvGlyph(ctx, code, x0, y0, gw, gh, isMono ? '#FFFFFF' : accentFill, firmware);
  }

  const imageBitmap = await createImageBitmap(canvas);
  const presetLabel =
    BUILTIN_FONT_PRESETS.find((p) => p.id === resolvedPreset)?.label ?? 'Walksnail Avatar';

  return {
    id: `${resolvedPreset}-${firmware}`,
    name: `${presetLabel} (${FIRMWARE_LABELS[firmware]})`,
    isCustom: false,
    imageBitmap,
    imageWidth: canvas.width,
    imageHeight: canvas.height,
    glyphWidth: gw,
    glyphHeight: gh,
    glyphCount: 512,
    pages: 1,
    colorMode: isMono ? 'mono' : '4-color',
  };
}

function drawFpvGlyph(
  ctx: CanvasRenderingContext2D,
  code: number,
  x: number,
  y: number,
  gw: number,
  gh: number,
  accent: string,
  firmware: FirmwareType
): void {
  const cx = x + gw / 2;
  const cy = y + gh / 2;
  const padX = gw * 0.16;
  const padY = gh * 0.2;
  const base = code & 0xff;

  ctx.save();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
  ctx.lineWidth = Math.max(2, Math.round(gw * 0.12));

  // Battery outline icons (0x90..0x96 common Betaflight/Walksnail slots)
  if (base >= 0x90 && base <= 0x96) {
    const level = Math.max(0, Math.min(1, 1 - (base - 0x90) / 6));
    const bw = gw - padX * 2;
    const bh = gh * 0.56;
    const bx = x + padX;
    const by = cy - bh / 2;
    // Tip
    ctx.fillStyle = '#000000';
    ctx.fillRect(cx - bw * 0.22, by - gh * 0.08, bw * 0.44, gh * 0.08);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(cx - bw * 0.16, by - gh * 0.06, bw * 0.32, gh * 0.06);
    // Body
    ctx.strokeRect(bx, by, bw, bh);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1.5, gw * 0.08);
    ctx.strokeRect(bx, by, bw, bh);
    // Charge fill
    const fillH = Math.max(0, (bh - 6) * level);
    ctx.fillStyle = level < 0.25 ? '#EF4444' : level < 0.5 ? '#F59E0B' : '#22C55E';
    ctx.fillRect(bx + 3, by + bh - 3 - fillH, bw - 6, fillH);
    ctx.restore();
    return;
  }

  // RSSI / Signal antenna icon (0x01)
  if (base === 0x01 || base === 0xa0) {
    ctx.fillStyle = accent;
    const bars = 4;
    const bw = (gw - padX * 2) / (bars * 1.4);
    for (let b = 0; b < bars; b++) {
      const h = (gh * 0.55 * (b + 1)) / bars;
      const bx = x + padX + b * bw * 1.4;
      const by = cy + gh * 0.27 - h;
      ctx.strokeRect(bx, by, bw, h);
      ctx.fillRect(bx, by, bw, h);
    }
    ctx.restore();
    return;
  }

  // Crosshair / Center reticle (0x72 / 0x04 / 0x10)
  if (base === 0x72 || base === 0x04 || base === 0x10) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(3, gw * 0.16);
    ctx.beginPath();
    ctx.moveTo(cx - gw * 0.32, cy);
    ctx.lineTo(cx + gw * 0.32, cy);
    ctx.moveTo(cx, cy - gh * 0.22);
    ctx.lineTo(cx, cy + gh * 0.22);
    ctx.stroke();

    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1.5, gw * 0.08);
    ctx.beginPath();
    ctx.moveTo(cx - gw * 0.32, cy);
    ctx.lineTo(cx + gw * 0.32, cy);
    ctx.moveTo(cx, cy - gh * 0.22);
    ctx.lineTo(cx, cy + gh * 0.22);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Directional home arrows (0x60..0x6F)
  if (base >= 0x60 && base <= 0x6f) {
    const angle = ((base - 0x60) / 16) * Math.PI * 2 - Math.PI / 2;
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const r = Math.min(gw, gh) * 0.34;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.72, r * 0.75);
    ctx.lineTo(0, r * 0.35);
    ctx.lineTo(-r * 0.72, r * 0.75);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.restore();
    return;
  }

  // Horizon bars (0x80..0x89)
  if (base >= 0x80 && base <= 0x89) {
    const offset = ((base - 0x84) / 5) * (gh * 0.32);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(3, gw * 0.14);
    ctx.beginPath();
    ctx.moveTo(x + 2, cy + offset);
    ctx.lineTo(x + gw - 2, cy + offset);
    ctx.stroke();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1.5, gw * 0.07);
    ctx.beginPath();
    ctx.moveTo(x + 2, cy + offset);
    ctx.lineTo(x + gw - 2, cy + offset);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Degree / Altitude / Timer / Unit symbols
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
    0x70: '✈',
    0x71: '⌖',
    0x7f: '█',
  };

  const label =
    unitSymbolMap[base] ??
    (firmware === 'ardupilot' && base === 0x12
      ? 'H'
      : firmware === 'inav' && base === 0x1b
        ? '⌖'
        : null);

  if (label) {
    ctx.font = `700 ${Math.round(gh * 0.54)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText(label, cx, cy);
    ctx.fillStyle = accent;
    ctx.fillText(label, cx, cy);
  } else {
    // Fallback crisp glyph marker for unmapped custom symbols
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.strokeRect(cx - gw * 0.14, cy - gh * 0.1, gw * 0.28, gh * 0.2);
    ctx.fillRect(cx - gw * 0.14, cy - gh * 0.1, gw * 0.28, gh * 0.2);
  }

  ctx.restore();
}

/**
 * Maps a raw OSD cell character index to the sheet's glyph index according to the active firmware profile.
 */
export function mapGlyphForFirmware(
  rawCode: number,
  firmware: FirmwareType,
  font: LoadedFontAsset
): { glyphIndex: number; colorPage: number } {
  // Handle Betaflight 4.5 / Walksnail color attributes if encoded in upper bits (bits 10..11)
  const colorPage = font.pages > 1 ? (rawCode >> 10) % font.pages : 0;
  let glyphIndex = rawCode & 0x01ff;

  if (firmware === 'inav') {
    // INAV supports 512 glyphs seamlessly via bit 8
    glyphIndex = rawCode & 0x01ff;
  } else if (firmware === 'ardupilot') {
    // ArduPilot uses standard 256 + extended MSP symbols
    glyphIndex = rawCode & 0x01ff;
  } else if (firmware === 'kiss' || firmware === 'quicksilver') {
    // KISS & Quicksilver primarily use 0..255 ASCII + basic unit symbols
    glyphIndex = rawCode & 0x00ff;
  }

  if (glyphIndex >= font.glyphCount) {
    glyphIndex = glyphIndex & 0x00ff;
  }

  return { glyphIndex, colorPage };
}
