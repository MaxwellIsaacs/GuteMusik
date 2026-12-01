// Radio station runtime. Builds a candidate pool from Last.fm similarity (or,
// without a Last.fm key, from the local library's tags), resolves candidates to
// playable tracks from the merged library, and hands out picks in batches.
// External lookups are injected; the background service wires the real ones.
//
// A station never runs dry. When the seed's pool is used up it widens in
// stages: similar tracks/artists of recent picks (Last.fm), then artists
// sharing a tag with recent picks, then random artists and albums from the
// merged library (forever). If even that yields nothing new, the rules are
// relaxed (artist-run limit first, then no-repeat: least recently played).

import { Album, Artist, Track } from '../../types';
import { bestCopy, byArtist, preferLocal } from './match';
import {
  Candidate, History, Rng, SimilarArtist, SimilarTrack, arrange, breaksRun, buildPool, emptyHistory, isRepeat, remember, tagNeighbours, QUEUE_AHEAD,
} from './station';

export type Seed =
  | { kind: 'track'; track: Track }
  | { kind: 'album'; album: Album }
  | { kind: 'artist'; artist: Artist };

export interface SeedInfo { kind: Seed['kind']; title: string; subtitle: string; cover?: string }

export interface RadioDeps {
  /** Last.fm lookups; resolve to [] when there is no API key or on error. */
  similarTracks(artist: string, title: string): Promise<SimilarTrack[]>;
  similarArtists(artist: string): Promise<SimilarArtist[]>;
  /** Whether Last.fm lookups are available (an API key is saved). */
  hasLastfm(): Promise<boolean>;
  /** Songs for a query: the cached library first; `remote` also asks both sources. */
  searchSongs(query: string, remote: boolean): Promise<Track[]>;
  albumTracks(albumId: string): Promise<Track[]>;
  libraryArtists(): Artist[];
  /** Library albums for the random stage (optional). */
  libraryAlbums?(): Album[];
  playable(t: Track): boolean;
  rng: Rng;
}

export type StationStatus = 'idle' | 'building' | 'playing' | 'stopped' | 'empty';

export interface StationSnapshot {
  status: StationStatus;
  seed: SeedInfo | null;
  /** 'lastfm' = similarity from Last.fm; 'library' = same artist + shared tags only. */
  mode: 'lastfm' | 'library' | null;
  /** Ids this station put in the queue, in order. */
  issued: string[];
  error: string | null;
  /** How far the station has widened past the seed's own pool, or null. */
  widened: Widening | null;
}

export type Widening = 'similar' | 'genre' | 'library';
type Stage = 'seed' | Widening;

/** Last.fm extensions from recent picks before moving on to tags. */
const MAX_EXTENSIONS = 6;
/** Consecutive candidates that yield nothing before a stage gives up for this fill. */
const STAGE_MISSES = 25;
/** A fill always returns at least this many (or `n`, if smaller), relaxing rules if it must. */
export const MIN_PICKS = 3;
/** Random-stage round size. */
const RANDOM_ARTISTS = 40;
const RANDOM_ALBUMS = 20;
const KNOWN_CAP = 3000;
const ISSUED_CAP = 500;

const idleSnapshot = (): StationSnapshot => ({ status: 'idle', seed: null, mode: null, issued: [], error: null, widened: null });

export function seedInfo(seed: Seed): SeedInfo {
  if (seed.kind === 'track') return { kind: 'track', title: seed.track.title, subtitle: seed.track.artist, cover: seed.track.cover };
  if (seed.kind === 'album') return { kind: 'album', title: seed.album.title, subtitle: seed.album.artist, cover: seed.album.cover };
  return { kind: 'artist', title: seed.artist.name, subtitle: seed.artist.genre || 'Artist', cover: seed.artist.cover };
}

export function seedArtistName(seed: Seed): string {
  if (seed.kind === 'track') return seed.track.artists?.[0]?.name || seed.track.artist;
  if (seed.kind === 'album') return seed.album.artist;
  return seed.artist.name;
}

export class RadioEngine {
  private deps: RadioDeps;
  private gen = 0;
  private pool: Candidate[] = [];
  private cursor = 0;
  private history: History = emptyHistory();
  private deferred: Track[] = [];
  private stage: Stage = 'seed';
  private extensions = 0;
  private extendedFrom = new Set<string>();
  private genreUsed = new Set<string>();
  private searchCache = new Map<string, Promise<Track[]>>();
  private busy: Promise<Track[]> | null = null;
  /** Every track this station resolved, by id (seeds for extending the pool). */
  private resolved = new Map<string, Track>();
  /** Playable tracks seen in any lookup: the reserve for relaxed picks. */
  private known = new Map<string, Track>();
  /** Station tracks in play order, least recent first (for relaxed repeats). */
  private played: Track[] = [];
  /** Tracks that failed to play: never picked again by this station. */
  private failed = new Set<string>();
  private snapshot: StationSnapshot = idleSnapshot();
  private listeners = new Set<() => void>();

  constructor(deps: RadioDeps) { this.deps = deps; }

  setDeps(deps: RadioDeps) { this.deps = deps; }

  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getSnapshot = () => this.snapshot;
  private set(patch: Partial<StationSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach(l => l());
  }

  isStationTrack(id: string | undefined): boolean {
    return !!id && this.history.ids.has(id);
  }

  private ok = (t: Track) => !this.failed.has(t.id) && this.deps.playable(t);

  /**
   * Builds a station and returns its first track plus the first batch of picks.
   * `playingId`: the track playing now. A track seed that is the playing track
   * opens the station as-is (the caller keeps it playing and queues after it).
   */
  async start(seed: Seed, opts: { playingId?: string } = {}): Promise<{ first: Track; picks: Track[] } | null> {
    const gen = ++this.gen;
    this.pool = [];
    this.cursor = 0;
    this.history = emptyHistory();
    this.deferred = [];
    this.stage = 'seed';
    this.extensions = 0;
    this.extendedFrom = new Set();
    this.genreUsed = new Set();
    this.searchCache = new Map();
    this.resolved = new Map();
    this.known = new Map();
    this.played = [];
    this.failed = new Set();
    this.busy = null;
    this.set({ status: 'building', seed: seedInfo(seed), mode: null, issued: [], error: null, widened: null });
    try {
      const d = this.deps;
      const artist = seedArtistName(seed);
      const lastfm = await d.hasLastfm();
      let direct: Track[] = [];
      let first: Track | null = null;
      if (seed.kind === 'track') {
        first = (opts.playingId && seed.track.id === opts.playingId) || this.ok(seed.track) ? seed.track : null;
      } else if (seed.kind === 'album') {
        const tracks = (await d.albumTracks(seed.album.id).catch(() => [] as Track[])).filter(this.ok);
        this.learn(tracks);
        first = tracks[0] ?? null;
        direct = shuffle(tracks.slice(1), d.rng);
      }
      if (!first) {
        // Artist seeds (or an unplayable track/album): open with one of the artist's songs.
        const own = preferLocal((await this.songsBy(artist)).filter(this.ok));
        first = seed.kind === 'track' ? (bestCopy(own, artist, seed.track.title, this.ok) ?? own[0] ?? null) : own[Math.floor(d.rng() * Math.min(own.length, 5))] ?? null;
      }
      if (gen !== this.gen) return null;
      if (!first) { this.set({ status: 'empty', error: `Nothing playable for ${artist}` }); return null; }

      let similarTracks: SimilarTrack[] = [];
      let similarArtists: SimilarArtist[] = [];
      if (lastfm) {
        [similarTracks, similarArtists] = await Promise.all([
          seed.kind === 'artist' ? Promise.resolve([]) : d.similarTracks(primaryName(first), first.title).catch(() => [] as SimilarTrack[]),
          d.similarArtists(artist).catch(() => [] as SimilarArtist[]),
        ]);
      }
      const mode: 'lastfm' | 'library' = similarTracks.length || similarArtists.length ? 'lastfm' : 'library';
      if (mode === 'library') similarArtists = tagNeighbours(artist, d.libraryArtists());
      if (gen !== this.gen) return null;
      this.pool = buildPool({ similarTracks, similarArtists, seedArtist: artist, direct }, d.rng);
      this.take(first);
      this.set({ mode });
      const picks = await this.more(QUEUE_AHEAD, gen);
      if (gen !== this.gen) return null;
      this.set({ status: 'playing', issued: [first.id, ...picks.map(p => p.id)] });
      return { first, picks };
    } catch (e) {
      if (gen === this.gen) this.set({ status: 'empty', error: e instanceof Error ? e.message : String(e) });
      return null;
    }
  }

  /**
   * Resolves up to `n` more picks (at least min(n, MIN_PICKS) while anything
   * is playable at all). Calls are serialized: a call made during a running
   * fill waits for it, then runs its own.
   */
  async more(n: number, gen = this.gen): Promise<Track[]> {
    const prev = this.busy;
    const run = (async () => {
      if (prev) await prev.catch(() => {});
      return gen === this.gen ? this.fill(n, gen) : [];
    })();
    this.busy = run;
    try {
      const picks = await run;
      this.issue(picks, gen);
      return picks;
    } finally {
      if (this.busy === run) this.busy = null;
    }
  }

  /**
   * The queue ran out under an active station: one track to play right now.
   * A fresh track already seen in lookups is handed out at once; otherwise a
   * normal (widening, then relaxing) fill of one. Null only when the station
   * is not active or nothing at all is playable.
   */
  async nextPick(): Promise<Track | null> {
    if (this.snapshot.status !== 'playing') return null;
    const gen = this.gen;
    const now = this.relaxed(1, false);
    if (now.length) { this.issue(now, gen); return now[0]; }
    const picks = await this.more(1, gen);
    return gen === this.gen ? picks[0] ?? null : null;
  }

  /** A station track failed to play: never pick it again. */
  markFailed(id: string) {
    this.failed.add(id);
    this.deferred = this.deferred.filter(t => t.id !== id);
    this.known.delete(id);
  }

  private issue(picks: Track[], gen: number) {
    if (gen === this.gen && this.snapshot.status === 'playing' && picks.length) {
      this.set({ issued: [...this.snapshot.issued, ...picks.map(p => p.id)].slice(-ISSUED_CAP) });
    }
  }

  /** Records a pick in the history (normal or relaxed). */
  private take(t: Track) {
    this.history = remember(this.history, t);
    this.resolved.set(t.id, t);
    this.played = [...this.played.filter(p => p.id !== t.id), t].slice(-ISSUED_CAP);
  }

  private learn(tracks: Track[]) {
    for (const t of tracks) {
      if (!t.id || this.known.has(t.id) || !this.ok(t)) continue;
      if (this.known.size >= KNOWN_CAP) this.known.delete(this.known.keys().next().value as string);
      this.known.set(t.id, t);
    }
  }

  private async fill(n: number, gen: number): Promise<Track[]> {
    const out: Track[] = [];
    let misses = 0;
    while (out.length < n && gen === this.gen) {
      const stuck = misses >= STAGE_MISSES;
      if (this.cursor >= this.pool.length || stuck) {
        if (stuck && this.stage === 'library') break; // even random picks find nothing new: relax below
        const was = this.stage;
        if (!(await this.widen(gen, stuck))) break;
        if (was !== 'library') misses = 0;
        continue;
      }
      const c = this.pool[this.cursor++];
      const found = await this.resolve(c);
      if (gen !== this.gen) break;
      const before = this.history;
      const r = arrange(this.history, this.deferred, found ? [found] : []);
      this.history = before;
      for (const p of r.picks) this.take(p);
      this.deferred = r.deferred;
      out.push(...r.picks);
      misses = r.picks.length ? 0 : misses + 1;
    }
    const floor = Math.min(n, MIN_PICKS);
    if (gen === this.gen && out.length < floor) out.push(...this.relaxed(floor - out.length, true));
    return out;
  }

  /**
   * The current stage is used up (or `giveUp`: it keeps missing). Grows the
   * pool from the next stage; false only when there is nothing left to try.
   */
  private async widen(gen: number, giveUp: boolean): Promise<boolean> {
    const d = this.deps;
    // Keep the pool trimmed: everything before the cursor is spent.
    this.pool = this.pool.slice(this.cursor);
    this.cursor = 0;
    if ((this.stage === 'seed' || (this.stage === 'similar' && !giveUp)) && this.snapshot.mode === 'lastfm') {
      this.setStage('similar');
      while (this.extensions < MAX_EXTENSIONS) {
        const from = [...this.history.ids].slice(-6).reverse().find(id => !this.extendedFrom.has(id) && this.resolved.has(id));
        if (!from) break;
        this.extensions++;
        this.extendedFrom.add(from);
        const t = this.resolved.get(from)!;
        const [tracks, artists] = await Promise.all([
          d.similarTracks(primaryName(t), t.title).catch(() => [] as SimilarTrack[]),
          d.similarArtists(primaryName(t)).catch(() => [] as SimilarArtist[]),
        ]);
        if (gen !== this.gen) return false;
        const next = buildPool({ similarTracks: tracks, similarArtists: artists, seedArtist: '' }, d.rng);
        if (next.length) { this.pool.push(...next); return true; }
      }
    }
    if (this.stage === 'seed' || this.stage === 'similar') {
      this.setStage('genre');
      const next = this.genreCandidates();
      if (next.length) { this.pool.push(...next); return true; }
    }
    this.setStage('library');
    const next = this.randomCandidates();
    if (!next.length) return false;
    this.pool.push(...next);
    return true;
  }

  private setStage(s: Stage) {
    this.stage = s;
    if (s !== 'seed' && this.snapshot.widened !== s) this.set({ widened: s });
  }

  /** Library artists sharing a tag with the seed or a recent pick's artist. */
  private genreCandidates(): Candidate[] {
    const lib = this.deps.libraryArtists();
    const from = new Set<string>();
    const seed = this.snapshot.seed;
    if (seed) from.add(seed.kind === 'artist' ? seed.title : seed.subtitle);
    for (const t of this.played.slice(-10)) from.add(primaryName(t));
    const out: SimilarArtist[] = [];
    for (const a of from) {
      for (const n of tagNeighbours(a, lib, 50)) {
        const k = n.name.toLowerCase();
        if (this.genreUsed.has(k)) continue;
        this.genreUsed.add(k);
        out.push(n);
      }
    }
    return buildPool({ similarTracks: [], similarArtists: out, seedArtist: '' }, this.deps.rng);
  }

  /** A random round over the whole merged library: artists and albums, shuffled. */
  private randomCandidates(): Candidate[] {
    const d = this.deps;
    const artists = shuffle(d.libraryArtists().filter(a => a.name), d.rng).slice(0, RANDOM_ARTISTS)
      .map(a => ({ kind: 'artist' as const, artist: a.name, score: 1 }));
    const albums = shuffle((d.libraryAlbums?.() ?? []).filter(a => a.id), d.rng).slice(0, RANDOM_ALBUMS)
      .map(a => ({ kind: 'album' as const, albumId: a.id, score: 1 }));
    const out: Candidate[] = [];
    for (let i = 0; i < Math.max(artists.length, albums.length); i++) {
      if (i < artists.length) out.push(artists[i]);
      if (i < albums.length) out.push(albums[i]);
    }
    return out;
  }

  /**
   * Picks without any lookup, relaxing the rules in order: fresh tracks that
   * keep the artist-run limit, then fresh ones that break it, then (only if
   * `repeats`) the least recently played station tracks.
   */
  private relaxed(k: number, repeats: boolean): Track[] {
    const out: Track[] = [];
    for (let i = 0; i < k; i++) {
      const known = [...this.known.values()];
      const off = known.length ? Math.floor(this.deps.rng() * known.length) : 0;
      const fresh = [...this.deferred, ...known.slice(off), ...known.slice(0, off)]
        .filter(t => this.ok(t) && !isRepeat(this.history, t));
      let t: Track | undefined = fresh.find(x => !breaksRun(this.history, x)) ?? fresh[0];
      if (!t && repeats) t = this.leastRecent();
      if (!t) break;
      const id = t.id;
      this.deferred = this.deferred.filter(x => x.id !== id);
      this.take(t);
      out.push(t);
    }
    return out;
  }

  /** The oldest station track outside the recent stretch (prefers keeping the run limit). */
  private leastRecent(): Track | undefined {
    const pool = this.played.filter(this.ok);
    if (!pool.length) return undefined;
    const keepOut = Math.min(10, Math.floor(pool.length / 2));
    const old = pool.slice(0, pool.length - keepOut);
    return old.find(t => !breaksRun(this.history, t)) ?? old[0];
  }

  private search(q: string, remote: boolean): Promise<Track[]> {
    const key = `${remote ? 'r' : 'l'}|${q.toLowerCase()}`;
    let p = this.searchCache.get(key);
    if (!p) {
      p = this.deps.searchSongs(q, remote).catch(() => [] as Track[]).then(r => { this.learn(r); return r; });
      this.searchCache.set(key, p);
    }
    return p;
  }

  private async songsBy(artist: string): Promise<Track[]> {
    let songs = (await this.search(artist, false)).filter(t => byArtist(t, artist));
    if (songs.length < 3) songs = [...songs, ...(await this.search(artist, true)).filter(t => byArtist(t, artist))];
    const seen = new Set<string>();
    return songs.filter(t => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  }

  /** One playable, unplayed track for a candidate, or null. */
  private async resolve(c: Candidate): Promise<Track | null> {
    const d = this.deps;
    let t: Track | null = null;
    if (c.kind === 'direct') {
      t = this.ok(c.track) && !isRepeat(this.history, c.track) ? c.track : null;
    } else if (c.kind === 'track') {
      const q = `${c.artist} ${c.title}`;
      t = bestCopy(await this.search(q, false), c.artist, c.title, this.ok)
        ?? bestCopy(await this.search(q, true), c.artist, c.title, this.ok);
      if (t && isRepeat(this.history, t)) t = null;
    } else if (c.kind === 'album') {
      const tracks = await d.albumTracks(c.albumId).catch(() => [] as Track[]);
      this.learn(tracks);
      const fresh = tracks.filter(s => this.ok(s) && !isRepeat(this.history, s));
      t = fresh.length ? fresh[Math.floor(d.rng() * fresh.length)] : null;
    } else {
      const fresh = preferLocal((await this.songsBy(c.artist)).filter(s => this.ok(s) && !isRepeat(this.history, s)));
      t = fresh.length ? fresh[Math.floor(d.rng() * Math.min(fresh.length, 6))] : null;
    }
    if (t) this.resolved.set(t.id, t);
    return t;
  }

  /** The station's tracks left the queue (the user played something else). */
  markStopped() {
    if (this.snapshot.status === 'playing') this.set({ status: 'stopped' });
  }

  resume() {
    if (this.snapshot.status === 'stopped') this.set({ status: 'playing' });
  }

  stop() {
    this.gen++;
    this.busy = null;
    this.set(idleSnapshot());
    this.history = emptyHistory();
    this.played = [];
    this.known = new Map();
  }
}

function primaryName(t: Track): string {
  return t.artists?.[0]?.name || t.artist.split(/\s*,\s*/)[0] || t.artist;
}

function shuffle<T>(xs: T[], rng: Rng): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

