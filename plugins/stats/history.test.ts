import { describe, it, expect } from 'vitest';
import {
  Entry, HistoryState, DAY_S, WINDOW_DAYS, emptyHistory, mergeEntries, nextCursor, prune, reviveHistory, syncHistory, windowStart,
} from './history';

const NOW = 1_800_000_000;

/** A fake service over a fixed scrobble list: newest `page` entries in [from, to]. */
function fakeService(all: Entry[], page = 3) {
  const calls: [number, number][] = [];
  const sorted = [...all].sort((a, b) => b[0] - a[0]);
  const fetchWindow = async (from: number, to: number) => {
    calls.push([from, to]);
    const inWin = sorted.filter(e => e[0] >= from && e[0] <= to);
    return { entries: inWin.slice(0, page), full: inWin.length > page };
  };
  return { fetchWindow, calls };
}

const e = (ts: number, artist = 'A', track = `t${ts}`): Entry => [ts, artist, track];

describe('mergeEntries', () => {
  it('merges newest-first and drops exact duplicates', () => {
    const a = [e(10), e(8), e(5)];
    const b = [e(9), e(8), e(4)];
    expect(mergeEntries(a, b).map(x => x[0])).toEqual([10, 9, 8, 5, 4]);
  });

  it('keeps different tracks at the same second', () => {
    const out = mergeEntries([e(7, 'A', 'x')], [e(7, 'A', 'y'), e(7, 'A', 'x')]);
    expect(out.map(x => x[2]).sort()).toEqual(['x', 'y']);
  });

  it('sorts an unsorted incoming batch', () => {
    expect(mergeEntries([], [e(1), e(3), e(2)]).map(x => x[0])).toEqual([3, 2, 1]);
  });
});

describe('nextCursor', () => {
  it('drops to the oldest timestamp of a full batch', () => {
    expect(nextCursor({ from: 0, to: 100, cursor: 100 }, { entries: [e(90), e(80)], full: true })).toBe(80);
  });
  it('is null for a short batch', () => {
    expect(nextCursor({ from: 0, to: 100, cursor: 100 }, { entries: [e(90)], full: false })).toBeNull();
  });
  it('steps a second down when a full page sits on the cursor', () => {
    expect(nextCursor({ from: 0, to: 100, cursor: 50 }, { entries: [e(50, 'a'), e(50, 'b')], full: true })).toBe(49);
  });
  it('is null below the window start', () => {
    expect(nextCursor({ from: 60, to: 100, cursor: 60 }, { entries: [e(60, 'a')], full: true })).toBeNull();
  });
});

describe('prune', () => {
  it('drops entries older than the window and raises lo', () => {
    const start = windowStart(NOW);
    const s: HistoryState = { ...emptyHistory('u', 'lastfm', NOW), entries: [e(NOW - 10), e(start + 1), e(start - 5)], lo: start - 100, done: true };
    const p = prune(s, NOW);
    expect(p.entries.map(x => x[0])).toEqual([NOW - 10, start + 1]);
    expect(p.lo).toBe(start);
    expect(p.done).toBe(true);
  });

  it('is a no-op when nothing is out of range', () => {
    const s: HistoryState = { ...emptyHistory('u', 'lastfm', NOW), entries: [e(NOW - 10)], lo: NOW - 20 };
    expect(prune(s, NOW)).toBe(s);
  });
});

describe('syncHistory', () => {
  const data = [e(NOW - 10), e(NOW - 20), e(NOW - 30), e(NOW - 40), e(NOW - 50), e(NOW - 60, 'B'), e(NOW - DAY_S * 10)];
  // Older than the window: must never be fetched into the history.
  const ancient = e(NOW - (WINDOW_DAYS + 5) * DAY_S);

  it('first sync backfills the whole window, newest first', async () => {
    const svc = fakeService([...data, ancient]);
    const progress: number[] = [];
    const s = await syncHistory(emptyHistory('u', 'lastfm', NOW), { fetchWindow: svc.fetchWindow, nowS: NOW, onProgress: x => { progress.push(x.entries.length); } });
    expect(s.entries.map(x => x[0])).toEqual(data.map(x => x[0]));
    expect(s.done).toBe(true);
    expect(s.lo).toBe(windowStart(NOW));
    expect(s.hi).toBe(NOW);
    // Progress grows batch by batch.
    expect(progress[0]).toBe(3);
    expect(progress[progress.length - 1]).toBe(data.length);
    // Every request is bounded below by the window start.
    expect(svc.calls.every(([from]) => from === windowStart(NOW))).toBe(true);
  });

  it('incremental refresh only asks for scrobbles since the newest cached', async () => {
    const svc = fakeService(data);
    const first = await syncHistory(emptyHistory('u', 'lastfm', NOW), { fetchWindow: svc.fetchWindow, nowS: NOW });
    const later = NOW + 1000;
    const fresh = [e(later - 1), e(later - 2), e(later - 3), e(later - 4)];
    const svc2 = fakeService([...fresh, ...data]);
    const s = await syncHistory(first, { fetchWindow: svc2.fetchWindow, nowS: later });
    expect(s.entries.slice(0, 4).map(x => x[0])).toEqual(fresh.map(x => x[0]));
    expect(s.entries.length).toBe(data.length + fresh.length);
    expect(s.hi).toBe(later);
    expect(s.fwd).toBeUndefined();
    // Never reaches below the old high-water mark.
    expect(svc2.calls.every(([from]) => from === NOW)).toBe(true);
  });

  it('resumes a stopped backfill where it left off', async () => {
    const svc = fakeService(data);
    let n = 0;
    const partial = await syncHistory(emptyHistory('u', 'lastfm', NOW), { fetchWindow: svc.fetchWindow, nowS: NOW, onProgress: () => { n++; }, stopped: () => n >= 1 });
    expect(partial.done).toBe(false);
    expect(partial.entries.length).toBe(3);
    expect(partial.lo).toBe(NOW - 30);
    const svc2 = fakeService(data);
    const s = await syncHistory(partial, { fetchWindow: svc2.fetchWindow, nowS: NOW });
    expect(s.done).toBe(true);
    expect(s.entries.length).toBe(data.length);
    expect(svc2.calls[0]).toEqual([windowStart(NOW), NOW - 30]);
  });

  it('keeps an unfinished refresh pull and does not raise hi until it completes', async () => {
    const base: HistoryState = { ...emptyHistory('u', 'lastfm', NOW), entries: data, lo: windowStart(NOW), hi: NOW, done: true };
    const later = NOW + 100;
    const fresh = [e(later - 1), e(later - 2), e(later - 3), e(later - 4), e(later - 5)];
    const svc = fakeService([...fresh, ...data]);
    let n = 0;
    const s = await syncHistory(base, { fetchWindow: svc.fetchWindow, nowS: later, onProgress: () => { n++; }, stopped: () => n >= 1 });
    expect(s.fwd).toBeDefined();
    expect(s.hi).toBe(NOW);
    const done = await syncHistory(s, { fetchWindow: fakeService([...fresh, ...data]).fetchWindow, nowS: later });
    expect(done.fwd).toBeUndefined();
    expect(done.hi).toBe(later);
    expect(done.entries.length).toBe(data.length + fresh.length);
  });

  it('gets past a full page of identical timestamps', async () => {
    const same = [e(NOW - 5, 'a', '1'), e(NOW - 5, 'a', '2'), e(NOW - 5, 'a', '3'), e(NOW - 5, 'a', '4'), e(NOW - 9)];
    const s = await syncHistory(emptyHistory('u', 'lastfm', NOW), { fetchWindow: fakeService(same).fetchWindow, nowS: NOW });
    expect(s.done).toBe(true);
    expect(s.entries.map(x => x[0])).toContain(NOW - 9);
  });
});

describe('reviveHistory', () => {
  it('accepts its own shape for the same account only', () => {
    const s = { ...emptyHistory('u', 'lastfm', NOW), entries: [e(1)] };
    expect(reviveHistory(JSON.parse(JSON.stringify(s)), 'u', 'lastfm')?.entries).toEqual([e(1)]);
    expect(reviveHistory(s, 'other', 'lastfm')).toBeNull();
    expect(reviveHistory(s, 'u', 'listenbrainz')).toBeNull();
    expect(reviveHistory({ v: 2 }, 'u', 'lastfm')).toBeNull();
    expect(reviveHistory(null, 'u', 'lastfm')).toBeNull();
  });
});
