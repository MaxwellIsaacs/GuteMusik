import { invoke } from '@tauri-apps/api/core';
import { SpotifyCall } from './types';

export const tauriSpotifyCall: SpotifyCall = (path, opts) =>
  invoke('spotify_api', {
    path,
    method: opts?.method ?? 'GET',
    body: opts?.body ?? null,
  });
