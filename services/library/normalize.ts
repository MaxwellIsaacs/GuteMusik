import { Album, Artist, Track } from '../../types';

// Pure text normalization used to match the same album / artist / track across
// Navidrome and Spotify. See merge.ts for how the keys are used.

/** Words that mark a re-release of the same recording; segments holding them are dropped. */
const EDITION_WORDS = [
  'remaster', 'remastered', 'deluxe', 'edition', 'expanded', 'anniversary',
  'bonus', 'version', 'mono', 'stereo', 'explicit',
];
/** Words that mark a different recording; a segment holding one is never dropped. */
const DISTINCT_WORDS = ['live', 'remix', 'acoustic', 'demo', 'instrumental'];

const EDITION_RE = new RegExp(`\\b(?:${EDITION_WORDS.join('|')})\\b`);
const DISTINCT_RE = new RegExp(`\\b(?:${DISTINCT_WORDS.join('|')})\\b`);
/** `feat.` / `ft.` / `featuring` and everything after it up to a closing bracket or the end. */
const FEAT_RE = /(?:\bfeat\.|\bft\.|\bfeaturing\b)[^)\]]*/g;
const BRACKET_RE = /[([][^()[\]]*[)\]]/g;
const DASH_SPLIT_RE = /\s+[-–—]\s+/;

function isEditionSegment(segment: string): boolean {
  return EDITION_RE.test(segment) && !DISTINCT_RE.test(segment);
}

export function normalizeText(s: string | null | undefined): string {
  if (!s) return '';
  let t = s.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '');
  t = t.replace(/&/g, ' and ');
  t = t.replace(FEAT_RE, ' ');
  t = t.replace(BRACKET_RE, (seg) => (isEditionSegment(seg) ? ' ' : seg));
  // Trailing " - 2003 Remaster" style suffixes (possibly several).
  const parts = t.split(DASH_SPLIT_RE);
  while (parts.length > 1 && isEditionSegment(parts[parts.length - 1])) parts.pop();
  t = parts.join(' ');
  t = t.replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^the /, '');
  return t;
}

// " feat" must be followed by "." / "uring" / a space so "Little Feat" stays whole.
// " and " splits like " & " so "Simon & Garfunkel" and "Simon and Garfunkel" agree.
const ARTIST_SPLIT_RE = /,|;| & | and | x | feat(?:\.|uring\b|\s)| ft\./i;

/** The first credited artist, normalized: "Daft Punk, Pharrell Williams" -> "daft punk". */
export function primaryArtist(s: string | null | undefined): string {
  if (!s) return '';
  const idx = s.search(ARTIST_SPLIT_RE);
  return normalizeText(idx >= 0 ? s.slice(0, idx) : s);
}

export function albumKey(a: Album): string {
  return primaryArtist(a.artist) + '|' + normalizeText(a.title);
}

export function artistKey(a: Artist): string {
  return normalizeText(a.name);
}

export function trackKey(t: Track): string {
  return primaryArtist(t.artist) + '|' + normalizeText(t.title);
}
