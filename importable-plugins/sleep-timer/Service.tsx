import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { readFinishTrack, step, timerStore } from './timer';

// Runs the armed timer: ramps the volume down over the fade, pauses, then puts
// the volume back so the next play is not silent.
export function Service() {
  const api = usePluginAPI();
  const apiRef = useRef(api);
  apiRef.current = api;
  const timer = useSyncExternalStore(timerStore.subscribe, timerStore.get, timerStore.get);
  const trackId = api.audio.state.currentTrack?.id;

  useEffect(() => {
    if (!timer) return;
    let base: number | null = null; // volume before the fade began
    const restore = () => {
      if (base === null) return;
      apiRef.current.audio.setVolume(base);
      base = null;
    };
    const stop = () => {
      const { audio, ui } = apiRef.current;
      if (audio.state.isPlaying) audio.pause();
      restore();
      timerStore.set(null);
      ui.toast('Sleep timer: paused');
    };
    const tick = () => {
      const { audio, storage } = apiRef.current;
      const playback = { trackId: audio.state.currentTrack?.id, isPlaying: audio.state.isPlaying, ...audio.getProgress() };
      const s = step(timer, Date.now(), playback, readFinishTrack(storage));
      switch (s.do) {
        case 'wait': restore(); break;
        case 'stop': stop(); break;
        case 'finish-track':
          restore();
          timerStore.set({ kind: 'track', trackId: s.trackId, fadeSec: timer.fadeSec });
          break;
        case 'fade':
          if (base === null) base = audio.state.volume;
          audio.setVolume(base * s.gain);
      }
    };
    tick();
    const handle = setInterval(tick, 250);
    return () => { clearInterval(handle); restore(); };
  }, [timer]);

  // Track mode: the armed track was skipped or ended before the tick caught it.
  useEffect(() => {
    if (timer?.kind !== 'track' || !trackId || trackId === timer.trackId) return;
    const { audio, ui } = apiRef.current;
    audio.pause();
    timerStore.set(null);
    ui.toast('Sleep timer: paused');
  }, [timer, trackId]);

  return null;
}
