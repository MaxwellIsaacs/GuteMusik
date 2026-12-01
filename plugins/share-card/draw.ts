// Share card drawing: one canvas pass, no filters or blur. Layout helpers are
// pure (measure is injected) so they are testable without a canvas.

import { RGB, darkGradient } from '../../utils/coverColor';

export type CardFormat = 'portrait' | 'square';
export const FORMATS: Record<CardFormat, { w: number; h: number; label: string }> = {
  portrait: { w: 1080, h: 1350, label: '4:5' },
  square: { w: 1080, h: 1080, label: '1:1' },
};

export interface CardData {
  title: string;
  artists: string;
  album: string;
  year?: string;
}

const SERIF = '"Playfair Display", Georgia, serif';
const SANS = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = 'ui-monospace, "SFMono-Regular", "JetBrains Mono", Menlo, monospace';
const ACCENT = '#a78bfa';
/** Brand fallback when the cover colour is unknown. */
export const BRAND_GRADIENT: [string, string] = ['#21183a', '#07060b'];

export const fonts = {
  title: (px: number) => `500 ${px}px ${SERIF}`,
  wordmark: `500 30px ${SERIF}`,
  artists: (px: number) => `400 ${px}px ${SANS}`,
  crumb: (px: number) => `500 ${px}px ${MONO}`,
};

type Measure = (s: string) => number;

/**
 * Greedy word wrap into at most `maxLines`; the last line gets an ellipsis
 * when text is left over. A single word wider than the line is cut too.
 */
export function wrapLines(text: string, maxWidth: number, maxLines: number, measure: Measure): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  let i = 0;
  for (; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (measure(next) <= maxWidth || !cur) {
      cur = next;
      continue;
    }
    lines.push(cur);
    cur = words[i];
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && cur) { lines.push(cur); cur = ''; i = words.length; }
  const leftover = i < words.length;
  const last = lines.length - 1;
  return lines.map((l, k) => (k === last && leftover ? ellipsize(l, maxWidth, measure, true) : ellipsize(l, maxWidth, measure)));
}

/** Trims `s` until `s…` fits. */
export function ellipsize(s: string, maxWidth: number, measure: Measure, force = false): string {
  if (!force && measure(s) <= maxWidth) return s;
  let t = s;
  while (t.length > 0 && measure(`${t}…`) > maxWidth) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

/** The mono crumb: "ALBUM · 2019", uppercased. */
export function crumbText(d: CardData): string {
  return [d.album, d.year].filter(Boolean).join(' · ').toUpperCase();
}

/** Width of `s` drawn one glyph at a time with `spacing` px between glyphs. */
export function spacedWidth(s: string, spacing: number, measure: Measure): number {
  if (!s) return 0;
  return measure(s) + spacing * (s.length - 1);
}

function fillSpaced(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, spacing: number): void {
  // Canvas letterSpacing is not in every WebKitGTK; place glyphs by hand.
  let cx = x;
  for (const ch of s) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface DrawOptions {
  format: CardFormat;
  data: CardData;
  /** Loaded with CORS; null draws the type-only card. */
  cover: CanvasImageSource | null;
  rgb: RGB | null;
}

/** Draws the whole card onto a canvas already sized to FORMATS[format]. */
export function drawCard(ctx: CanvasRenderingContext2D, { format, data, cover, rgb }: DrawOptions): void {
  const { w, h } = FORMATS[format];
  const [top, bottom] = rgb ? darkGradient(rgb) : BRAND_GRADIENT;
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, top);
  bg.addColorStop(1, bottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const measureWith = (font: string): Measure => s => { ctx.font = font; return ctx.measureText(s).width; };
  const centred = (s: string, y: number) => { ctx.fillText(s, (w - ctx.measureText(s).width) / 2, y); };
  const pad = 96;
  const textW = w - pad * 2;

  let y: number;
  let titlePx: number;
  let titleLines: string[];
  if (cover) {
    const size = format === 'portrait' ? 820 : 600;
    const cx = (w - size) / 2;
    const cy = format === 'portrait' ? 100 : 84;
    ctx.save();
    roundRect(ctx, cx, cy, size, size, 20);
    ctx.clip();
    ctx.drawImage(cover, cx, cy, size, size);
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 2;
    roundRect(ctx, cx, cy, size, size, 20);
    ctx.stroke();
    titlePx = format === 'portrait' ? 68 : 56;
    titleLines = wrapLines(data.title, textW, format === 'portrait' ? 2 : 1, measureWith(fonts.title(titlePx)));
    y = cy + size + titlePx + 28;
  } else {
    // Type-only: the title is the picture.
    titlePx = format === 'portrait' ? 124 : 108;
    titleLines = wrapLines(data.title, textW, 4, measureWith(fonts.title(titlePx)));
    const block = titleLines.length * titlePx * 1.08 + 140;
    y = Math.max(220, (h - block) / 2 + titlePx * 0.6);
    ctx.fillStyle = ACCENT;
    ctx.fillRect((w - 56) / 2, y - titlePx - 40, 56, 3);
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = fonts.title(titlePx);
  for (const line of titleLines) {
    centred(line, y);
    y += titlePx * 1.08;
  }

  const artistPx = cover ? 32 : 40;
  ctx.font = fonts.artists(artistPx);
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  y += cover ? 4 : 16;
  const artistsLine = ellipsize(data.artists, textW, measureWith(fonts.artists(artistPx)));
  ctx.font = fonts.artists(artistPx);
  centred(artistsLine, y);

  const crumb = crumbText(data);
  if (crumb) {
    const px = 22, spacing = px * 0.2;
    const m = measureWith(fonts.crumb(px));
    let s = crumb;
    while (s.length > 1 && spacedWidth(s, spacing, m) > textW) s = s.slice(0, -2) + '…';
    ctx.font = fonts.crumb(px);
    ctx.fillStyle = 'rgba(255,255,255,0.38)';
    y += 56;
    fillSpaced(ctx, s, (w - spacedWidth(s, spacing, m)) / 2, y, spacing);
  }

  // Wordmark: small purple dot + GuteMusik, bottom centre.
  ctx.font = fonts.wordmark;
  const mark = 'GuteMusik';
  const mw = ctx.measureText(mark).width;
  const my = h - 52;
  const mx = (w - mw - 18) / 2;
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.arc(mx + 4, my - 9, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.fillText(mark, mx + 18, my);
}

export const cardFileName = (d: CardData, format: CardFormat): string =>
  `gutemusik-${(d.title || 'card').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'card'}-${FORMATS[format].label.replace(':', 'x')}.png`;
