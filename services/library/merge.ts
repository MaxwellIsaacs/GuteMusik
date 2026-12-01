import { Album, Artist, SourceRef, Track } from '../../types';
import { albumKey, artistKey, trackKey } from './normalize';
import { SearchResults } from './types';

// `primary` is always Navidrome. Primary items keep their order; secondary
// (Spotify) items that match a primary item by key are folded into that item's
// `alternates` (Album/Artist) or dropped (Track); the rest are appended in order.

/** A key with any empty component (normalization left nothing) never matches. */
function matchable(key: string): boolean {
  return key.split('|').every((part) => part.length > 0);
}

function mergeBy<T extends { id: string; source?: SourceRef['source'] }>(
  primary: T[],
  secondary: T[],
  key: (item: T) => string,
  addAlternate: ((item: T, ref: SourceRef, other: T) => T) | null,
): T[] {
  const out: T[] = [...primary];
  const index = new Map<string, number>();
  primary.forEach((item, i) => {
    const k = key(item);
    if (matchable(k) && !index.has(k)) index.set(k, i);
  });
  for (const item of secondary) {
    const k = key(item);
    const hit = matchable(k) ? index.get(k) : undefined;
    if (hit === undefined) {
      out.push(item);
    } else if (addAlternate) {
      out[hit] = addAlternate(out[hit], { source: item.source ?? 'spotify', id: item.id }, item);
    }
  }
  return out;
}

function withAlternate<T extends { alternates?: SourceRef[] }>(item: T, ref: SourceRef): T {
  return { ...item, alternates: [...(item.alternates ?? []), ref] };
}

/** A primary album without a release kind takes the matched secondary's (Spotify always reports one). */
function withAlbumAlternate(item: Album, ref: SourceRef, other: Album): Album {
  const merged = withAlternate(item, ref);
  return merged.releaseType || !other.releaseType ? merged : { ...merged, releaseType: other.releaseType };
}

export function mergeAlbums(primary: Album[], secondary: Album[]): Album[] {
  return mergeBy(primary, secondary, albumKey, withAlbumAlternate);
}

export function mergeArtists(primary: Artist[], secondary: Artist[]): Artist[] {
  return mergeBy(primary, secondary, artistKey, withAlternate);
}

export function mergeTracks(primary: Track[], secondary: Track[]): Track[] {
  return mergeBy(primary, secondary, trackKey, null);
}

export function mergeSearch(primary: SearchResults, secondary: SearchResults): SearchResults {
  return {
    songs: mergeTracks(primary.songs, secondary.songs),
    albums: mergeAlbums(primary.albums, secondary.albums),
    artists: mergeArtists(primary.artists, secondary.artists),
  };
}
