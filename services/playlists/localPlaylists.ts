import { ArtistCredit, Playlist, SourceId, Track } from '../../types';
import { sourceOfId } from '../library/ids';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';

// GuteMusik playlists: stored locally (plugin-store `playlists.json`), holding
// tracks from both sources. Everything here is pure; playlistStore.ts persists
// the document and LocalPlaylistsContext owns the live copy.

export const LOCAL_PREFIX = 'local:';
export const DOC_VERSION = 1;

/** Just enough of a track to render and play it without a refetch. */
export interface LocalTrack {
  id: string;
  source: SourceId;
  title: string;
  artist: string;
  artistId?: string;
  artists?: ArtistCredit[];
  album: string;
  albumId?: string;
  duration: string;
  cover?: string;
}

export interface LocalPlaylist {
  id: string;            // local:<uuid>
  name: string;
  description: string;
  createdAt: number;     // epoch ms
  updatedAt: number;
  tracks: LocalTrack[];
  /** The Navidrome playlist this was last exported to, so a re-export updates it. */
  navidromeId?: string;
}

export interface PlaylistDoc {
  version: number;
  playlists: LocalPlaylist[];
}

export const emptyDoc = (): PlaylistDoc => ({ version: DOC_VERSION, playlists: [] });

export const isLocalPlaylistId = (id: string | undefined | null): boolean => !!id && id.startsWith(LOCAL_PREFIX);

export const newLocalId = (uuid: string): string => `${LOCAL_PREFIX}${uuid}`;

// ─── Schema / migration ─────────────────────────────────────────

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function readTrack(raw: unknown): LocalTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  if (!id) return null;
  const source: SourceId = r.source === 'spotify' || r.source === 'navidrome' ? r.source : sourceOfId(id);
  const t: LocalTrack = {
    id,
    source,
    title: str(r.title) ?? 'Unknown Track',
    artist: str(r.artist) ?? 'Unknown Artist',
    album: str(r.album) ?? '',
    duration: str(r.duration) ?? '',
  };
  const artistId = str(r.artistId); if (artistId) t.artistId = artistId;
  const albumId = str(r.albumId); if (albumId) t.albumId = albumId;
  const cover = storableCover(str(r.cover)); if (cover) t.cover = cover;
  if (Array.isArray(r.artists)) {
    const artists = r.artists
      .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object' && typeof (a as any).name === 'string')
      .map(a => (typeof a.id === 'string' ? { name: a.name as string, id: a.id } : { name: a.name as string }));
    if (artists.length) t.artists = artists;
  }
  return t;
}

function readPlaylist(raw: unknown, now: number): LocalPlaylist | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  if (!id || !isLocalPlaylistId(id)) return null;
  const tracks = Array.isArray(r.tracks) ? r.tracks.map(readTrack).filter((t): t is LocalTrack => !!t) : [];
  const createdAt = num(r.createdAt) ?? now;
  const p: LocalPlaylist = {
    id,
    name: str(r.name)?.trim() || 'Untitled playlist',
    description: str(r.description) ?? '',
    createdAt,
    updatedAt: num(r.updatedAt) ?? createdAt,
    tracks,
  };
  const nd = str(r.navidromeId); if (nd) p.navidromeId = nd;
  return p;
}

/**
 * Accepts whatever was on disk (nothing, an older shape, a hand-edited file) and
 * returns a valid current document. Malformed playlists/tracks are dropped, not fatal;
 * duplicate playlist ids keep the first.
 */
export function migrateDoc(raw: unknown, now = Date.now()): PlaylistDoc {
  if (!raw || typeof raw !== 'object') return emptyDoc();
  const r = raw as Record<string, unknown>;
  // v0: a bare array of playlists.
  const list = Array.isArray(raw) ? raw : Array.isArray(r.playlists) ? r.playlists : [];
  const seen = new Set<string>();
  const playlists: LocalPlaylist[] = [];
  for (const item of list) {
    const p = readPlaylist(item, now);
    if (p && !seen.has(p.id)) { seen.add(p.id); playlists.push(p); }
  }
  return { version: DOC_VERSION, playlists };
}

// ─── Covers ─────────────────────────────────────────────────────
// Navidrome cover URLs carry the login (u/p query) and the server address, so a
// snapshot keeps only `navidrome-cover:<coverArtId>` and it is re-signed with the
// current connection when rendered. Spotify CDN URLs are stored as they are.

const ND_COVER = 'navidrome-cover:';

/** Signs a Navidrome coverArt id into a URL (SubsonicAPI.getCoverArtUrl), when connected. */
export type CoverSigner = ((coverArtId: string) => string) | null | undefined;

export function storableCover(url: string | undefined): string | undefined {
  if (!url || url === PLACEHOLDER_COVER) return undefined;
  if (url.startsWith(ND_COVER)) return url;
  if (url.includes('/rest/getCoverArt')) {
    try {
      const id = new URL(url).searchParams.get('id');
      return id ? ND_COVER + id : undefined;
    } catch {
      return undefined;
    }
  }
  return url;
}

export function resolveCover(stored: string | undefined, sign: CoverSigner): string | undefined {
  if (!stored) return undefined;
  if (!stored.startsWith(ND_COVER)) return stored;
  return sign ? sign(stored.slice(ND_COVER.length)) : undefined;
}

// ─── Track snapshots ────────────────────────────────────────────

export function snapshotTrack(t: Track): LocalTrack {
  const s: LocalTrack = {
    id: t.id,
    source: t.source ?? sourceOfId(t.id),
    title: t.title,
    artist: t.artist,
    album: t.album,
    duration: t.duration,
  };
  if (t.artistId) s.artistId = t.artistId;
  if (t.artists?.length) s.artists = t.artists.map(a => (a.id ? { name: a.name, id: a.id } : { name: a.name }));
  if (t.albumId) s.albumId = t.albumId;
  const cover = storableCover(t.cover);
  if (cover) s.cover = cover;
  return s;
}

export function localToTrack(t: LocalTrack, sign?: CoverSigner): Track {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    artistId: t.artistId,
    artists: t.artists,
    album: t.album,
    albumId: t.albumId,
    duration: t.duration,
    bitrate: '',
    format: '',
    liked: false,
    cover: resolveCover(t.cover, sign),
    source: t.source,
  };
}

/** Up to four distinct track covers, in playlist order, for the mosaic. */
export function mosaicCovers(tracks: { cover?: string }[], sign?: CoverSigner, max = 4): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of tracks) {
    // Same album twice shows once; dedupe on the stored form (stable across re-signing).
    if (!t.cover || t.cover === PLACEHOLDER_COVER || seen.has(t.cover)) continue;
    const url = resolveCover(t.cover, sign);
    if (!url) continue;
    seen.add(t.cover);
    out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

/** The shared Playlist shape (list grid, menus, pins). `source` stays unset: it's mixed. */
export function toPlaylist(p: LocalPlaylist, sign?: CoverSigner): Playlist {
  const covers = mosaicCovers(p.tracks, sign);
  return {
    id: p.id,
    title: p.name,
    desc: p.description,
    count: p.tracks.length,
    cover: covers[0] ?? PLACEHOLDER_COVER,
    covers,
    local: true,
  };
}

/** Newest-edited first. */
export const sortLocal = (list: LocalPlaylist[]): LocalPlaylist[] =>
  [...list].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));

// ─── Edits (all return a new document; unknown ids leave it unchanged) ──

function patch(doc: PlaylistDoc, id: string, now: number, f: (p: LocalPlaylist) => LocalPlaylist): PlaylistDoc {
  let hit = false;
  const playlists = doc.playlists.map(p => {
    if (p.id !== id) return p;
    hit = true;
    return { ...f(p), updatedAt: now };
  });
  return hit ? { ...doc, playlists } : doc;
}

export function createLocal(
  doc: PlaylistDoc,
  init: { id: string; name: string; description?: string; tracks?: Track[] },
  now: number,
): { doc: PlaylistDoc; playlist: LocalPlaylist } {
  const playlist: LocalPlaylist = {
    id: init.id,
    name: init.name.trim() || 'Untitled playlist',
    description: (init.description ?? '').trim(),
    createdAt: now,
    updatedAt: now,
    tracks: dedupeTracks((init.tracks ?? []).map(snapshotTrack)),
  };
  return { doc: { ...doc, playlists: [...doc.playlists, playlist] }, playlist };
}

export function updateInfo(doc: PlaylistDoc, id: string, info: { name?: string; description?: string }, now: number): PlaylistDoc {
  return patch(doc, id, now, p => ({
    ...p,
    name: info.name !== undefined && info.name.trim() ? info.name.trim() : p.name,
    description: info.description !== undefined ? info.description.trim() : p.description,
  }));
}

export function deleteLocal(doc: PlaylistDoc, id: string): PlaylistDoc {
  const playlists = doc.playlists.filter(p => p.id !== id);
  return playlists.length === doc.playlists.length ? doc : { ...doc, playlists };
}

export function duplicateLocal(doc: PlaylistDoc, id: string, newId: string, now: number): { doc: PlaylistDoc; playlist: LocalPlaylist | null } {
  const src = doc.playlists.find(p => p.id === id);
  if (!src) return { doc, playlist: null };
  const playlist: LocalPlaylist = {
    id: newId,
    name: `${src.name} (copy)`,
    description: src.description,
    createdAt: now,
    updatedAt: now,
    tracks: src.tracks.map(t => ({ ...t })),
  };
  return { doc: { ...doc, playlists: [...doc.playlists, playlist] }, playlist };
}

/** Keeps the first occurrence of each track id. */
export function dedupeTracks<T extends { id: string }>(tracks: T[]): T[] {
  const seen = new Set<string>();
  return tracks.filter(t => (seen.has(t.id) ? false : (seen.add(t.id), true)));
}

/** Appends tracks not already in the playlist (by id). */
export function addTracks(doc: PlaylistDoc, id: string, tracks: Track[], now: number): { doc: PlaylistDoc; added: number; skipped: number } {
  const p = doc.playlists.find(x => x.id === id);
  if (!p) return { doc, added: 0, skipped: tracks.length };
  const have = new Set(p.tracks.map(t => t.id));
  const fresh = dedupeTracks(tracks.filter(t => t.id && !have.has(t.id)));
  if (fresh.length === 0) return { doc, added: 0, skipped: tracks.length };
  const next = patch(doc, id, now, q => ({ ...q, tracks: [...q.tracks, ...fresh.map(snapshotTrack)] }));
  return { doc: next, added: fresh.length, skipped: tracks.length - fresh.length };
}

export function removeTrackAt(doc: PlaylistDoc, id: string, index: number, now: number): PlaylistDoc {
  const p = doc.playlists.find(x => x.id === id);
  if (!p || index < 0 || index >= p.tracks.length) return doc;
  return patch(doc, id, now, q => ({ ...q, tracks: q.tracks.filter((_, i) => i !== index) }));
}

/** Moves the item at `from` so it ends up at index `to` (clamped). Same array back when nothing moves. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list;
  const target = Math.max(0, Math.min(list.length - 1, to));
  if (target === from) return list;
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(target, 0, item);
  return out;
}

export function moveTrack(doc: PlaylistDoc, id: string, from: number, to: number, now: number): PlaylistDoc {
  const p = doc.playlists.find(x => x.id === id);
  if (!p) return doc;
  const tracks = moveItem(p.tracks, from, to);
  return tracks === p.tracks ? doc : patch(doc, id, now, q => ({ ...q, tracks }));
}

export function setNavidromeId(doc: PlaylistDoc, id: string, navidromeId: string, now: number): PlaylistDoc {
  return patch(doc, id, now, p => ({ ...p, navidromeId }));
}

// ─── Playback ───────────────────────────────────────────────────

export interface Connected { navidrome: boolean; spotify: boolean }

export const isPlayable = (t: Track, c: Connected): boolean => {
  const s = t.source ?? sourceOfId(t.id);
  return s === 'spotify' ? c.spotify : c.navidrome;
};

/** Fisher-Yates on a copy; `rand` is injectable for tests. */
export function shuffled<T>(list: T[], rand: () => number = Math.random): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
