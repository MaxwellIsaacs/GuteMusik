import { describe, it, expect } from 'vitest';
import { libraryIndex } from './match';
import { Album, Artist } from '../../types';

const artist = (id: string, name: string): Artist => ({ id, name, genre: '', albumCount: 1, cover: `c-${id}`, desc: '' });
const album = (id: string, title: string, artistName: string): Album => ({ id, title, artist: artistName, trackCount: 10, size: 'medium', cover: `c-${id}` });

describe('libraryIndex', () => {
  const idx = libraryIndex(
    [artist('spotify:artist:1', 'The Cure'), artist('nd-1', 'Cure'), artist('nd-2', 'Björk')],
    [album('spotify:album:9', 'Souvlaki', 'Slowdive'), album('nd-9', 'Souvlaki (Remastered)', 'Slowdive')],
  );

  it('matches artists loosely and prefers the Navidrome copy', () => {
    expect(idx.artist('the cure')?.id).toBe('nd-1');
    expect(idx.artist('Bjork')?.id).toBe('nd-2');
    expect(idx.artist('Ride')).toBeNull();
  });

  it('matches albums by artist and title, ignoring qualifiers', () => {
    expect(idx.album('Slowdive', 'Souvlaki')?.id).toBe('nd-9');
    expect(idx.album('Ride', 'Souvlaki')).toBeNull();
  });
});
