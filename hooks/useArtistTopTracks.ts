import { useEffect, useMemo, useState } from 'react';
import { Album, Artist, Track } from '../types';
import { useServer } from '../context/ServerContext';
import { useLibrary } from '../context/LibraryContext';
import { tauriSpotifyCall } from '../services/library/spotifyCall';
import { toTrack } from '../services/library/spotifySource';
import { parseSpotifyUri } from '../services/library/ids';
import { primaryArtist } from '../services/library/normalize';
import { mergeTopTracks } from '../services/library/artistPage';

// policy: the page shows 5, "Show more" opens 10.
export const TOP_TRACKS_MAX = 10;

/** Where the list came from, shown as the section crumb. */
export type TopTracksOrigin = 'popular' | 'liked' | 'album' | null;

export interface TopTracksResult {
  tracks: Track[];
  origin: TopTracksOrigin;
  /** Album title when origin is 'album'. */
  albumTitle?: string;
  isLoading: boolean;
}

// Session cache keyed by artist id + connected sources.
const cache = new Map<string, { tracks: Track[]; origin: TopTracksOrigin; albumTitle?: string }>();
// Keys whose popular lists came back empty: the fallback reruns without refetching them.
const noPopular = new Set<string>();
// In-flight popular fetches, so an effect re-run (sources settling) does not ask twice.
const inflight = new Map<string, Promise<[Track[], Track[]]>>();

/**
 * Top tracks for the artist page: Spotify /artists/{id}/top-tracks and
 * Navidrome getTopSongs (Last.fm-ranked) in parallel, merged. If neither has
 * any: the user's liked tracks by this artist, then the first tracks of the
 * artist's largest release.
 */
export function useArtistTopTracks(artist: Artist | null | undefined, ownAlbums: Album[], albumsReady: boolean): TopTracksResult {
  const { api } = useServer();
  const { hasNavidrome, hasSpotify, starredTracks, getAlbum } = useLibrary();
  const spotifyRef = useMemo(() => {
    if (!artist) return undefined;
    if (artist.source === 'spotify') return artist.id;
    return artist.alternates?.find(a => a.source === 'spotify')?.id;
  }, [artist]);
  const name = artist?.name;
  
  const key = artist ? `${artist.id}|${hasNavidrome ? 'n' : ''}${hasSpotify ? 's' : ''}|${spotifyRef ?? ''}` : '';
  const [state, setState] = useState<TopTracksResult>({ tracks: [], origin: null, isLoading: false });

  // The fallback needs the discography, so wait for it; the popular lists don't.
  const biggest = useMemo(
    () => ownAlbums.slice().sort((a, b) => b.trackCount - a.trackCount)[0],
    [ownAlbums],
  );

  useEffect(() => {
    if (!key || !name) { setState({ tracks: [], origin: null, isLoading: false }); return; }
    const hit = cache.get(key);
    if (hit) { setState({ ...hit, isLoading: false }); return; }
    let cancelled = false;
    setState(s => ({ ...s, tracks: [], origin: null, isLoading: true }));

    (async () => {
      if (noPopular.has(key)) return fallback();
      const spotifyId = hasSpotify && spotifyRef ? (parseSpotifyUri(spotifyRef)?.id ?? spotifyRef) : undefined;
      let pending = inflight.get(key);
      if (!pending) {
        pending = Promise.all([
          spotifyId
            ? tauriSpotifyCall(`/artists/${spotifyId}/top-tracks`)
                .then((r: any) => (Array.isArray(r?.tracks) ? r.tracks : []).filter((t: any) => t?.id && !t.is_local).map((t: any) => toTrack(t)))
                .catch(() => [] as Track[])
            : Promise.resolve([] as Track[]),
          hasNavidrome && api
            ? api.getTopSongs(name, TOP_TRACKS_MAX)
                .then(ts => ts.map(t => ({ ...t, source: 'navidrome' as const })))
                .catch(() => [] as Track[])
            : Promise.resolve([] as Track[]),
        ]);
        inflight.set(key, pending);
        pending.finally(() => inflight.delete(key));
      }
      const [sp, nd] = await pending;
      const popular = mergeTopTracks(nd, sp, TOP_TRACKS_MAX);
      const out = { tracks: popular, origin: 'popular' as const };
      if (popular.length) cache.set(key, out);
      else noPopular.add(key);
      if (cancelled) return;
      if (popular.length) { setState({ ...out, isLoading: false }); return; }
      return fallback();
    })();

    async function fallback() {
      const who = primaryArtist(name!);
      const liked = starredTracks.filter(t => primaryArtist(t.artist) === who).slice(0, TOP_TRACKS_MAX);
      if (liked.length) {
        setState({ tracks: liked, origin: 'liked', isLoading: false });
        return;
      }
      if (!albumsReady) { setState(s => ({ ...s, isLoading: true })); return; }
      if (!biggest) { setState({ tracks: [], origin: null, isLoading: false }); return; }
      try {
        const detail = await getAlbum(biggest.id);
        if (cancelled) return;
        const out = { tracks: detail.tracks.slice(0, TOP_TRACKS_MAX), origin: 'album' as const, albumTitle: biggest.title };
        cache.set(key, out);
        setState({ ...out, isLoading: false });
      } catch {
        if (!cancelled) setState({ tracks: [], origin: null, isLoading: false });
      }
    }
    return () => { cancelled = true; };
    // starredTracks/getAlbum change identity on library refreshes; the key and inputs that matter are listed.
  }, [key, name, spotifyRef, hasNavidrome, hasSpotify, api, albumsReady, biggest?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return state;
}
