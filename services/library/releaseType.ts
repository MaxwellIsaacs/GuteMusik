import { Album, ReleaseType } from '../../types';

// Release kinds for the artist page sections. Sources report what they know
// (`Album.releaseType`); `releaseSection` falls back to a track-count heuristic
// for albums no source labelled.

/**
 * Heuristic policy (Spotify's own published release rules, used here only as a
 * fallback): 1-3 tracks is a single, 4-6 an EP, more an album. (Spotify also
 * caps both at 30 minutes; `Album` carries no duration, so that rule is not used.)
 */
export const SINGLE_MAX_TRACKS = 3;
export const EP_MAX_TRACKS = 6;

export function guessReleaseType(trackCount: number): ReleaseType {
  if (trackCount > 0 && trackCount <= SINGLE_MAX_TRACKS) return 'single';
  if (trackCount > 0 && trackCount <= EP_MAX_TRACKS) return 'ep';
  return 'album';
}

/**
 * Spotify: `album_group` is the artist's relation to the release (appears_on =
 * featured on someone else's), `album_type` is the release itself. Spotify files
 * EPs under `single`; a "single" with more than SINGLE_MAX_TRACKS tracks is
 * labelled an EP here (heuristic).
 */
export function spotifyReleaseType(a: { album_group?: unknown; album_type?: unknown; total_tracks?: unknown }): ReleaseType | undefined {
  const group = typeof a.album_group === 'string' ? a.album_group : undefined;
  const type = typeof a.album_type === 'string' ? a.album_type : undefined;
  if (group === 'appears_on') return 'appears_on';
  const kind = group ?? type;
  if (kind === 'compilation' || type === 'compilation') return 'compilation';
  if (kind === 'single' || type === 'single') {
    const tracks = typeof a.total_tracks === 'number' ? a.total_tracks : 0;
    return tracks > SINGLE_MAX_TRACKS ? 'ep' : 'single';
  }
  if (kind === 'album') return 'album';
  return undefined;
}

/**
 * OpenSubsonic `releaseTypes` (free-form MusicBrainz-style tags such as
 * "Album", "EP", "Single", "Compilation"). The first recognized tag wins, except
 * that "Compilation" (a secondary type) wins over "Album".
 */
export function openSubsonicReleaseType(types: unknown, isCompilation?: unknown): ReleaseType | undefined {
  const tags = Array.isArray(types) ? types.filter((t): t is string => typeof t === 'string').map(t => t.toLowerCase()) : [];
  if (isCompilation === true || tags.includes('compilation')) return 'compilation';
  for (const t of tags) {
    if (t === 'album') return 'album';
    if (t === 'ep') return 'ep';
    if (t === 'single') return 'single';
  }
  return undefined;
}

export type ReleaseSection = 'albums' | 'singles' | 'appears_on';

export const RELEASE_SECTIONS: { id: ReleaseSection; label: string }[] = [
  { id: 'albums', label: 'Albums' },
  { id: 'singles', label: 'Singles & EPs' },
  { id: 'appears_on', label: 'Appears On' },
];

export function releaseSection(album: Pick<Album, 'releaseType' | 'trackCount'>): ReleaseSection {
  const kind = album.releaseType ?? guessReleaseType(album.trackCount);
  if (kind === 'appears_on') return 'appears_on';
  if (kind === 'single' || kind === 'ep') return 'singles';
  return 'albums';
}
