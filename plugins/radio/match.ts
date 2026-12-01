// Matching Last.fm / library names against tracks from either source. Pure.

import { Track } from '../../types';
import { sourceOfId } from '../../services/library/ids';

const VERSION_WORDS = /\b(remaster(ed)?|live|version|edit|mono|stereo|mix|demo|deluxe|bonus|acoustic|explicit|clean|single|radio)\b/i;

function fold(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Title identity: drops bracketed qualifiers, "- 2011 Remaster" style suffixes and featured credits. */
export function normTitle(s: string): string {
  let t = fold(s);
  t = t.replace(/\s*[([][^)\]]*[)\]]/g, ' ');
  t = t.replace(/\s+-\s+.*$/, m => (VERSION_WORDS.test(m) ? '' : m));
  t = t.replace(/\b(feat\.?|ft\.?|featuring)\s.*$/, '');
  t = t.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  return t;
}

export function normArtist(s: string): string {
  let a = fold(s).replace(/^the\s+/, '');
  a = a.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  return a;
}

/** Every credited artist on a track, normalized. */
export function artistsOf(t: Track): string[] {
  const names = t.artists?.length
    ? t.artists.map(a => a.name)
    : t.artist.split(/\s*(?:,|;|\s&\s|\sfeat\.?\s|\sft\.?\s|\sx\s)\s*/i);
  return names.map(normArtist).filter(Boolean);
}

export function primaryArtist(t: Track): string {
  return artistsOf(t)[0] ?? normArtist(t.artist);
}

/** Cross-source identity of a song: the same recording from Navidrome and Spotify shares this. */
export function songKey(t: Track): string {
  return `${primaryArtist(t)}|${normTitle(t.title)}`;
}

export function byArtist(t: Track, artist: string): boolean {
  const a = normArtist(artist);
  return !!a && artistsOf(t).includes(a);
}

export function matches(t: Track, artist: string, title: string): boolean {
  return byArtist(t, artist) && normTitle(t.title) === normTitle(title);
}

/** Navidrome copies first, then Spotify; within a source, keep the given order. */
export function preferLocal(tracks: Track[]): Track[] {
  const rank = (t: Track) => ((t.source ?? sourceOfId(t.id)) === 'navidrome' ? 0 : 1);
  return tracks.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map(x => x.t);
}

/** The best playable copy of `artist - title` among `tracks`, or null. */
export function bestCopy(tracks: Track[], artist: string, title: string, playable: (t: Track) => boolean): Track | null {
  return preferLocal(tracks.filter(t => playable(t) && matches(t, artist, title)))[0] ?? null;
}

/** Splits a genre/tag string ("Indie Rock; Shoegaze, dream pop") into normalized tags. */
export function tagsOf(genre: string | undefined): string[] {
  if (!genre) return [];
  return genre.split(/\s*[,;/|]\s*/).map(g => fold(g).trim()).filter(g => g && g !== 'unknown');
}
