import type { PluginStorageAPI } from '@gutemusik/sdk';

/** An armed timer: stop at a wall-clock time, or when one track ends. */
export type Timer =
  | { kind: 'clock'; endsAt: number; fadeSec: number }
  | { kind: 'track'; trackId: string; fadeSec: number };

// View and service live in the same bundle, so they share this module. The
// timer is session state on purpose: a restart should not pause music hours later.
let current: Timer | null = null;
const listeners = new Set<() => void>();

export const timerStore = {
  get: (): Timer | null => current,
  set(next: Timer | null) {
    current = next;
    listeners.forEach(l => l());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

/** Pausing this close to the end of a track beats letting the next one start. */
export const TRACK_STOP_MARGIN = 0.4;

/**
 * Seconds until the stop, or null when unknown (track mode on another track,
 * or no duration yet).
 */
export function secondsLeft(
  t: Timer,
  now: number,
  progress: { currentTime: number; duration: number },
  trackId: string | undefined,
): number | null {
  if (t.kind === 'clock') return (t.endsAt - now) / 1000;
  if (trackId !== t.trackId || !(progress.duration > 0)) return null;
  return progress.duration - progress.currentTime - TRACK_STOP_MARGIN;
}

/** Volume multiplier for `left` seconds remaining under a `fadeSec` fade: 1 until the fade, then linear to 0. */
export function fadeGain(left: number, fadeSec: number): number {
  if (fadeSec <= 0 || left >= fadeSec) return 1;
  return Math.max(0, left / fadeSec);
}

export function formatLeft(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export const clockTimer = (minutes: number, now: number, fadeSec: number): Timer =>
  ({ kind: 'clock', endsAt: now + minutes * 60_000, fadeSec });

/** Adds minutes to a clock timer; a track timer becomes a clock timer from now. */
export function extend(t: Timer, minutes: number, now: number): Timer {
  return t.kind === 'clock'
    ? { ...t, endsAt: Math.max(t.endsAt, now) + minutes * 60_000 }
    : clockTimer(minutes, now, t.fadeSec);
}

// Settings
export const FADE_OPTIONS = [0, 10, 30, 60] as const;
export const readFadeSec = (s: PluginStorageAPI): number => s.get<number>('fadeSec') ?? 30;
export const writeFadeSec = (s: PluginStorageAPI, v: number) => s.set('fadeSec', v);
/** When the clock runs out mid-song, let the song finish instead of cutting it. */
export const readFinishTrack = (s: PluginStorageAPI): boolean => s.get<boolean>('finishTrack') ?? true;
export const writeFinishTrack = (s: PluginStorageAPI, v: boolean) => s.set('finishTrack', v);

/** What one service tick should do. */
export type Step =
  | { do: 'wait' }                           // nothing to do; put any faded volume back
  | { do: 'fade'; gain: number }             // set volume to base * gain
  | { do: 'stop' }                           // pause, put volume back, disarm
  | { do: 'finish-track'; trackId: string }; // clock ran out mid-song: wait for the song

export function step(
  t: Timer,
  now: number,
  playback: { trackId: string | undefined; isPlaying: boolean; currentTime: number; duration: number },
  finishTrack: boolean,
): Step {
  const left = secondsLeft(t, now, playback, playback.trackId);
  if (left === null) return { do: 'wait' };
  if (left <= 0) {
    if (t.kind === 'clock' && finishTrack && playback.isPlaying && playback.trackId) {
      return { do: 'finish-track', trackId: playback.trackId };
    }
    return { do: 'stop' };
  }
  const gain = playback.isPlaying ? fadeGain(left, t.fadeSec) : 1;
  return gain < 1 ? { do: 'fade', gain } : { do: 'wait' };
}
