// Offline scrobble queue: one per service, bounded, with exponential backoff.
// Pure; the engine persists the value in plugin storage.

import { SourceId } from '../../types';

export interface PendingScrobble {
  /** The play key from the timing machine; unique per play. */
  key: string;
  artist: string;
  track: string;
  album: string;
  durationSec: number;
  /** Unix seconds when the play started. */
  timestamp: number;
  source: SourceId;
  /** Source track id (Spotify uri or Navidrome id); only sent to ListenBrainz as a Spotify link. */
  trackId: string;
}

export interface ServiceQueue {
  items: PendingScrobble[];
  /** Consecutive failed submits. */
  attempts: number;
  /** Epoch ms before which no retry should run; null = submit now. */
  nextRetryAt: number | null;
}

export const MAX_QUEUE = 500;
export const BATCH_SIZE = 50;
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 30 * 60_000;

export const emptyQueue = (): ServiceQueue => ({ items: [], attempts: 0, nextRetryAt: null });

/** Appends, dropping the oldest items beyond `max`. A play already queued is not added twice. */
export function enqueue(q: ServiceQueue, item: PendingScrobble, max = MAX_QUEUE): { queue: ServiceQueue; dropped: PendingScrobble[] } {
  if (q.items.some(i => i.key === item.key)) return { queue: q, dropped: [] };
  const items = [...q.items, item];
  const over = Math.max(0, items.length - max);
  return { queue: { ...q, items: items.slice(over) }, dropped: items.slice(0, over) };
}

/** The oldest `n` items: Last.fm wants scrobbles in order and caps a batch at 50. */
export function takeBatch(q: ServiceQueue, n = BATCH_SIZE): PendingScrobble[] {
  return q.items.slice(0, n);
}

/** Removes submitted (or rejected) items and clears the backoff. */
export function ack(q: ServiceQueue, keys: string[]): ServiceQueue {
  const done = new Set(keys);
  return { items: q.items.filter(i => !done.has(i.key)), attempts: 0, nextRetryAt: null };
}

export function backoffMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(BACKOFF_BASE_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS);
}

export function failRetry(q: ServiceQueue, now: number): ServiceQueue {
  const attempts = q.attempts + 1;
  return { ...q, attempts, nextRetryAt: now + backoffMs(attempts) };
}

/** Ms until the queue may be submitted (0 = now), null when empty. */
export function dueIn(q: ServiceQueue, now: number): number | null {
  if (q.items.length === 0) return null;
  if (q.nextRetryAt === null) return 0;
  return Math.max(0, q.nextRetryAt - now);
}

/** Restores a persisted queue, tolerating junk. */
export function reviveQueue(raw: unknown): ServiceQueue {
  const r = raw as Partial<ServiceQueue> | null;
  if (!r || !Array.isArray(r.items)) return emptyQueue();
  const items = r.items.filter((i): i is PendingScrobble =>
    !!i && typeof i.key === 'string' && typeof i.artist === 'string' && typeof i.track === 'string' && typeof i.timestamp === 'number');
  return { items: items.slice(-MAX_QUEUE), attempts: typeof r.attempts === 'number' ? r.attempts : 0, nextRetryAt: typeof r.nextRetryAt === 'number' ? r.nextRetryAt : null };
}
