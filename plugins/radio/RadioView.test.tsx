import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Track } from '../../types';

const track = (id: string, title: string): Track => ({ id, title, artist: 'Ride', album: '', duration: '3:00', bitrate: '', format: '', liked: false, source: 'navidrome' });
let snap: any;
const queue = [track('a', 'Vapour Trail'), track('x', 'Not on station')];

vi.mock('./runtime', () => ({
  useRadio: () => snap,
  radio: { isStationTrack: (id?: string) => id === 'a' || id === 'cur', stop: () => {} },
  startRadio: () => Promise.resolve(true),
}));
vi.mock('../scrobbler/runtime', () => ({ lastfmApiKey: () => Promise.resolve(null) }));
vi.mock('../../context/AudioContext', () => ({ useAudio: () => ({ state: { currentTrack: track('cur', 'Now') }, playTrack: () => {} }) }));
vi.mock('../../context/ServerContext', () => ({ useServer: () => ({ queueTracks: queue, setQueueTracks: () => {} }) }));
vi.mock('../../context/PluginContext', () => ({ usePluginAPI: () => ({ ui: { toast: () => {}, contextMenu: () => {} } }) }));

import { RadioView } from './RadioView';

describe('RadioView', () => {
  it('idle: offers a station from the current track', () => {
    snap = { status: 'idle', seed: null, mode: null, issued: [], error: null, widened: null };
    expect(renderToStaticMarkup(<RadioView />)).toContain('Start from &quot;Now&quot;');
  });

  it('playing: shows the seed and only station picks as up next', () => {
    snap = { status: 'playing', seed: { kind: 'track', title: 'Alison', subtitle: 'Slowdive' }, mode: 'library', issued: ['cur', 'a'], error: null, widened: null };
    const html = renderToStaticMarkup(<RadioView />);
    expect(html).toContain('Alison');
    expect(html).toContain('Vapour Trail');
    expect(html).not.toContain('Not on station');
    expect(html).toContain('Up next · 1');
    expect(html).toContain('Library mode');
  });
});
