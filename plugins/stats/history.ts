// The cached scrobble history behind the clock, weekday, heatmap, streak and
// monthly-artist sections: about a year of scrobbles, newest first, fetched
// progressively and refreshed incrementally. Pure: the fetcher, clock and
// persistence are passed in.
//
// Both services return "the newest N scrobbles in [from, to]". A pull walks a
// window downwards with that: each batch moves the upper bound to the oldest
// timestamp seen (inclusive, deduplicated) until a short batch says the
// window is exhausted. Pinning both bounds keeps pages stable while new
// scrobbles arrive.
//
// Coverage: every scrobble with lo <= ts <= hi is in `entries`. The backfill
// pull runs from `lo` down to the window start and lowers `lo` batch by batch
// (resumable at any point). A refresh pulls (hi, now] as `fwd`; it is
// persisted while unfinished and only raises `hi` once complete.

/** [unix seconds, artist, track]. Tuples keep a year of history small. */
export type Entry = [number, string, string];

export const DAY_S = 86_400;
/** How far back the history goes. */
export const WINDOW_DAYS = 366;
/** Hard cap on cached entries (a very heavy year). Oldest are dropped first. */
export const MAX_ENTRIES = 150_000;

export interface Pull { from: number; to: number; cursor: number }

export interface HistoryState {
  v: 1;
  user: string;
  source: 'lastfm' | 'listenbrainz';
  entries: Entry[];
  lo: number;
  hi: number;
  /** The backfill reached the window start. */
  done: boolean;
  fwd?: Pull;
}

export interface Batch { entries: Entry[]; full: boolean }
/** Newest scrobbles with from <= ts <= to, newest first; `full` = the page was full (there may be more). */
export type FetchWindow = (from: number, to: number) => Promise<Batch>;

export function emptyHistory(user: string, source: HistoryState['source'], nowS: number): HistoryState {
  return { v: 1, user, source, entries: [], lo: nowS, hi: nowS, done: false };
}

export const windowStart = (nowS: number) => nowS - WINDOW_DAYS * DAY_S;

const key = (e: Entry) => `${e[0]}\u0001${e[1]}\u0001${e[2]}`;

/** Merges two newest-first lists, dropping exact duplicates (same second, artist and track). Linear. */
export function mergeEntries(a: Entry[], b: Entry[]): Entry[] {
  if (b.length === 0) return a;
  if (a.length === 0) return dedupeSorted([...b].sort((x, y) => y[0] - x[0]));
  const bs = [...b].sort((x, y) => y[0] - x[0]);
  const out: Entry[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < bs.length) {
    if (j >= bs.length || (i < a.length && a[i][0] >= bs[j][0])) out.push(a[i++]);
    else out.push(bs[j++]);
  }
  return dedupeSorted(out);
}

/** Within each run of equal timestamps, keep the first of every artist/track. */
function dedupeSorted(xs: Entry[]): Entry[] {
  const out: Entry[] = [];
  let runTs = NaN;
  let seen = new Set<string>();
  for (const e of xs) {
    if (e[0] !== runTs) { runTs = e[0]; seen = new Set(); }
    const k = key(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

/** Drops entries older than the window and beyond the cap; raises `lo` to match. */
export function prune(s: HistoryState, nowS: number): HistoryState {
  const start = windowStart(nowS);
  let cut = s.entries.length;
  while (cut > 0 && s.entries[cut - 1][0] < start) cut--;
  const capped = cut > MAX_ENTRIES;
  if (capped) cut = MAX_ENTRIES;
  if (!capped && cut === s.entries.length && s.lo >= start) return s;
  const entries = s.entries.slice(0, cut);
  const lo = capped ? entries[entries.length - 1][0] : Math.max(s.lo, start);
  return { ...s, entries, lo, done: capped ? true : s.done };
}

/**
 * Where a pull goes next after a batch, or null when the window is exhausted.
 * The cursor drops to the oldest timestamp seen; if a full batch did not get
 * below the cursor (a page of identical timestamps), it steps one second down.
 */
export function nextCursor(p: Pull, batch: Batch): number | null {
  if (!batch.full || batch.entries.length === 0) return null;
  const oldest = Math.min(...batch.entries.map(e => e[0]));
  const c = oldest < p.cursor ? oldest : p.cursor - 1;
  return c < p.from ? null : c;
}

export interface SyncDeps {
  fetchWindow: FetchWindow;
  nowS: number;
  /** Called after every batch with the updated state (persist / render). */
  onProgress?: (s: HistoryState) => void | Promise<void>;
  /** Stop between batches (view closed). */
  stopped?: () => boolean;
}

/** One step of the refresh pull: merges the batch, advances or completes `fwd`. */
export function applyForward(s: HistoryState, batch: Batch): HistoryState {
  const p = s.fwd!;
  const entries = mergeEntries(s.entries, batch.entries);
  const c = nextCursor(p, batch);
  if (c === null) return { ...s, entries, hi: Math.max(s.hi, p.to), fwd: undefined };
  return { ...s, entries, fwd: { ...p, cursor: c } };
}

/** One step of the backfill: merges the batch and lowers `lo`. */
export function applyBackfill(s: HistoryState, batch: Batch, nowS: number): HistoryState {
  const from = windowStart(nowS);
  const entries = mergeEntries(s.entries, batch.entries);
  const c = nextCursor({ from, to: s.lo, cursor: s.lo }, batch);
  if (c === null) return { ...s, entries, lo: from, done: true };
  return { ...s, entries, lo: c };
}

/**
 * Brings the history up to date: finishes or starts the refresh pull, then
 * continues the backfill. Returns the final state (also on `stopped`).
 */
export async function syncHistory(start: HistoryState, deps: SyncDeps): Promise<HistoryState> {
  const { nowS } = deps;
  let s = prune(start, nowS);
  const stop = () => deps.stopped?.() ?? false;

  if (s.entries.length === 0 && !s.fwd) {
    // Nothing cached: the backfill from now down is the whole job.
    s = { ...s, lo: nowS, hi: nowS, done: false };
  } else if (!s.fwd && nowS > s.hi) {
    s = { ...s, fwd: { from: s.hi, to: nowS, cursor: nowS } };
  }

  while (s.fwd && !stop()) {
    const batch = await deps.fetchWindow(s.fwd.from, s.fwd.cursor);
    if (stop()) return s;
    s = applyForward(s, batch);
    await deps.onProgress?.(s);
  }
  while (!s.done && !s.fwd && !stop()) {
    const batch = await deps.fetchWindow(windowStart(nowS), s.lo);
    if (stop()) return s;
    s = prune(applyBackfill(s, batch, nowS), nowS);
    await deps.onProgress?.(s);
  }
  return s;
}

/** Revives a persisted state for `user`/`source`, or null if it doesn't fit. */
export function reviveHistory(raw: unknown, user: string, source: HistoryState['source']): HistoryState | null {
  const r = raw as Partial<HistoryState> | null;
  if (!r || r.v !== 1 || r.user !== user || r.source !== source || !Array.isArray(r.entries)) return null;
  if (typeof r.lo !== 'number' || typeof r.hi !== 'number') return null;
  const fwd = r.fwd && typeof r.fwd.from === 'number' && typeof r.fwd.to === 'number' && typeof r.fwd.cursor === 'number' ? r.fwd : undefined;
  return { v: 1, user, source, entries: r.entries as Entry[], lo: r.lo, hi: r.hi, done: !!r.done, fwd };
}
