// Last.fm similarity lookups (read-only, API key only, cached for the session).
// The key is the one saved in the Scrobbler settings; it only goes to Last.fm.

import { LASTFM_API } from '../scrobbler/lastfm';
import { SimilarArtist, SimilarTrack } from './station';

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const cache = new Map<string, Promise<unknown>>();

async function get(fetchFn: FetchFn, params: Record<string, string>): Promise<any> {
  const url = `${LASTFM_API}?${new URLSearchParams({ ...params, format: 'json', autocorrect: '1' }).toString()}`;
  const res = await fetchFn(url);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || typeof body.error === 'number') throw new Error(body?.message || `Last.fm HTTP ${res.status}`);
  return body;
}

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    cache.set(key, p);
    p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
  }
  return p;
}

const list = (x: unknown): any[] => (Array.isArray(x) ? x : x ? [x] : []);

export function parseSimilarTracks(body: any): SimilarTrack[] {
  return list(body?.similartracks?.track)
    .map(t => ({ artist: String(t?.artist?.name ?? ''), title: String(t?.name ?? ''), match: Number(t?.match) || 0 }))
    .filter(t => t.artist && t.title);
}

export function parseSimilarArtists(body: any): SimilarArtist[] {
  return list(body?.similarartists?.artist)
    .map(a => ({ name: String(a?.name ?? ''), match: Number(a?.match) || 0 }))
    .filter(a => a.name);
}

export function similarTracks(fetchFn: FetchFn, apiKey: string, artist: string, track: string): Promise<SimilarTrack[]> {
  const k = `t|${artist.toLowerCase()}|${track.toLowerCase()}`;
  return cached(k, () => get(fetchFn, { method: 'track.getSimilar', artist, track, limit: '100', api_key: apiKey }).then(parseSimilarTracks))
    .catch(() => []);
}

export function similarArtists(fetchFn: FetchFn, apiKey: string, artist: string): Promise<SimilarArtist[]> {
  const k = `a|${artist.toLowerCase()}`;
  return cached(k, () => get(fetchFn, { method: 'artist.getSimilar', artist, limit: '40', api_key: apiKey }).then(parseSimilarArtists))
    .catch(() => []);
}

export function clearRadioCache() { cache.clear(); }
