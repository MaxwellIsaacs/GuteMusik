// Crate Digger selection: pure functions over play stats, driven by a seeded RNG
// so one ISO week (plus a reroll counter) always gives the same crate.

import { Album, Track } from '../../types';
import { SINGLE_MAX_TRACKS } from '../../services/library/releaseType';

const DAY = 86_400_000;

// ─── Week + seeded randomness ───────────────────────────────────────

/** ISO-8601 week of `d` (Monday start; week 1 holds the year's first Thursday), local time. */
export function isoWeek(d: Date): { year: number; week: number; key: string } {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (t.getDay() + 6) % 7; // Monday = 0
  t.setDate(t.getDate() - dow + 3); // the Thursday of this week decides the year
  const year = t.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const jan4Thursday = new Date(year, 0, 4 - ((jan4.getDay() + 6) % 7) + 3);
  const week = 1 + Math.round((t.getTime() - jan4Thursday.getTime()) / (7 * DAY));
  return { year, week, key: `${year}-W${String(week).padStart(2, '0')}` };
}

/** FNV-1a over the string: a 32-bit seed. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export type Rng = () => number;

/** mulberry32: small, fast, good enough for shuffles. Returns [0, 1). */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const crateSeed = (weekKey: string, roll: number): number => hashSeed(`crate-digger|${weekKey}|${roll}`);

/** Fisher-Yates on a copy. */
export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ─── Inputs ─────────────────────────────────────────────────────────

export interface CrateSong { track: Track; albumId: string; playCount: number }
export interface CrateAlbum {
  album: Album;
  playCount: number;
  /** ms since epoch the album was added to the server. */
  created?: number;
}

/** Plays per album, from the songs (max with the album's own count, which some servers keep separately). */
export function albumPlays(songs: readonly CrateSong[], albums: readonly CrateAlbum[]): Map<string, number> {
  const plays = new Map<string, number>();
  for (const s of songs) plays.set(s.albumId, (plays.get(s.albumId) ?? 0) + s.playCount);
  for (const a of albums) plays.set(a.album.id, Math.max(plays.get(a.album.id) ?? 0, a.playCount));
  return plays;
}

/** Takes up to `n` from `items` (already shuffled), at most `perGroup` per `group(item)`. */
function takeSpread<T>(items: readonly T[], n: number, perGroup: number, group: (t: T) => string): T[] {
  const used = new Map<string, number>();
  const out: T[] = [];
  for (const it of items) {
    if (out.length >= n) break;
    const g = group(it);
    const c = used.get(g) ?? 0;
    if (c >= perGroup) continue;
    used.set(g, c + 1);
    out.push(it);
  }
  return out;
}

// ─── Ingredients ────────────────────────────────────────────────────

/** policy: an album counts as one you "otherwise play" from this many plays across its tracks. */
export const PLAYED_ALBUM_MIN_PLAYS = 3;

/** Never-played tracks (play count 0) on albums you otherwise play. Two per album at most. */
export function neverPlayed(songs: readonly CrateSong[], albums: readonly CrateAlbum[], rng: Rng, n = 12): Track[] {
  const plays = albumPlays(songs, albums);
  const candidates = songs.filter(s => s.playCount === 0 && (plays.get(s.albumId) ?? 0) >= PLAYED_ALBUM_MIN_PLAYS);
  return takeSpread(shuffle(candidates, rng), n, 2, s => s.albumId).map(s => s.track);
}

/** policy: "added and forgotten" = on the server longer than this, and at most this many plays. */
export const FORGOTTEN_MIN_AGE_DAYS = 60;
export const FORGOTTEN_MAX_PLAYS = 2;

/** Albums added over 60 days ago and never or barely played; two tracks from each. */
export function addedAndForgotten(
  songs: readonly CrateSong[], albums: readonly CrateAlbum[], now: number, rng: Rng, nAlbums = 6,
): { albums: Album[]; tracks: Track[] } {
  const plays = albumPlays(songs, albums);
  const cutoff = now - FORGOTTEN_MIN_AGE_DAYS * DAY;
  const picked = shuffle(
    albums.filter(a => a.created !== undefined && a.created < cutoff && (plays.get(a.album.id) ?? 0) <= FORGOTTEN_MAX_PLAYS),
    rng,
  ).slice(0, nAlbums);
  const byAlbum = groupBy(songs, s => s.albumId);
  const tracks = picked.flatMap(a => shuffle(byAlbum.get(a.album.id) ?? [], rng).slice(0, 2).map(s => s.track));
  return { albums: picked.map(a => a.album), tracks };
}

const artistKey = (a: Album): string => a.artistId || a.artist.toLowerCase();

const isSingle = (a: Album): boolean =>
  a.releaseType === 'single' || a.releaseType === 'appears_on' || a.trackCount <= SINGLE_MAX_TRACKS;

/** policy: B-sides come from this many top artists, from the least-played third of their album tracks. */
export const BSIDE_ARTISTS = 8;

/** Least-played non-single album tracks of your most-played artists; two per artist. */
export function bSides(
  songs: readonly CrateSong[], albums: readonly CrateAlbum[], rng: Rng,
): { artists: string[]; tracks: Track[] } {
  const albumById = new Map(albums.map(a => [a.album.id, a.album]));
  const perArtist = new Map<string, { name: string; plays: number; songs: CrateSong[] }>();
  for (const s of songs) {
    const album = albumById.get(s.albumId);
    if (!album) continue;
    const key = artistKey(album);
    let e = perArtist.get(key);
    if (!e) perArtist.set(key, e = { name: album.artist, plays: 0, songs: [] });
    e.plays += s.playCount;
    if (!isSingle(album)) e.songs.push(s);
  }
  const top = [...perArtist.values()]
    .filter(e => e.plays > 0 && e.songs.length >= 3)
    .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name))
    .slice(0, BSIDE_ARTISTS);
  const tracks = top.flatMap(e => {
    // Shuffle before the stable sort so ties at the bottom vary by week.
    const ranked = shuffle(e.songs, rng).sort((a, b) => a.playCount - b.playCount);
    const bottom = ranked.slice(0, Math.max(3, Math.ceil(ranked.length / 3)));
    return shuffle(bottom, rng).slice(0, 2).map(s => s.track);
  });
  return { artists: top.map(e => e.name), tracks };
}

/** Spotify-only saved albums (no Navidrome copy) whose tracks are not in your recent plays. */
export function staleSpotifyAlbums(library: readonly Album[], recentAlbumIds: ReadonlySet<string>, rng: Rng, n = 4): Album[] {
  const saved = library.filter(a => a.id.startsWith('spotify:album:') && !recentAlbumIds.has(a.id) && a.trackCount > SINGLE_MAX_TRACKS);
  return shuffle(saved, rng).slice(0, n);
}

/** `n` random tracks from one album's list. */
export function pickFromAlbum(tracks: readonly Track[], rng: Rng, n = 2): Track[] {
  return shuffle(tracks, rng).slice(0, n);
}

// ─── The crate ──────────────────────────────────────────────────────

export const CRATE_MIN = 25;
export const CRATE_MAX = 40;

/**
 * Interleaves the sections round-robin (deduped by id) up to CRATE_MAX. A
 * section that runs dry drops out, so a thin library still fills from the
 * rest. Fewer than CRATE_MIN only when the sections hold fewer tracks.
 */
export function combineCrate(sections: readonly (readonly Track[])[], max = CRATE_MAX): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  const cursors = sections.map(() => 0);
  let progressed = true;
  while (out.length < max && progressed) {
    progressed = false;
    sections.forEach((sec, i) => {
      while (cursors[i] < sec.length && out.length < max) {
        const t = sec[cursors[i]++];
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
        progressed = true;
        break;
      }
    });
  }
  return out;
}

export interface CrateSections {
  neverPlayed: Track[];
  forgotten: { albums: Album[]; tracks: Track[] };
  bSides: { artists: string[]; tracks: Track[] };
  /** null: Spotify not connected or recent plays unavailable. */
  spotify: { albums: Album[]; tracks: Track[] } | null;
}

/**
 * The Navidrome-derived sections, sized so the combined crate lands in
 * 25-40 even before Spotify adds its part. Each section gets its own RNG
 * stream so adding Spotify does not reshuffle the others.
 */
export function navidromeSections(
  songs: readonly CrateSong[], albums: readonly CrateAlbum[], now: number, seed: number,
): Pick<CrateSections, 'neverPlayed' | 'forgotten' | 'bSides'> {
  return {
    neverPlayed: neverPlayed(songs, albums, mulberry32(seed ^ 0x1)),
    forgotten: addedAndForgotten(songs, albums, now, mulberry32(seed ^ 0x2)),
    bSides: bSides(songs, albums, mulberry32(seed ^ 0x3)),
  };
}

export function crateOf(s: CrateSections): Track[] {
  return combineCrate([s.neverPlayed, s.forgotten.tracks, s.bSides.tracks, s.spotify?.tracks ?? []]);
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const arr = m.get(k);
    if (arr) arr.push(it); else m.set(k, [it]);
  }
  return m;
}
