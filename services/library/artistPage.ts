import { Album, Artist, ReleaseType, SourceId, Track } from '../../types';
import { normalizeText } from './normalize';
import { guessReleaseType } from './releaseType';
import { hasSource } from './artistIndex';

// Pure helpers for the artist detail page (crumb line, release-kind chips,
// top tracks). No React, no I/O.

const ORDER: SourceId[] = ['navidrome', 'spotify'];
const SOURCE_LABEL: Record<SourceId, string> = { navidrome: 'NAVIDROME', spotify: 'SPOTIFY' };

type Sourced = { source?: SourceId; alternates?: { source: SourceId }[] };

/** Every source the merged artist (or any of its releases) comes from, Navidrome first. */
export function artistSources(entries: Array<Sourced | null | undefined>): SourceId[] {
  const seen = new Set<SourceId>();
  for (const e of entries) {
    if (!e) continue;
    if (e.source) seen.add(e.source);
    for (const alt of e.alternates ?? []) seen.add(alt.source);
  }
  return ORDER.filter(s => seen.has(s));
}

/** First four-digit year in an album year field ("2004", "2004-05-01"), or null. */
export function releaseYear(year: string | undefined): number | null {
  const m = year ? /\d{4}/.exec(year) : null;
  return m ? Number(m[0]) : null;
}

/** The kinds the discography chips filter by. */
export type ReleaseKind = ReleaseType;

export const RELEASE_KIND_LABEL: Record<ReleaseKind, string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  compilation: 'Compilation',
  appears_on: 'Appears on',
};

export const RELEASE_KIND_ORDER: ReleaseKind[] = ['album', 'ep', 'single', 'compilation', 'appears_on'];

/** The source's release kind, else the track-count guess (see releaseType.ts). */
export function releaseKind(album: Pick<Album, 'releaseType' | 'trackCount'>): ReleaseKind {
  return album.releaseType ?? guessReleaseType(album.trackCount);
}

/** Count per kind, in display order, kinds with no releases left out. */
export function kindCounts(albums: Album[]): { kind: ReleaseKind; count: number }[] {
  const counts = new Map<ReleaseKind, number>();
  for (const a of albums) {
    const k = releaseKind(a);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return RELEASE_KIND_ORDER.filter(k => counts.has(k)).map(k => ({ kind: k, count: counts.get(k)! }));
}

/**
 * Mono crumb parts above the artist name:
 * ARTIST · NAVIDROME + SPOTIFY · 2004–2024 · 11 ALBUMS.
 * Years and counts cover the artist's own releases (Appears On excluded); parts
 * that can't be computed are left out. With no full albums, all own releases
 * are counted as "RELEASES".
 */
export function artistCrumb(sources: SourceId[], albums: Album[]): string[] {
  const parts = ['ARTIST'];
  if (sources.length) parts.push(sources.map(s => SOURCE_LABEL[s]).join(' + '));
  const own = albums.filter(a => releaseKind(a) !== 'appears_on');
  const years = own.map(a => releaseYear(a.year)).filter((y): y is number => y !== null);
  if (years.length) {
    const first = Math.min(...years);
    const last = Math.max(...years);
    parts.push(first === last ? String(first) : `${first}–${last}`);
  }
  const full = own.filter(a => releaseKind(a) === 'album' || releaseKind(a) === 'compilation').length;
  if (full > 0) parts.push(`${full} ${full === 1 ? 'ALBUM' : 'ALBUMS'}`);
  else if (own.length > 0) parts.push(`${own.length} ${own.length === 1 ? 'RELEASE' : 'RELEASES'}`);
  return parts;
}

/**
 * Top tracks from both sources. Spotify's order (global popularity) leads when
 * present; a Navidrome top song with the same title replaces the Spotify one
 * (plays from the library). Remaining Navidrome songs follow. Deduped by
 * normalized title.
 */
export function mergeTopTracks(navidrome: Track[], spotify: Track[], limit: number): Track[] {
  const local = new Map<string, Track>();
  for (const t of navidrome) {
    const k = normalizeText(t.title);
    if (k && !local.has(k)) local.set(k, t);
  }
  const out: Track[] = [];
  const seen = new Set<string>();
  const push = (t: Track) => {
    const k = normalizeText(t.title) || t.id;
    if (seen.has(k) || out.length >= limit) return;
    seen.add(k);
    out.push(t);
  };
  for (const t of spotify) push(local.get(normalizeText(t.title)) ?? t);
  for (const t of navidrome) push(t);
  return out;
}

/** True when the track is credited to more than this artist (features, collabs). */
export function hasOtherCredits(track: Pick<Track, 'artist' | 'artists'>, artist: Pick<Artist, 'name'>): boolean {
  if (track.artists && track.artists.length > 1) return true;
  return normalizeText(track.artist) !== normalizeText(artist.name);
}

/** The artist page's availability filter: everything, what is in the Navidrome library, or the rest. */
export type Availability = 'all' | 'downloaded' | 'not-downloaded';

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  all: 'All',
  downloaded: 'Downloaded',
  'not-downloaded': 'Not downloaded',
};

export const AVAILABILITY_ORDER: Availability[] = ['all', 'downloaded', 'not-downloaded'];

/** Albums kept by the filter. An album counts as downloaded when Navidrome has it, even if Spotify does too. */
export function filterAlbumsByAvailability<T extends Pick<Album, 'source' | 'alternates'>>(albums: T[], filter: Availability): T[] {
  if (filter === 'all') return albums;
  const want = filter === 'downloaded';
  return albums.filter(a => hasSource(a, 'navidrome') === want);
}

/** Tracks kept by the filter; a track is downloaded when it plays from Navidrome. */
export function filterTracksByAvailability<T extends Pick<Track, 'source'>>(tracks: T[], filter: Availability): T[] {
  if (filter === 'all') return tracks;
  const want = filter === 'downloaded';
  return tracks.filter(t => (t.source === 'navidrome') === want);
}
