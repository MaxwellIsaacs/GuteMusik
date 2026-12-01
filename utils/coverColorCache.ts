// Dominant cover colours by album id, persisted in localStorage and bounded.
// Shared by Colors (which fills it) and Share Card (which reads it first).

import { RGB } from './coverColor';

/** `[r, g, b]`, or 0 for a cover that cannot be read (no CORS on its host). */
export type CacheEntry = RGB | 0;

export const CACHE_KEY = 'gutemusik:plugin:cover-colors:cache';
/** policy: entries kept; the oldest go first past this (≈ 20 bytes each, so ~100 KB). */
export const CACHE_MAX = 5000;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export class ColorCache {
  private map = new Map<string, CacheEntry>();
  private dirty = false;

  constructor(private storage: StorageLike | null, private max = CACHE_MAX) {
    try {
      const raw = storage?.getItem(CACHE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        for (const e of parsed) {
          if (Array.isArray(e) && typeof e[0] === 'string' && (e[1] === 0 || (Array.isArray(e[1]) && e[1].length === 3))) this.map.set(e[0], e[1]);
        }
      }
    } catch { /* corrupt cache: start empty */ }
  }

  get size(): number { return this.map.size; }
  has(id: string): boolean { return this.map.has(id); }
  get(id: string): CacheEntry | undefined { return this.map.get(id); }

  set(id: string, entry: CacheEntry): void {
    this.map.delete(id); // re-insert: newest last
    this.map.set(id, entry);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
    this.dirty = true;
  }

  /** Writes to storage if anything changed since the last flush. */
  flush(): void {
    if (!this.dirty || !this.storage) return;
    this.dirty = false;
    try {
      this.storage.setItem(CACHE_KEY, JSON.stringify([...this.map]));
    } catch { /* quota: keep the in-memory copy */ }
  }
}

let shared: ColorCache | null = null;
export function colorCache(): ColorCache {
  shared ??= new ColorCache(typeof localStorage !== 'undefined' ? localStorage : null);
  return shared;
}
