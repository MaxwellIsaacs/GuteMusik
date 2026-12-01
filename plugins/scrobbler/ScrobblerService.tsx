// Headless: mounted by App for as long as the plugin is enabled. Translates
// playback (current track, play/pause, track end, repeat) into timing events.
// It renders nothing and reads progress through the non-subscribing ref, so
// playback ticks never re-render it.

import React, { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useAudio, useAudioProgressRef } from '../../context/AudioContext';
import { Track } from '../../types';
import { sourceOfId } from '../../services/library/ids';
import { PlayMeta } from './timing';
import { scrobbler, useScrobbler } from './runtime';
import { SERVICES } from './engine';

export function durationSecs(d: string | undefined): number {
  if (!d) return 0;
  const parts = String(d).split(':').map(Number);
  return parts.some(Number.isNaN) ? 0 : parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function metaOf(t: Track): PlayMeta {
  const firstArtist = t.artists?.[0]?.name;
  return {
    trackId: t.id,
    title: t.title,
    // Scrobble the primary credit: both services match on it better than a joined list.
    artist: firstArtist || t.artist,
    album: t.album || '',
    durationSec: durationSecs(t.duration),
    source: t.source ?? sourceOfId(t.id),
  };
}

export const ScrobblerService: React.FC = () => {
  const { state, repeatMode } = useAudio();
  const progress = useAudioProgressRef();
  const snap = useScrobbler();
  const track = state.currentTrack;
  const playing = state.isPlaying;

  const live = useRef({ track, playing, repeatMode });
  live.current = { track, playing, repeatMode };

  useEffect(() => {
    scrobbler.start();
    const online = () => scrobbler.retryNow();
    window.addEventListener('online', online);
    const un = listen('audio:track-ended', () => {
      scrobbler.feed({ type: 'ended' });
      // Repeat-one replays without a track change: that is a new play.
      const { track: t, repeatMode: r } = live.current;
      if (r === 'one' && t) scrobbler.feed({ type: 'track', meta: metaOf(t), playing: true });
    });
    return () => {
      window.removeEventListener('online', online);
      un.then(f => f()).catch(() => {});
      scrobbler.stop();
    };
  }, []);

  // A new play when the track changes, or when it becomes scrobbleable (load
  // finished, a service got connected, the Spotify toggle flipped).
  const eligible = snap.loaded && SERVICES.some(id => snap.services[id].connected)
    && !!track && (sourceOfId(track.id) !== 'spotify' || snap.scrobbleSpotify);
  const fedRef = useRef<string | null>(null);
  useEffect(() => {
    const key = track ? `${track.id}|${eligible}` : null;
    if (key === fedRef.current) return;
    fedRef.current = key;
    scrobbler.feed({ type: 'track', meta: track ? metaOf(track) : null, playing: live.current.playing });
  }, [track, eligible]);

  useEffect(() => {
    scrobbler.feed({ type: 'playing', playing });
    if (playing && progress.current.duration > 0) scrobbler.feed({ type: 'duration', durationSec: progress.current.duration });
  }, [playing, progress]);

  return null;
};
