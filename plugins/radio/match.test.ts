import { describe, it, expect } from 'vitest';
import { normTitle, normArtist, songKey, matches, bestCopy, tagsOf, artistsOf } from './match';
import { Track } from '../../types';

const t = (id: string, artist: string, title: string, extra: Partial<Track> = {}): Track =>
  ({ id, title, artist, album: '', duration: '3:00', bitrate: '', format: '', liked: false, source: id.startsWith('spotify:') ? 'spotify' : 'navidrome', ...extra });

describe('normalization', () => {
  it('drops version qualifiers and featured credits from titles', () => {
    expect(normTitle('Heroes - 2017 Remaster')).toBe('heroes');
    expect(normTitle('Heroes (Live)')).toBe('heroes');
    expect(normTitle('Song feat. Somebody')).toBe('song');
    expect(normTitle('Rock & Roll')).toBe('rock and roll');
    expect(normTitle('Part 1 - The Beginning')).toBe('part 1 the beginning');
    expect(normTitle('Jóga')).toBe('joga');
  });
  it('folds artist names', () => {
    expect(normArtist('The Cure')).toBe('cure');
    expect(normArtist('Sigur Rós')).toBe('sigur ros');
    expect(artistsOf(t('1', 'Kanye West, Lil Pump', 'x'))).toEqual(['kanye west', 'lil pump']);
    expect(artistsOf(t('1', 'ignored', 'x', { artists: [{ name: 'A' }, { name: 'B' }] }))).toEqual(['a', 'b']);
  });
  it('gives the same song from both sources one key', () => {
    expect(songKey(t('n1', 'The Cure', 'Lovesong'))).toBe(songKey(t('spotify:track:x', 'Cure', 'Lovesong - 2010 Remaster')));
  });
  it('splits tags', () => {
    expect(tagsOf('Indie Rock; Shoegaze, Dream Pop/Unknown')).toEqual(['indie rock', 'shoegaze', 'dream pop']);
    expect(tagsOf(undefined)).toEqual([]);
  });
});

describe('bestCopy', () => {
  const all = () => true;
  it('prefers the Navidrome copy, then Spotify', () => {
    const sp = t('spotify:track:1', 'Slowdive', 'Alison');
    const nd = t('nd1', 'Slowdive', 'Alison (Remastered)');
    expect(bestCopy([sp, nd], 'Slowdive', 'Alison', all)).toBe(nd);
    expect(bestCopy([sp], 'Slowdive', 'Alison', all)).toBe(sp);
  });
  it('skips unplayable copies and wrong artists', () => {
    const sp = t('spotify:track:1', 'Slowdive', 'Alison');
    const nd = t('nd1', 'Slowdive', 'Alison');
    const cover = t('nd2', 'Someone Else', 'Alison');
    expect(bestCopy([nd, sp, cover], 'Slowdive', 'Alison', x => x.source === 'spotify')).toBe(sp);
    expect(bestCopy([cover], 'Slowdive', 'Alison', all)).toBeNull();
    expect(matches(cover, 'Someone Else', 'alison')).toBe(true);
  });
});
