import { Artist, SourceId, SourceRef } from '../../types';
import { sourceOfId } from './ids';
import { artistKey } from './normalize';
import { mergeAlbums, mergeSearch } from './merge';
import { ArtistDetail, LibrarySource, SearchResults } from './types';

export type Sources = Partial<Record<SourceId, LibrarySource>>;

const SOURCE_LABEL: Record<SourceId, string> = { navidrome: 'Navidrome', spotify: 'Spotify' };

/** Header label naming the connected sources: "NAVIDROME + SPOTIFY", "SPOTIFY", ... */
export function sourcesLabel(hasNavidrome: boolean, hasSpotify: boolean): string {
  const names = [hasNavidrome && 'NAVIDROME', hasSpotify && 'SPOTIFY'].filter(Boolean);
  return names.length ? names.join(' + ') : 'NO SOURCE';
}

export const emptySearchResults = (): SearchResults => ({ songs: [], albums: [], artists: [] });

/** Picks the source that owns `id` (by prefix); throws if it is not connected. */
export function routeSource(id: string, sources: Sources): LibrarySource {
  const sourceId = sourceOfId(id);
  const source = sources[sourceId];
  if (!source) throw new Error(`${SOURCE_LABEL[sourceId]} is not connected`);
  return source;
}

// Same-name lookups already made this session, so each artist page costs one search at most.
const sameNameCache = new Map<string, Promise<SourceRef | undefined>>();

/**
 * The other connected source's artist with the same name, for an artist the library
 * list does not link (a credit like "Kodak Black" on a track). Exact match after
 * normalization only.
 */
function sameNameAlternate(artist: Artist, primarySourceId: SourceId, sources: Sources): Promise<SourceRef | undefined> {
  const other: SourceId = primarySourceId === 'navidrome' ? 'spotify' : 'navidrome';
  const source = sources[other];
  if (!source) return Promise.resolve(undefined);
  const cacheKey = `${primarySourceId}:${artistKey(artist)}`;
  let hit = sameNameCache.get(cacheKey);
  if (!hit) {
    hit = source.search(artist.name)
      .then(({ artists }) => {
        const match = artists.find(a => artistKey(a) === artistKey(artist));
        return match ? { source: other, id: match.id } : undefined;
      })
      .catch(() => { sameNameCache.delete(cacheKey); return undefined; });
    sameNameCache.set(cacheKey, hit);
  }
  return hit;
}

/** Artist detail from the owning source, plus albums from the same artist in the other source. */
export async function getArtistDetail(
  id: string,
  sources: Sources,
  knownArtists: Artist[],
): Promise<ArtistDetail> {
  const primarySourceId = sourceOfId(id);
  const primary = await routeSource(id, sources).getArtist(id);
  const known = knownArtists.find(a => a.id === id);
  const alt = known?.alternates?.find(r => r.source !== primarySourceId && sources[r.source])
    ?? await sameNameAlternate(primary.artist, primarySourceId, sources);
  if (!alt) return primary;
  try {
    const altDetail = await sources[alt.source]!.getArtist(alt.id);
    const albums = alt.source === 'navidrome'
      ? mergeAlbums(altDetail.albums, primary.albums)
      : mergeAlbums(primary.albums, altDetail.albums);
    return { artist: primary.artist, albums };
  } catch {
    return primary;
  }
}

/** Searches every available source concurrently; a rejected source contributes nothing. */
export async function combineSearch(query: string, sources: Sources): Promise<SearchResults> {
  const run = async (s?: LibrarySource): Promise<SearchResults> => {
    if (!s) return emptySearchResults();
    try {
      return await s.search(query);
    } catch {
      return emptySearchResults();
    }
  };
  const [navidrome, spotify] = await Promise.all([run(sources.navidrome), run(sources.spotify)]);
  return mergeSearch(navidrome, spotify);
}
