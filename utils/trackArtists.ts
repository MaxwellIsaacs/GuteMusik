import { Artist, ArtistCredit, Track } from '../types';
import { normalizeText } from '../services/library/normalize';
import { KNOWN_SINGLE_ARTISTS } from './artistParser';

// Turns a track's artist credit into individually linkable names. Structured
// per-artist data (Spotify, OpenSubsonic `artists`) wins; otherwise the joined
// string is split on ", ", " & " and " feat. ", conservatively.

/** One linkable name plus the text shown before it ("" for the first). */
export interface CreditPart extends ArtistCredit { sep: string }

/** Artist id for a name, or undefined when the library does not know the name. */
export type ArtistLookup = (name: string) => string | undefined;

const lookups = new WeakMap<Artist[], ArtistLookup>();

/** Case/accent-insensitive name lookup over a library artist list; cached per list. */
export function artistLookup(artists: Artist[]): ArtistLookup {
  let fn = lookups.get(artists);
  if (!fn) {
    const byName = new Map<string, string>();
    for (const a of artists) {
      const k = normalizeText(a.name);
      if (k && !byName.has(k)) byName.set(k, a.id);
    }
    fn = (name: string) => byName.get(normalizeText(name));
    lookups.set(artists, fn);
  }
  return fn;
}

const SPLIT_RE = /(\s*,\s*|\s+&\s+|\s+(?:feat\.|ft\.|featuring)\s+)/i;
/** After a comma these continue the same name: "Tyler, The Creator", "Sammy Davis, Jr.", "Name, III". */
const COMMA_CONTINUATION_RE = /^(?:the\s|jr\.?$|sr\.?$|[IVX]+$)/i;

/** Splits a joined artist string, keeping the original separators so the line reads the same. */
export function splitArtistString(s: string, lookup: ArtistLookup): { name: string; sep: string }[] {
  const text = s.trim();
  const tokens = text.split(SPLIT_RE);
  const pieces = tokens.filter((_, i) => i % 2 === 0).map(p => p.trim());
  const seps = tokens.filter((_, i) => i % 2 === 1);
  if (pieces.length < 2 || pieces.some(p => !p)) return [{ name: text, sep: '' }];

  const known = (name: string) => lookup(name) !== undefined || KNOWN_SINGLE_ARTISTS.has(name.toLowerCase());
  const join = (i: number, j: number) => {
    let out = pieces[i];
    for (let k = i; k < j; k++) out += seps[k] + pieces[k + 1];
    return out;
  };
  const isFeat = (sep: string) => !/^[,&]$/.test(sep.trim());
  const glue = (left: string, sep: string, right: string) => {
    const kind = sep.trim().toLowerCase();
    if (kind === ',') return COMMA_CONTINUATION_RE.test(right);
    // " & " only splits when it separates artists we know: "Mumford & Sons" stays whole.
    if (kind === '&') return /^the\s/i.test(right) || (!known(left) && !known(right));
    return false; // feat. / ft. / featuring always separate artists
  };

  const out: { name: string; sep: string }[] = [];
  let i = 0;
  while (i < pieces.length) {
    // The longest run starting here that is a known artist ("Crosby, Stills, Nash & Young").
    // feat. never joins a name (and name normalization drops "feat. ..."), so a run stops there.
    let end = i;
    while (end + 1 < pieces.length && !isFeat(seps[end])) end++;
    let j = i;
    for (let k = end; k > i; k--) {
      if (known(join(i, k))) { j = k; break; }
    }
    while (j + 1 < pieces.length && glue(pieces[j], seps[j], pieces[j + 1])) j++;
    out.push({ name: join(i, j), sep: i === 0 ? '' : seps[i - 1] });
    i = j + 1;
  }
  return out;
}

/** The linkable artists of a track, each with an id when one is known. */
export function trackCredits(t: Pick<Track, 'artist' | 'artistId' | 'artists'>, lookup: ArtistLookup): CreditPart[] {
  const structured = (t.artists ?? []).filter(a => a.name);
  if (structured.length > 0) {
    return structured.map((a, i) => ({ name: a.name, id: a.id ?? lookup(a.name), sep: i === 0 ? '' : ', ' }));
  }
  return splitArtistString(t.artist ?? '', lookup).map((p, i) => ({
    ...p,
    // artistId is the first credited artist (Spotify artists[0], Subsonic primary).
    id: i === 0 ? t.artistId ?? lookup(p.name) : lookup(p.name),
  }));
}
