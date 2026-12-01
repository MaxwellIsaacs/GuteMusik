import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowSquareOut, Check, Copy, CircleNotch, Warning } from '@phosphor-icons/react';
import { useLibrary } from '../context/LibraryContext';
import { openExternal } from '../utils/openExternal';

export const SPOTIFY_DASHBOARD = 'https://developer.spotify.com/dashboard';
export const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:8898/login';
const CLIENT_ID_RE = /^[0-9a-f]{32}$/i;

const CopyValue: React.FC<{ value: string }> = ({ value }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard denied: the value is selectable */ }
  };
  return (
    <span className="inline-flex items-center gap-2 rounded-lg bg-white/5 border border-white/10 pl-3 pr-1 py-1 font-mono text-xs text-white select-all">
      {value}
      <button onClick={copy} title="Copy" className="p-1 rounded text-white/40 hover:text-white transition-colors">
        {copied ? <Check size={13} weight="bold" className="text-purple-300" /> : <Copy size={13} />}
      </button>
    </span>
  );
};

/** The client ID input. Saves through the library context, which re-reads Spotify status. */
export const SpotifyClientIdField: React.FC<{ onSaved?: () => void }> = ({ onSaved }) => {
  const { spotifySetClientId } = useLibrary();
  const [saved, setSaved] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<string | null>('spotify_get_client_id')
      .then(id => { setSaved(id ?? ''); setValue(id ?? ''); })
      .catch(() => {});
  }, []);

  const trimmed = value.trim();
  const valid = CLIENT_ID_RE.test(trimmed);
  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await spotifySetClientId(trimmed);
      setSaved(trimmed.toLowerCase());
      onSaved?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-3">
        <input
          type="text"
          value={value}
          spellCheck={false}
          onChange={(e) => { setValue(e.target.value); setError(null); }}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          placeholder="32-character client ID"
          className="flex-1 bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder:text-white/20 focus:outline-none focus:border-white/30 transition-colors font-mono text-sm"
        />
        <button
          onClick={save}
          disabled={!valid || busy || trimmed.toLowerCase() === saved}
          className="px-5 py-3 bg-white/10 border border-white/5 rounded-xl text-sm font-semibold hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-white/10 transition-colors"
        >
          {busy ? <CircleNotch size={14} weight="bold" className="animate-spin" /> : trimmed && trimmed.toLowerCase() === saved ? <span className="text-purple-300">Saved</span> : 'Save'}
        </button>
      </div>
      {trimmed && !valid && <p className="text-xs text-white/35">A client ID is 32 letters and digits, from your app's Settings page.</p>}
      {saved && trimmed.toLowerCase() !== saved && valid && (
        <p className="text-xs text-amber-400/80">Saving a different ID signs Spotify out; press Connect again afterwards.</p>
      )}
      {error && (
        <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-3">
          <Warning size={16} className="text-red-400 flex-shrink-0" />
          <p className="text-red-400 text-sm">{error}</p>
        </div>
      )}
    </div>
  );
};

/** How to make a Spotify app, then the client ID field. */
export const SpotifyAppSetup: React.FC<{ onSaved?: () => void }> = ({ onSaved }) => (
  <div className="space-y-5">
    <p className="text-white/50 text-sm leading-relaxed">
      Spotify only lets an app sign in users it knows, so GuteMusik uses a free Spotify app of your own. It takes about two minutes.
    </p>
    <ol className="space-y-4 text-sm text-white/70">
      <li className="flex gap-3">
        <span className="font-mono text-white/30">01</span>
        <span>
          Open the Spotify developer dashboard, log in, and press <b className="text-white">Create app</b>.{' '}
          <button onClick={() => { void openExternal(SPOTIFY_DASHBOARD); }} className="inline-flex items-center gap-1 text-purple-300 hover:text-purple-200 transition-colors">
            Open dashboard <ArrowSquareOut size={13} />
          </button>
        </span>
      </li>
      <li className="flex gap-3">
        <span className="font-mono text-white/30">02</span>
        <span className="space-y-2">
          <span className="block">Any name and description. Add this <b className="text-white">Redirect URI</b> exactly:</span>
          <CopyValue value={SPOTIFY_REDIRECT_URI} />
          <span className="block">Tick <b className="text-white">Web API</b>, accept the terms and save.</span>
        </span>
      </li>
      <li className="flex gap-3">
        <span className="font-mono text-white/30">03</span>
        <span>Open the app's <b className="text-white">Settings</b>, copy the <b className="text-white">Client ID</b> and paste it here. No client secret needed.</span>
      </li>
    </ol>
    <SpotifyClientIdField onSaved={onSaved} />
    <p className="text-xs text-white/30 leading-relaxed">
      Your own account works right away. To share the app with someone else, add their Spotify email under User Management in the dashboard. Playback needs Spotify Premium.
    </p>
  </div>
);
