import { describe, it, expect, vi } from 'vitest';
import { Track } from '../../types';
import { exportSummary, indexNavidrome, matchTrack, planExport, searchQueryFor } from './exportMatch';

const tr = (id: string, artist: string, title: string): Track => ({
  id, artist, title, album: '', duration: '', bitrate: '', format: '', liked: false,
  source: id.startsWith('spotify:') ? 'spotify' : 'navidrome',
});

describe('matchTrack', () => {
  it('matches by normalized primary artist + title, Navidrome candidates only', () => {
    const idx = indexNavidrome([
      tr('nd-1', 'Daft Punk', 'One More Time'),
      tr('spotify:track:z', 'Beyonce', 'Halo'),
    ]);
    expect(matchTrack(tr('spotify:track:a', 'Daft Punk, Romanthony', 'One More Time - 2001 Remaster'), idx)?.id).toBe('nd-1');
    expect(matchTrack(tr('spotify:track:b', 'Beyonce', 'Halo'), idx)).toBeNull();
    expect(matchTrack(tr('spotify:track:c', '', 'One More Time'), idx)).toBeNull();
  });

  it('builds a search query from the primary artist and title', () => {
    expect(searchQueryFor(tr('spotify:track:a', 'The Beatles & Friends', 'Help!'))).toBe('beatles Help!');
  });
});

describe('planExport', () => {
  const nd1 = tr('nd-1', 'Air', 'La Femme d’Argent');
  const nd2 = tr('nd-2', 'Massive Attack', 'Teardrop');

  it('keeps Navidrome tracks, swaps matched Spotify tracks, reports the rest', async () => {
    const plan = await planExport([
      nd1,
      tr('spotify:track:1', 'Massive Attack', 'Teardrop'),
      tr('spotify:track:2', 'Nobody', 'Nowhere'),
      tr('spotify:track:3', 'Air', 'La Femme d’Argent'),
    ], [nd2]);
    expect(plan.songIds).toEqual(['nd-1', 'nd-2']);
    expect(plan.matched).toBe(2);
    expect(plan.unmatched.map(t => t.id)).toEqual(['spotify:track:2']);
  });

  it('searches Navidrome for tracks still unmatched and reuses hits', async () => {
    const search = vi.fn(async (q: string) => (q.startsWith('massive') ? [nd2, tr('spotify:track:x', 'Massive Attack', 'Angel')] : []));
    const plan = await planExport([
      tr('spotify:track:1', 'Massive Attack', 'Teardrop'),
      tr('spotify:track:2', 'Massive Attack', 'Angel'),
      tr('spotify:track:4', 'Massive Attack', 'Teardrop'),
    ], [], search);
    expect(plan.songIds).toEqual(['nd-2']);
    expect(plan.matched).toBe(2);
    expect(plan.unmatched.map(t => t.id)).toEqual(['spotify:track:2']);
    // The third track matched from the index filled by the first search.
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('a failing search counts as unmatched, not an error', async () => {
    const plan = await planExport([tr('spotify:track:1', 'A', 'B')], [], async () => { throw new Error('down'); });
    expect(plan).toEqual({ songIds: [], matched: 0, unmatched: [expect.objectContaining({ id: 'spotify:track:1' })] });
  });

  it('summarizes', () => {
    expect(exportSummary({ songIds: ['a'], matched: 0, unmatched: [] }, 'Mix')).toBe('Exported 1 track to Navidrome "Mix".');
    expect(exportSummary({ songIds: ['a', 'b'], matched: 1, unmatched: [nd1, nd2] }, 'Mix'))
      .toBe('Exported 2 tracks to Navidrome "Mix". 2 Spotify tracks had no Navidrome copy.');
  });
});
