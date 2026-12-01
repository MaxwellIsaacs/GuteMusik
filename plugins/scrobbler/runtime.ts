// The app-wide scrobbler engine with real dependencies. One instance: the
// background service drives it, the settings panel and the page read it.

import { useSyncExternalStore } from 'react';
import { createPluginStorage } from '../../services/pluginStorage';
import { saveSecret, loadSecret, clearSecret } from '../../services/credentialStore';
import { isWindowHidden, onWindowHidden } from '../../hooks/windowHidden';
import { ScrobblerEngine, ScrobblerSnapshot, SECRET_LASTFM, SECRET_LB, LastfmSecret, LbSecret } from './engine';

export const PLUGIN_ID = 'scrobbler';

export const scrobbler = new ScrobblerEngine({
  storage: createPluginStorage(PLUGIN_ID),
  secrets: { load: loadSecret, save: saveSecret, clear: clearSecret },
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: h => clearTimeout(h as ReturnType<typeof setTimeout>),
  isHidden: isWindowHidden,
  onHidden: onWindowHidden,
});

export function useScrobbler(): ScrobblerSnapshot {
  return useSyncExternalStore(scrobbler.subscribe, scrobbler.getSnapshot, scrobbler.getSnapshot);
}

/** The Last.fm API key saved in the scrobbler settings (read-only methods need only this), or null. */
export async function lastfmApiKey(): Promise<string | null> {
  const s = await loadSecret<LastfmSecret>(SECRET_LASTFM);
  return s?.apiKey || null;
}

/** Last.fm API key + user name for read-only calls (Stats), once a session exists. Never the secret. */
export async function lastfmReadCreds(): Promise<{ apiKey: string; user: string } | null> {
  const s = await loadSecret<LastfmSecret>(SECRET_LASTFM);
  return s?.apiKey && s.user ? { apiKey: s.apiKey, user: s.user } : null;
}

/** ListenBrainz token + user name (Stats reads). */
export async function listenbrainzReadCreds(): Promise<{ token: string; user: string } | null> {
  const s = await loadSecret<LbSecret>(SECRET_LB);
  return s?.token && s.user ? { token: s.token, user: s.user } : null;
}
