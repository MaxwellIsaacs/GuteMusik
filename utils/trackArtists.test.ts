import { describe, expect, it } from 'vitest';
import { Artist } from '../types';
import { artistLookup, splitArtistString, trackCredits } from './trackArtists';

const artist = (id: string, name: string): Artist => ({ id, name, genre: '', albumCount: 0, cover: '', desc: '' });
const lib = artistLookup([
  artist('kw', 'Kanye West'), artist('lp', 'Lil Pump'), artist('bey', 'Beyoncé'), artist('jz', 'JAY-Z'),
  artist('csny', 'Crosby, Stills, Nash & Young'),
]);
const none = artistLookup([]);
const names = (s: string, l = lib) => splitArtistString(s, l).map(p => p.name);

describe('splitArtistString', () => {
  it('splits on commas and feat.', () => {
    expect(names('Kanye West, Lil Pump')).toEqual(['Kanye West', 'Lil Pump']);
    expect(names('Kanye West feat. Lil Pump, Someone Else')).toEqual(['Kanye West', 'Lil Pump', 'Someone Else']);
  });

  it('keeps the original separators', () => {
    expect(splitArtistString('Beyonce & JAY-Z', lib).map(p => p.sep)).toEqual(['', ' & ']);
    expect(splitArtistString('A feat. B', none).map(p => p.sep)).toEqual(['', ' feat. ']);
  });

  it('keeps names that contain a separator whole', () => {
    expect(names('Tyler, The Creator', none)).toEqual(['Tyler, The Creator']);
    expect(names('Earth, Wind & Fire', none)).toEqual(['Earth, Wind & Fire']);
    expect(names('Sammy Davis, Jr.', none)).toEqual(['Sammy Davis, Jr.']);
    expect(names('Tom Petty & The Heartbreakers', none)).toEqual(['Tom Petty & The Heartbreakers']);
    expect(names('Crosby, Stills, Nash & Young, Kanye West')).toEqual(['Crosby, Stills, Nash & Young', 'Kanye West']);
  });

  it('splits " & " only when a side is a known artist', () => {
    expect(names('Mumford & Sons', none)).toEqual(['Mumford & Sons']);
    expect(names('Beyonce & JAY-Z')).toEqual(['Beyonce', 'JAY-Z']);
  });

  it('leaves a single name alone', () => {
    expect(splitArtistString('Daft Punk', none)).toEqual([{ name: 'Daft Punk', sep: '' }]);
  });
});

describe('trackCredits', () => {
  it('prefers structured artists with their ids', () => {
    const c = trackCredits({ artist: 'Kanye West, Lil Pump', artists: [{ name: 'Kanye West', id: 'spotify:artist:1' }, { name: 'Lil Pump', id: 'spotify:artist:2' }] }, none);
    expect(c).toEqual([
      { name: 'Kanye West', id: 'spotify:artist:1', sep: '' },
      { name: 'Lil Pump', id: 'spotify:artist:2', sep: ', ' },
    ]);
  });

  it('gives the first split name the track artistId and looks the rest up by name', () => {
    const c = trackCredits({ artist: 'Kanye West, Lil Pump', artistId: 'spotify:artist:1' }, lib);
    expect(c.map(p => p.id)).toEqual(['spotify:artist:1', 'lp']);
  });

  it('looks up names case- and accent-insensitively', () => {
    const c = trackCredits({ artist: 'BEYONCE, jay-z' }, lib);
    expect(c.map(p => p.id)).toEqual(['bey', 'jz']);
  });

  it('fills missing structured ids from the library', () => {
    expect(trackCredits({ artist: '', artists: [{ name: 'Lil Pump' }] }, lib)[0].id).toBe('lp');
  });
});
