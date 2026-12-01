import { Playlist } from '../../types';
import { sourceOfId } from '../library/ids';

// Which playlists can take a track, and the order every playlist list uses.

export type PlaylistKind = 'local' | 'navidrome' | 'spotify';

export const kindOf = (p: Playlist): PlaylistKind =>
  p.local ? 'local' : (p.source ?? sourceOfId(p.id)) === 'spotify' ? 'spotify' : 'navidrome';

export interface PlaylistTarget {
  playlist: Playlist;
  /** Set when the track can't go into this playlist; shown greyed with this reason. */
  disabledReason?: string;
}

/**
 * "Add to playlist" choices for a track: GuteMusik playlists first (anything goes),
 * then Navidrome playlists (Navidrome tracks only). Spotify playlists never appear:
 * they are read-only here and nothing is ever written to Spotify.
 */
export function playlistTargets(local: Playlist[], remote: Playlist[], trackId: string): PlaylistTarget[] {
  const spotifyTrack = sourceOfId(trackId) === 'spotify';
  return [
    ...local.map(playlist => ({ playlist })),
    ...remote
      .filter(p => kindOf(p) === 'navidrome')
      .map(playlist => (spotifyTrack ? { playlist, disabledReason: 'Navidrome only' } : { playlist })),
  ];
}

export type PlaylistFilter = 'all' | PlaylistKind;

/** The index grid: GuteMusik, then Navidrome, then Spotify; each group keeps its incoming order. */
export function arrangePlaylists(local: Playlist[], remote: Playlist[], filter: PlaylistFilter = 'all'): Playlist[] {
  const rank: Record<PlaylistKind, number> = { local: 0, navidrome: 1, spotify: 2 };
  const all = [...local, ...remote].map((p, i) => ({ p, i, k: kindOf(p) }));
  return all
    .filter(x => filter === 'all' || x.k === filter)
    .sort((a, b) => rank[a.k] - rank[b.k] || a.i - b.i)
    .map(x => x.p);
}

export function countByKind(list: Playlist[]): Record<PlaylistKind, number> {
  const out: Record<PlaylistKind, number> = { local: 0, navidrome: 0, spotify: 0 };
  for (const p of list) out[kindOf(p)]++;
  return out;
}
