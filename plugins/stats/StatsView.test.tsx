import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Smoke render of the disconnected state (contexts and the scrobbler stubbed).
vi.mock('../scrobbler/runtime', () => ({
  PLUGIN_ID: 'scrobbler',
  scrobbler: { load: () => Promise.resolve() },
  useScrobbler: () => ({ loaded: true, lastfmHasKeys: false, services: { lastfm: { user: null }, listenbrainz: { user: null } } }),
  lastfmReadCreds: () => Promise.resolve(null),
  listenbrainzReadCreds: () => Promise.resolve(null),
}));
vi.mock('../../context/PluginContext', () => ({ usePluginAPI: () => ({ nav: { navigateToPlugin: () => {}, navigateToArtist: () => {}, navigateToAlbum: () => {} }, audio: { playTrack: () => {} } }) }));
vi.mock('../../context/LibraryContext', () => ({ useLibrary: () => ({ artists: [], albums: [], hasNavidrome: false, hasSpotify: false }) }));

import { Dashboard, EmptyState, StatsView } from './StatsView';

describe('StatsView', () => {
  it('renders a quiet loading crumb before the credentials are read', () => {
    expect(renderToStaticMarkup(<StatsView />)).toContain('Plugins / Stats');
  });

  it('empty state explains scrobbles and links to the Scrobbler', () => {
    const html = renderToStaticMarkup(<EmptyState onOpenScrobbler={() => {}} />);
    expect(html).toContain('built from your scrobbles');
    expect(html).toContain('Open Scrobbler');
    expect(html).toContain('including what Spotify scrobbled for you');
  });

  it('dashboard renders every section before data arrives', () => {
    const creds = { source: 'lastfm' as const, user: 'max', key: 'KEY' };
    const html = renderToStaticMarkup(<Dashboard creds={creds} all={[creds]} onSource={() => {}} />);
    for (const t of ['Top artists', 'Top albums', 'Top tracks', 'New obsessions', 'When you listen', 'Your year', 'Year in artists', 'On this day', '12 months']) {
      expect(html).toContain(t);
    }
    expect(html).not.toContain('KEY');
  });
});
