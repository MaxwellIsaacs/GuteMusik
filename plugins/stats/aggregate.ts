// Pure maths over scrobbles and top lists: clock and weekday histograms,
// daily counts, the year heatmap grid, streaks, monthly top artists, new
// obsessions and the "on this day" windows. Time-zone dependent parts go
// through `Parts` so tests can pin UTC.

import { Entry, DAY_S } from './history';

export interface Parts {
  hour: number;
  /** Monday = 0. */
  weekday: number;
  /** YYYY-MM-DD */
  day: string;
  /** YYYY-MM */
  month: string;
}
export type PartsFn = (unixS: number) => Parts;

const pad = (n: number) => String(n).padStart(2, '0');

export const localParts: PartsFn = (s) => {
  const d = new Date(s * 1000);
  const month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  return { hour: d.getHours(), weekday: (d.getDay() + 6) % 7, day: `${month}-${pad(d.getDate())}`, month };
};

export const utcParts: PartsFn = (s) => {
  const d = new Date(s * 1000);
  const iso = d.toISOString();
  return { hour: d.getUTCHours(), weekday: (d.getUTCDay() + 6) % 7, day: iso.slice(0, 10), month: iso.slice(0, 7) };
};

/** Days since the epoch for a YYYY-MM-DD key (calendar arithmetic, zone free). */
export const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
export const dayFromNumber = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Activity {
  hours: number[];
  weekdays: number[];
  /** Scrobbles per day key. */
  days: Map<string, number>;
  /** Artist counts per month key. */
  months: Map<string, Map<string, number>>;
  total: number;
}

/** One pass over the cached history. */
export function activity(entries: Entry[], parts: PartsFn = localParts): Activity {
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  const days = new Map<string, number>();
  const months = new Map<string, Map<string, number>>();
  for (const [ts, artist] of entries) {
    const p = parts(ts);
    hours[p.hour]++;
    weekdays[p.weekday]++;
    days.set(p.day, (days.get(p.day) ?? 0) + 1);
    let m = months.get(p.month);
    if (!m) { m = new Map(); months.set(p.month, m); }
    m.set(artist, (m.get(artist) ?? 0) + 1);
  }
  return { hours, weekdays, days, months, total: entries.length };
}

/** Index of the largest bucket (first on ties), or null when all are zero. */
export function peakIndex(xs: number[]): number | null {
  let best = -1;
  let bestV = 0;
  xs.forEach((v, i) => { if (v > bestV) { best = i; bestV = v; } });
  return best < 0 ? null : best;
}

export function hourLabel(h: number): string {
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n} ${h < 12 ? 'AM' : 'PM'}`;
}

export function dayPart(h: number): string {
  if (h < 5) return 'late-night';
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  if (h < 21) return 'evening';
  return 'night';
}

// ─── Heatmap ───────────────────────────────────────────────────────

export interface HeatCell { x: number; y: number; day: string; count: number; level: number; covered: boolean }
export interface Heatmap { cells: HeatCell[]; weeks: number; months: { x: number; label: string }[]; max: number }

/** Count thresholds for levels 1..4: quartiles of the non-zero days. */
export function levels(counts: number[]): number[] {
  const xs = counts.filter(c => c > 0).sort((a, b) => a - b);
  if (xs.length === 0) return [1, 2, 3, 4];
  const q = (f: number) => xs[Math.min(xs.length - 1, Math.floor(f * xs.length))];
  return [1, Math.max(2, q(0.25)), Math.max(3, q(0.5)), Math.max(4, q(0.75))];
}

export function levelOf(count: number, t: number[]): number {
  if (count <= 0) return 0;
  let l = 1;
  for (let i = 1; i < t.length; i++) if (count >= t[i]) l = i + 1;
  return l;
}

/**
 * A weeks × 7 grid ending with the week of `today` (columns are Monday-first
 * weeks). Days after today are omitted; days before `coveredFrom` are marked
 * uncovered (history not fetched yet).
 */
export function heatmap(days: Map<string, number>, today: string, coveredFrom: string | null, weeks = 53): Heatmap {
  const t = dayNumber(today);
  // 1970-01-01 was a Thursday: weekday index (Mon=0) is (n + 3) % 7.
  const todayWd = (((t + 3) % 7) + 7) % 7;
  const first = t - todayWd - (weeks - 1) * 7;
  const cov = coveredFrom ? dayNumber(coveredFrom) : Infinity;
  const raw: { x: number; y: number; n: number; count: number }[] = [];
  for (let n = first; n <= t; n++) {
    const off = n - first;
    raw.push({ x: Math.floor(off / 7), y: off % 7, n, count: days.get(dayFromNumber(n)) ?? 0 });
  }
  const thresholds = levels(raw.map(r => r.count));
  const cells = raw.map(r => {
    const day = dayFromNumber(r.n);
    return { x: r.x, y: r.y, day, count: r.count, level: levelOf(r.count, thresholds), covered: r.n >= cov };
  });
  const months: { x: number; label: string }[] = [];
  let lastMonth = '';
  for (const c of cells) {
    if (c.y !== 0) continue;
    const m = c.day.slice(0, 7);
    if (m !== lastMonth) {
      if (lastMonth || c.day.slice(8) <= '07') months.push({ x: c.x, label: MONTHS[Number(m.slice(5)) - 1] });
      lastMonth = m;
    }
  }
  return { cells, weeks, months, max: Math.max(0, ...raw.map(r => r.count)) };
}

// ─── Streaks ───────────────────────────────────────────────────────

export interface Streaks {
  current: number;
  longest: number;
  longestEnd: string | null;
  activeDays: number;
}

/**
 * Runs of consecutive days with at least one scrobble. `current` ends today,
 * or yesterday (today isn't over yet).
 */
export function streaks(days: Map<string, number>, today: string): Streaks {
  const ns = [...days.entries()].filter(([, c]) => c > 0).map(([d]) => dayNumber(d)).sort((a, b) => a - b);
  if (ns.length === 0) return { current: 0, longest: 0, longestEnd: null, activeDays: 0 };
  let longest = 1;
  let longestEnd = ns[0];
  let run = 1;
  for (let i = 1; i < ns.length; i++) {
    run = ns[i] === ns[i - 1] + 1 ? run + 1 : 1;
    if (run > longest) { longest = run; longestEnd = ns[i]; }
  }
  const set = new Set(ns);
  const t = dayNumber(today);
  let d = set.has(t) ? t : set.has(t - 1) ? t - 1 : null;
  let current = 0;
  while (d !== null && set.has(d)) { current++; d--; }
  return { current, longest, longestEnd: dayFromNumber(longestEnd), activeDays: ns.length };
}

// ─── Top lists ─────────────────────────────────────────────────────

/** Name identity for matching across lists and services. */
export function normName(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^the\s+/, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Artists in the recent top that are not in the longer top, in recent order. */
export function newObsessions<T extends { name: string }>(recent: T[], longer: T[], limit = 12): T[] {
  const known = new Set(longer.map(a => normName(a.name)));
  return recent.filter(a => !known.has(normName(a.name))).slice(0, limit);
}

export interface MonthTop { month: string; label: string; artist: string | null; count: number; total: number }

/** The most played artist of each of the last `n` months (oldest first), ending with `today`'s month. */
export function monthlyTopArtists(months: Map<string, Map<string, number>>, today: string, n = 12): MonthTop[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  const out: MonthTop[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = y * 12 + m - i;
    const key = `${Math.floor(k / 12)}-${pad((k % 12) + 1)}`;
    const counts = months.get(key);
    let artist: string | null = null;
    let count = 0;
    let total = 0;
    counts?.forEach((c, a) => { total += c; if (c > count) { count = c; artist = a; } });
    out.push({ month: key, label: MONTHS[k % 12], artist, count, total });
  }
  return out;
}

// ─── Header / on this day ─────────────────────────────────────────

/** Scrobbles per day since `sinceS`, at least over one day. */
export function perDay(total: number, sinceS: number, nowS: number): number {
  const days = Math.max(1, (nowS - sinceS) / DAY_S);
  return total / days;
}

export interface YearWindow { year: number; yearsAgo: number; from: number; to: number }

/**
 * Local-midnight windows for today's date in each earlier year back to
 * `sinceS`'s year (newest first). Feb 29 only exists in leap years.
 */
export function onThisDayWindows(nowS: number, sinceS: number, maxYears = 20): YearWindow[] {
  const now = new Date(nowS * 1000);
  const since = new Date(sinceS * 1000).getFullYear();
  const out: YearWindow[] = [];
  for (let i = 1; i <= maxYears; i++) {
    const year = now.getFullYear() - i;
    if (year < since) break;
    const start = new Date(year, now.getMonth(), now.getDate());
    if (start.getMonth() !== now.getMonth()) continue; // Feb 29 in a common year
    const end = new Date(year, now.getMonth(), now.getDate() + 1);
    out.push({ year, yearsAgo: i, from: Math.floor(start.getTime() / 1000), to: Math.floor(end.getTime() / 1000) - 1 });
  }
  return out;
}

export interface DaySummary { count: number; top: { artist: string; track: string; plays: number }[]; artists: string[] }

/** What a day's scrobbles were: count, most repeated tracks, artists by plays. */
export function summarizeDay(entries: Entry[], topN = 3): DaySummary {
  const tracks = new Map<string, { artist: string; track: string; plays: number }>();
  const artists = new Map<string, number>();
  for (const [, artist, track] of entries) {
    const k = `${normName(artist)}|${normName(track)}`;
    const t = tracks.get(k);
    if (t) t.plays++; else tracks.set(k, { artist, track, plays: 1 });
    artists.set(artist, (artists.get(artist) ?? 0) + 1);
  }
  const top = [...tracks.values()].sort((a, b) => b.plays - a.plays).slice(0, topN);
  return { count: entries.length, top, artists: [...artists.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a) };
}
