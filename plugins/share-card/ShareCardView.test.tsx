import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let currentTrack: unknown = null;
vi.mock('../../context/LibraryContext', () => ({ useLibrary: () => ({ albums: [], getAlbum: vi.fn() }) }));
vi.mock('../../context/PluginContext', () => ({
  usePluginAPI: () => ({
    audio: { state: { currentTrack } },
    storage: { get: () => null, set: () => {}, remove: () => {} },
    ui: { toast: () => {} },
  }),
}));

import { ShareCardView } from './ShareCardView';

describe('ShareCardView', () => {
  it('prompts without a track', () => {
    currentTrack = null;
    expect(renderToStaticMarkup(<ShareCardView />)).toContain('Play something');
  });

  it('shows the canvas, formats and actions with a track', () => {
    currentTrack = { id: '1', title: 'T', artist: 'A', album: 'L', duration: '1:00', bitrate: '', format: '', liked: false };
    const html = renderToStaticMarkup(<ShareCardView />);
    for (const s of ['<canvas', '4:5', '1:1', 'Copy image', 'Save PNG', '1080×1350']) expect(html).toContain(s);
  });
});
