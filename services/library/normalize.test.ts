import { describe, expect, it } from 'vitest';
import { Album, Artist, Track } from '../../types';
import { albumKey, artistKey, normalizeText, primaryArtist, trackKey } from './normalize';

const album = (title: string, artist: string): Album => ({
  id: 'x', title, artist, trackCount: 0, size: 'medium', cover: '',
});
const artist = (name: string): Artist => ({
  id: 'x', name, genre: '', albumCount: 0, cover: '', desc: '',
});
const track = (title: string, artistName: string): Track => ({
  id: 'x', title, artist: artistName, album: '', duration: '', bitrate: '', format: '', liked: false,
});

describe('normalizeText', () => {
  it('lowercases, strips accents and collapses whitespace', () => {
    expect(normalizeText('  Beyoncé   ')).toBe('beyonce');
    expect(normalizeText('Beyoncé')).toBe(normalizeText('Beyonce'));
    expect(normalizeText('Sigur Rós')).toBe('sigur ros');
  });

  it('maps & to and', () => {
    expect(normalizeText('Simon & Garfunkel')).toBe('simon and garfunkel');
    expect(normalizeText('Simon & Garfunkel')).toBe(normalizeText('Simon and Garfunkel'));
  });

  it('drops a leading "the"', () => {
    expect(normalizeText('The Beatles')).toBe(normalizeText('Beatles'));
    expect(normalizeText('Into the Wild')).toBe('into the wild');
  });

  it('removes edition markers in brackets and dash suffixes', () => {
    expect(normalizeText('Abbey Road (Remastered 2009)')).toBe(normalizeText('Abbey Road'));
    expect(normalizeText('Rumours (Super Deluxe)')).toBe(normalizeText('Rumours'));
    expect(normalizeText('Back In Black - 2003 Remaster')).toBe(normalizeText('Back in Black'));
    expect(normalizeText('Nevermind [30th Anniversary Edition]')).toBe('nevermind');
    expect(normalizeText('Pet Sounds (Mono) [Bonus Tracks]')).toBe('pet sounds');
    expect(normalizeText('Song - Single Version - 2011 Remaster')).toBe('song');
    expect(normalizeText('Hey Jude - Remastered 2015')).toBe('hey jude');
  });

  it('removes featured artists', () => {
    expect(normalizeText('Get Lucky (feat. Pharrell Williams)')).toBe('get lucky');
    expect(normalizeText('Get Lucky [ft. Pharrell]')).toBe('get lucky');
    expect(normalizeText('Get Lucky featuring Pharrell Williams')).toBe('get lucky');
    expect(normalizeText('Track (Remix feat. Someone)')).toBe('track remix');
  });

  it('keeps live / remix / acoustic / demo / instrumental distinct', () => {
    expect(normalizeText('Unplugged (Live)')).not.toBe(normalizeText('Unplugged'));
    expect(normalizeText('Song (Remix)')).not.toBe(normalizeText('Song'));
    expect(normalizeText('Song - Acoustic')).not.toBe(normalizeText('Song'));
    expect(normalizeText('Song (Demo)')).not.toBe(normalizeText('Song'));
    expect(normalizeText('Song - Instrumental')).not.toBe(normalizeText('Song'));
    // An edition word next to a distinct word does not erase the distinct word.
    expect(normalizeText('Song (Live Version)')).not.toBe(normalizeText('Song'));
  });

  it('keeps non-edition brackets and turns punctuation into spaces', () => {
    expect(normalizeText('Help! (Film Soundtrack)')).toBe('help film soundtrack');
    expect(normalizeText("Don't Stop")).toBe('don t stop');
  });

  it('returns empty for empty or punctuation-only input', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText(undefined)).toBe('');
    expect(normalizeText('(Remastered)')).toBe('');
    expect(normalizeText('!!!')).toBe('');
  });
});

describe('primaryArtist', () => {
  it('takes the first credited artist', () => {
    expect(primaryArtist('Daft Punk, Pharrell Williams')).toBe('daft punk');
    expect(primaryArtist('Daft Punk; Pharrell Williams')).toBe('daft punk');
    expect(primaryArtist('Daft Punk & Pharrell Williams')).toBe('daft punk');
    expect(primaryArtist('Skrillex x Diplo')).toBe('skrillex');
    expect(primaryArtist('Daft Punk feat. Pharrell')).toBe('daft punk');
    expect(primaryArtist('Daft Punk ft. Pharrell')).toBe('daft punk');
    expect(primaryArtist('The Beatles')).toBe('beatles');
  });

  it('does not split names that merely contain the words', () => {
    expect(primaryArtist('Little Feat')).toBe('little feat');
    expect(primaryArtist('Malcolm X')).toBe('malcolm x');
  });
});

describe('keys', () => {
  it('albumKey matches remasters across artist spellings', () => {
    expect(albumKey(album('Abbey Road (Remastered 2009)', 'The Beatles'))).toBe(albumKey(album('Abbey Road', 'Beatles')));
    expect(albumKey(album('Abbey Road', 'The Beatles'))).toBe('beatles|abbey road');
  });

  it('artistKey normalizes names', () => {
    expect(artistKey(artist('Beyoncé'))).toBe(artistKey(artist('Beyonce')));
    expect(artistKey(artist('Simon & Garfunkel'))).toBe(artistKey(artist('Simon and Garfunkel')));
  });

  it('trackKey uses the primary artist', () => {
    expect(trackKey(track('Get Lucky', 'Daft Punk, Pharrell Williams'))).toBe(trackKey(track('Get Lucky', 'Daft Punk')));
    expect(trackKey(track('Song (Remix)', 'A'))).not.toBe(trackKey(track('Song', 'A')));
  });
});
