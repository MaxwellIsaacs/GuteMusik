// ListenBrainz client. The user token only ever goes to api.listenbrainz.org.
// https://listenbrainz.readthedocs.io/en/latest/users/api/core.html

import { FetchFn, ServiceError, kindForStatus } from './errors';
import { PendingScrobble } from './queue';
import { PlayMeta } from './timing';

export const LB_API = 'https://api.listenbrainz.org/1';
const CLIENT = 'GuteMusik';
const CLIENT_VERSION = '0.1';

export interface LbTrack {
  artist: string;
  track: string;
  album: string;
  durationSec: number;
  source: string;
  trackId: string;
}

function trackMetadata(t: LbTrack) {
  const info: Record<string, unknown> = {
    media_player: CLIENT,
    submission_client: CLIENT,
    submission_client_version: CLIENT_VERSION,
  };
  if (t.durationSec > 0) info.duration_ms = Math.round(t.durationSec * 1000);
  if (t.source === 'spotify') {
    info.music_service = 'spotify.com';
    const id = t.trackId.startsWith('spotify:track:') ? t.trackId.slice('spotify:track:'.length) : null;
    if (id) { info.spotify_id = `https://open.spotify.com/track/${id}`; info.origin_url = info.spotify_id; }
  }
  const md: Record<string, unknown> = { artist_name: t.artist, track_name: t.track, additional_info: info };
  if (t.album) md.release_name = t.album;
  return md;
}

export function nowPlayingBody(m: PlayMeta) {
  return {
    listen_type: 'playing_now',
    payload: [{ track_metadata: trackMetadata({ artist: m.artist, track: m.title, album: m.album, durationSec: m.durationSec, source: m.source, trackId: m.trackId }) }],
  };
}

export function listensBody(items: PendingScrobble[]) {
  return {
    listen_type: items.length === 1 ? 'single' : 'import',
    payload: items.map(i => ({ listened_at: i.timestamp, track_metadata: trackMetadata(i) })),
  };
}

async function call(fetchFn: FetchFn, token: string, path: string, init?: RequestInit): Promise<any> {
  const res = await fetchFn(`${LB_API}${path}`, {
    ...init,
    headers: { Authorization: `Token ${token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* empty / non-JSON */ }
  if (!res.ok) throw new ServiceError(kindForStatus(res.status), body?.error || `ListenBrainz HTTP ${res.status}`);
  return body;
}

/** Returns the user name for a valid token; throws `auth` for an invalid one. */
export async function validateToken(fetchFn: FetchFn, token: string): Promise<string> {
  const r = await call(fetchFn, token, '/validate-token');
  if (!r?.valid) throw new ServiceError('auth', r?.message || 'Invalid ListenBrainz token');
  return String(r.user_name ?? '');
}

export async function submitNowPlaying(fetchFn: FetchFn, token: string, m: PlayMeta): Promise<void> {
  await call(fetchFn, token, '/submit-listens', { method: 'POST', body: JSON.stringify(nowPlayingBody(m)) });
}

export async function submitListens(fetchFn: FetchFn, token: string, items: PendingScrobble[]): Promise<void> {
  if (items.length === 0) return;
  await call(fetchFn, token, '/submit-listens', { method: 'POST', body: JSON.stringify(listensBody(items)) });
}
