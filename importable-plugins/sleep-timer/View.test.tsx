import { afterEach, describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { withPluginAPI } from '@gutemusik/sdk/testing';
import type { Track } from '@gutemusik/sdk';
import { View } from './View';
import { clockTimer, extend, fadeGain, formatLeft, secondsLeft, step, timerStore, TRACK_STOP_MARGIN } from './timer';

const track: Track = { id: 't1', title: 'Karma Police', artist: 'Radiohead', album: 'OK Computer', duration: '4:24', bitrate: '', format: '', liked: false };
const idle = { currentTime: 0, duration: 0 };

afterEach(() => timerStore.set(null));

describe('sleep-timer', () => {
  it('renders off with nothing playing', () => {
    const html = renderToStaticMarkup(withPluginAPI(<View />));
    expect(html).toContain('Off.');
    expect(html).toContain('90 min');
  });

  it('shows the countdown when armed', () => {
    timerStore.set(clockTimer(30, Date.now(), 30));
    const html = renderToStaticMarkup(withPluginAPI(<View />));
    expect(html).toContain('Pausing in');
    expect(html).toMatch(/30:00|29:59/);
  });

  it('shows the armed track', () => {
    timerStore.set({ kind: 'track', trackId: 't1', fadeSec: 10 });
    const html = renderToStaticMarkup(withPluginAPI(<View />, {
      audio: { state: { currentTrack: track, currentTime: 200, duration: 264 } },
    }));
    expect(html).toContain('Pausing after this track');
    expect(html).toContain('Karma Police · Radiohead');
  });

  it('counts down clock and track timers', () => {
    expect(secondsLeft(clockTimer(1, 0, 0), 15_000, idle, undefined)).toBe(45);
    const t = { kind: 'track' as const, trackId: 't1', fadeSec: 0 };
    expect(secondsLeft(t, 0, { currentTime: 200, duration: 264 }, 't1')).toBeCloseTo(64 - TRACK_STOP_MARGIN);
    expect(secondsLeft(t, 0, { currentTime: 200, duration: 264 }, 't2')).toBeNull();
    expect(secondsLeft(t, 0, idle, 't1')).toBeNull();
  });

  it('fades linearly over the last fadeSec', () => {
    expect(fadeGain(100, 30)).toBe(1);
    expect(fadeGain(15, 30)).toBe(0.5);
    expect(fadeGain(-1, 30)).toBe(0);
    expect(fadeGain(5, 0)).toBe(1);
  });

  it('extends from now once expired, and turns a track timer into minutes', () => {
    expect(extend(clockTimer(1, 0, 0), 5, 0)).toMatchObject({ endsAt: 360_000 });
    expect(extend(clockTimer(1, 0, 0), 5, 120_000)).toMatchObject({ endsAt: 420_000 });
    expect(extend({ kind: 'track', trackId: 't1', fadeSec: 10 }, 5, 0)).toEqual({ kind: 'clock', endsAt: 300_000, fadeSec: 10 });
  });

  it('steps the service: wait, fade, finish the song, stop', () => {
    const clock = clockTimer(1, 0, 30); // ends at 60 s, fade from 30 s
    const playing = { trackId: 't1', isPlaying: true, currentTime: 100, duration: 264 };
    expect(step(clock, 10_000, playing, true)).toEqual({ do: 'wait' });
    expect(step(clock, 45_000, playing, true)).toEqual({ do: 'fade', gain: 0.5 });
    expect(step(clock, 45_000, { ...playing, isPlaying: false }, true)).toEqual({ do: 'wait' });
    expect(step(clock, 61_000, playing, true)).toEqual({ do: 'finish-track', trackId: 't1' });
    expect(step(clock, 61_000, playing, false)).toEqual({ do: 'stop' });
    expect(step(clock, 61_000, { ...playing, isPlaying: false }, true)).toEqual({ do: 'stop' });

    const song = { kind: 'track' as const, trackId: 't1', fadeSec: 10 };
    expect(step(song, 0, { ...playing, currentTime: 259.4 }, true)).toMatchObject({ do: 'fade' });
    expect(step(song, 0, { ...playing, currentTime: 263.7 }, true)).toEqual({ do: 'stop' });
    expect(step(song, 0, { ...playing, trackId: 't2' }, true)).toEqual({ do: 'wait' });
  });

  it('formats hours, minutes and seconds', () => {
    expect(formatLeft(59.2)).toBe('1:00');
    expect(formatLeft(3725)).toBe('1:02:05');
    expect(formatLeft(-3)).toBe('0:00');
  });
});
