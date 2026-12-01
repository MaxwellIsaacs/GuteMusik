// Station building blocks: the candidate pool and the pick arrangement. Pure.

import { Track, Artist } from '../../types';
import { normArtist, primaryArtist, songKey, tagsOf } from './match';

export interface SimilarTrack { artist: string; title: string; match: number }
export interface SimilarArtist { name: string; match: number }

export type Candidate =
  | { kind: 'track'; artist: string; title: string; score: number }
  | { kind: 'artist'; artist: string; score: number }
  | { kind: 'direct'; track: Track; score: number }
  /** A library album: one fresh track off it (the random-library stage). */
  | { kind: 'album'; albumId: string; score: number };

export const MAX_ARTIST_RUN = 2;
export const QUEUE_AHEAD = 10;

export type Rng = () => number;

/** Mulberry32: a small seeded PRNG so stations vary per start but tests are deterministic. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function jitter<T extends { score: number }>(xs: T[], rng: Rng): T[] {
  return xs.map(x => ({ x, s: x.score * (0.7 + 0.6 * rng()) })).sort((a, b) => b.s - a.s).map(e => e.x);
}

export interface PoolInput {
  similarTracks: SimilarTrack[];
  similarArtists: SimilarArtist[];
  /** The seed's artist: it comes back every few picks. */
  seedArtist: string;
  /** Tracks straight from the seed (album tracks, the artist's own songs). */
  direct?: Track[];
}

/**
 * Orders candidates: similar tracks and similar artists interleaved two to one
 * (by jittered match score, so each start differs), the seed artist every
 * sixth slot (up to four times), direct seed tracks every fourth (up to four).
 * Duplicate songs/artists are dropped.
 */
export function buildPool(input: PoolInput, rng: Rng): Candidate[] {
  const seen = new Set<string>();
  const tracks = jitter(
    input.similarTracks.filter(t => t.artist && t.title).map(t => ({ kind: 'track' as const, artist: t.artist, title: t.title, score: t.match || 0.01 })),
    rng,
  ).filter(c => { const k = `${normArtist(c.artist)}|${c.title.toLowerCase()}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const seenArtists = new Set<string>([normArtist(input.seedArtist)]);
  const artists = jitter(
    input.similarArtists.filter(a => a.name).map(a => ({ kind: 'artist' as const, artist: a.name, score: a.match || 0.01 })),
    rng,
  ).filter(c => { const k = normArtist(c.artist); if (seenArtists.has(k)) return false; seenArtists.add(k); return true; });
  const direct = (input.direct ?? []).slice(0, 4).map(track => ({ kind: 'direct' as const, track, score: 1 }));

  const out: Candidate[] = [];
  let ti = 0, ai = 0, di = 0, seedLeft = input.seedArtist ? 4 : 0;
  for (let slot = 1; ti < tracks.length || ai < artists.length || di < direct.length || seedLeft > 0; slot++) {
    if (slot % 4 === 0 && di < direct.length) { out.push(direct[di++]); continue; }
    if (slot % 6 === 0 && seedLeft > 0) { out.push({ kind: 'artist', artist: input.seedArtist, score: 1 }); seedLeft--; continue; }
    if (slot % 3 === 0 && ai < artists.length) { out.push(artists[ai++]); continue; }
    if (ti < tracks.length) { out.push(tracks[ti++]); continue; }
    if (ai < artists.length) { out.push(artists[ai++]); continue; }
    if (di < direct.length) { out.push(direct[di++]); continue; }
    if (seedLeft > 0) { out.push({ kind: 'artist', artist: input.seedArtist, score: 1 }); seedLeft--; continue; }
  }
  return out;
}

/**
 * No Last.fm: artists from the local library sharing a tag with the seed
 * artist, best overlap first, as stand-ins for "similar artists".
 */
export function tagNeighbours(seedArtist: string, library: Artist[], limit = 30): SimilarArtist[] {
  const seedKey = normArtist(seedArtist);
  const seed = library.find(a => normArtist(a.name) === seedKey);
  const tags = new Set(tagsOf(seed?.genre));
  if (tags.size === 0) return [];
  const scored: SimilarArtist[] = [];
  const seen = new Set<string>([seedKey]);
  for (const a of library) {
    const k = normArtist(a.name);
    if (seen.has(k)) continue;
    const shared = tagsOf(a.genre).filter(t => tags.has(t)).length;
    if (shared === 0) continue;
    seen.add(k);
    scored.push({ name: a.name, match: shared / tags.size });
  }
  return scored.sort((x, y) => y.match - x.match).slice(0, limit);
}

// ─── Arrangement ──────────────────────────────────────────────

export interface History {
  /** Song keys and track ids already played or queued by this station. */
  songs: Set<string>;
  ids: Set<string>;
  /** Primary artists in play order (normalized), latest last. */
  artists: string[];
}

export const emptyHistory = (): History => ({ songs: new Set(), ids: new Set(), artists: [] });

export function isRepeat(h: History, t: Track): boolean {
  return h.ids.has(t.id) || h.songs.has(songKey(t));
}

/** True if appending `t` would make a run of more than `maxRun` by the same artist. */
export function breaksRun(h: History, t: Track, maxRun = MAX_ARTIST_RUN): boolean {
  const a = primaryArtist(t);
  const tail = h.artists.slice(-maxRun);
  return tail.length === maxRun && tail.every(x => x === a);
}

export function remember(h: History, t: Track): History {
  const songs = new Set(h.songs); songs.add(songKey(t));
  const ids = new Set(h.ids); ids.add(t.id);
  return { songs, ids, artists: [...h.artists, primaryArtist(t)].slice(-20) };
}

/**
 * Appends `incoming` (in order) behind `h`: repeats are dropped, tracks that
 * would break the artist-run limit wait in `deferred` and go in as soon as
 * another artist separates them.
 */
export function arrange(h: History, deferred: Track[], incoming: Track[], maxRun = MAX_ARTIST_RUN): { history: History; picks: Track[]; deferred: Track[] } {
  let history = h;
  const picks: Track[] = [];
  let waiting = [...deferred];
  const tryWaiting = () => {
    for (let moved = true; moved;) {
      moved = false;
      for (let i = 0; i < waiting.length; i++) {
        const w = waiting[i];
        if (isRepeat(history, w)) { waiting.splice(i, 1); i--; continue; }
        if (!breaksRun(history, w, maxRun)) {
          history = remember(history, w);
          picks.push(w);
          waiting.splice(i, 1);
          moved = true;
          break;
        }
      }
    }
  };
  for (const t of incoming) {
    tryWaiting();
    if (isRepeat(history, t) || waiting.some(w => w.id === t.id || songKey(w) === songKey(t))) continue;
    if (breaksRun(history, t, maxRun)) { waiting.push(t); continue; }
    history = remember(history, t);
    picks.push(t);
  }
  tryWaiting();
  return { history, picks, deferred: waiting.slice(0, 20) };
}
