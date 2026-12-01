// Local play log: every play that counts (the scrobble rules in plugins/scrobbler/timing.ts,
// so it matches what Last.fm and ListenBrainz get) as epoch-second start times per track id.
// Stored as one plain object of number arrays in IndexedDB, about 10 bytes per play.
// Pure apart from load/save, which use the same IndexedDB store as the stats cache.

import { idbGet, idbSet } from '../plugins/stats/idb';
import { initialTiming, nextCheckIn, step, TimingEvent, TimingState } from '../plugins/scrobbler/timing';

/** track id -> play start times (unix seconds), oldest first. */
export type PlayLog = Record<string, number[]>;

/** Oldest plays drop first. 5,000 plays of one track is years of heavy repeats. */
export const MAX_PLAYS_PER_TRACK = 5000;
const KEY = 'playlog:v1';

export function recordPlay(log: PlayLog, trackId: string, atSec: number): PlayLog {
  const plays = [...(log[trackId] ?? []), atSec];
  return { ...log, [trackId]: plays.length > MAX_PLAYS_PER_TRACK ? plays.slice(-MAX_PLAYS_PER_TRACK) : plays };
}

export function playCount(log: PlayLog, trackId: string): number {
  return log[trackId]?.length ?? 0;
}

export function lastPlayedSec(log: PlayLog, trackId: string): number | null {
  const plays = log[trackId];
  return plays && plays.length > 0 ? plays[plays.length - 1] : null;
}

export async function loadPlayLog(): Promise<PlayLog> {
  const v = await idbGet<PlayLog>(KEY);
  return v && typeof v === 'object' ? v : {};
}

export function savePlayLog(log: PlayLog): Promise<void> {
  return idbSet(KEY, log);
}

/**
 * Counts plays by feeding timing events with a caller-supplied clock, so it has no
 * timers or React of its own. `feed` returns how many ms until the next tick is due.
 */
export class PlayRecorder {
  private timing: TimingState = initialTiming();

  constructor(private readonly onPlay: (trackId: string, startedSec: number) => void) {}

  feed(ev: TimingEvent, now: number): number | null {
    const r = step(this.timing, ev, now);
    this.timing = r.state;
    for (const e of r.effects) {
      if (e.type === 'scrobble') this.onPlay(e.play.meta.trackId, Math.floor(e.play.startedAt / 1000));
    }
    return nextCheckIn(this.timing, now);
  }
}
