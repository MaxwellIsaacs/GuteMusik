// Headless: wires the radio engine to the library and the player, and keeps
// the queue topped up (~10 station picks ahead) as the station plays. If the
// queue still runs out (a slow lookup at a track end), the player asks the
// station for the next track directly, so an active station never stops.
// Only reacts to track/queue changes and track ends; no timers.

import React, { useEffect, useRef } from 'react';
import { useAudio } from '../../context/AudioContext';
import { useServer } from '../../context/ServerContext';
import { useLibrary } from '../../context/LibraryContext';
import { librarySearchLocal, librarySearchRemote } from '../../services/library/rustLibrary';
import { sourceOfId } from '../../services/library/ids';
import { Track } from '../../types';
import { lastfmApiKey } from '../scrobbler/runtime';
import * as lastfm from './lastfm';
import { planTopUp, radio, setRadioHost } from './runtime';
import { seededRng } from './station';

const httpFetch = (url: string, init?: RequestInit) => fetch(url, init);

export const RadioService: React.FC = () => {
  const { state, playTrack, next, setQueueEndHandler } = useAudio();
  const { queueTracks, addToQueue, setQueueTracks } = useServer();
  const lib = useLibrary();

  const live = useRef({ lib, playTrack, addToQueue, setQueueTracks, next, current: state.currentTrack });
  live.current = { lib, playTrack, addToQueue, setQueueTracks, next, current: state.currentTrack };

  useEffect(() => {
    const enabled = () => ({ navidrome: live.current.lib.hasNavidrome, spotify: live.current.lib.hasSpotify });
    radio.setDeps({
      hasLastfm: async () => !!(await lastfmApiKey()),
      similarTracks: async (artist, title) => {
        const key = await lastfmApiKey();
        return key ? lastfm.similarTracks(httpFetch, key, artist, title) : [];
      },
      similarArtists: async (artist) => {
        const key = await lastfmApiKey();
        return key ? lastfm.similarArtists(httpFetch, key, artist) : [];
      },
      searchSongs: async (q, remote) => {
        const r = await (remote ? librarySearchRemote : librarySearchLocal)(enabled(), q);
        return r.songs;
      },
      albumTracks: async (id) => (await live.current.lib.getAlbum(id)).tracks,
      libraryArtists: () => live.current.lib.artists,
      libraryAlbums: () => live.current.lib.albums,
      playable: (t: Track) => !!t.id && (sourceOfId(t.id) === 'spotify' ? live.current.lib.hasSpotify : live.current.lib.hasNavidrome),
      rng: seededRng(Date.now()),
    });
    setRadioHost({
      play: (first, picks) => live.current.playTrack(first, [first, ...picks]),
      queueAfterCurrent: (picks) => live.current.setQueueTracks(picks),
      currentId: () => live.current.current?.id,
    });
    return () => { setRadioHost(null); radio.stop(); };
  }, []);

  // Queue empty at a track end (or Next) while a station is on air: play its next pick now.
  useEffect(() => {
    setQueueEndHandler(() => (radio.getSnapshot().status === 'playing' ? radio.nextPick() : null));
    return () => setQueueEndHandler(null);
  }, [setQueueEndHandler]);

  // Top-up and station lifecycle, on track/queue changes only.
  const current = state.currentTrack?.id;
  const inFlight = useRef(false);
  useEffect(() => {
    const ahead = queueTracks.reduce((n, t) => n + (radio.isStationTrack(t.id) ? 1 : 0), 0);
    const plan = planTopUp(radio.getSnapshot().status, radio.isStationTrack(current), ahead, inFlight.current);
    if (plan.kind === 'stop') { radio.markStopped(); return; }
    if (plan.kind !== 'refill') return;
    if (plan.resume) radio.resume();
    if (plan.n <= 0) return;
    inFlight.current = true;
    radio.more(plan.n).then(picks => {
      inFlight.current = false;
      for (const p of picks) live.current.addToQueue(p);
    }, () => { inFlight.current = false; });
  }, [current, queueTracks]);

  // A station track that fails to play is dropped from the station and skipped
  // (once per failure); Next falls through to the station if the queue is empty.
  const skipped = useRef<string | null>(null);
  useEffect(() => {
    if (!state.error || !current || !radio.isStationTrack(current)) return;
    const key = `${current}|${state.error}`;
    if (skipped.current === key) return;
    skipped.current = key;
    radio.markFailed(current);
    live.current.next();
  }, [state.error, current]);

  return null;
};
