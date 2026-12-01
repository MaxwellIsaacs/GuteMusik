// Background cover scan: a few covers per idle slot, never while the window is
// hidden, results into the shared colour cache. One scanner per session; the
// view starts it on mount and stops it on unmount.

import { ColorCache, colorCache } from '../../utils/coverColorCache';
import { SampleResult, sampleCover } from '../../utils/coverSample';
import { isWindowHidden, onWindowHidden } from '../../hooks/windowHidden';

export interface ScanItem { id: string; cover: string }
export interface ScanProgress {
  /** Albums in the library with a cover. */
  total: number;
  /** Albums with a colour. */
  colored: number;
  /** Covers on hosts without CORS headers (cannot be read). */
  skipped: number;
  /** Covers that did not load this session (retried next session). */
  failed: number;
  running: boolean;
  paused: boolean;
}

export interface ScannerDeps {
  sample: (url: string) => Promise<SampleResult>;
  cache: ColorCache;
  /** Runs `cb` in a later idle slot; returns a cancel. */
  schedule: (cb: () => void) => () => void;
  isHidden: () => boolean;
  onHidden: (cb: (hidden: boolean) => void) => () => void;
}

/** policy: covers per slot, decoded in parallel; small enough to stay under one frame of main-thread work. */
export const BATCH = 4;
/** policy: flush the cache to localStorage every this many batches (and on stop). */
const FLUSH_EVERY = 5;

export function idleSchedule(cb: () => void): () => void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (h: number) => void };
  if (w.requestIdleCallback && w.cancelIdleCallback) {
    const h = w.requestIdleCallback(cb, { timeout: 2000 });
    return () => w.cancelIdleCallback!(h);
  }
  const h = window.setTimeout(cb, 60);
  return () => window.clearTimeout(h);
}

export class CoverScanner {
  private items: ScanItem[] = [];
  private queue: ScanItem[] = [];
  private failedIds = new Set<string>();
  private cancel: (() => void) | null = null;
  private unHidden: (() => void) | null = null;
  private inFlight = false;
  private batches = 0;
  private subs = new Set<(p: ScanProgress) => void>();
  progress: ScanProgress = { total: 0, colored: 0, skipped: 0, failed: 0, running: false, paused: false };

  constructor(private deps: ScannerDeps) {}

  subscribe(fn: (p: ScanProgress) => void): () => void {
    this.subs.add(fn);
    fn(this.progress);
    return () => { this.subs.delete(fn); };
  }

  /** (Re)starts over `items`: queues every album without a cached result. */
  start(items: ScanItem[]): void {
    this.items = items.filter(i => i.cover);
    this.queue = this.items.filter(i => !this.deps.cache.has(i.id) && !this.failedIds.has(i.id));
    this.unHidden ??= this.deps.onHidden(hidden => {
      if (!this.progress.running) return;
      if (hidden) this.halt(); else this.next();
      this.emit();
    });
    this.progress.running = this.queue.length > 0;
    this.next();
    this.emit();
  }

  stop(): void {
    this.halt();
    this.unHidden?.();
    this.unHidden = null;
    this.progress.running = false;
    this.deps.cache.flush();
    this.emit();
  }

  private halt(): void {
    this.cancel?.();
    this.cancel = null;
  }

  private next(): void {
    if (this.cancel || this.inFlight || this.queue.length === 0) return;
    if (this.deps.isHidden()) return; // resumed by the onHidden subscriber
    this.cancel = this.deps.schedule(() => { this.cancel = null; void this.runBatch(); });
  }

  private async runBatch(): Promise<void> {
    if (!this.progress.running || this.deps.isHidden()) return;
    const batch = this.queue.splice(0, BATCH);
    this.inFlight = true;
    const results = await Promise.all(batch.map(i => this.deps.sample(i.cover).catch((): SampleResult => ({ ok: false, reason: 'error' }))));
    this.inFlight = false;
    batch.forEach((item, k) => {
      const r = results[k];
      if (r.ok === true) this.deps.cache.set(item.id, r.rgb);
      else if (r.reason === 'tainted') this.deps.cache.set(item.id, 0);
      else this.failedIds.add(item.id);
    });
    if (++this.batches % FLUSH_EVERY === 0) this.deps.cache.flush();
    if (this.queue.length === 0) {
      this.progress.running = false;
      this.deps.cache.flush();
    }
    this.emit();
    if (this.progress.running) this.next();
  }

  private emit(): void {
    let colored = 0, skipped = 0, failed = 0;
    for (const i of this.items) {
      const e = this.deps.cache.get(i.id);
      if (e === 0) skipped++;
      else if (e) colored++;
      else if (this.failedIds.has(i.id)) failed++;
    }
    this.progress = { ...this.progress, total: this.items.length, colored, skipped, failed, paused: this.progress.running && this.deps.isHidden() };
    this.subs.forEach(s => s(this.progress));
  }
}

let shared: CoverScanner | null = null;
export function coverScanner(): CoverScanner {
  shared ??= new CoverScanner({ sample: sampleCover, cache: colorCache(), schedule: idleSchedule, isHidden: isWindowHidden, onHidden: onWindowHidden });
  return shared;
}
