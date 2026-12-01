import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Track } from '../../types';
import { isoWeek } from './crate';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

const t = (id: string): Track => ({ id, title: `Song ${id}`, artist: 'Artist', album: 'LP', albumId: 'al', duration: '3:00', bitrate: '', format: 'FLAC', liked: false });
let stored: unknown = null;
let hasNavidrome = true;

vi.mock('../../context/LibraryContext', () => ({
  useLibrary: () => ({ hasNavidrome, hasSpotify: false, spotify: { status: 'signed-out' }, isLoadingAlbums: false, albums: [], getAlbum: vi.fn() }),
}));
vi.mock('../../context/ServerContext', () => ({ useServer: () => ({ state: { isConnecting: false }, api: null }) }));
vi.mock('../../context/AudioContext', () => ({ useAudio: () => ({ state: { currentTrack: null } }) }));
vi.mock('../../context/PluginContext', () => ({
  usePluginAPI: () => ({
    storage: { get: () => stored, set: () => {}, remove: () => {} },
    nav: { navigateToAlbum: () => {} },
    audio: { playTrack: () => {} },
    ui: { toast: () => {} },
  }),
}));

import { CrateDiggerView } from './CrateDiggerView';

describe('CrateDiggerView', () => {
  it("renders this week's stored crate and the Navidrome-only save note", () => {
    hasNavidrome = true;
    stored = {
      week: isoWeek(new Date()).key, roll: 0, builtWith: { navidrome: true, spotify: false },
      sections: {
        neverPlayed: [t('n1')], forgotten: { albums: [{ id: 'al', title: 'Dusty LP', artist: 'Artist', trackCount: 9, size: 'medium', cover: '' }], tracks: [t('f1')] },
        bSides: { artists: ['Artist'], tracks: [t('b1'), t('spotify:track:x')] }, spotify: null,
      },
    };
    const html = renderToStaticMarkup(<CrateDiggerView />);
    for (const s of ['This week&#x27;s crate', 'Never played', 'Added and forgotten', 'Dusty LP', 'B-sides', 'Song n1', 'Play crate', 'Save as playlist', 'Reroll']) expect(html).toContain(s);
    expect(html).toContain('Navidrome only: 3 of 4 tracks');
    expect(html).not.toMatch(/green|backdrop-blur|animate-pulse|will-change/);
  });

  it('asks for a source when none is connected', () => {
    hasNavidrome = false;
    stored = null;
    expect(renderToStaticMarkup(<CrateDiggerView />)).toContain('Connect Navidrome or Spotify');
  });
});
