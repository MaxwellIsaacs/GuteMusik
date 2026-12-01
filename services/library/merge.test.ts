import { describe, expect, it } from 'vitest';
import { Album, Artist, Track } from '../../types';
import { mergeAlbums, mergeArtists, mergeSearch, mergeTracks } from './merge';

const album = (id: string, title: string, artist: string, extra: Partial<Album> = {}): Album => ({
  id, title, artist, trackCount: 1, size: 'medium', cover: '',
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome', ...extra,
});
const artist = (id: string, name: string, extra: Partial<Artist> = {}): Artist => ({
  id, name, genre: '', albumCount: 0, cover: '', desc: '',
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome', ...extra,
});
const track = (id: string, title: string, artistName: string): Track => ({
  id, title, artist: artistName, album: '', duration: '', bitrate: '', format: '', liked: false,
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome',
});

const deepCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('mergeAlbums', () => {
  it('folds matching Spotify albums into Navidrome alternates and appends the rest in order', () => {
    const nav = [
      album('n1', 'Abbey Road', 'Beatles'),
      album('n2', 'Rumours', 'Fleetwood Mac'),
      album('n3', 'Back in Black', 'AC/DC'),
      album('n4', 'Unplugged', 'Nirvana'),
    ];
    const spot = [
      album('spotify:album:s0', 'Discovery', 'Daft Punk'),
      album('spotify:album:s1', 'Abbey Road (Remastered 2009)', 'The Beatles'),
      album('spotify:album:s2', 'Rumours (Super Deluxe)', 'Fleetwood Mac'),
      album('spotify:album:s3', 'Back In Black - 2003 Remaster', 'AC/DC'),
      album('spotify:album:s4', 'Unplugged (Live)', 'Nirvana'),
    ];
    const navBefore = deepCopy(nav);
    const spotBefore = deepCopy(spot);

    const out = mergeAlbums(nav, spot);

    expect(out.map((a) => a.id)).toEqual(['n1', 'n2', 'n3', 'n4', 'spotify:album:s0', 'spotify:album:s4']);
    expect(out[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:s1' }]);
    expect(out[1].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:s2' }]);
    expect(out[2].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:s3' }]);
    expect(out[3].alternates).toBeUndefined();
    expect(out[0].source).toBe('navidrome');

    expect(nav).toEqual(navBefore);
    expect(spot).toEqual(spotBefore);
    expect(out[0]).not.toBe(nav[0]);
    expect(out[3]).toBe(nav[3]);
  });

  it('matches multi-artist credits on the primary artist', () => {
    const out = mergeAlbums(
      [album('n1', 'Random Access Memories', 'Daft Punk')],
      [album('spotify:album:s1', 'Random Access Memories', 'Daft Punk, Pharrell Williams')],
    );
    expect(out).toHaveLength(1);
    expect(out[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:s1' }]);
  });

  it('appends to existing alternates and defaults the source to spotify', () => {
    const nav = [album('n1', 'Rumours', 'Fleetwood Mac', { alternates: [{ source: 'spotify', id: 'spotify:album:old' }] })];
    const spot = [album('spotify:album:s1', 'Rumours', 'Fleetwood Mac', { source: undefined })];
    const out = mergeAlbums(nav, spot);
    expect(out[0].alternates).toEqual([
      { source: 'spotify', id: 'spotify:album:old' },
      { source: 'spotify', id: 'spotify:album:s1' },
    ]);
    expect(nav[0].alternates).toHaveLength(1);
  });

  it('leaves duplicates inside one list alone', () => {
    const nav = [album('n1', 'Rumours', 'Fleetwood Mac'), album('n2', 'Rumours', 'Fleetwood Mac')];
    const spot = [
      album('spotify:album:a', 'Tusk', 'Fleetwood Mac'),
      album('spotify:album:b', 'Tusk', 'Fleetwood Mac'),
      album('spotify:album:c', 'Rumours', 'Fleetwood Mac'),
    ];
    const out = mergeAlbums(nav, spot);
    expect(out.map((a) => a.id)).toEqual(['n1', 'n2', 'spotify:album:a', 'spotify:album:b']);
    expect(out[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:c' }]);
    expect(out[1].alternates).toBeUndefined();
  });

  it('never matches on an empty key part', () => {
    const nav = [album('n1', '(Remastered)', 'Someone'), album('n2', 'Untitled', '')];
    const spot = [album('spotify:album:a', '(Deluxe)', 'Someone'), album('spotify:album:b', 'Untitled', '')];
    const out = mergeAlbums(nav, spot);
    expect(out.map((a) => a.id)).toEqual(['n1', 'n2', 'spotify:album:a', 'spotify:album:b']);
    expect(out.every((a) => a.alternates === undefined)).toBe(true);
  });

  it('handles empty sides', () => {
    const nav = [album('n1', 'Rumours', 'Fleetwood Mac')];
    expect(mergeAlbums(nav, [])).toEqual(nav);
    expect(mergeAlbums([], nav)).toEqual(nav);
  });
});

describe('mergeArtists', () => {
  it('dedupes on normalized name', () => {
    const nav = [artist('n1', 'Beyoncé'), artist('n2', 'Simon & Garfunkel'), artist('n3', 'The Beatles')];
    const spot = [
      artist('spotify:artist:a', 'Beyonce'),
      artist('spotify:artist:b', 'Simon and Garfunkel'),
      artist('spotify:artist:c', 'Beatles'),
      artist('spotify:artist:d', 'Daft Punk'),
    ];
    const before = deepCopy(nav);
    const out = mergeArtists(nav, spot);
    expect(out.map((a) => a.id)).toEqual(['n1', 'n2', 'n3', 'spotify:artist:d']);
    expect(out[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:artist:a' }]);
    expect(out[1].alternates).toEqual([{ source: 'spotify', id: 'spotify:artist:b' }]);
    expect(out[2].alternates).toEqual([{ source: 'spotify', id: 'spotify:artist:c' }]);
    expect(nav).toEqual(before);
  });
});

describe('mergeTracks', () => {
  it('drops Spotify duplicates and keeps different recordings', () => {
    const nav = [track('n1', 'Get Lucky', 'Daft Punk'), track('n2', 'Song', 'A')];
    const spot = [
      track('spotify:track:a', 'Get Lucky (feat. Pharrell Williams)', 'Daft Punk, Pharrell Williams'),
      track('spotify:track:b', 'Song (Remix)', 'A'),
      track('spotify:track:c', 'Song - 2011 Remaster', 'A'),
    ];
    const before = deepCopy(nav);
    const out = mergeTracks(nav, spot);
    expect(out.map((t) => t.id)).toEqual(['n1', 'n2', 'spotify:track:b']);
    expect(out[0]).toBe(nav[0]);
    expect('alternates' in out[0]).toBe(false);
    expect(nav).toEqual(before);
  });
});

describe('mergeSearch', () => {
  it('merges each list', () => {
    const out = mergeSearch(
      {
        songs: [track('n1', 'Hey Jude', 'The Beatles')],
        albums: [album('n2', 'Abbey Road', 'The Beatles')],
        artists: [artist('n3', 'The Beatles')],
      },
      {
        songs: [track('spotify:track:a', 'Hey Jude - Remastered 2015', 'The Beatles'), track('spotify:track:b', 'Let It Be', 'The Beatles')],
        albums: [album('spotify:album:a', 'Abbey Road (Remastered 2009)', 'The Beatles')],
        artists: [artist('spotify:artist:a', 'Beatles')],
      },
    );
    expect(out.songs.map((t) => t.id)).toEqual(['n1', 'spotify:track:b']);
    expect(out.albums.map((a) => a.id)).toEqual(['n2']);
    expect(out.albums[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:a' }]);
    expect(out.artists.map((a) => a.id)).toEqual(['n3']);
    expect(out.artists[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:artist:a' }]);
  });
});
