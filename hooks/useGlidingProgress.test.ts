import { describe, it, expect } from 'vitest';
import { decideSweep } from './useGlidingProgress';

describe('decideSweep', () => {
  it('starts one sweep to the end of the track', () => {
    expect(decideSweep(30, 200, true, null, 0)).toEqual({ kind: 'restart', from: 0.15, durationMs: 170000 });
  });
  it('keeps the sweep while reports stay within tolerance', () => {
    const anchor = { pos: 30, at: 0 };
    expect(decideSweep(31.2, 200, true, anchor, 1000)).toEqual({ kind: 'keep' });
    expect(decideSweep(30.7, 200, true, anchor, 1000)).toEqual({ kind: 'keep' });
  });
  it('re-anchors on a seek or drift', () => {
    const anchor = { pos: 30, at: 0 };
    expect(decideSweep(90, 200, true, anchor, 1000).kind).toBe('restart');
    expect(decideSweep(31.6, 200, true, anchor, 1000).kind).toBe('restart');
  });
  it('snaps when paused or the duration is unknown', () => {
    expect(decideSweep(50, 200, false, { pos: 30, at: 0 }, 1000)).toEqual({ kind: 'snap', p: 0.25 });
    expect(decideSweep(5, 0, true, null, 0)).toEqual({ kind: 'snap', p: 0 });
  });
});
