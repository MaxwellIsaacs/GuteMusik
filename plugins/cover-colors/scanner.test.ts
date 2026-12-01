import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

import { ColorCache } from '../../utils/coverColorCache';
import { SampleResult } from '../../utils/coverSample';
import { BATCH, CoverScanner, ScanProgress } from './scanner';

function harness(sample: (url: string) => Promise<SampleResult>) {
  const slots: Array<() => void> = [];
  let hidden = false;
  let hiddenCb: ((h: boolean) => void) | null = null;
  const cache = new ColorCache(null);
  const flush = vi.spyOn(cache, 'flush');
  const scanner = new CoverScanner({
    sample, cache,
    schedule: cb => { slots.push(cb); return () => { const i = slots.indexOf(cb); if (i >= 0) slots.splice(i, 1); }; },
    isHidden: () => hidden,
    onHidden: cb => { hiddenCb = cb; return () => { hiddenCb = null; }; },
  });
  let last: ScanProgress | null = null;
  scanner.subscribe(p => { last = p; });
  const tick = async () => { const cb = slots.shift(); cb?.(); await new Promise(r => setTimeout(r, 0)); };
  const setHidden = (h: boolean) => { hidden = h; hiddenCb?.(h); };
  return { scanner, cache, flush, slots, tick, setHidden, progress: () => last! };
}

const items = Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, cover: `https://x/${i}` }));

describe('CoverScanner', () => {
  it('reads covers in batches, one idle slot at a time, and counts no-CORS hosts', async () => {
    const sample = vi.fn(async (url: string): Promise<SampleResult> =>
      url.endsWith('/3') ? { ok: false, reason: 'tainted' } : url.endsWith('/4') ? { ok: false, reason: 'error' } : { ok: true, rgb: [200, 0, 0] });
    const h = harness(sample);
    h.scanner.start(items);
    expect(h.slots).toHaveLength(1);
    expect(sample).not.toHaveBeenCalled();
    await h.tick();
    expect(sample).toHaveBeenCalledTimes(BATCH);
    await h.tick();
    await h.tick();
    expect(h.progress()).toMatchObject({ total: 10, colored: 8, skipped: 1, failed: 1, running: false });
    expect(h.cache.get('a3')).toBe(0);
    expect(h.cache.has('a4')).toBe(false);
    expect(h.flush).toHaveBeenCalled();

    // A restart skips what is cached and what failed this session.
    sample.mockClear();
    h.scanner.start(items);
    expect(h.slots).toHaveLength(0);
    expect(sample).not.toHaveBeenCalled();
  });

  it('pauses while hidden and resumes on focus', async () => {
    const h = harness(async () => ({ ok: true, rgb: [0, 0, 200] }));
    h.scanner.start(items);
    h.setHidden(true);
    expect(h.slots).toHaveLength(0);
    expect(h.progress().paused).toBe(true);
    h.setHidden(false);
    expect(h.slots).toHaveLength(1);
    await h.tick();
    expect(h.progress().colored).toBe(BATCH);
  });

  it('stop cancels the pending slot and flushes', () => {
    const h = harness(async () => ({ ok: true, rgb: [0, 0, 200] }));
    h.scanner.start(items);
    h.scanner.stop();
    expect(h.slots).toHaveLength(0);
    expect(h.flush).toHaveBeenCalled();
    expect(h.progress().running).toBe(false);
  });
});
