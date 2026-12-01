// Crate Digger reads. Navidrome: album + song play stats (read-only); Spotify:
// recently played and album track lists (GET only, no new scopes). The one
// write this plugin makes is a Navidrome playlist, from the view.

import { SubsonicAPI, SongStat } from '../../services/subsonic';
import { SpotifyCall } from '../../services/library/types';
import { recentlyPlayedAlbums } from '../../services/discover';
import { CrateAlbum, CrateSong } from './crate';

export interface NavidromeStats { songs: CrateSong[]; albums: CrateAlbum[] }

const ms = (iso?: string): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
};

const toSong = (s: SongStat): CrateSong => ({ track: s.track, albumId: s.albumId, playCount: s.playCount });

/** policy: without an empty-query search3, fall back to getAlbum for at most this many albums, 4 at a time. */
const FALLBACK_ALBUMS = 120;

export async function loadNavidromeStats(api: SubsonicAPI): Promise<NavidromeStats> {
  const albumStats = await api.getAlbumStats();
  const albums: CrateAlbum[] = albumStats.map(a => ({ album: a.album, playCount: a.playCount, created: ms(a.created) }));
  let stats = await api.getAllSongStats().catch(() => [] as SongStat[]);
  if (stats.length === 0 && albums.length > 0) {
    // Played albums first (the never-played and B-side picks need them), then the rest.
    const order = [...albums].sort((a, b) => b.playCount - a.playCount).slice(0, FALLBACK_ALBUMS);
    stats = [];
    for (let i = 0; i < order.length; i += 4) {
      const chunk = await Promise.all(order.slice(i, i + 4).map(a => api.getAlbumSongStats(a.album.id).catch(() => [] as SongStat[])));
      stats.push(...chunk.flat());
    }
  }
  return { songs: stats.map(toSong), albums };
}

/** Album ids of the last 50 Spotify plays. */
export async function spotifyRecentAlbumIds(call: SpotifyCall): Promise<Set<string>> {
  const res = await call('/me/player/recently-played?limit=50', { method: 'GET' });
  return new Set(recentlyPlayedAlbums(res).map(a => a.id));
}
