// Headless: records every counted play into the local play log (services/playlog.ts).
// Mounted by App for the whole session, not per plugin, so Stats works with no scrobble account.
// Same event wiring as the scrobbler service, minus its network side.

import React, { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useAudio, useAudioProgressRef } from '../context/AudioContext';
import { metaOf } from '../plugins/scrobbler/ScrobblerService';
import { TimingEvent } from '../plugins/scrobbler/timing';
import { loadPlayLog, PlayLog, PlayRecorder, recordPlay, savePlayLog } from '../services/playlog';

/** Batches writes: a play that is still counting does not hit IndexedDB until things settle. */
const SAVE_DELAY_MS = 5_000;

export const PlayLogger: React.FC = () => {
  const { state, repeatMode } = useAudio();
  const progress = useAudioProgressRef();
  const track = state.currentTrack;
  const playing = state.isPlaying;

  const live = useRef({ track, playing, repeatMode });
  live.current = { track, playing, repeatMode };

  const feedRef = useRef<((ev: TimingEvent) => void) | null>(null);

  useEffect(() => {
    let log: PlayLog | null = null;
    // Plays counted before the saved log finished loading; merged in once it has.
    const early: Array<[string, number]> = [];
    let saveTimer: number | undefined;
    let tickTimer: number | undefined;
    let disposed = false;

    const save = () => { if (log) void savePlayLog(log); };
    const onPlay = (trackId: string, startedSec: number) => {
      if (!log) { early.push([trackId, startedSec]); return; }
      log = recordPlay(log, trackId, startedSec);
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(save, SAVE_DELAY_MS);
    };

    const recorder = new PlayRecorder(onPlay);
    const feed = (ev: TimingEvent) => {
      window.clearTimeout(tickTimer);
      const wait = recorder.feed(ev, Date.now());
      if (wait !== null && !disposed) tickTimer = window.setTimeout(() => feed({ type: 'tick' }), wait);
    };
    feedRef.current = feed;

    void loadPlayLog().then(saved => {
      if (disposed) return;
      log = saved;
      for (const [id, at] of early.splice(0)) log = recordPlay(log, id, at);
    });

    const un = listen('audio:track-ended', () => {
      feed({ type: 'ended' });
      // Repeat-one replays without a track change: that is a new play.
      const { track: t, repeatMode: r } = live.current;
      if (r === 'one' && t) feed({ type: 'track', meta: metaOf(t), playing: true });
    });

    return () => {
      disposed = true;
      feedRef.current = null;
      window.clearTimeout(tickTimer);
      window.clearTimeout(saveTimer);
      save();
      un.then(f => f()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    feedRef.current?.({ type: 'track', meta: track ? metaOf(track) : null, playing: live.current.playing });
  }, [track]);

  useEffect(() => {
    feedRef.current?.({ type: 'playing', playing });
    if (playing && progress.current.duration > 0) feedRef.current?.({ type: 'duration', durationSec: progress.current.duration });
  }, [playing, progress]);

  return null;
};
