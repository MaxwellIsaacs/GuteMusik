// A small LRU kept in memory and mirrored to localStorage, so a revisited
// track or album is instant across launches and MusicBrainz is asked once.

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

interface Entry<T> { t: number; v: T }

export class BoundedCache<T> {
  private map: Map<string, Entry<T>> | null = null;

  constructor(
    private readonly storageKey: string,
    private readonly max: number,
    /** Max age in ms for a value; a function so misses can expire sooner than hits. */
    private readonly ttl: (v: T) => number,
    private readonly storage: () => KV | null = () => (typeof localStorage === 'undefined' ? null : localStorage),
    private readonly now: () => number = Date.now,
  ) {}

  private load(): Map<string, Entry<T>> {
    if (this.map) return this.map;
    this.map = new Map();
    try {
      const raw = this.storage()?.getItem(this.storageKey);
      const arr = raw ? (JSON.parse(raw) as [string, Entry<T>][]) : [];
      if (Array.isArray(arr)) for (const [k, e] of arr.slice(-this.max)) if (e && typeof e.t === 'number') this.map.set(k, e);
    } catch {
      // Corrupt or foreign data: start empty, the next write replaces it.
    }
    return this.map;
  }

  private persist() {
    const s = this.storage();
    if (!s || !this.map) return;
    try {
      s.setItem(this.storageKey, JSON.stringify([...this.map.entries()]));
    } catch {
      // Quota: drop the older half and keep going in memory.
      const keep = [...this.map.entries()].slice(Math.floor(this.map.size / 2));
      this.map = new Map(keep);
      try { s.setItem(this.storageKey, JSON.stringify(keep)); } catch { /* memory only */ }
    }
  }

  get(key: string): T | undefined {
    const m = this.load();
    const e = m.get(key);
    if (!e) return undefined;
    if (this.now() - e.t > this.ttl(e.v)) {
      m.delete(key);
      return undefined;
    }
    // Most recently used goes last; not persisted on read (order is refreshed on the next write).
    m.delete(key);
    m.set(key, e);
    return e.v;
  }

  set(key: string, v: T) {
    const m = this.load();
    m.delete(key);
    m.set(key, { t: this.now(), v });
    while (m.size > this.max) m.delete(m.keys().next().value as string);
    this.persist();
  }

  get size(): number { return this.load().size; }

  clear() {
    this.map = new Map();
    try { this.storage()?.removeItem(this.storageKey); } catch { /* ignore */ }
  }
}
