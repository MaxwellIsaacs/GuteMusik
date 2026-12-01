import { describe, it, expect } from 'vitest';
import { CACHE_KEY, ColorCache } from './coverColorCache';

function memStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
}

describe('ColorCache', () => {
  it('persists on flush and reloads', () => {
    const s = memStorage();
    const c = new ColorCache(s);
    c.set('a', [1, 2, 3]);
    c.set('b', 0);
    expect(s.m.has(CACHE_KEY)).toBe(false);
    c.flush();
    const again = new ColorCache(s);
    expect(again.get('a')).toEqual([1, 2, 3]);
    expect(again.get('b')).toBe(0);
    expect(again.has('c')).toBe(false);
  });

  it('is bounded, dropping the oldest', () => {
    const c = new ColorCache(memStorage(), 3);
    for (const id of ['a', 'b', 'c', 'd']) c.set(id, [0, 0, 0]);
    expect(c.size).toBe(3);
    expect(c.has('a')).toBe(false);
    expect(c.has('d')).toBe(true);
  });

  it('survives a corrupt store', () => {
    expect(new ColorCache(memStorage({ [CACHE_KEY]: '{nope' })).size).toBe(0);
    expect(new ColorCache(memStorage({ [CACHE_KEY]: '[["x",[1,2]],["y",[1,2,3]]]' })).size).toBe(1);
  });
});
