/**
 * Lyrics Service with LRCLIB fallback
 * Fetches lyrics from Navidrome first, then falls back to LRCLIB API
 */

export interface SyncedLyric {
  time: number; // Time in seconds
  text: string;
}

export interface LyricsResult {
  lyrics: SyncedLyric[];
  isSynced: boolean;
  source: 'navidrome' | 'lrclib';
}

// Parse LRC format timestamps like [00:15.30] or [00:15:30]
function parseLrcTime(timeStr: string): number {
  // Match formats: [mm:ss.xx], [mm:ss:xx], [mm:ss]
  const match = timeStr.match(/\[(\d+):(\d+)(?:[.:](\d+))?\]/);
  if (!match) return -1;

  const minutes = parseInt(match[1], 10);
  const seconds = parseInt(match[2], 10);
  const centiseconds = match[3] ? parseInt(match[3].padEnd(2, '0').slice(0, 2), 10) : 0;

  return minutes * 60 + seconds + centiseconds / 100;
}

// Parse LRC formatted lyrics into synced lyrics array
export function parseLrcLyrics(lrcText: string): SyncedLyric[] {
  const lines = lrcText.split('\n');
  const syncedLyrics: SyncedLyric[] = [];

  for (const line of lines) {
    // Skip metadata lines like [ar:Artist], [ti:Title], etc.
    if (line.match(/^\[(ar|ti|al|au|length|by|offset|re|ve):/i)) {
      continue;
    }

    // Match timestamp and text
    const timestampMatches = line.match(/\[\d+:\d+(?:[.:]\d+)?\]/g);
    if (!timestampMatches) continue;

    // Get the text after all timestamps
    const text = line.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, '').trim();
    if (!text) continue;

    // Each timestamp can map to the same text (for repeated lines)
    for (const timestamp of timestampMatches) {
      const time = parseLrcTime(timestamp);
      if (time >= 0) {
        syncedLyrics.push({ time, text });
      }
    }
  }

  // Sort by time
  syncedLyrics.sort((a, b) => a.time - b.time);

  return syncedLyrics;
}

// Parse plain text lyrics (no timestamps)
export function parsePlainLyrics(text: string): SyncedLyric[] {
  return text
    .split('\n')
    .filter(line => line.trim())
    .map((line, index) => ({
      time: -1, // No timestamp
      text: line.trim(),
    }));
}

// Check if lyrics have timestamps
function hasTimestamps(text: string): boolean {
  return /\[\d+:\d+(?:[.:]\d+)?\]/.test(text);
}

interface LrclibResponse {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

// Fetch lyrics from LRCLIB API - use search first as it's more forgiving
async function fetchFromLrclib(
  artist: string,
  title: string,
  album?: string,
  duration?: number
): Promise<LyricsResult | null> {
  // Try search endpoint first - it's more forgiving with artist/title variations
  const searchResult = await searchLrclib(artist, title, duration);
  if (searchResult) {
    return searchResult;
  }

  // Fall back to exact match endpoint
  try {
    const params = new URLSearchParams({
      artist_name: artist,
      track_name: title,
    });

    if (album) {
      params.set('album_name', album);
    }

    if (duration && duration > 0) {
      params.set('duration', Math.round(duration).toString());
    }

    const response = await fetch(`https://lrclib.net/api/get?${params.toString()}`);

    if (!response.ok) {
      return null;
    }

    const data: LrclibResponse = await response.json();

    if (data.instrumental) {
      return {
        lyrics: [{ time: -1, text: '♪ Instrumental ♪' }],
        isSynced: false,
        source: 'lrclib',
      };
    }

    if (data.syncedLyrics) {
      const lyrics = parseLrcLyrics(data.syncedLyrics);
      if (lyrics.length > 0) {
        return {
          lyrics,
          isSynced: true,
          source: 'lrclib',
        };
      }
    }

    if (data.plainLyrics) {
      return {
        lyrics: parsePlainLyrics(data.plainLyrics),
        isSynced: false,
        source: 'lrclib',
      };
    }

    return null;
  } catch (error) {
    console.error('LRCLIB get error:', error);
    return null;
  }
}

/** Title without "(feat. X)", "[Explicit]", "- 2011 Remaster" and the like: what lyric sites index. */
export function cleanLyricsTitle(title: string): string {
  const cleaned = title
    .replace(/\s*\(.*?\)\s*/g, ' ') // (feat. X), (Remastered), etc.
    .replace(/\s*\[.*?\]\s*/g, ' ') // [Explicit], etc.
    .replace(/\s+-\s+.*$/, '')       // "- Single Version" etc.
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || title.trim();
}

/** The first credited artist out of "A & B", "A, B", "A feat. B". */
export function cleanLyricsArtist(artist: string): string {
  const cleaned = artist
    .replace(/\s*&\s*.*$/, '')
    .replace(/\s*,\s*.*$/, '')
    .replace(/\s*;\s*.*$/, '')
    .replace(/\s+(?:feat\.?|ft\.|featuring)\s+.*$/i, '')
    .trim();
  return cleaned || artist.trim();
}

/** Lookup terms for a track from either source: the first credited artist, not the joined display string. */
export function lyricsQueryFor(track: { title: string; artist: string; artists?: { name: string }[] }): { artist: string; title: string } {
  const first = track.artists?.[0]?.name?.trim();
  return { artist: first || cleanLyricsArtist(track.artist), title: track.title };
}

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Best LRCLIB search hit: same title and artist (folded) over a loose hit,
 * duration within 3 s over a different cut, synced over plain. Falls back to
 * the old rule (first synced, else first) when nothing matches by name, since
 * LRCLIB's own ranking is usually right for odd spellings.
 */
export function pickLrclibMatch<T extends Pick<LrclibResponse, 'trackName' | 'artistName' | 'duration' | 'syncedLyrics'> & { instrumental?: boolean }>(
  results: T[], artist: string, title: string, duration?: number,
): T | null {
  if (results.length === 0) return null;
  const t = fold(cleanLyricsTitle(title));
  const a = fold(artist);
  const score = (r: T) => {
    let s = 0;
    const rt = fold(cleanLyricsTitle(r.trackName || ''));
    const ra = fold(r.artistName || '');
    if (rt === t) s += 4; else if (rt.includes(t) || t.includes(rt)) s += 1;
    if (ra === a) s += 3; else if (ra.includes(a) || a.includes(ra)) s += 1;
    if (duration && duration > 0 && r.duration && Math.abs(r.duration - duration) <= 3) s += 2;
    if (r.syncedLyrics) s += 1;
    return s;
  };
  let best: T | null = null;
  let bestScore = -1;
  for (const r of results) {
    const s = score(r);
    if (s > bestScore) { best = r; bestScore = s; }
  }
  if (bestScore >= 5) return best;
  return results.find(r => r.syncedLyrics) || results[0];
}

// Search LRCLIB - more forgiving than exact match
async function searchLrclib(artist: string, title: string, duration?: number): Promise<LyricsResult | null> {
  try {
    const cleanTitle = cleanLyricsTitle(title);
    const cleanArtist = cleanLyricsArtist(artist);

    const query = `${cleanArtist} ${cleanTitle}`;
    console.log('LRCLIB search query:', query);

    const response = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`
    );

    if (!response.ok) {
      console.error('LRCLIB search failed:', response.status, response.statusText);
      return null;
    }

    const results: LrclibResponse[] = await response.json();
    console.log('LRCLIB search results:', results.length);

    if (!results || results.length === 0) return null;

    const match = pickLrclibMatch(results, cleanArtist, cleanTitle, duration);
    if (!match) return null;

    if (match.instrumental) {
      return {
        lyrics: [{ time: -1, text: '♪ Instrumental ♪' }],
        isSynced: false,
        source: 'lrclib',
      };
    }

    if (match.syncedLyrics) {
      const lyrics = parseLrcLyrics(match.syncedLyrics);
      if (lyrics.length > 0) {
        return {
          lyrics,
          isSynced: true,
          source: 'lrclib',
        };
      }
    }

    if (match.plainLyrics) {
      return {
        lyrics: parsePlainLyrics(match.plainLyrics),
        isSynced: false,
        source: 'lrclib',
      };
    }

    return null;
  } catch (error) {
    console.error('LRCLIB search error:', error);
    return null;
  }
}

// Parse Navidrome lyrics response
function parseNavidromeLyrics(text: string): LyricsResult {
  if (hasTimestamps(text)) {
    return {
      lyrics: parseLrcLyrics(text),
      isSynced: true,
      source: 'navidrome',
    };
  }

  return {
    lyrics: parsePlainLyrics(text),
    isSynced: false,
    source: 'navidrome',
  };
}

// Check if lyrics are actually valid content (not just metadata/provider info)
function isValidLyricsContent(text: string, lyrics: SyncedLyric[]): boolean {
  // Too few lines - probably just metadata
  if (lyrics.length < 4) {
    console.log('Navidrome lyrics rejected: too few lines', lyrics.length);
    return false;
  }

  // Total content too short - probably just provider name/metadata
  const totalChars = lyrics.reduce((sum, l) => sum + l.text.length, 0);
  if (totalChars < 100) {
    console.log('Navidrome lyrics rejected: too short', totalChars, 'chars');
    return false;
  }

  // Check for common metadata patterns (provider names, credits, etc.)
  const lowerText = text.toLowerCase();
  const metadataPatterns = [
    'lyrics provided by',
    'lyrics by',
    'powered by',
    'courtesy of',
    'musixmatch',
    'genius.com',
    'azlyrics',
    'lyrics licensed',
    'all rights reserved',
    '© lyrics',
  ];

  // If the entire content is mostly metadata
  for (const pattern of metadataPatterns) {
    if (lowerText.includes(pattern) && totalChars < 200) {
      console.log('Navidrome lyrics rejected: looks like metadata', pattern);
      return false;
    }
  }

  return true;
}

export interface LyricsFetchOptions {
  artist: string;
  title: string;
  album?: string;
  duration?: number;
  trackId?: string;
  navidromeFetcher?: (artist: string, title: string) => Promise<string | null>;
}

// In-memory lyrics cache — keyed by trackId, lives until the track changes
const lyricsCache = new Map<string, LyricsResult | null>();
// Lookups in flight, so two views opening the same track (full-screen player
// and the Lyrics page) share one round trip.
const inflight = new Map<string, Promise<LyricsResult | null>>();

/** Clear cached lyrics for all tracks except the given one */
export function prunelyricsCacheExcept(currentTrackId?: string) {
  if (!currentTrackId) {
    lyricsCache.clear();
    return;
  }
  for (const key of lyricsCache.keys()) {
    if (key !== currentTrackId) {
      lyricsCache.delete(key);
    }
  }
}

/**
 * Fetch lyrics with fallback chain:
 * 1. In-memory cache (if trackId provided)
 * 2. Navidrome server (if fetcher provided)
 * 3. LRCLIB API
 */
export function fetchLyrics(options: LyricsFetchOptions): Promise<LyricsResult | null> {
  const { trackId } = options;
  if (!trackId) return fetchLyricsUncached(options);
  if (lyricsCache.has(trackId)) return Promise.resolve(lyricsCache.get(trackId)!);
  const pending = inflight.get(trackId);
  if (pending) return pending;
  const p = fetchLyricsUncached(options).finally(() => { inflight.delete(trackId); });
  inflight.set(trackId, p);
  return p;
}

/** The value already cached for `trackId` (`null` = looked up, nothing found), or `undefined` if not looked up. */
export function cachedLyrics(trackId: string): LyricsResult | null | undefined {
  return lyricsCache.has(trackId) ? lyricsCache.get(trackId)! : undefined;
}

async function fetchLyricsUncached(options: LyricsFetchOptions): Promise<LyricsResult | null> {
  const { artist, title, album, duration, trackId, navidromeFetcher } = options;

  // Return cached result if available
  if (trackId && lyricsCache.has(trackId)) {
    console.log('Lyrics served from cache for track', trackId);
    return lyricsCache.get(trackId)!;
  }

  // Evict stale entries — only keep the current track cached
  if (trackId) {
    prunelyricsCacheExcept(trackId);
  }

  // Try Navidrome first
  if (navidromeFetcher) {
    try {
      const navidromeLyrics = await navidromeFetcher(artist, title);
      if (navidromeLyrics && navidromeLyrics.trim()) {
        const result = parseNavidromeLyrics(navidromeLyrics);
        // Validate that lyrics are real content, not just provider metadata
        if (result.lyrics.length > 0 && isValidLyricsContent(navidromeLyrics, result.lyrics)) {
          console.log('Lyrics found from Navidrome');
          if (trackId) lyricsCache.set(trackId, result);
          return result;
        } else {
          console.log('Navidrome lyrics appear to be metadata only, trying LRCLIB...');
        }
      }
    } catch (error) {
      console.error('Navidrome lyrics fetch failed:', error);
    }
  }

  // Fall back to LRCLIB
  console.log('Trying LRCLIB for lyrics...');
  const lrclibResult = await fetchFromLrclib(artist, title, album, duration);

  if (lrclibResult) {
    console.log(`Lyrics found from LRCLIB (${lrclibResult.isSynced ? 'synced' : 'plain'})`);
    if (trackId) lyricsCache.set(trackId, lrclibResult);
    return lrclibResult;
  }

  console.log('No lyrics found from any source');
  if (trackId) lyricsCache.set(trackId, null);
  return null;
}

/**
 * Find the active lyric index based on current playback time
 */
export function findActiveLyricIndex(
  lyrics: SyncedLyric[],
  currentTime: number,
  isSynced: boolean,
  duration: number
): number {
  if (lyrics.length === 0) return -1;

  if (isSynced) {
    // Use actual timestamps
    for (let i = lyrics.length - 1; i >= 0; i--) {
      if (currentTime >= lyrics[i].time) {
        return i;
      }
    }
    return 0;
  } else {
    // Fall back to even distribution for unsynced lyrics
    if (duration <= 0) return 0;
    const timePerLine = duration / lyrics.length;
    return Math.min(Math.floor(currentTime / timePerLine), lyrics.length - 1);
  }
}

/**
 * Index of the line playing at `time` in time-sorted synced lyrics: the last
 * line that has started, or -1 before the first one (the intro). Binary search.
 */
export function activeLineIndex(lyrics: SyncedLyric[], time: number): number {
  let lo = 0;
  let hi = lyrics.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].time <= time) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** Start time of the first line after `index` that starts later than it, or null at the end. */
export function nextLineTime(lyrics: SyncedLyric[], index: number): number | null {
  const from = index < 0 ? -Infinity : lyrics[index].time;
  for (let i = Math.max(0, index + 1); i < lyrics.length; i++) {
    if (lyrics[i].time > from) return lyrics[i].time;
  }
  return null;
}

/** "LRCLIB · synced", "Server · plain". */
export function lyricsSourceLabel(result: Pick<LyricsResult, 'source' | 'isSynced'>): string {
  return `${result.source === 'lrclib' ? 'LRCLIB' : 'Server'} · ${result.isSynced ? 'synced' : 'plain'}`;
}

/** Test hook. */
export function clearLyricsCache(): void {
  lyricsCache.clear();
  inflight.clear();
}
