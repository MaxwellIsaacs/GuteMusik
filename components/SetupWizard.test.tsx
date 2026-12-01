import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));

let clientIdSet = false;
vi.mock('../context/LibraryContext', () => ({
  useLibrary: () => ({
    spotify: { status: 'signed-out', user: null, needsRelogin: false, clientIdSet, error: null },
    spotifyLogin: vi.fn(),
    spotifySetClientId: vi.fn(),
  }),
}));
vi.mock('../context/ServerContext', () => ({
  useServer: () => ({ state: { isConnected: false, isConnecting: false, error: null, serverUrl: null }, connect: vi.fn() }),
}));

import { SetupWizard } from './SetupWizard';
import { SpotifyAppSetup, SPOTIFY_REDIRECT_URI } from './SpotifyAppSetup';

describe('SetupWizard', () => {
  it('opens on the welcome step with both sources offered and a skip', () => {
    const html = renderToStaticMarkup(<SetupWizard onFinish={() => {}} />);
    expect(html).toContain('Welcome to GuteMusik.');
    expect(html).toContain('Navidrome');
    expect(html).toContain('Spotify');
    expect(html).toContain('Skip setup');
  });
});

describe('SpotifyAppSetup', () => {
  it('shows the exact redirect URI the Rust OAuth listener uses', () => {
    const html = renderToStaticMarkup(<SpotifyAppSetup />);
    expect(SPOTIFY_REDIRECT_URI).toBe('http://127.0.0.1:8898/login');
    expect(html).toContain(SPOTIFY_REDIRECT_URI);
    expect(html).toContain('Client ID');
  });
});
