import { describe, it, expect, vi, afterEach } from 'vitest';
import { rateLimitedFetch, clearQueue } from './rateLimit';

afterEach(() => { vi.useRealTimers(); clearQueue('musicbrainz'); });

describe('rateLimitedFetch', () => {
  it('spaces calls by the source interval and skips aborted entries without spending a slot', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const at: number[] = [];
    const run = (v: string) => async () => { at.push(Date.now()); return v; };
    const dropped = new AbortController();
    const a = rateLimitedFetch('musicbrainz', run('a'));
    const b = rateLimitedFetch('musicbrainz', run('b'), dropped.signal);
    const c = rateLimitedFetch('musicbrainz', run('c'));
    dropped.abort();
    const bErr = b.catch(e => e.name);
    await vi.runAllTimersAsync();
    expect(await a).toBe('a');
    expect(await bErr).toBe('AbortError');
    expect(await c).toBe('c');
    expect(at.length).toBe(2);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(1100);
    expect(at[1] - at[0]).toBeLessThan(2200);
  });
});
