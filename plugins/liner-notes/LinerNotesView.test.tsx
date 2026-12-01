import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Track } from '../../types';
import search from './fixtures/search.json';
import recording from './fixtures/recording.json';
import release from './fixtures/release.json';
import releaseGroup from './fixtures/release-group.json';
import wikidata from './fixtures/wikidata.json';
import wikiSummary from './fixtures/wiki-summary.json';

// Smoke render from a warm cache (fixtures, no network).
let currentTrack: Track | null = null;
vi.mock('../../context/AudioContext', () => ({
  useAudio: () => ({ state: { currentTrack } }),
  useAudioProgressRef: () => ({ current: { currentTime: 0, duration: 0 } }),
}));

import { LinerNotesView } from './LinerNotesView';
import { cache, Deps, loadLinerNotes } from './data';
import plugins from '../index';

const deps: Deps = {
  mb: async p => (p.startsWith('recording?') ? search : p.startsWith('recording/') ? recording : p.startsWith('release/') ? release : p.startsWith('release-group/') ? releaseGroup : null),
  json: async u => (u.includes('wikidata') ? wikidata : u.includes('summary') ? wikiSummary : null),
};

const track: Track = {
  id: 'spotify:track:g', title: 'Glass Harbour - 2019 Remaster', artist: 'The Paper Lanterns, Mira Vale',
  artists: [{ name: 'The Paper Lanterns' }, { name: 'Mira Vale' }], album: 'Low Tide Hymns', duration: '4:05',
  bitrate: '', format: '', liked: false, source: 'spotify',
};

beforeEach(() => cache.clear());

describe('LinerNotesView', () => {
  it('renders story, credits, release and links from a warm cache', async () => {
    await loadLinerNotes({ title: track.title, artist: 'The Paper Lanterns', album: track.album, duration: 245 }, deps);
    currentTrack = track;
    const html = renderToStaticMarkup(<LinerNotesView />);
    for (const s of ['Low Tide Hymns', 'The story', 'converted boathouse', 'Credits', 'Nadia Holm', 'Featuring', 'Mira Vale', 'Harbour Lights', 'Catalogue no.', 'LANT 004', 'Northlight Records', '12 October 2009', 'https://musicbrainz.org/recording/rec-studio']) {
      expect(html).toContain(s);
    }
    expect(html).toContain('font-serif');
    expect(html).not.toMatch(/green|backdrop-blur|will-change|animate-pulse|animate-spin|<a /);
  });

  it('shows pending sections on a cold track, and an idle state with nothing playing', () => {
    currentTrack = { ...track, id: 'cold', title: 'Cold' };
    const html = renderToStaticMarkup(<LinerNotesView />);
    expect(html).toContain('Asking MusicBrainz');
    currentTrack = null;
    expect(renderToStaticMarkup(<LinerNotesView />)).toContain('Play something');
  });

  it('liner notes is registered as frontend built-ins', () => {
    const ids = plugins.map(p => p.id);
    expect(ids).not.toContain('lyrics');
    expect(ids).toContain('liner-notes');
    expect(plugins.find(p => p.id === 'liner-notes')?.label).toBe('Liner Notes');
  });
});
