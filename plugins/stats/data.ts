// Stats runtime: one reader per connected service (throttled, paused while
// the window is hidden), a small stale-while-revalidate cache for top lists
// and totals (localStorage, bounded), and the scrobble-history sync (IndexedDB).

import { createPluginStorage } from '../../services/pluginStorage';
import { isWindowHidden, onWindowHidden } from '../../hooks/windowHidden';
import { Track } from '../../types';
import { bestCopy } from '../radio/match';
import { lastfmReader, TopAlbum, TopArtist, TopTrack, UserInfo } from './lastfm';
import { lbReader } from './listenbrainz';
import { Batch, HistoryState, emptyHistory, reviveHistory, syncHistory } from './history';
import { createThrottle, LASTFM_GAP_MS, LB_GAP_MS } from './throttle';
import { Period } from './periods';
import { idbGet, idbRetain, idbSet } from './idb';

export const PLUGIN_ID = 'stats';
export type Source = 'lastfm' | 'listenbrainz';
export interface Creds { source: Source; user: string; key: string }

export interface Reader {
  info(): Promise<UserInfo>;
  topArtists(p: Period): Promise<TopArtist[]>;
  topAlbums(p: Period): Promise<TopAlbum[]>;
  topTracks(p: Period): Promise<TopTrack[]>;
  window(from: number, to: number): Promise<Batch & { total?: number }>;
}

export const storage = createPluginStorage(PLUGIN_ID);

/** Resolves once the window is visible: nothing is fetched while it is hidden. */
export function whenVisible(): Promise<void> {
  if (!isWindowHidden()) return Promise.resolve();
  return new Promise(resolve => {
    const off = onWindowHidden(h => { if (!h) { off(); resolve(); } });
  });
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const throttleDeps = { now: () => Date.now(), sleep, whenVisible };
const throttles = {
  lastfm: createThrottle(LASTFM_GAP_MS, throttleDeps),
  listenbrainz: createThrottle(LB_GAP_MS, throttleDeps),
};
const httpFetch = (url: string, init?: RequestInit) => fetch(url, init);

export function readerFor(c: Creds, signal?: AbortSignal): Reader {
  return c.source === 'lastfm'
    ? lastfmReader(httpFetch, throttles.lastfm, c.key, c.user, signal)
    : lbReader(httpFetch, throttles.listenbrainz, c.key, c.user, signal);
}

// ─── Small cache ────────────────────────────────────────────────────

const MAX_CACHED = 48;
interface CacheEntry<T> { at: number; v: T }
const INDEX = 'cache-index';

export function readCache<T>(key: string): CacheEntry<T> | null {
  return storage.get<CacheEntry<T>>(`c:${key}`);
}

export function writeCache<T>(key: string, v: T, now = Date.now()): void {
  storage.set(`c:${key}`, { at: now, v });
  const idx = (storage.get<string[]>(INDEX) ?? []).filter(k => k !== key);
  idx.push(key);
  while (idx.length > MAX_CACHED) storage.remove(`c:${idx.shift()}`);
  storage.set(INDEX, idx);
}

export function clearCache(): void {
  for (const k of storage.get<string[]>(INDEX) ?? []) storage.remove(`c:${k}`);
  storage.remove(INDEX);
}

// ─── History sync ───────────────────────────────────────────────────

const historyKey = (c: Creds) => `history:${c.source}:${c.user}`;
/** Persist every this many batches (and at the end), not after each one. */
const SAVE_EVERY = 8;

export interface HistorySnapshot { state: HistoryState | null; syncing: boolean; error: string | null }

/** Keeps one history per service in memory while the app runs; the view subscribes. */
class HistorySync {
  private snap: HistorySnapshot = { state: null, syncing: false, error: null };
  private listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private loadedFor: string | null = null;
  private lastSync = 0;

  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = () => this.snap;
  private set(p: Partial<HistorySnapshot>) { this.snap = { ...this.snap, ...p }; this.listeners.forEach(l => l()); }

  private loading: { key: string; p: Promise<void> } | null = null;

  private ensureLoaded(c: Creds): Promise<void> {
    const k = historyKey(c);
    if (this.loadedFor === k) return Promise.resolve();
    if (this.loading?.key === k) return this.loading.p;
    this.stop();
    const p = idbGet<unknown>(k).then(raw => {
      if (this.loading?.key !== k) return;
      const nowS = Math.floor(Date.now() / 1000);
      this.loadedFor = k;
      this.lastSync = 0;
      this.set({ state: reviveHistory(raw, c.user, c.source) ?? emptyHistory(c.user, c.source, nowS), error: null, syncing: false });
      // One history per service: drop other users' histories of this service.
      idbRetain(key => key === k || !key.startsWith(`history:${c.source}:`));
    });
    this.loading = { key: k, p };
    return p;
  }

  /** Loads the cached history and syncs it, unless a complete sync ran in the last `minGapMs` (or `force`). */
  async run(c: Creds, force = false, minGapMs = 5 * 60_000): Promise<void> {
    const k = historyKey(c);
    await this.ensureLoaded(c);
    if (this.loadedFor !== k || this.abort || !this.snap.state) return;
    if (!force && this.snap.state.done && Date.now() - this.lastSync < minGapMs) return;
    const ctl = new AbortController();
    this.abort = ctl;
    const live = () => this.abort === ctl;
    const reader = readerFor(c, ctl.signal);
    let batches = 0;
    this.set({ syncing: true, error: null });
    try {
      const final = await syncHistory(this.snap.state, {
        fetchWindow: (from, to) => reader.window(from, to),
        nowS: Math.floor(Date.now() / 1000),
        stopped: () => !live(),
        onProgress: async s => {
          if (!live()) return;
          this.set({ state: s });
          if (++batches % SAVE_EVERY === 0) await idbSet(k, s);
        },
      });
      if (live()) {
        this.set({ state: final });
        await idbSet(k, final);
        this.lastSync = Date.now();
      }
    } catch (e) {
      if (live()) {
        this.set({ error: e instanceof Error ? e.message : String(e) });
        if (this.snap.state) await idbSet(k, this.snap.state);
      }
    } finally {
      if (live()) { this.abort = null; this.set({ syncing: false }); }
    }
  }

  /** Pauses the sync (view closed). Progress so far is kept. */
  stop(): void {
    if (!this.abort) return;
    this.abort.abort();
    this.abort = null;
    this.set({ syncing: false });
    if (this.snap.state && this.loadedFor) idbSet(this.loadedFor, this.snap.state);
  }
}

export const history = new HistorySync();

// ─── Track resolution ───────────────────────────────────────────────

const resolved = new Map<string, Track | null>();

/** The best playable library copy of a scrobbled track (Navidrome first), cached for the session. */
export async function resolveTrack(
  artist: string,
  title: string,
  search: (q: string) => Promise<Track[]>,
  playable: (t: Track) => boolean,
): Promise<Track | null> {
  const k = `${artist.toLowerCase()}|${title.toLowerCase()}`;
  if (resolved.has(k)) return resolved.get(k)!;
  let hit: Track | null = null;
  try { hit = bestCopy(await search(`${artist} ${title}`), artist, title, playable); } catch { hit = null; }
  resolved.set(k, hit);
  return hit;
}

export function clearResolved() { resolved.clear(); }
