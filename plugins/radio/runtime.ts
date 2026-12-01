// The app-wide radio station. The background service supplies the real
// lookups and the player; the context menu and the page start stations here.

import { useSyncExternalStore } from 'react';
import { Track } from '../../types';
import { RadioEngine, Seed, StationStatus } from './engine';
import { QUEUE_AHEAD, seededRng } from './station';

export const PLUGIN_ID = 'radio';
export const RADIO_ACTION = 'Start Radio';

export const radio = new RadioEngine({
  similarTracks: async () => [],
  similarArtists: async () => [],
  hasLastfm: async () => false,
  searchSongs: async () => [],
  albumTracks: async () => [],
  libraryArtists: () => [],
  playable: () => false,
  rng: seededRng(Date.now()),
});

export interface RadioHost {
  /** Play `first` now with `picks` queued behind it. */
  play(first: Track, picks: Track[]): void;
  /** Keep the current track playing; `picks` become the queue after it. */
  queueAfterCurrent(picks: Track[]): void;
  /** Id of the track playing (or paused) now. */
  currentId(): string | undefined;
}
let host: RadioHost | null = null;
export function setRadioHost(h: RadioHost | null) { host = h; }

export function useRadio() {
  return useSyncExternalStore(radio.subscribe, radio.getSnapshot, radio.getSnapshot);
}

/**
 * How a built station takes over the player: 'keep' when its first track is
 * the one already playing (never restart it, just queue after it), else 'play'.
 */
export function startPlan(first: Track, playingId: string | undefined): 'keep' | 'play' {
  return playingId !== undefined && first.id === playingId ? 'keep' : 'play';
}

/** Builds a station and starts it. Resolves false if nothing playable was found. */
export async function startRadio(seed: Seed): Promise<boolean> {
  const r = await radio.start(seed, { playingId: host?.currentId() });
  if (!r || !host) return false;
  if (startPlan(r.first, host.currentId()) === 'keep') host.queueAfterCurrent(r.picks);
  else host.play(r.first, r.picks);
  return true;
}

/** Top up once fewer than this many station picks are queued (well above the 3 that must always be ready). */
export const REFILL_AT = QUEUE_AHEAD - 3;

export type TopUp =
  | { kind: 'none' }
  | { kind: 'stop' }
  | { kind: 'refill'; n: number; resume: boolean };

/**
 * What the service does on a track/queue change. The station stops only when
 * neither the current track nor anything queued is a station track (the user
 * played something else). Otherwise it refills whenever fewer than REFILL_AT
 * picks are queued, even while a non-station track slotted in is playing.
 */
export function planTopUp(status: StationStatus, onStation: boolean, ahead: number, inFlight: boolean): TopUp {
  if (status !== 'playing' && status !== 'stopped') return { kind: 'none' };
  if (!onStation && ahead === 0) return status === 'playing' ? { kind: 'stop' } : { kind: 'none' };
  const resume = status === 'stopped';
  if (ahead >= REFILL_AT || inFlight) return resume ? { kind: 'refill', n: 0, resume } : { kind: 'none' };
  return { kind: 'refill', n: QUEUE_AHEAD - ahead, resume };
}

/** A context-menu item as a station seed (tracks have a duration; albums/artists come by menu type). */
export function seedFromMenuItem(item: any, type: string): Seed | null {
  if (!item || typeof item.id !== 'string') return null;
  if (item.duration) return { kind: 'track', track: item as Track };
  const t = type.toLowerCase();
  if (t === 'album' && item.title) return { kind: 'album', album: item };
  if (t === 'artist' && item.name) return { kind: 'artist', artist: item };
  return null;
}

export function canSeed(item: any, type: string): boolean {
  return seedFromMenuItem(item, type) !== null;
}
