import { describe, it, expect, vi, afterEach } from 'vitest';
import { Track, Artist } from '../../types';
import { RadioDeps, RadioEngine } from './engine';
import { REFILL_AT, planTopUp, radio, setRadioHost, startPlan, startRadio } from './runtime';
import { QUEUE_AHEAD, seededRng } from './station';

const t = (id: string, artist: string, title: string): Track =>
  ({ id, title, artist, album: '', duration: '3:00', bitrate: '', format: '', liked: false, source: 'navidrome' });
const A = (name: string, genre: string): Artist => ({ id: name, name, genre, albumCount: 1, cover: '', desc: '' });

const lib = [A('Ride', 'Shoegaze'), A('Lush', 'Shoegaze'), A('Swans', 'Noise'), A('Low', 'Slowcore')];
const songs: Track[] = lib.flatMap(a => [1, 2, 3].map(i => t(`${a.name}-${i}`, a.name, `${a.name} song ${i}`)));

/** Library-only deps whose lookups take `delay` ms of (fake) time each. */
function slowDeps(delay: number): RadioDeps {
  const wait = <T,>(v: T) => new Promise<T>(r => setTimeout(() => r(v), delay));
  return {
    similarTracks: async () => [],
    similarArtists: async () => [],
    hasLastfm: async () => false,
    searchSongs: (q) => wait(songs.filter(s => q.toLowerCase().split(/\s+/).some(w => s.artist.toLowerCase().includes(w)))),
    albumTracks: () => wait([]),
    libraryArtists: () => lib,
    playable: () => true,
    rng: seededRng(3),
  };
}

afterEach(() => { vi.useRealTimers(); setRadioHost(null); radio.stop(); });

describe('startPlan / startRadio: never restart the playing track', () => {
  it('keeps the playing track when the station opens with it', () => {
    expect(startPlan(songs[0], songs[0].id)).toBe('keep');
    expect(startPlan(songs[0], songs[1].id)).toBe('play');
    expect(startPlan(songs[0], undefined)).toBe('play');
  });

  function host(currentId: string | undefined) {
    const h = { play: vi.fn(), queueAfterCurrent: vi.fn(), currentId: () => currentId };
    setRadioHost(h);
    return h;
  }

  it('radio from the playing track queues after it and never calls play', async () => {
    radio.setDeps(slowDeps(0));
    const h = host(songs[0].id);
    expect(await startRadio({ kind: 'track', track: songs[0] })).toBe(true);
    expect(h.play).not.toHaveBeenCalled();
    expect(h.queueAfterCurrent).toHaveBeenCalledTimes(1);
    const picks: Track[] = h.queueAfterCurrent.mock.calls[0][0];
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.map(p => p.id)).not.toContain(songs[0].id);
  });

  it('radio from another track starts that track', async () => {
    radio.setDeps(slowDeps(0));
    const h = host(songs[5].id);
    await startRadio({ kind: 'track', track: songs[0] });
    expect(h.queueAfterCurrent).not.toHaveBeenCalled();
    expect(h.play).toHaveBeenCalledTimes(1);
    expect(h.play.mock.calls[0][0].id).toBe(songs[0].id);
  });

  it('an album seed whose opener is already playing keeps it too', async () => {
    radio.setDeps({ ...slowDeps(0), albumTracks: async () => [songs[0], songs[1]] });
    const h = host(songs[0].id);
    await startRadio({ kind: 'album', album: { id: 'al', title: 'X', artist: 'Ride', trackCount: 2, size: 'medium', cover: '' } });
    expect(h.play).not.toHaveBeenCalled();
    expect(h.queueAfterCurrent).toHaveBeenCalled();
  });
});

describe('planTopUp', () => {
  it('stops only when nothing on or ahead belongs to the station', () => {
    expect(planTopUp('playing', false, 0, false)).toEqual({ kind: 'stop' });
    expect(planTopUp('stopped', false, 0, false)).toEqual({ kind: 'none' });
    expect(planTopUp('idle', true, 0, false)).toEqual({ kind: 'none' });
  });

  it('refills below the threshold, even with a non-station track slotted in', () => {
    expect(planTopUp('playing', true, 0, false)).toEqual({ kind: 'refill', n: QUEUE_AHEAD, resume: false });
    expect(planTopUp('playing', false, 2, false)).toEqual({ kind: 'refill', n: QUEUE_AHEAD - 2, resume: false });
    expect(planTopUp('playing', true, REFILL_AT, false)).toEqual({ kind: 'none' });
    expect(planTopUp('playing', true, 1, true)).toEqual({ kind: 'none' });
    expect(planTopUp('stopped', true, 1, false)).toEqual({ kind: 'refill', n: QUEUE_AHEAD - 1, resume: true });
  });
});

describe('never-empty refill (fake clock)', () => {
  it('every track end finds something to play, even with lookups slower than the tracks', async () => {
    vi.useFakeTimers();
    // A big library behind slow album lookups: refills take longer than a track.
    const albums = Array.from({ length: 60 }, (_, i) => ({ id: `al${i}`, title: `Album ${i}`, artist: `Band ${i}`, trackCount: 2, size: 'medium' as const, cover: '' }));
    const e = new RadioEngine({
      ...slowDeps(30),
      libraryArtists: () => [],
      libraryAlbums: () => albums,
      albumTracks: (id) => new Promise(res => setTimeout(() => res([t(`${id}-a`, `Band ${id}`, 'A'), t(`${id}-b`, `Band ${id}`, 'B')]), 30)),
    });
    const started = e.start({ kind: 'track', track: songs[0] });
    await vi.advanceTimersByTimeAsync(10_000);
    const r = (await started)!;
    expect(r).not.toBeNull();

    // A minimal player + service: the queue, top-ups on every change, and the queue-end hook.
    let current: Track | null = r.first;
    let queue: Track[] = [...r.picks];
    let inFlight = false;
    const topUp = () => {
      const ahead = queue.filter(q => e.isStationTrack(q.id)).length;
      const plan = planTopUp(e.getSnapshot().status, e.isStationTrack(current?.id), ahead, inFlight);
      if (plan.kind !== 'refill' || plan.n <= 0) return;
      inFlight = true;
      e.more(plan.n).then(p => { inFlight = false; queue.push(...p); topUp(); });
    };
    let fromHook = 0;
    const played: string[] = [r.first.id];
    for (let i = 0; i < 120; i++) {
      // Tracks "end" every 20 ms: faster than one lookup.
      await vi.advanceTimersByTimeAsync(20);
      let nextTrack: Track | null = queue.shift() ?? null;
      if (!nextTrack) { fromHook++; const p = e.nextPick(); await vi.advanceTimersByTimeAsync(2_000); nextTrack = await p; }
      expect(nextTrack).not.toBeNull();
      current = nextTrack;
      played.push(nextTrack!.id);
      topUp();
    }
    expect(played.length).toBe(121);
    expect(e.getSnapshot().status).toBe('playing');
    // The queue ran dry at some track ends (refills are slower than tracks) and the hook covered every one.
    expect(fromHook).toBeGreaterThan(0);
  });
});
