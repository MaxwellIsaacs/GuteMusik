import { describe, expect, it } from 'vitest';
import { computeWindow } from './useVirtualRows';

describe('computeWindow', () => {
  it('renders only rows near the viewport plus a buffer', () => {
    const w = computeWindow(1000, 76, -7600, 800, 8); // scrolled 100 rows past the list top
    expect(w.start).toBe(92);
    expect(w.end).toBe(100 + Math.ceil(800 / 76) + 1 + 8);
    expect(w.topPad).toBe(92 * 76);
    expect(w.totalHeight).toBe(76000);
  });

  it('clamps at both ends', () => {
    const top = computeWindow(50, 76, 300, 800, 8); // list starts below the fold
    expect(top.start).toBe(0);
    expect(top.end).toBe(Math.min(50, Math.ceil(800 / 76) + 1 + 8));
    const bottom = computeWindow(50, 76, -76 * 49, 800, 8);
    expect(bottom.end).toBe(50);
    expect(bottom.start).toBe(41);
  });

  it('handles empty lists', () => {
    expect(computeWindow(0, 76, 0, 800)).toEqual({ start: 0, end: 0, topPad: 0, totalHeight: 0 });
  });
});
