import { describe, it, expect } from 'vitest';
import {
  activity, heatmap, levels, levelOf, streaks, newObsessions, monthlyTopArtists, onThisDayWindows, summarizeDay, perDay,
  peakIndex, hourLabel, dayPart, utcParts, dayNumber, dayFromNumber, normName,
} from './aggregate';
import { Entry, DAY_S } from './history';
import { PERIODS, lastfmPeriod, lbRange, isPeriod } from './periods';

const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const e = (iso: string, artist = 'Slowdive', track = 'Alison'): Entry => [at(iso), artist, track];

describe('activity', () => {
  const entries = [
    e('2026-11-23T21:10:00Z'), // Monday
    e('2026-11-23T21:40:00Z', 'Ride', 'Vapour Trail'),
    e('2026-11-22T08:00:00Z'), // Sunday
    e('2026-10-02T13:00:00Z', 'Ride', 'Dreams Burn Down'),
  ];
  const a = activity(entries, utcParts);

  it('buckets hours and Monday-first weekdays', () => {
    expect(a.hours[21]).toBe(2);
    expect(a.hours[8]).toBe(1);
    expect(a.weekdays[0]).toBe(2);
    expect(a.weekdays[6]).toBe(1);
    expect(a.total).toBe(4);
  });

  it('counts days and artists per month', () => {
    expect(a.days.get('2026-11-23')).toBe(2);
    expect(a.months.get('2026-11')?.get('Slowdive')).toBe(2);
    expect(a.months.get('2026-10')?.get('Ride')).toBe(1);
  });
});

describe('labels and peaks', () => {
  it('peakIndex takes the first maximum and ignores all-zero', () => {
    expect(peakIndex([0, 3, 3, 1])).toBe(1);
    expect(peakIndex([0, 0])).toBeNull();
  });
  it('formats hours and parts of the day', () => {
    expect(hourLabel(0)).toBe('12 AM');
    expect(hourLabel(13)).toBe('1 PM');
    expect(dayPart(2)).toBe('late-night');
    expect(dayPart(19)).toBe('evening');
  });
});

describe('day numbers', () => {
  it('round-trips and is calendar based', () => {
    expect(dayFromNumber(dayNumber('2024-02-29'))).toBe('2024-02-29');
    expect(dayNumber('2024-03-01') - dayNumber('2024-02-28')).toBe(2);
  });
});

describe('heatmap', () => {
  const days = new Map([['2026-11-23', 10], ['2026-11-22', 1], ['2026-06-01', 40], ['2025-01-01', 99]]);
  // 2026-11-25 is a Wednesday.
  const h = heatmap(days, '2026-11-25', '2026-03-01', 53);

  it('is a weeks × 7 grid ending today, Monday-first', () => {
    const last = h.cells[h.cells.length - 1];
    expect(last.day).toBe('2026-11-25');
    expect(last.x).toBe(52);
    expect(last.y).toBe(2);
    expect(h.cells[0].y).toBe(0);
    expect(h.cells.length).toBe(52 * 7 + 3);
  });

  it('places counts and levels', () => {
    const mon = h.cells.find(c => c.day === '2026-11-23')!;
    expect(mon.count).toBe(10);
    expect(mon.y).toBe(0);
    expect(mon.level).toBeGreaterThan(0);
    expect(h.cells.find(c => c.day === '2026-06-01')!.level).toBe(4);
    expect(h.cells.find(c => c.day === '2026-11-24')!.level).toBe(0);
    // Out of range days are not drawn.
    expect(h.cells.some(c => c.day === '2025-01-01')).toBe(false);
  });

  it('marks days before the covered range', () => {
    expect(h.cells.find(c => c.day === '2026-02-27')!.covered).toBe(false);
    expect(h.cells.find(c => c.day === '2026-03-01')!.covered).toBe(true);
  });

  it('labels months on the first column that starts in them', () => {
    expect(h.months.map(m => m.label)).toContain('Jun');
    const xs = h.months.map(m => m.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it('levels: quartile thresholds over non-zero days', () => {
    const t = levels([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(t[0]).toBe(1);
    expect(levelOf(0, t)).toBe(0);
    expect(levelOf(1, t)).toBe(1);
    expect(levelOf(8, t)).toBe(4);
    expect(levels([])).toEqual([1, 2, 3, 4]);
  });
});

describe('streaks', () => {
  const m = (...ds: string[]) => new Map(ds.map(d => [d, 1]));

  it('current run ends today or yesterday', () => {
    expect(streaks(m('2026-11-23', '2026-11-24', '2026-11-25'), '2026-11-25').current).toBe(3);
    expect(streaks(m('2026-11-23', '2026-11-24'), '2026-11-25').current).toBe(2);
    expect(streaks(m('2026-11-22', '2026-11-23'), '2026-11-25').current).toBe(0);
  });

  it('finds the longest run and where it ended, across month ends', () => {
    const s = streaks(m('2026-01-30', '2026-01-31', '2026-02-01', '2026-02-02', '2026-03-10', '2026-11-25'), '2026-11-25');
    expect(s.longest).toBe(4);
    expect(s.longestEnd).toBe('2026-02-02');
    expect(s.activeDays).toBe(6);
  });

  it('ignores zero days and handles none', () => {
    expect(streaks(new Map([['2026-11-25', 0]]), '2026-11-25')).toEqual({ current: 0, longest: 0, longestEnd: null, activeDays: 0 });
  });
});

describe('newObsessions', () => {
  it('lists month artists missing from the year, matching names loosely', () => {
    const month = [{ name: 'The Cure' }, { name: 'Wednesday' }, { name: 'Björk' }, { name: 'Ride' }];
    const year = [{ name: 'Cure' }, { name: 'bjork' }, { name: 'Slowdive' }];
    expect(newObsessions(month, year).map(a => a.name)).toEqual(['Wednesday', 'Ride']);
    expect(normName('Beyoncé & The Band')).toBe('beyonce and the band');
  });
});

describe('monthlyTopArtists', () => {
  it('walks back n months across the year boundary', () => {
    const months = new Map([
      ['2026-01', new Map([['Ride', 3], ['Slowdive', 5]])],
      ['2025-12', new Map([['Lush', 2]])],
    ]);
    const out = monthlyTopArtists(months, '2026-01-15', 3);
    expect(out.map(m => m.month)).toEqual(['2025-11', '2025-12', '2026-01']);
    expect(out[2]).toMatchObject({ artist: 'Slowdive', count: 5, total: 8, label: 'Jan' });
    expect(out[0].artist).toBeNull();
  });
});

describe('onThisDayWindows', () => {
  it('one local-day window per earlier year back to registration', () => {
    const now = Math.floor(new Date(2026, 10, 28, 15, 0).getTime() / 1000);
    const since = Math.floor(new Date(2022, 5, 1).getTime() / 1000);
    const w = onThisDayWindows(now, since);
    expect(w.map(x => x.year)).toEqual([2025, 2024, 2023, 2022]);
    for (const x of w) {
      expect(new Date(x.from * 1000).getDate()).toBe(28);
      expect(new Date(x.from * 1000).getHours()).toBe(0);
      const span = x.to - x.from + 1;
      expect(span).toBeGreaterThanOrEqual(23 * 3600);
      expect(span).toBeLessThanOrEqual(25 * 3600);
    }
  });

  it('skips Feb 29 in common years', () => {
    const now = Math.floor(new Date(2028, 1, 29, 12).getTime() / 1000);
    const since = Math.floor(new Date(2019, 0, 1).getTime() / 1000);
    expect(onThisDayWindows(now, since).map(x => x.year)).toEqual([2024, 2020]);
  });
});

describe('summarizeDay and perDay', () => {
  it('counts plays, repeats and artists', () => {
    const s = summarizeDay([e('2020-01-01T10:00:00Z'), e('2020-01-01T11:00:00Z'), e('2020-01-01T12:00:00Z', 'Ride', 'Leave Them All Behind')]);
    expect(s.count).toBe(3);
    expect(s.top[0]).toEqual({ artist: 'Slowdive', track: 'Alison', plays: 2 });
    expect(s.artists).toEqual(['Slowdive', 'Ride']);
  });
  it('averages per day with at least one day', () => {
    expect(perDay(100, 0, 10 * DAY_S)).toBe(10);
    expect(perDay(5, 100, 100)).toBe(5);
  });
});

describe('periods', () => {
  it('maps every period to both services', () => {
    expect(PERIODS.map(lastfmPeriod)).toEqual(['7day', '1month', '3month', '6month', '12month', 'overall']);
    expect(PERIODS.map(lbRange)).toEqual(['week', 'month', 'quarter', 'half_yearly', 'year', 'all_time']);
    expect(isPeriod('3month')).toBe(true);
    expect(isPeriod('week')).toBe(false);
  });
});
