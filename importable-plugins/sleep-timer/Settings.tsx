import { useState } from 'react';
import { usePluginAPI } from '@gutemusik/sdk';
import { FADE_OPTIONS, readFadeSec, readFinishTrack, writeFadeSec, writeFinishTrack } from './timer';

export function Settings() {
  const { storage } = usePluginAPI();
  const [fade, setFade] = useState(() => readFadeSec(storage));
  const [finish, setFinish] = useState(() => readFinishTrack(storage));

  return (
    <div className="flex flex-col gap-4 text-sm text-white/60">
      <div className="flex items-center gap-3">
        <span>Fade out</span>
        {FADE_OPTIONS.map(s => (
          <button
            key={s}
            onClick={() => { setFade(s); writeFadeSec(storage, s); }}
            className={`rounded-full px-3 py-1 font-mono text-xs ${s === fade ? 'bg-white text-black' : 'border border-white/10 text-white/60 hover:text-white'}`}
          >
            {s === 0 ? 'off' : `${s}s`}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={finish}
          onChange={e => { setFinish(e.target.checked); writeFinishTrack(storage, e.target.checked); }}
        />
        Let the song finish when time runs out
      </label>
    </div>
  );
}
