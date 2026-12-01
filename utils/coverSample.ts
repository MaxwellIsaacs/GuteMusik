// Reads a cover's dominant colour in the webview: load the small variant with
// CORS, draw it into a 16×16 canvas, run `dominantColor` over the pixels.
// A host that sends no CORS headers cannot be read (the canvas would be
// tainted); those come back as 'tainted' so callers can skip and count them.

import { coverAt } from './imageSize';
import { RGB, dominantColor } from './coverColor';

export type SampleResult = { ok: true; rgb: RGB } | { ok: false; reason: 'tainted' | 'error' };

export const SAMPLE_SIZE = 16;

export function loadImage(src: string, cors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (cors) img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = src;
  });
}

let scratch: HTMLCanvasElement | null = null;

/** Dominant colour of an already loaded image; null if the canvas is tainted. */
export function colorOfImage(img: CanvasImageSource): RGB | null | 'tainted' {
  scratch ??= Object.assign(document.createElement('canvas'), { width: SAMPLE_SIZE, height: SAMPLE_SIZE });
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  try {
    const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return dominantColor(data, SAMPLE_SIZE, SAMPLE_SIZE);
  } catch {
    return 'tainted';
  }
}

/** Samples `coverAt(url, 64)`. A CORS load failure is retried without CORS once to tell "no CORS" from "unreachable". */
export async function sampleCover(url: string): Promise<SampleResult> {
  const src = coverAt(url, 64, 1);
  if (!src || src.startsWith('data:')) return { ok: false, reason: 'error' };
  let img: HTMLImageElement;
  try {
    img = await loadImage(src, true);
  } catch {
    try {
      await loadImage(src, false);
      return { ok: false, reason: 'tainted' };
    } catch {
      return { ok: false, reason: 'error' };
    }
  }
  const rgb = colorOfImage(img);
  if (rgb === 'tainted') return { ok: false, reason: 'tainted' };
  return rgb ? { ok: true, rgb } : { ok: false, reason: 'error' };
}
