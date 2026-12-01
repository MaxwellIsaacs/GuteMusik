import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseLrcLyrics, parsePlainLyrics, cleanLyricsTitle, cleanLyricsArtist, lyricsQueryFor,
  pickLrclibMatch, activeLineIndex, nextLineTime, lyricsSourceLabel, fetchLyrics, cachedLyrics, clearLyricsCache,
} from './lyrics';

const LRC = `[ar:Someone]
[ti:Song]
[00:12.50]First line
[00:15.3]Second line
[00:20.123][01:02.00]Chorus
[00:25.00]
[00:30:40]Colon centis`;

describe('LRC parsing', () => {
  it('parses timestamps (all three forms), skips metadata and empty lines, expands repeats, sorts', () => {
    const lines = parseLrcLyrics(LRC);
    expect(lines.map(l => l.text)).toEqual(['First line', 'Second line', 'Chorus', 'Colon centis', 'Chorus']);
    expect(lines.map(l => l.time)).toEqual([12.5, 15.3, 20.12, 30.4, 62]);
  });

  it('plain lyrics keep line order with no timestamps', () => {
    expect(parsePlainLyrics('a\n\n b \nc')).toEqual([{ time: -1, text: 'a' }, { time: -1, text: 'b' }, { time: -1, text: 'c' }]);
  });
});

describe('active line', () => {
  const lines = parseLrcLyrics(LRC);
  it('is -1 in the intro, the last started line after, the end past the last', () => {
    expect(activeLineIndex(lines, 0)).toBe(-1);
    expect(activeLineIndex(lines, 12.5)).toBe(0);
    expect(activeLineIndex(lines, 14)).toBe(0);
    expect(activeLineIndex(lines, 20.2)).toBe(2);
    expect(activeLineIndex(lines, 999)).toBe(4);
    expect(activeLineIndex([], 3)).toBe(-1);
  });

  it('next line time looks past lines sharing a timestamp', () => {
    expect(nextLineTime(lines, -1)).toBe(12.5);
    expect(nextLineTime(lines, 0)).toBe(15.3);
    expect(nextLineTime(lines, 4)).toBeNull();
    const dup = [{ time: 1, text: 'a' }, { time: 1, text: 'b' }, { time: 4, text: 'c' }];
    expect(nextLineTime(dup, 0)).toBe(4);
  });
});

describe('lookup terms', () => {
  it('cleans titles and artists the way lyric sites index them', () => {
    expect(cleanLyricsTitle('Something - 2019 Mix')).toBe('Something');
    expect(cleanLyricsTitle('Gold Digger (feat. Jamie Foxx) [Explicit]')).toBe('Gold Digger');
    expect(cleanLyricsTitle('Re-Hash')).toBe('Re-Hash');
    expect(cleanLyricsTitle('(Untitled)')).toBe('(Untitled)');
    expect(cleanLyricsArtist('Simon & Garfunkel')).toBe('Simon');
    expect(cleanLyricsArtist('Kanye West feat. Jamie Foxx')).toBe('Kanye West');
    expect(cleanLyricsArtist('Feather')).toBe('Feather');
    expect(cleanLyricsArtist('A; B')).toBe('A');
  });

  it('uses the first credited artist when the source lists them', () => {
    expect(lyricsQueryFor({ title: 'T', artist: 'Kanye West, Lil Pump', artists: [{ name: 'Kanye West' }, { name: 'Lil Pump' }] }))
      .toEqual({ artist: 'Kanye West', title: 'T' });
    expect(lyricsQueryFor({ title: 'T', artist: 'Daft Punk feat. Pharrell' })).toEqual({ artist: 'Daft Punk', title: 'T' });
  });

  it('labels the source', () => {
    expect(lyricsSourceLabel({ source: 'lrclib', isSynced: true })).toBe('LRCLIB · synced');
    expect(lyricsSourceLabel({ source: 'navidrome', isSynced: false })).toBe('Server · plain');
  });
});

describe('LRCLIB match', () => {
  const hit = (trackName: string, artistName: string, duration: number, synced: boolean) =>
    ({ trackName, artistName, duration, syncedLyrics: synced ? '[00:01.00]x' : null });

  it('prefers the same song and cut over the first synced hit', () => {
    const results = [hit('Karma Police (Live)', 'Radiohead', 300, true), hit('Karma Police', 'Radiohead', 264, false), hit('Karma Police', 'Radiohead', 263, true)];
    expect(pickLrclibMatch(results, 'Radiohead', 'Karma Police', 264)).toBe(results[2]);
  });

  it('falls back to the first synced hit when nothing matches by name', () => {
    const results = [hit('Other', 'X', 1, false), hit('Else', 'Y', 1, true)];
    expect(pickLrclibMatch(results, 'Radiohead', 'Karma Police')).toBe(results[1]);
    expect(pickLrclibMatch([], 'a', 'b')).toBeNull();
  });
});

describe('fetchLyrics', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { clearLyricsCache(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const longLrc = Array.from({ length: 8 }, (_, i) => `[00:${String(10 + i).padStart(2, '0')}.00]This is a long enough lyric line number ${i}`).join('\n');

  it('uses valid server lyrics and caches them per track', async () => {
    const nav = vi.fn().mockResolvedValue(longLrc);
    const r = await fetchLyrics({ artist: 'A', title: 'T', trackId: 'n1', navidromeFetcher: nav });
    expect(r?.source).toBe('navidrome');
    expect(r?.isSynced).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    await fetchLyrics({ artist: 'A', title: 'T', trackId: 'n1', navidromeFetcher: nav });
    expect(nav).toHaveBeenCalledTimes(1);
    expect(cachedLyrics('n1')).toBe(r);
  });

  it('skips provider-only server text, falls back to LRCLIB search, and shares one lookup between callers', async () => {
    const nav = vi.fn().mockResolvedValue('Lyrics provided by Musixmatch');
    fetchMock.mockResolvedValue({ ok: true, json: async () => [{ id: 1, trackName: 'T', artistName: 'A', albumName: '', duration: 200, instrumental: false, plainLyrics: 'x', syncedLyrics: longLrc }] });
    const [a, b] = await Promise.all([
      fetchLyrics({ artist: 'A', title: 'T', trackId: 's1', navidromeFetcher: nav }),
      fetchLyrics({ artist: 'A', title: 'T', trackId: 's1', navidromeFetcher: nav }),
    ]);
    expect(a).toBe(b);
    expect(a?.source).toBe('lrclib');
    expect(nav).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('lrclib.net/api/search');
  });

  it('caches a miss as null', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, statusText: 'nf', json: async () => ({}) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await fetchLyrics({ artist: 'A', title: 'T', trackId: 'm1' })).toBeNull();
    expect(cachedLyrics('m1')).toBeNull();
    expect(cachedLyrics('other')).toBeUndefined();
  });
});
