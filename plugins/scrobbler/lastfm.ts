// Last.fm client (desktop auth flow + scrobbling). The API key, shared secret
// and session key only ever go to ws.audioscrobbler.com; the auth page URL
// carries the API key and a one-time token, as Last.fm specifies.
// https://www.last.fm/api/desktopauth, https://www.last.fm/api/scrobbling

import { md5 } from './md5';
import { FetchFn, ServiceError, kindForStatus } from './errors';
import { PendingScrobble } from './queue';
import { PlayMeta } from './timing';

export const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/';
export const LASTFM_AUTH = 'https://www.last.fm/api/auth/';
export const LASTFM_CREATE_APP = 'https://www.last.fm/api/account/create';

export interface LastfmKeys { apiKey: string; secret: string }

/** api_sig: md5 of the params sorted by name, each name+value, then the secret. `format`/`callback` are excluded. */
export function signature(params: Record<string, string>, secret: string): string {
  const raw = Object.keys(params)
    .filter(k => k !== 'format' && k !== 'callback')
    .sort()
    .map(k => k + params[k])
    .join('');
  return md5(raw + secret);
}

export function signedParams(params: Record<string, string>, keys: LastfmKeys): Record<string, string> {
  const p = { ...params, api_key: keys.apiKey };
  return { ...p, api_sig: signature(p, keys.secret), format: 'json' };
}

export function authUrl(apiKey: string, token: string): string {
  return `${LASTFM_AUTH}?api_key=${encodeURIComponent(apiKey)}&token=${encodeURIComponent(token)}`;
}

// Error codes: https://www.last.fm/api/errorcodes
const AUTH_CODES = new Set([4, 9, 10, 14, 15, 26]);
const RETRY_CODES = new Set([8, 11, 16, 29]);

async function post(fetchFn: FetchFn, params: Record<string, string>): Promise<any> {
  const res = await fetchFn(LASTFM_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* non-JSON */ }
  if (body && typeof body.error === 'number') {
    const code = body.error as number;
    const kind = AUTH_CODES.has(code) ? 'auth' : RETRY_CODES.has(code) ? 'retry' : 'rejected';
    throw new ServiceError(kind, body.message || `Last.fm error ${code}`);
  }
  if (!res.ok) throw new ServiceError(kindForStatus(res.status), `Last.fm HTTP ${res.status}`);
  return body;
}

export async function getToken(fetchFn: FetchFn, keys: LastfmKeys): Promise<string> {
  const r = await post(fetchFn, signedParams({ method: 'auth.getToken' }, keys));
  if (!r?.token) throw new ServiceError('rejected', 'Last.fm returned no token');
  return String(r.token);
}

export async function getSession(fetchFn: FetchFn, keys: LastfmKeys, token: string): Promise<{ key: string; name: string }> {
  const r = await post(fetchFn, signedParams({ method: 'auth.getSession', token }, keys));
  const s = r?.session;
  if (!s?.key) throw new ServiceError('auth', 'Last.fm returned no session');
  return { key: String(s.key), name: String(s.name ?? '') };
}

export async function updateNowPlaying(fetchFn: FetchFn, keys: LastfmKeys, sk: string, m: PlayMeta): Promise<void> {
  const p: Record<string, string> = { method: 'track.updateNowPlaying', sk, artist: m.artist, track: m.title };
  if (m.album) p.album = m.album;
  if (m.durationSec > 0) p.duration = String(Math.round(m.durationSec));
  await post(fetchFn, signedParams(p, keys));
}

export function scrobbleParams(items: PendingScrobble[], sk: string): Record<string, string> {
  const p: Record<string, string> = { method: 'track.scrobble', sk };
  items.forEach((it, i) => {
    p[`artist[${i}]`] = it.artist;
    p[`track[${i}]`] = it.track;
    p[`timestamp[${i}]`] = String(it.timestamp);
    if (it.album) p[`album[${i}]`] = it.album;
    if (it.durationSec > 0) p[`duration[${i}]`] = String(Math.round(it.durationSec));
  });
  return p;
}

/** Submits up to 50 scrobbles; returns how many Last.fm accepted (the rest were ignored by its filters). */
export async function scrobble(fetchFn: FetchFn, keys: LastfmKeys, sk: string, items: PendingScrobble[]): Promise<{ accepted: number; ignored: number }> {
  if (items.length === 0) return { accepted: 0, ignored: 0 };
  const r = await post(fetchFn, signedParams(scrobbleParams(items.slice(0, 50), sk), keys));
  const attr = r?.scrobbles?.['@attr'] ?? {};
  return { accepted: Number(attr.accepted ?? items.length), ignored: Number(attr.ignored ?? 0) };
}
