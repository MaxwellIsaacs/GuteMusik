import { describe, expect, it } from 'vitest';
import { Album, Artist, Track } from '../../types';
import { arrangeSearch, foldArtists, navidromeFirst } from './searchArrange';

const artist = (id: string, name: string, extra: Partial<Artist> = {}): Artist => ({
  id, name, genre: '', albumCount: 0, cover: '', desc: '',
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome', ...extra,
});
const track = (id: string, title: string): Track => ({
  id, title, artist: 'X', album: '', duration: '', bitrate: '', format: '', liked: false,
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome',
});
const album = (id: string): Album => ({
  id, title: id, artist: 'X', trackCount: 0, size: 'medium', cover: '',
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome',
});

describe('foldArtists', () => {
  it('folds a Spotify artist into the Navidrome one, matching case and accents loosely', () => {
    const out = foldArtists([artist('spotify:artist:1', 'BEYONCÉ'), artist('n1', 'Beyonce')]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('n1');
    expect(out[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:artist:1' }]);
  });

  it('ignores "the" and "&" vs "and"', () => {
    const out = foldArtists([artist('n1', 'The Simon & Garfunkel'), artist('spotify:artist:2', 'simon and garfunkel')]);
    expect(out).toHaveLength(1);
  });

  it('keeps two same-named artists of one source apart', () => {
    const out = foldArtists([artist('spotify:artist:1', 'Nirvana'), artist('spotify:artist:2', 'Nirvana')]);
    expect(out.map(a => a.id)).toEqual(['spotify:artist:1', 'spotify:artist:2']);
  });

  it('does not duplicate an alternate already on the merged entry', () => {
    const merged = artist('n1', 'Daft Punk', { alternates: [{ source: 'spotify', id: 'spotify:artist:dp' }] });
    const out = foldArtists([merged, artist('spotify:artist:dp', 'Daft Punk')]);
    expect(out).toEqual([merged]);
  });

  it('leaves unrelated artists alone and keeps order within a source', () => {
    const out = foldArtists([artist('spotify:artist:a', 'A'), artist('n1', 'B'), artist('spotify:artist:c', 'C')]);
    expect(out.map(a => a.id)).toEqual(['n1', 'spotify:artist:a', 'spotify:artist:c']);
  });
});

describe('navidromeFirst', () => {
  it('is a stable partition', () => {
    const xs = [track('spotify:track:1', 'a'), track('n1', 'b'), track('spotify:track:2', 'c'), track('n2', 'd')];
    expect(navidromeFirst(xs).map(t => t.id)).toEqual(['n1', 'n2', 'spotify:track:1', 'spotify:track:2']);
  });
});

describe('arrangeSearch', () => {
  it('puts Navidrome first in every list when Navidrome is connected', () => {
    const r = arrangeSearch({
      songs: [track('spotify:track:1', 'a'), track('n1', 'b')],
      albums: [album('spotify:album:1'), album('n2')],
      artists: [artist('spotify:artist:1', 'Z'), artist('n3', 'Y')],
    }, true);
    expect(r.songs.map(t => t.id)).toEqual(['n1', 'spotify:track:1']);
    expect(r.albums.map(a => a.id)).toEqual(['n2', 'spotify:album:1']);
    expect(r.artists.map(a => a.id)).toEqual(['n3', 'spotify:artist:1']);
  });

  it('keeps the given order without Navidrome', () => {
    const songs = [track('spotify:track:2', 'a'), track('spotify:track:1', 'b')];
    expect(arrangeSearch({ songs, albums: [], artists: [] }, false).songs).toBe(songs);
  });
});
