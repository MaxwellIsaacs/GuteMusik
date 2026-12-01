import { describe, it, expect } from 'vitest';
import { lastfmReader, parseRecent, parseTopAlbums, parseTopArtists, parseUserInfo, pickImage } from './lastfm';
import { lbReader, parseArtists, parseListens, parseReleases, firstActivity } from './listenbrainz';
import { createThrottle } from './throttle';

const noThrottle = createThrottle(0, { now: () => 0, sleep: async () => {} });
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

const STAR = 'https://lastfm.freetls.fastly.net/i/u/300x300/2a96cbd8b46e442fc41c2b86b821562f.png';

describe('Last.fm parsers', () => {
  it('user.getInfo: total and registration', () => {
    expect(parseUserInfo({ user: { name: 'max', playcount: '81234', registered: { unixtime: '1262304000', '#text': 1262304000 } } }))
      .toEqual({ name: 'max', total: 81234, since: 1262304000 });
    expect(parseUserInfo({}).since).toBeNull();
  });

  it('top artists: drops the placeholder star image', () => {
    const r = parseTopArtists({ topartists: { artist: [{ name: 'Slowdive', playcount: '420', image: [{ size: 'large', '#text': STAR }] }] } });
    expect(r).toEqual([{ name: 'Slowdive', plays: 420, image: undefined }]);
  });

  it('top albums: largest real image, single object payloads', () => {
    const r = parseTopAlbums({ topalbums: { album: { name: 'Souvlaki', playcount: '99', artist: { name: 'Slowdive' }, image: [{ '#text': 'https://x/s.jpg' }, { '#text': 'https://x/l.jpg' }] } } });
    expect(r).toEqual([{ name: 'Souvlaki', artist: 'Slowdive', plays: 99, image: 'https://x/l.jpg' }]);
    expect(pickImage(undefined)).toBeUndefined();
  });

  it('recent tracks: skips the now-playing row', () => {
    const r = parseRecent({
      recenttracks: {
        '@attr': { total: '2' },
        track: [
          { name: 'Now', artist: { '#text': 'Ride' }, '@attr': { nowplaying: 'true' } },
          { name: 'Alison', artist: { '#text': 'Slowdive' }, album: { '#text': 'Souvlaki' }, date: { uts: '1700000000' } },
          { name: 'Leave Them All Behind', artist: { '#text': 'Ride' }, date: { uts: '1699999000' } },
        ],
      },
    });
    expect(r.entries).toEqual([[1700000000, 'Slowdive', 'Alison'], [1699999000, 'Ride', 'Leave Them All Behind']]);
    expect(r.total).toBe(2);
  });
});

describe('lastfmReader', () => {
  it('sends only the API key and user to Last.fm, never a secret or session', async () => {
    const urls: string[] = [];
    const fetchFn = async (url: string) => { urls.push(url); return json({ topartists: { artist: [] } }); };
    await lastfmReader(fetchFn, noThrottle, 'KEY', 'max').topArtists('3month');
    const u = new URL(urls[0]);
    expect(u.origin + u.pathname).toBe('https://ws.audioscrobbler.com/2.0/');
    expect(u.searchParams.get('method')).toBe('user.getTopArtists');
    expect(u.searchParams.get('period')).toBe('3month');
    expect(u.searchParams.get('api_key')).toBe('KEY');
    expect(u.searchParams.get('user')).toBe('max');
    expect(u.searchParams.has('sk')).toBe(false);
    expect(u.searchParams.has('api_sig')).toBe(false);
  });

  it('window: from/to, 200 per page, full when the window total exceeds the page', async () => {
    const urls: string[] = [];
    const fetchFn = async (url: string) => {
      urls.push(url);
      return json({ recenttracks: { '@attr': { total: '500' }, track: [{ name: 'A', artist: { '#text': 'B' }, date: { uts: '50' } }] } });
    };
    const b = await lastfmReader(fetchFn, noThrottle, 'KEY', 'max').window(10, 99);
    const u = new URL(urls[0]);
    expect([u.searchParams.get('from'), u.searchParams.get('to'), u.searchParams.get('limit')]).toEqual(['10', '99', '200']);
    expect(b.full).toBe(true);
    expect(b.total).toBe(500);
  });

  it('surfaces non-retryable API errors', async () => {
    const fetchFn = async () => json({ error: 6, message: 'User not found' });
    await expect(lastfmReader(fetchFn, noThrottle, 'KEY', 'nobody').info()).rejects.toThrow('User not found');
  });
});

describe('ListenBrainz', () => {
  it('parses stats and listens', () => {
    expect(parseArtists({ payload: { artists: [{ artist_name: 'Ride', listen_count: 12 }] } })).toEqual([{ name: 'Ride', plays: 12 }]);
    expect(parseReleases({ payload: { releases: [{ release_name: 'Nowhere', artist_name: 'Ride', listen_count: 3, caa_release_mbid: 'm', caa_id: 7 }] } })[0].image)
      .toBe('https://coverartarchive.org/release/m/7-250.jpg');
    expect(parseListens({ payload: { listens: [{ listened_at: 5, track_metadata: { artist_name: 'Ride', track_name: 'Dreams' } }] } })).toEqual([[5, 'Ride', 'Dreams']]);
    expect(firstActivity({ payload: { listening_activity: [{ from_ts: 100, listen_count: 0 }, { from_ts: 200, listen_count: 4 }, { from_ts: 300, listen_count: 1 }] } })).toBe(200);
    expect(firstActivity(null)).toBeNull();
  });

  it('a 204 (stats not computed yet) reads as an empty list', async () => {
    const fetchFn = async () => ({ ok: true, status: 204, json: async () => { throw new Error('no body'); } }) as unknown as Response;
    expect(await lbReader(fetchFn, noThrottle, 'TOK', 'max').topArtists('overall')).toEqual([]);
  });

  it('window: token only to ListenBrainz, lower bound applied locally', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return json({ payload: { listens: [
        { listened_at: 90, track_metadata: { artist_name: 'A', track_name: 'x' } },
        { listened_at: 40, track_metadata: { artist_name: 'A', track_name: 'y' } },
      ] } });
    };
    const b = await lbReader(fetchFn, noThrottle, 'TOK', 'max').window(50, 99, 2);
    expect(calls[0].url).toBe('https://api.listenbrainz.org/1/user/max/listens?max_ts=100&count=2');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Token TOK');
    expect(b.entries.map(e => e[0])).toEqual([90]);
    expect(b.full).toBe(false);
  });
});
