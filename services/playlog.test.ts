import { describe, expect, it } from 'vitest';
import { lastPlayedSec, MAX_PLAYS_PER_TRACK, PlayLog, PlayRecorder, playCount, recordPlay } from './playlog';
import { PlayMeta } from '../plugins/scrobbler/timing';

describe('recordPlay', () => {
  it('appends start times per track and leaves the input alone', () => {
    const a: PlayLog = {};
    const b = recordPlay(recordPlay(a, 't1', 100), 't1', 200);
    expect(b).toEqual({ t1: [100, 200] });
    expect(a).toEqual({});
  });

  it('drops the oldest plays past the cap', () => {
    let log: PlayLog = {};
    for (let i = 0; i < MAX_PLAYS_PER_TRACK + 3; i++) log = recordPlay(log, 't', i);
    expect(log.t.length).toBe(MAX_PLAYS_PER_TRACK);
    expect(log.t[0]).toBe(3);
    expect(lastPlayedSec(log, 't')).toBe(MAX_PLAYS_PER_TRACK + 2);
  });

  it('reports count and last play, or nothing for an unknown track', () => {
    const log = recordPlay({}, 't', 5);
    expect(playCount(log, 't')).toBe(1);
    expect(playCount(log, 'other')).toBe(0);
    expect(lastPlayedSec(log, 'other')).toBeNull();
  });
});

describe('PlayRecorder', () => {
  const meta = (durationSec: number): PlayMeta => ({ trackId: 't', title: 'T', artist: 'A', album: '', durationSec, source: 'navidrome' });

  // Plays `seconds` of audio in 15 s ticks, the way the driver does.
  function playFor(r: PlayRecorder, startMs: number, seconds: number, durationSec: number) {
    r.feed({ type: 'track', meta: meta(durationSec), playing: true }, startMs);
    for (let t = 15; t <= seconds; t += 15) r.feed({ type: 'tick' }, startMs + t * 1000);
    r.feed({ type: 'ended' }, startMs + seconds * 1000);
  }

  it('counts a play once it has passed half the track, stamped with its start', () => {
    const plays: Array<[string, number]> = [];
    const r = new PlayRecorder((id, at) => plays.push([id, at]));
    playFor(r, 1_000_000, 120, 200);
    expect(plays).toEqual([['t', 1000]]);
  });

  it('does not count a skip', () => {
    const plays: Array<[string, number]> = [];
    const r = new PlayRecorder((id, at) => plays.push([id, at]));
    playFor(r, 1_000_000, 30, 200);
    expect(plays).toEqual([]);
  });

  it('does not count tracks under 30 s', () => {
    const plays: Array<[string, number]> = [];
    const r = new PlayRecorder((id, at) => plays.push([id, at]));
    playFor(r, 1_000_000, 25, 25);
    expect(plays).toEqual([]);
  });

  it('asks for a tick while playing and none when idle', () => {
    const r = new PlayRecorder(() => {});
    expect(r.feed({ type: 'track', meta: meta(200), playing: true }, 0)).toBe(15_000);
    expect(r.feed({ type: 'playing', playing: false }, 1000)).toBeNull();
  });
});
