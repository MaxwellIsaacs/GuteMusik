import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const stored: Record<string, unknown> = {};
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock('../../context/PluginContext', () => ({
  usePluginAPI: () => ({
    library: { albums: [{ id: 'a', title: 'A', artist: 'X', trackCount: 9, size: 'medium', cover: 'https://i.scdn.co/image/ab67616d0000b273abc' }] },
    storage: { get: (k: string) => stored[k] ?? null, set: () => {}, remove: () => {} },
    nav: { navigateToAlbum: () => {} },
  }),
}));

import { CoverColorsView } from './CoverColorsView';

const PERF = /backdrop-blur|animate-pulse|animate-spin|will-change/;

describe('CoverColorsView', () => {
  it('opens on the wheel: hue ring and saturation/lightness pad as sliders', () => {
    delete stored.mode;
    const html = renderToStaticMarkup(<CoverColorsView />);
    for (const s of ['Browse by colour', 'Random colour', 'Wheel', 'Swatches', 'aria-label="Hue"', 'aria-label="Saturation and lightness"', 'conic-gradient', 'Nearest covers', 'Violet']) expect(html).toContain(s);
    expect(html).toMatch(/role="slider"[^>]*tabindex="0"|tabindex="0"[^>]*role="slider"/i);
    expect(html).not.toMatch(PERF);
  });

  it('keeps the swatch strip as the alternative mode', () => {
    stored.mode = 'swatches';
    const html = renderToStaticMarkup(<CoverColorsView />);
    for (const s of ['Red', 'Blue', 'Violet', 'Greys', 'Pick a colour']) expect(html).toContain(s);
    expect(html).not.toContain('aria-label="Hue"');
    expect(html).not.toMatch(PERF);
  });
});
