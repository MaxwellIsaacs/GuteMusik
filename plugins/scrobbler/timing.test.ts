import { describe, it, expect } from 'vitest';
import { step, initialTiming, nextCheckIn, thresholdMs, TimingEvent, TimingState, TimingEffect, PlayMeta, MAX_SEGMENT_MS } from './timing';

const meta = (id: string, durationSec: number, source: 'navidrome' | 'spotify' = 'navidrome'): PlayMeta =>
  ({ trackId: id, title: `T ${id}`, artist: 'A', album: 'B', durationSec, source });

/** Fake clock + driver that ticks exactly when the machine asks. */
function harness(start = 1_000_000) {
  let now = start;
  let state: TimingState = initialTiming();
  const effects: TimingEffect[] = [];
  const send = (ev: TimingEvent) => {
    const r = step(state, ev, now);
    state = r.state;
    effects.push(...r.effects);
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = nextCheckIn(state, now);
      if (due === null || now + due > end) break;
      now += due;
      send({ type: 'tick' });
      if (due === 0) break;
    }
    now = end;
  };
  return {
    send, advance, effects,
    get state() { return state; },
    get now() { return now; },
    scrobbles: () => effects.filter(e => e.type === 'scrobble'),
    nowPlaying: () => effects.filter(e => e.type === 'nowPlaying'),
  };
}

describe('thresholdMs', () => {
  it('is half the duration, capped at 4 minutes, none under 30 s', () => {
    expect(thresholdMs(200)).toBe(100_000);
    expect(thresholdMs(600)).toBe(240_000);
    expect(thresholdMs(480)).toBe(240_000);
    expect(thresholdMs(30)).toBe(15_000);
    expect(thresholdMs(29)).toBeNull();
    expect(thresholdMs(0)).toBe(240_000);
  });
});

describe('scrobble timing', () => {
  it('announces now playing on start and scrobbles at 50%', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 200), playing: true });
    expect(h.nowPlaying()).toHaveLength(1);
    h.advance(99_000);
    expect(h.scrobbles()).toHaveLength(0);
    h.advance(1_000);
    expect(h.scrobbles()).toHaveLength(1);
    expect((h.scrobbles()[0] as any).play.startedAt).toBe(1_000_000);
  });

  it('scrobbles a long track at 4 minutes', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 1200), playing: true });
    h.advance(239_999);
    expect(h.scrobbles()).toHaveLength(0);
    h.advance(1);
    expect(h.scrobbles()).toHaveLength(1);
  });

  it('never scrobbles a track under 30 s, but still announces it', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 25), playing: true });
    h.advance(25_000);
    h.send({ type: 'ended' });
    expect(h.scrobbles()).toHaveLength(0);
    expect(h.nowPlaying()).toHaveLength(1);
  });

  it('does not count paused time', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 200), playing: true });
    h.advance(60_000);
    h.send({ type: 'playing', playing: false });
    h.advance(10 * 60_000);
    expect(h.scrobbles()).toHaveLength(0);
    h.send({ type: 'playing', playing: true });
    h.advance(39_000);
    expect(h.scrobbles()).toHaveLength(0);
    h.advance(1_000);
    expect(h.scrobbles()).toHaveLength(1);
  });

  it('is not fooled by seeking: only played wall time counts', () => {
    // A seek only moves the position; the machine never sees it, so skipping to
    // the end and letting the track end after 10 s does not scrobble.
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 200), playing: true });
    h.advance(10_000);
    h.send({ type: 'ended' });
    expect(h.scrobbles()).toHaveLength(0);
  });

  it('scrobbles once per play, even if it keeps playing', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 200), playing: true });
    h.advance(200_000);
    h.send({ type: 'playing', playing: false });
    h.send({ type: 'playing', playing: true });
    h.advance(200_000);
    h.send({ type: 'ended' });
    expect(h.scrobbles()).toHaveLength(1);
    expect(nextCheckIn(h.state, h.now)).toBeNull();
  });

  it('a repeat (new track event, same id) is a new play', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 60), playing: true });
    h.advance(60_000);
    h.send({ type: 'track', meta: meta('a', 60), playing: true });
    h.advance(60_000);
    h.send({ type: 'ended' });
    const s = h.scrobbles();
    expect(s).toHaveLength(2);
    expect((s[0] as any).play.key).not.toBe((s[1] as any).play.key);
  });

  it('a skip before the threshold does not scrobble; the next track starts fresh', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 200), playing: true });
    h.advance(50_000);
    h.send({ type: 'track', meta: meta('b', 200), playing: true });
    h.advance(50_000);
    expect(h.scrobbles()).toHaveLength(0);
    expect(h.nowPlaying().map(e => e.play.meta.trackId)).toEqual(['a', 'b']);
  });

  it('a track loaded paused announces on first play, not on load', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 200), playing: false });
    h.advance(300_000);
    expect(h.nowPlaying()).toHaveLength(0);
    h.send({ type: 'playing', playing: true });
    expect(h.nowPlaying()).toHaveLength(1);
    h.advance(100_000);
    expect(h.scrobbles()).toHaveLength(1);
  });

  it('re-announces after a long pause, not after a short one', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 400), playing: true });
    h.advance(5_000);
    h.send({ type: 'playing', playing: false });
    h.advance(5_000);
    h.send({ type: 'playing', playing: true });
    expect(h.nowPlaying()).toHaveLength(1);
    h.send({ type: 'playing', playing: false });
    h.advance(60_000);
    h.send({ type: 'playing', playing: true });
    expect(h.nowPlaying()).toHaveLength(2);
  });

  it('learns an unknown duration later', () => {
    const h = harness();
    h.send({ type: 'track', meta: meta('a', 0), playing: true });
    h.advance(50_000);
    h.send({ type: 'duration', durationSec: 90 });
    expect(h.scrobbles()).toHaveLength(1);
  });

  it('caps a stretch with no ticks (suspend) at MAX_SEGMENT_MS', () => {
    let state = step(initialTiming(), { type: 'track', meta: meta('a', 1200), playing: true }, 0).state;
    // No ticks for an hour, then a pause.
    state = step(state, { type: 'playing', playing: false }, 3_600_000).state;
    expect(state.play!.playedMs).toBe(MAX_SEGMENT_MS);
  });

  it('finalizes on track change: a play that crossed the line between ticks scrobbles', () => {
    let s = step(initialTiming(), { type: 'track', meta: meta('a', 100), playing: true }, 0).state;
    const r = step(s, { type: 'track', meta: meta('b', 100), playing: true }, 51_000);
    expect(r.effects.map(e => e.type)).toEqual(['scrobble', 'nowPlaying']);
  });

  it('asks for a tick no later than the threshold or the check interval', () => {
    const s = step(initialTiming(), { type: 'track', meta: meta('a', 40), playing: true }, 0).state;
    expect(nextCheckIn(s, 0)).toBe(15_000);
    expect(nextCheckIn(s, 10_000)).toBe(10_000);
    const paused = step(s, { type: 'playing', playing: false }, 1).state;
    expect(nextCheckIn(paused, 2)).toBeNull();
  });
});
