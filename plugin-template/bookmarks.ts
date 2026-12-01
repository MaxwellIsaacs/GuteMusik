// Pure logic, no React, no host: the easy part to unit test.
import type { Track } from '@gutemusik/sdk';

export interface Bookmark { trackId: string; title: string; artist: string; at: number }

export const STORAGE_KEY = 'bookmarks';
const MAX = 50;

/** Newest first, one per track+second, capped at 50. */
export function addBookmark(list: Bookmark[], track: Track, seconds: number): Bookmark[] {
  const at = Math.floor(seconds);
  const rest = list.filter(b => !(b.trackId === track.id && b.at === at));
  return [{ trackId: track.id, title: track.title, artist: track.artist, at }, ...rest].slice(0, MAX);
}

/** 83 -> "1:23" */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
