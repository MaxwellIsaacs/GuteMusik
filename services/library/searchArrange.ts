import { Artist, SourceId, SourceRef } from '../../types';
import { sourceOfId } from './ids';
import { artistKey } from './normalize';
import { SearchResults } from './types';

// Presentation pass over search results, applied after the Rust local/remote
// answers land: one entry per artist across sources, Navidrome items first.

const sourceOf = (x: { id: string; source?: SourceId }): SourceId => x.source ?? sourceOfId(x.id);

/** Stable partition: Navidrome items, then the rest, each keeping its order. */
export function navidromeFirst<T extends { id: string; source?: SourceId }>(items: T[]): T[] {
  const nav = items.filter(x => sourceOf(x) === 'navidrome');
  if (nav.length === 0 || nav.length === items.length) return items;
  return [...nav, ...items.filter(x => sourceOf(x) !== 'navidrome')];
}

/**
 * Folds artists that name the same artist (artistKey: case, accents, "the",
 * "&"/"and" ignored) into one entry. Navidrome entries are primary; a match
 * from another source becomes an alternate. Two entries from the same source
 * stay separate (Spotify has distinct artists sharing a name). Duplicate ids,
 * e.g. a local hit repeated as an alternate of a remote one, are dropped.
 */
export function foldArtists(artists: Artist[]): Artist[] {
  const out: Artist[] = [];
  const byKey = new Map<string, number>();
  const seen = new Set<string>();
  const sourcesOf = (a: Artist) => new Set<SourceId>([sourceOf(a), ...(a.alternates ?? []).map(r => r.source)]);

  for (const a of navidromeFirst(artists)) {
    if (seen.has(a.id)) continue;
    const key = artistKey(a);
    const hit = key ? byKey.get(key) : undefined;
    const target = hit === undefined ? undefined : out[hit];
    if (target && !sourcesOf(target).has(sourceOf(a))) {
      const refs: SourceRef[] = [{ source: sourceOf(a), id: a.id }, ...(a.alternates ?? [])]
        .filter(r => r.id !== target.id && !(target.alternates ?? []).some(t => t.id === r.id));
      out[hit!] = { ...target, alternates: [...(target.alternates ?? []), ...refs] };
      refs.forEach(r => seen.add(r.id));
    } else {
      if (key && hit === undefined) byKey.set(key, out.length);
      out.push(a);
      (a.alternates ?? []).forEach(r => seen.add(r.id));
    }
    seen.add(a.id);
  }
  return out;
}

/** Search results as shown: artists folded across sources; each list Navidrome first when it is connected. */
export function arrangeSearch(r: SearchResults, navidromeConnected: boolean): SearchResults {
  const order = <T extends { id: string; source?: SourceId }>(xs: T[]) => (navidromeConnected ? navidromeFirst(xs) : xs);
  return {
    songs: order(r.songs),
    albums: order(r.albums),
    artists: order(foldArtists(r.artists)),
  };
}
