import { describe, it, expect } from 'vitest';
import { RGB, ambientPalette, bucketCounts, bucketOf, darkGradient, dominantColor, hslToRgb, hueFromPoint, mixHue, mixPalette, mixRgb, nearestByColor, oklabDistance, pointOnRing, rgbToHsl, rgbToOklab, sortByColor, toHex, wrapHue } from './coverColor';

/** A w×h RGBA buffer filled by `at(x, y)`. */
function pixels(w: number, h: number, at: (x: number, y: number) => RGB | null): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = at(x, y);
    const o = (y * w + x) * 4;
    if (!c) continue; // transparent
    px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
  }
  return px;
}

const close = (a: RGB, b: RGB, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

describe('rgb/hsl', () => {
  it('converts primaries and greys', () => {
    expect(rgbToHsl(255, 0, 0)).toEqual({ h: 0, s: 1, l: 0.5 });
    expect(rgbToHsl(0, 255, 0).h).toBe(120);
    expect(rgbToHsl(0, 0, 255).h).toBe(240);
    expect(rgbToHsl(128, 128, 128)).toMatchObject({ h: 0, s: 0 });
    expect(rgbToHsl(255, 0, 128).h).toBeCloseTo(329.9, 0);
  });

  it('round-trips', () => {
    for (const c of [[12, 200, 99], [250, 120, 3], [80, 80, 200], [7, 7, 7]] as RGB[]) {
      const { h, s, l } = rgbToHsl(...c);
      expect(close(hslToRgb(h, s, l), c, 1)).toBe(true);
    }
  });

  it('hex', () => expect(toHex([167, 139, 250])).toBe('#a78bfa'));
});

describe('dominantColor', () => {
  it('ignores a near-black frame around a coloured cover', () => {
    const px = pixels(16, 16, (x, y) => (x < 2 || y < 2 || x > 13 || y > 13 ? [5, 5, 5] : [200, 40, 40]));
    expect(close(dominantColor(px, 16, 16)!, [200, 40, 40])).toBe(true);
  });

  it('ignores near-white paper', () => {
    const px = pixels(16, 16, (x) => (x < 12 ? [250, 250, 250] : [30, 60, 200]));
    expect(close(dominantColor(px, 16, 16)!, [30, 60, 200])).toBe(true);
  });

  it('picks the larger hue area, not the average', () => {
    const px = pixels(16, 16, (x) => (x < 10 ? [40, 160, 60] : [220, 120, 20]));
    expect(close(dominantColor(px, 16, 16)!, [40, 160, 60])).toBe(true);
  });

  it('greys stay grey; all-black stays black; transparent is null', () => {
    const grey = dominantColor(pixels(4, 4, () => [120, 118, 122]), 4, 4)!;
    expect(bucketOf(grey)).toBe('mono');
    expect(dominantColor(pixels(4, 4, () => [2, 2, 2]), 4, 4)).toEqual([2, 2, 2]);
    expect(dominantColor(pixels(4, 4, () => null), 4, 4)).toBeNull();
  });

  it('a speck of colour on a grey cover does not make it colourful', () => {
    const px = pixels(16, 16, (x, y) => (x === 0 && y === 0 ? [255, 0, 0] : [100, 100, 100]));
    expect(bucketOf(dominantColor(px, 16, 16)!)).toBe('mono');
  });
});

describe('buckets', () => {
  it('buckets by 30° centred on the named hues, greys apart', () => {
    expect(bucketOf([255, 0, 0])).toBe(0);
    expect(bucketOf([255, 0, 40])).toBe(0);   // 351°: wraps to red
    expect(bucketOf([255, 128, 0])).toBe(1);  // 30° orange
    expect(bucketOf([0, 0, 255])).toBe(8);    // 240° blue
    expect(bucketOf([128, 0, 255])).toBe(9);  // 270° violet
    expect(bucketOf([20, 20, 20])).toBe('mono');
    expect(bucketOf([245, 245, 250])).toBe('mono');
    expect(bucketOf([130, 120, 125])).toBe('mono');
  });

  it('counts', () => {
    expect(bucketCounts([[255, 0, 0], [250, 10, 10], [0, 0, 255], [9, 9, 9]])).toEqual({ hues: [2, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], mono: 1 });
  });

  it('sorts vivid first, greys light to dark', () => {
    const reds: RGB[] = [[150, 90, 90], [255, 0, 0], [200, 30, 30]];
    expect(sortByColor(reds, c => c, 0)).toEqual([[255, 0, 0], [200, 30, 30], [150, 90, 90]]);
    const greys: RGB[] = [[20, 20, 20], [200, 200, 200], [100, 100, 100]];
    expect(sortByColor(greys, c => c, 'mono')).toEqual([[200, 200, 200], [100, 100, 100], [20, 20, 20]]);
  });

  it('darkGradient keeps the hue and goes dark', () => {
    const [top, bottom] = darkGradient([40, 80, 220]);
    const t = rgbToHsl(parseInt(top.slice(1, 3), 16), parseInt(top.slice(3, 5), 16), parseInt(top.slice(5, 7), 16));
    expect(Math.abs(t.h - rgbToHsl(40, 80, 220).h)).toBeLessThan(4);
    expect(t.l).toBeLessThan(0.3);
    expect(bottom).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('oklab distance', () => {
  const lab = (h: number, s = 0.7, l = 0.5) => rgbToOklab(hslToRgb(h, s, l));
  it('maps white and black to L 1 and 0', () => {
    expect(rgbToOklab([255, 255, 255]).L).toBeCloseTo(1, 3);
    expect(rgbToOklab([0, 0, 0]).L).toBeCloseTo(0, 6);
    expect(Math.abs(rgbToOklab([128, 128, 128]).a)).toBeLessThan(1e-3);
  });
  it('is zero for identical colours and symmetric', () => {
    expect(oklabDistance(lab(120), lab(120))).toBe(0);
    expect(oklabDistance(lab(10), lab(200))).toBeCloseTo(oklabDistance(lab(200), lab(10)), 9);
  });
  it('ranks neighbours closer, across the red hue wrap', () => {
    expect(oklabDistance(lab(355), lab(5))).toBeLessThan(oklabDistance(lab(355), lab(40)));
    expect(oklabDistance(lab(0), lab(30))).toBeLessThan(oklabDistance(lab(0), lab(220)));
  });
  it('nearestByColor sorts by distance and limits', () => {
    const items: RGB[] = [[0, 0, 255], [250, 10, 10], [255, 120, 0], [200, 0, 40]];
    const out = nearestByColor(items, rgbToOklab, [255, 0, 0], 2).map(r => r.item);
    expect(out).toEqual([[250, 10, 10], [200, 0, 40]]);
    expect(nearestByColor(items, rgbToOklab, [0, 0, 250])[0].item).toEqual([0, 0, 255]);
  });
});

describe('wheel geometry', () => {
  it('puts 0° at the top and runs clockwise', () => {
    expect(hueFromPoint(0, -10)).toBeCloseTo(0);
    expect(hueFromPoint(10, 0)).toBeCloseTo(90);
    expect(hueFromPoint(0, 10)).toBeCloseTo(180);
    expect(hueFromPoint(-10, 0)).toBeCloseTo(270);
  });
  it('pointOnRing inverts hueFromPoint', () => {
    for (const h of [0, 33, 179, 271, 359]) {
      const p = pointOnRing(h, 50);
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(50);
      expect(hueFromPoint(p.x, p.y)).toBeCloseTo(h, 6);
    }
  });
  it('wraps hues and mixes along the short arc', () => {
    expect(wrapHue(-30)).toBe(330);
    expect(wrapHue(725)).toBe(5);
    expect(mixHue(350, 10, 0.5)).toBeCloseTo(0);
    expect(mixHue(10, 350, 0.25)).toBeCloseTo(5);
  });
});

describe('ambientPalette', () => {
  it('falls back to brand purple for unknown and grey covers', () => {
    for (const p of [ambientPalette(null), ambientPalette([128, 128, 128])]) {
      const h = rgbToHsl(...p.glow[0]).h;
      expect(h).toBeGreaterThan(260);
      expect(h).toBeLessThan(285);
    }
  });
  it('keeps the cover hue, a dark base and no glaring tones', () => {
    const p = ambientPalette([20, 60, 230]);
    expect(Math.abs(rgbToHsl(...p.glow[0]).h - rgbToHsl(20, 60, 230).h)).toBeLessThan(3);
    expect(rgbToHsl(...p.base).l).toBeLessThan(0.08);
    for (const g of p.glow) {
      const { s, l } = rgbToHsl(...g);
      expect(l).toBeLessThanOrEqual(0.47);
      expect(s).toBeLessThanOrEqual(0.72);
    }
  });
  it('mixPalette interpolates endpoints exactly', () => {
    const a = ambientPalette([200, 30, 30]), b = ambientPalette(null);
    expect(mixPalette(a, b, 0)).toEqual(a);
    expect(mixPalette(a, b, 1)).toEqual(b);
    expect(mixRgb([0, 0, 0], [100, 200, 50], 0.5)).toEqual([50, 100, 25]);
  });
});
