// Bridges playback to the desktop (src-tauri/src/media.rs): MPRIS metadata and
// status, a notification on track change, the user hook, and MPRIS control
// requests (media keys, playerctl, waybar) back into the player.

import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Track } from '../types';
import { coverAt } from '../utils/imageSize';
import { isWindowHidden } from './windowHidden';
import { getNowPlayingSettings, shouldNotify } from '../services/nowPlayingSettings';

export interface MediaControlsApi {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  stop: () => void;
  seek: (secs: number) => void;
  position: () => number;
}

function durationSecs(d: Track['duration'] | undefined): number {
  if (typeof d === 'number') return d;
  if (!d) return 0;
  const parts = String(d).split(':').map(Number);
  return parts.some(Number.isNaN) ? 0 : parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function useMediaIntegration(track: Track | null, isPlaying: boolean, controls: MediaControlsApi): void {
  const controlsRef = useRef(controls);
  controlsRef.current = controls;

  // Track change: metadata (+ notification, + hook).
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    if (!track) {
      if (lastId.current !== null) invoke('media_stopped').catch(() => {});
      lastId.current = null;
      return;
    }
    if (track.id === lastId.current) return;
    lastId.current = track.id;
    const settings = getNowPlayingSettings();
    invoke('media_now_playing', {
      info: {
        title: track.title,
        artist: track.artist,
        album: track.album ?? '',
        coverUrl: track.cover ? coverAt(track.cover, 256, 1) : null,
        durationSecs: durationSecs(track.duration),
        source: track.id.startsWith('spotify:') ? 'spotify' : 'navidrome',
        notify: shouldNotify(settings.notify, isWindowHidden()),
        hook: settings.hook.trim() || null,
      },
    }).catch(() => {});
  }, [track]);

  // Play/pause (and the position at that moment, so MPRIS clients interpolate).
  useEffect(() => {
    if (!track) return;
    invoke('media_playback', { playing: isPlaying, positionSecs: controlsRef.current.position() }).catch(() => {});
  }, [isPlaying, track]);

  // MPRIS → player.
  useEffect(() => {
    const un = listen<{ action: string; secs?: number }>('media:control', ({ payload }) => {
      const c = controlsRef.current;
      switch (payload.action) {
        case 'play': c.play(); break;
        case 'pause': c.pause(); break;
        case 'toggle': c.toggle(); break;
        case 'next': c.next(); break;
        case 'previous': c.previous(); break;
        case 'stop': c.stop(); break;
        case 'seek_by': c.seek(Math.max(0, c.position() + (payload.secs ?? 0))); break;
        case 'set_position': c.seek(Math.max(0, payload.secs ?? 0)); break;
      }
    });
    return () => { un.then(f => f()).catch(() => {}); };
  }, []);
}
