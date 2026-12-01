import { SourceId } from '../../types';

export type SpotifyKind = 'track' | 'album' | 'artist' | 'playlist';

const SPOTIFY_KINDS: readonly SpotifyKind[] = ['track', 'album', 'artist', 'playlist'];

/** The single source of truth for which source owns an id: `spotify:` prefix = Spotify. */
export function sourceOfId(id: string): SourceId {
  return id.startsWith('spotify:') ? 'spotify' : 'navidrome';
}

/** Parses `spotify:<kind>:<id>`. Returns null for anything else. */
export function parseSpotifyUri(uri: string): { kind: SpotifyKind; id: string } | null {
  const parts = uri.split(':');
  if (parts.length !== 3 || parts[0] !== 'spotify') return null;
  const kind = parts[1] as SpotifyKind;
  if (!SPOTIFY_KINDS.includes(kind) || !parts[2]) return null;
  return { kind, id: parts[2] };
}

export function spotifyUri(kind: SpotifyKind, id: string): string {
  return `spotify:${kind}:${id}`;
}
