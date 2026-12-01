// Scrobble timing, as a pure state machine over a caller-supplied clock.
//
// Rules (shared by Last.fm and ListenBrainz):
// - "now playing" goes out when a play starts playing (again after a long pause);
// - a play scrobbles once it has PLAYED for half its duration or 4 minutes,
//   whichever comes first, and only if the track is at least 30 s long;
// - only wall-clock time spent playing counts: pauses add nothing and seeking
//   moves the position, not the clock, so it can neither fake nor lose time;
// - one scrobble per play. A new play is a new `track` event (track change, or
//   the same track again on repeat-one).
//
// The driver feeds events and calls `step` again with `tick` after
// `nextCheckIn` ms while playing. A single playing segment is capped at
// MAX_SEGMENT_MS so a missed tick (suspend, frozen webview) can't credit hours.

import { SourceId } from '../../types';

export const MIN_TRACK_SEC = 30;
export const MAX_THRESHOLD_MS = 4 * 60 * 1000;
/** The driver ticks at least this often while playing. */
export const CHECK_INTERVAL_MS = 15_000;
/** Longest stretch credited between two events/ticks. */
export const MAX_SEGMENT_MS = 60_000;
/** A pause at least this long re-announces "now playing" on resume. */
export const RENOTIFY_AFTER_PAUSE_MS = 30_000;

export interface PlayMeta {
  trackId: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds; 0 when unknown. */
  durationSec: number;
  source: SourceId;
}

export interface Play {
  /** Unique per play (track id + start time). */
  key: string;
  meta: PlayMeta;
  /** Epoch ms when the play started; the scrobble timestamp. */
  startedAt: number;
  playedMs: number;
  /** Epoch ms of the current playing segment's start, null while paused. */
  resumedAt: number | null;
  pausedAt: number | null;
  nowPlayingSent: boolean;
  scrobbled: boolean;
}

export interface TimingState { play: Play | null }

export type TimingEvent =
  | { type: 'track'; meta: PlayMeta | null; playing: boolean }
  | { type: 'playing'; playing: boolean }
  | { type: 'duration'; durationSec: number }
  | { type: 'tick' }
  | { type: 'ended' };

export type TimingEffect =
  | { type: 'nowPlaying'; play: Play }
  | { type: 'scrobble'; play: Play };

export const initialTiming = (): TimingState => ({ play: null });

/** Played ms needed to scrobble, or null if the track is too short to ever scrobble. */
export function thresholdMs(durationSec: number): number | null {
  if (!durationSec || durationSec <= 0) return MAX_THRESHOLD_MS; // unknown length: the 4-minute rule alone
  if (durationSec < MIN_TRACK_SEC) return null;
  return Math.min(durationSec * 500, MAX_THRESHOLD_MS);
}

/** Played time including the running segment, without mutating. */
export function playedAt(play: Play, now: number): number {
  if (play.resumedAt === null) return play.playedMs;
  return play.playedMs + Math.min(Math.max(0, now - play.resumedAt), MAX_SEGMENT_MS);
}

function settle(play: Play, now: number, keepPlaying: boolean): Play {
  if (play.resumedAt === null) return play;
  return { ...play, playedMs: playedAt(play, now), resumedAt: keepPlaying ? now : null };
}

function maybeScrobble(play: Play, effects: TimingEffect[]): Play {
  if (play.scrobbled) return play;
  const need = thresholdMs(play.meta.durationSec);
  if (need === null || play.playedMs < need) return play;
  const done = { ...play, scrobbled: true };
  effects.push({ type: 'scrobble', play: done });
  return done;
}

function announce(play: Play, effects: TimingEffect[]): Play {
  const p = { ...play, nowPlayingSent: true };
  effects.push({ type: 'nowPlaying', play: p });
  return p;
}

export function step(state: TimingState, ev: TimingEvent, now: number): { state: TimingState; effects: TimingEffect[] } {
  const effects: TimingEffect[] = [];
  let play = state.play;

  switch (ev.type) {
    case 'track': {
      if (play) play = maybeScrobble(settle(play, now, false), effects);
      if (!ev.meta) return { state: { play: null }, effects };
      play = {
        key: `${ev.meta.trackId}@${now}`,
        meta: ev.meta,
        startedAt: now,
        playedMs: 0,
        resumedAt: ev.playing ? now : null,
        pausedAt: ev.playing ? null : now,
        nowPlayingSent: false,
        scrobbled: false,
      };
      if (ev.playing) play = announce(play, effects);
      break;
    }
    case 'playing': {
      if (!play) break;
      if (ev.playing) {
        if (play.resumedAt !== null) break;
        const pausedFor = play.pausedAt === null ? 0 : now - play.pausedAt;
        play = { ...play, resumedAt: now, pausedAt: null };
        if (!play.scrobbled && (!play.nowPlayingSent || pausedFor >= RENOTIFY_AFTER_PAUSE_MS)) play = announce(play, effects);
      } else {
        if (play.resumedAt === null) break;
        play = maybeScrobble(settle(play, now, false), effects);
        play = { ...play, pausedAt: now };
      }
      break;
    }
    case 'duration': {
      if (!play || play.meta.durationSec > 0 || !(ev.durationSec > 0)) break;
      play = { ...play, meta: { ...play.meta, durationSec: ev.durationSec } };
      play = maybeScrobble(settle(play, now, true), effects);
      break;
    }
    case 'tick': {
      if (!play) break;
      play = maybeScrobble(settle(play, now, true), effects);
      break;
    }
    case 'ended': {
      if (play) maybeScrobble(settle(play, now, false), effects);
      play = null;
      break;
    }
  }
  return { state: { play }, effects };
}

/** Ms until the driver should tick again, or null when no timer is needed. */
export function nextCheckIn(state: TimingState, now: number): number | null {
  const play = state.play;
  if (!play || play.resumedAt === null || play.scrobbled) return null;
  const need = thresholdMs(play.meta.durationSec);
  if (need === null) return null;
  const left = need - playedAt(play, now);
  return Math.max(0, Math.min(left, CHECK_INTERVAL_MS));
}
