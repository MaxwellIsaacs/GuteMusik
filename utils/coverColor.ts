// Cover colour maths, shared by the Colors and Share Card plugins. Pure: no DOM.

export type RGB = [number, number, number];
export interface HSL { h: number; s: number; l: number }

/** RGB 0-255 → HSL with h in [0, 360), s and l in [0, 1]. */
export function rgbToHsl(r: number, g: number, b: number): HSL {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s: Math.min(1, s), l };
}

/** HSL (h degrees, s/l 0-1) → RGB 0-255. */
export function hslToRgb(h: number, s: number, l: number): RGB {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb: [number, number, number];
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = l - c / 2;
  return rgb.map(v => Math.round((v + m) * 255)) as RGB;
}

export const toHex = ([r, g, b]: RGB): string =>
  '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/** policy: lightness outside this band is "near-black" / "near-white" (borders, letterboxing, paper). */
export const NEAR_BLACK = 0.08;
export const NEAR_WHITE = 0.94;
/** policy: a pixel votes for a hue from this saturation. */
const CHROMA_MIN_S = 0.2;
/** policy: below this share of chromatic weight the cover is grey/black/white. */
const CHROMA_MIN_SHARE = 0.12;
const HUE_BINS = 24;

/**
 * Dominant colour of an RGBA pixel buffer (`width*height*4`), e.g. a 16×16
 * downsample. Near-black and near-white pixels (frames, borders, blank
 * paper) are ignored; chromatic pixels vote into 24 hue bins (area, plus a
 * little for chroma); the winning bin and its neighbours are averaged. A mostly grey
 * cover returns its mean grey; an all-black/white one its mean. Null when
 * no pixel is opaque.
 */
export function dominantColor(px: ArrayLike<number>, width: number, height: number): RGB | null {
  const bins = Array.from({ length: HUE_BINS }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let chromaW = 0, counted = 0;
  let mr = 0, mg = 0, mb = 0;      // mean of mid-lightness pixels
  let ar = 0, ag = 0, ab = 0, all = 0; // mean of every opaque pixel
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (px[o + 3] < 128) continue;
    const r = px[o], g = px[o + 1], b = px[o + 2];
    ar += r; ag += g; ab += b; all++;
    const { h, s, l } = rgbToHsl(r, g, b);
    if (l < NEAR_BLACK || l > NEAR_WHITE) continue;
    counted++;
    mr += r; mg += g; mb += b;
    if (s < CHROMA_MIN_S) continue;
    // Area first, with a mild preference for vivid pixels.
    const w = 0.5 + 0.5 * s * (1 - Math.abs(2 * l - 1));
    const bin = bins[Math.floor(h / (360 / HUE_BINS)) % HUE_BINS];
    bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w;
    chromaW += w;
  }
  if (all === 0) return null;
  if (counted === 0) return [Math.round(ar / all), Math.round(ag / all), Math.round(ab / all)];
  if (chromaW / counted < CHROMA_MIN_SHARE) return [Math.round(mr / counted), Math.round(mg / counted), Math.round(mb / counted)];
  let best = 0;
  for (let i = 1; i < HUE_BINS; i++) if (bins[i].w > bins[best].w) best = i;
  let w = 0, r = 0, g = 0, b = 0;
  for (const d of [-1, 0, 1]) {
    const bin = bins[(best + d + HUE_BINS) % HUE_BINS];
    // Neighbours only pull the average when they are at least half the peak.
    if (d !== 0 && bin.w < bins[best].w / 2) continue;
    w += bin.w; r += bin.r; g += bin.g; b += bin.b;
  }
  return [Math.round(r / w), Math.round(g / w), Math.round(b / w)];
}

// ─── Buckets ────────────────────────────────────────────────────────

export type HueBucket = number | 'mono';

export const HUE_BUCKETS: { id: number; label: string; hue: number }[] = [
  'Red', 'Orange', 'Yellow', 'Lime', 'Green', 'Teal', 'Cyan', 'Azure', 'Blue', 'Violet', 'Magenta', 'Rose',
].map((label, id) => ({ id, label, hue: id * 30 }));

export const MONO_LABEL = 'Greys';

/** policy: below this saturation, or outside this lightness band, a colour reads as grey/black/white. */
export const MONO_MAX_S = 0.15;
export const MONO_MIN_L = 0.1;
export const MONO_MAX_L = 0.92;

/** 12 hue buckets of 30° centred on 0°, 30°, ... or 'mono' for greys/blacks/whites. */
export function bucketOf(rgb: RGB): HueBucket {
  const { h, s, l } = rgbToHsl(...rgb);
  if (s < MONO_MAX_S || l < MONO_MIN_L || l > MONO_MAX_L) return 'mono';
  return Math.floor(((h + 15) % 360) / 30);
}

/** Counts per bucket: index 0-11 hues, then `mono`. */
export function bucketCounts(colors: Iterable<RGB>): { hues: number[]; mono: number } {
  const hues = new Array(12).fill(0);
  let mono = 0;
  for (const c of colors) {
    const b = bucketOf(c);
    if (b === 'mono') mono++; else hues[b]++;
  }
  return { hues, mono };
}

/** Orders a bucket's items: vivid first (saturation, then lightness); greys light to dark. */
export function sortByColor<T>(items: readonly T[], rgbOf: (t: T) => RGB, bucket: HueBucket): T[] {
  const keyed = items.map(t => ({ t, hsl: rgbToHsl(...rgbOf(t)) }));
  keyed.sort(bucket === 'mono'
    ? (a, b) => b.hsl.l - a.hsl.l
    : (a, b) => (b.hsl.s - a.hsl.s) || (b.hsl.l - a.hsl.l));
  return keyed.map(k => k.t);
}

/** A dark two-stop background derived from a cover colour (for cards): keeps the hue, tames saturation, darkens. */
export function darkGradient(rgb: RGB): [string, string] {
  const { h, s } = rgbToHsl(...rgb);
  const sat = Math.min(s, 0.55);
  return [toHex(hslToRgb(h, sat, 0.26)), toHex(hslToRgb(h, sat * 0.8, 0.07))];
}

// ─── Perceptual distance (OKLab) ────────────────────────────────────

export interface Lab { L: number; a: number; b: number }

const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** sRGB 0-255 → OKLab (Björn Ottosson). L in [0, 1]; a, b roughly ±0.4. */
export function rgbToOklab([r, g, b]: RGB): Lab {
  const lr = toLinear(r), lg = toLinear(g), lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Euclidean distance in OKLab (ΔE_ok). 0 = identical; ~0.02 is a just-visible step. */
export function oklabDistance(p: Lab, q: Lab): number {
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

/** Items nearest `target` first, by OKLab distance. `labOf` should be precomputed for large lists. */
export function nearestByColor<T>(items: readonly T[], labOf: (t: T) => Lab, target: RGB, limit = Infinity): { item: T; distance: number }[] {
  const tl = rgbToOklab(target);
  const scored = items.map(item => ({ item, distance: oklabDistance(labOf(item), tl) }));
  scored.sort((a, b) => a.distance - b.distance);
  return Number.isFinite(limit) ? scored.slice(0, limit) : scored;
}

// ─── Colour wheel geometry ──────────────────────────────────────────

/** Hue in [0, 360) of a point relative to the wheel centre; 0° at the top, clockwise (matches CSS conic-gradient). */
export function hueFromPoint(dx: number, dy: number): number {
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/** Offset from the wheel centre of hue `h` on a ring of `radius` (inverse of `hueFromPoint`). */
export function pointOnRing(h: number, radius: number): { x: number; y: number } {
  const rad = (h * Math.PI) / 180;
  return { x: Math.sin(rad) * radius, y: -Math.cos(rad) * radius };
}

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Wraps a hue into [0, 360). */
export const wrapHue = (h: number) => ((h % 360) + 360) % 360;

// ─── Ambient palette (Visuals) ──────────────────────────────────────

/** Brand accent (Tailwind purple-500), the fallback when no cover colour is known. */
export const BRAND_PURPLE: RGB = [168, 85, 247];
const BRAND_HUE = 271;

export interface AmbientPalette {
  /** Near-black background tinted with the cover hue. */
  base: RGB;
  /** Three soft glow tones: the cover hue, an analogous neighbour, and one leaning toward the brand purple. */
  glow: [RGB, RGB, RGB];
}

/** Shortest-path hue interpolation. */
export function mixHue(a: number, b: number, t: number): number {
  const d = ((b - a + 540) % 360) - 180;
  return wrapHue(a + d * t);
}

/**
 * A calm palette from a cover's dominant colour: saturation clamped to a
 * moderate band, lightness kept low so nothing glares. Grey or unknown covers
 * fall back to the brand purple.
 */
export function ambientPalette(rgb: RGB | null): AmbientPalette {
  let { h, s } = rgbToHsl(...(rgb ?? BRAND_PURPLE));
  if (!rgb || s < 0.12) { h = BRAND_HUE; s = 0.45; }
  const sat = Math.max(0.35, Math.min(0.7, s));
  return {
    base: hslToRgb(h, Math.min(sat, 0.45), 0.055),
    glow: [
      hslToRgb(h, sat, 0.46),
      hslToRgb(wrapHue(h + 28), sat * 0.85, 0.4),
      hslToRgb(mixHue(h, BRAND_HUE, 0.5), sat * 0.8, 0.34),
    ],
  };
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB;
}

export function mixPalette(a: AmbientPalette, b: AmbientPalette, t: number): AmbientPalette {
  return {
    base: mixRgb(a.base, b.base, t),
    glow: [mixRgb(a.glow[0], b.glow[0], t), mixRgb(a.glow[1], b.glow[1], t), mixRgb(a.glow[2], b.glow[2], t)],
  };
}
