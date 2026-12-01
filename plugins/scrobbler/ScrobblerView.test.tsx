import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ScrobblerSnapshot } from './engine';

const status = (connected: boolean, extra = {}) => ({ connected, user: connected ? 'max' : null, error: null, needsReconnect: false, lastScrobbleAt: null, queued: 0, retryAt: null, ...extra });
let snap: ScrobblerSnapshot;

vi.mock('./runtime', () => ({
  useScrobbler: () => snap,
  scrobbler: { load: () => Promise.resolve() },
  PLUGIN_ID: 'scrobbler',
}));
vi.mock('../../utils/openExternal', () => ({ openExternal: () => Promise.resolve() }));

import { ScrobblerView } from './ScrobblerView';
import { ScrobblerSettings } from './ScrobblerSettings';

describe('ScrobblerView', () => {
  it('renders the disconnected state with setup copy', () => {
    snap = { loaded: true, scrobbleSpotify: true, services: { listenbrainz: status(false), lastfm: status(false) }, lastfmHasKeys: false, lastfmPendingToken: null, recent: [], nowPlaying: null };
    const html = renderToStaticMarkup(<ScrobblerView />);
    expect(html).toContain('Connect a service to start scrobbling');
    expect(html).toContain('User token');
    expect(html).toContain('Shared secret');
    expect(html).toContain('Scrobble Spotify plays too');
  });

  it('renders connected services, the queue and recent scrobbles', () => {
    snap = {
      loaded: true, scrobbleSpotify: false,
      services: { listenbrainz: status(true, { queued: 3 }), lastfm: status(true, { needsReconnect: true, error: 'Last.fm refused the credentials. Reconnect to resume.' }) },
      lastfmHasKeys: true, lastfmPendingToken: null,
      recent: [{ key: 'k', title: 'Alison', artist: 'Slowdive', album: 'Souvlaki', source: 'spotify', at: Date.now(), status: { listenbrainz: 'queued', lastfm: 'failed' } }],
      nowPlaying: { title: 'Alison', artist: 'Slowdive' },
    };
    const html = renderToStaticMarkup(<ScrobblerView />);
    expect(html).toContain('3 queued');
    expect(html).toContain('Reconnect to resume');
    expect(html).toContain('Connect in browser');
    expect(html).toContain('Alison');
    expect(html).toContain('Retry now');
  });

  it('shows the pending Last.fm approval step', () => {
    snap = { loaded: true, scrobbleSpotify: true, services: { listenbrainz: status(false), lastfm: status(false) }, lastfmHasKeys: true, lastfmPendingToken: 'tok', recent: [], nowPlaying: null };
    expect(renderToStaticMarkup(<ScrobblerSettings />)).toContain("approved it");
  });
});
