import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  NotifyMode, getNowPlayingSettings, onNowPlayingSettings, setNowPlayingSettings,
} from '../services/nowPlayingSettings';

const MODES: { id: NotifyMode; label: string }[] = [
  { id: 'unfocused', label: 'When unfocused' },
  { id: 'always', label: 'Always' },
  { id: 'off', label: 'Off' },
];

/** Settings → Now playing: desktop notifications + the track-change hook. */
export const NowPlayingSettingsSection: React.FC = () => {
  const [settings, setSettings] = useState(getNowPlayingSettings);
  // The command itself lives in Rust, which confirms a new one in a native dialog.
  const [savedHook, setSavedHook] = useState('');
  const [hook, setHook] = useState('');
  const [declined, setDeclined] = useState(false);
  useEffect(() => onNowPlayingSettings(setSettings), []);
  useEffect(() => {
    invoke<string>('media_get_hook').then(h => { setSavedHook(h); setHook(h); }).catch(() => {});
  }, []);
  const hookDirty = hook.trim() !== savedHook;
  const saveHook = async () => {
    if (!hookDirty) return;
    const cmd = hook.trim();
    const ok = await invoke<boolean>('media_set_hook', { cmd }).catch(() => false);
    setDeclined(!ok);
    if (ok) setSavedHook(cmd);
  };

  return (
    <section className="mb-16">
      <h2 className="text-sm font-bold tracking-[0.2em] text-white/40 uppercase mb-6">Now playing</h2>
      <div className="space-y-8">
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-white/30 uppercase">Track notifications</label>
          <p className="text-xs text-white/20 mb-2">
            A desktop notification when the track changes (mako, dunst, swaync, GNOME, KDE). Style it in
            your daemon by app name <span className="font-mono text-white/40">GuteMusik</span>, e.g. mako:{' '}
            <span className="font-mono text-white/40">[app-name=GuteMusik]</span>.
          </p>
          <div className="flex gap-2">
            {MODES.map(m => (
              <button
                key={m.id}
                onClick={() => setNowPlayingSettings({ notify: m.id })}
                className={`px-4 py-2 rounded-xl text-sm border transition-colors ${
                  settings.notify === m.id
                    ? 'bg-purple-500/20 border-purple-400/40 text-white'
                    : 'bg-white/5 border-white/10 text-white/50 hover:text-white hover:bg-white/10'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-white/30 uppercase">Track change command</label>
          <p className="text-xs text-white/20 mb-2">
            Runs with <span className="font-mono text-white/40">sh -c</span> on every track change, for anything
            else you use. Env: <span className="font-mono text-white/40">GUTEMUSIK_TITLE ARTIST ALBUM SOURCE
            DURATION COVER COVER_URL</span>. Bars and media keys also see GuteMusik over MPRIS (playerctl).
          </p>
          <div className="flex gap-3">
            <input
              type="text"
              value={hook}
              onChange={(e) => { setHook(e.target.value); setDeclined(false); }}
              onKeyDown={(e) => e.key === 'Enter' && saveHook()}
              placeholder='notify-send "$GUTEMUSIK_TITLE" "$GUTEMUSIK_ARTIST"'
              className="flex-1 bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder:text-white/20 focus:outline-none focus:border-white/30 transition-colors font-mono text-sm"
            />
            <button
              onClick={() => { void saveHook(); }}
              disabled={!hookDirty}
              className="px-5 py-3 bg-white/10 border border-white/5 rounded-xl text-sm font-semibold hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-white/10 transition-colors"
            >
              Save
            </button>
          </div>
          <p className="text-xs text-white/20">
            {declined ? 'Not saved: the command was not allowed.' : 'Saving asks you to allow the command in a system dialog.'}
          </p>
        </div>
      </div>
    </section>
  );
};
