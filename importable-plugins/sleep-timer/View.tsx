import { useEffect, useState, useSyncExternalStore } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { clockTimer, extend, formatLeft, readFadeSec, secondsLeft, timerStore } from './timer';

const PRESETS = [15, 30, 45, 60, 90];

/** Wall clock, ticking each second while `on` (progress ticks stop when paused). */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export function View() {
  const { audio, ui, storage } = usePluginAPI();
  const timer = useSyncExternalStore(timerStore.subscribe, timerStore.get, timerStore.get);
  const now = useNow(timer?.kind === 'clock');
  const track = audio.state.currentTrack;

  const left = timer
    ? secondsLeft(timer, now, { currentTime: audio.state.currentTime, duration: audio.state.duration }, track?.id)
    : null;

  const arm = (minutes: number) => {
    timerStore.set(clockTimer(minutes, Date.now(), readFadeSec(storage)));
    ui.toast(`Sleep timer: ${minutes} min`);
  };
  const armTrack = () => {
    if (!track) return;
    timerStore.set({ kind: 'track', trackId: track.id, fadeSec: readFadeSec(storage) });
    ui.toast(`Sleep timer: after ${track.title}`);
  };

  return (
    <div className="max-w-2xl py-6">
      <p className="text-[11px] uppercase tracking-[0.2em] text-white/40">Plugins / Sleep Timer</p>
      <h1 className="mt-2 text-4xl font-medium tracking-tight text-white">Sleep Timer</h1>

      <div className="mt-10 rounded-xl border border-white/5 bg-white/[0.03] px-6 py-8">
        {timer ? (
          <>
            <p className="text-[11px] uppercase tracking-[0.2em] text-white/40">
              {timer.kind === 'clock' ? 'Pausing in' : 'Pausing after this track'}
            </p>
            <p className="mt-2 font-mono text-white" style={{ fontSize: 56, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>
              {left === null ? '--:--' : formatLeft(left)}
            </p>
            {timer.kind === 'track' && track?.id === timer.trackId && (
              <p className="mt-3 text-sm text-white/50">{track.title} · {track.artist}</p>
            )}
            <div className="mt-6 flex items-center gap-4">
              <button
                onClick={() => timerStore.set(extend(timer, 5, Date.now()))}
                className="rounded-full border border-white/10 px-4 py-2 text-sm text-white/70 hover:text-white"
              >
                +5 min
              </button>
              <button
                onClick={() => { timerStore.set(null); ui.toast('Sleep timer off'); }}
                className="text-sm text-white/40 hover:text-white"
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <p className="text-sm text-white/40">Off. Pick a time, the music fades and pauses.</p>
        )}
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        {PRESETS.map(m => (
          <button
            key={m}
            onClick={() => arm(m)}
            className="rounded-full border border-white/10 px-4 py-2 font-mono text-sm text-white/70 hover:text-white"
          >
            {m} min
          </button>
        ))}
        <button
          onClick={armTrack}
          disabled={!track}
          className="rounded-full bg-white px-5 py-2 text-sm font-bold text-black transition-opacity disabled:opacity-30"
        >
          End of this track
        </button>
      </div>
    </div>
  );
}
