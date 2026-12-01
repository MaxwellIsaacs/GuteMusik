// Picking the MusicBrainz recording and release that a library track is.
// Library titles carry edition noise ("- 2011 Remaster", "(Deluxe Edition)")
// that MusicBrainz keeps out of titles, so both sides are normalized first.

import { MbRecording, MbRelease } from './mb';

/** Lowercase, no accents, "&" as "and", punctuation to single spaces. */
export function fold(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const EDITION = /\b(remaster(ed)?|re-?master|deluxe|edition|expanded|anniversary|bonus|version|mono|stereo|mix|edit|single|explicit|clean|live|demo|acoustic|instrumental|feat|ft|featuring|with|from|original|reissue|special|collector|super|legacy)\b/i;

/** A title for matching: drops edition/featuring groups and "- 2011 Remaster" tails, then folds. */
export function normalizeTitle(title: string): string {
  let t = title
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (m, inner: string) => (EDITION.test(inner) || /^\d{4}$/.test(inner.trim()) ? ' ' : m))
    .replace(/\s+[-–—]\s+(.*)$/, (m, tail: string) => (EDITION.test(tail) || /\d{4}/.test(tail) ? '' : m))
    .replace(/\s+(feat\.?|ft\.|featuring)\s+.*$/i, '');
  t = fold(t);
  return t || fold(title);
}

export interface TrackQuery {
  title: string;
  /** First credited artist. */
  artist: string;
  album?: string;
  /** Seconds; 0/undefined when unknown. */
  duration?: number;
}

const luceneQuote = (s: string) => `"${s.replace(/[\\"]/g, m => '\\' + m)}"`;

/** Search query for /ws/2/recording: exact phrase on the cleaned title and artist. */
export function recordingSearchQuery(q: TrackQuery): string {
  const title = q.title.replace(/\s+[-–—]\s+.*$/, '').replace(/\s*[([].*?[)\]]\s*/g, ' ').trim() || q.title;
  return `recording:${luceneQuote(title)} AND artist:${luceneQuote(q.artist)}`;
}

function artistMatches(rec: MbRecording, artist: string): boolean {
  const a = fold(artist);
  if (!a) return false;
  return (rec['artist-credit'] ?? []).some(c => {
    const n = fold(c.name);
    const m = fold(c.artist?.name ?? '');
    return n === a || m === a || (a.length > 3 && (n.includes(a) || a.includes(n)));
  });
}

/** Score a search hit; null when the title or artist does not match at all. */
export function scoreRecording(rec: MbRecording, q: TrackQuery): number | null {
  const want = normalizeTitle(q.title);
  const got = normalizeTitle(rec.title);
  let s: number;
  if (got === want) s = 10;
  else if (want.length > 3 && (got.startsWith(want) || want.startsWith(got))) s = 4;
  else return null;
  if (!artistMatches(rec, q.artist)) return null;
  if (q.duration && q.duration > 0 && rec.length) {
    const diff = Math.abs(rec.length / 1000 - q.duration);
    s += diff <= 3 ? 3 : diff <= 10 ? 1 : diff > 60 ? -3 : 0;
  }
  if (q.album) {
    const album = normalizeTitle(q.album);
    if ((rec.releases ?? []).some(r => normalizeTitle(r.title) === album)) s += 4;
  }
  // Recordings that are not the studio cut say so in the disambiguation.
  if (rec.disambiguation && /live|demo|remix|instrumental|acoustic/i.test(rec.disambiguation)) s -= 3;
  s += (rec.score ?? 0) / 100;
  return s;
}

export function pickRecording(recs: MbRecording[], q: TrackQuery): MbRecording | null {
  let best: MbRecording | null = null;
  let bestScore = -Infinity;
  for (const r of recs) {
    const s = scoreRecording(r, q);
    if (s !== null && s > bestScore) { best = r; bestScore = s; }
  }
  return best;
}

const dateKey = (d?: string) => (d && /^\d{4}/.test(d) ? d : '9999');

/** The release the library album most likely is: same title, official, an album, not a compilation, earliest. */
export function pickRelease(releases: MbRelease[] | undefined, album?: string): MbRelease | null {
  const list = releases ?? [];
  if (list.length === 0) return null;
  const want = album ? normalizeTitle(album) : '';
  const score = (r: MbRelease) => {
    let s = 0;
    if (want && normalizeTitle(r.title) === want) s += 8;
    if (r.status === 'Official') s += 2;
    const rg = r['release-group'];
    if (rg?.['primary-type'] === 'Album') s += 1;
    const sec = rg?.['secondary-types'] ?? [];
    if (sec.includes('Compilation')) s -= 3;
    if (sec.includes('Live')) s -= 2;
    return s;
  };
  return [...list].sort((a, b) => score(b) - score(a) || dateKey(a.date).localeCompare(dateKey(b.date)))[0];
}
