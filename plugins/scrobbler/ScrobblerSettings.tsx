// Scrobbler settings: rendered in Settings → Plugins (outside any
// PluginProvider) and on the plugin page, so it talks to the engine directly.

import React, { useEffect, useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { scrobbler, useScrobbler } from './runtime';
import { ServiceId, ServiceStatus, SERVICE_LABEL } from './engine';
import { LASTFM_CREATE_APP } from './lastfm';
import { openExternal } from '../../utils/openExternal';

export const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
const input = 'w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white placeholder:text-white/25 font-mono focus:outline-none focus:border-purple-400/50';
const btn = 'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-40';
const primary = `${btn} bg-purple-500 text-white hover:bg-purple-400`;
const ghost = `${btn} text-white/60 hover:text-white hover:bg-white/10`;

export function ago(ms: number | null, now = Date.now()): string {
  if (ms === null) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Monochrome service mark: a mono monogram tile (no brand colours). */
export const ServiceMark: React.FC<{ id: ServiceId; size?: number }> = ({ id, size = 28 }) => (
  <span
    className="inline-flex items-center justify-center rounded-md border border-white/15 bg-white/[0.04] font-mono font-bold text-white/70 flex-shrink-0"
    style={{ width: size, height: size, fontSize: size * 0.36 }}
    aria-label={SERVICE_LABEL[id]}
  >
    {id === 'listenbrainz' ? 'LB' : 'fm'}
  </span>
);

const Link: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <button onClick={() => openExternal(href)} className="inline-flex items-center gap-1 text-purple-300 hover:text-purple-200 transition-colors">
    {children} <ArrowSquareOut size={11} />
  </button>
);

const StatusLine: React.FC<{ s: ServiceStatus }> = ({ s }) => (
  <p className="text-[11px] font-mono text-white/40">
    {s.user ? <>as <span className="text-white/70">{s.user}</span> · </> : null}
    last scrobble {ago(s.lastScrobbleAt)}
    {s.queued > 0 && <> · <span className="text-purple-300">{s.queued} queued</span></>}
  </p>
);

const ErrorText: React.FC<{ msg: string | null }> = ({ msg }) => msg ? <p className="text-[11px] text-amber-300/80">{msg}</p> : null;

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

const ListenBrainzRow: React.FC<{ s: ServiceStatus }> = ({ s }) => {
  const [token, setToken] = useState('');
  const { busy, error, run } = useAction();
  return (
    <div className="flex gap-3">
      <ServiceMark id="listenbrainz" />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-3">
          <span className="text-sm text-white">ListenBrainz</span>
          <span className={crumb}>{s.connected ? (s.needsReconnect ? 'Needs reconnect' : 'Connected') : 'Not connected'}</span>
          {s.connected && <button className={`${ghost} ml-auto`} disabled={busy} onClick={() => run(() => scrobbler.disconnectListenBrainz())}>Disconnect</button>}
        </div>
        {s.connected && <StatusLine s={s} />}
        <ErrorText msg={error ?? s.error} />
        {(!s.connected || s.needsReconnect) && (
          <>
            <div className="flex gap-2">
              <input type="password" autoComplete="off" spellCheck={false} className={input} placeholder="User token"
                value={token} onChange={e => setToken(e.target.value)} />
              <button className={primary} disabled={busy || !token.trim()}
                onClick={() => run(async () => { await scrobbler.connectListenBrainz(token); setToken(''); })}>
                {busy ? 'Checking' : 'Connect'}
              </button>
            </div>
            <p className="text-[11px] text-white/35">
              Copy your user token from <Link href="https://listenbrainz.org/settings/">listenbrainz.org/settings</Link>. It is stored in the app's credential store and only sent to ListenBrainz.
            </p>
          </>
        )}
      </div>
    </div>
  );
};

const LastfmRow: React.FC<{ s: ServiceStatus; hasKeys: boolean; pending: string | null }> = ({ s, hasKeys, pending }) => {
  const [apiKey, setApiKey] = useState('');
  const [secret, setSecret] = useState('');
  const { busy, error, run } = useAction();
  const state = s.connected && !s.needsReconnect ? 'Connected' : s.needsReconnect ? 'Needs reconnect' : pending ? 'Waiting for approval' : hasKeys ? 'Keys saved' : 'Not connected';
  return (
    <div className="flex gap-3">
      <ServiceMark id="lastfm" />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-3">
          <span className="text-sm text-white">Last.fm</span>
          <span className={crumb}>{state}</span>
          {s.connected && <button className={`${ghost} ml-auto`} disabled={busy} onClick={() => run(() => scrobbler.disconnectLastfm())}>Disconnect</button>}
        </div>
        {s.connected && <StatusLine s={s} />}
        <ErrorText msg={error ?? s.error} />
        {!hasKeys && (
          <>
            <p className="text-[11px] text-white/35 leading-relaxed">
              Last.fm wants every install to use its own API account. <Link href={LASTFM_CREATE_APP}>Create one</Link> (any
              application name, leave the callback URL empty), then paste the API key and shared secret here. They stay in the
              app's credential store and only go to Last.fm. Radio reuses the API key for similar-track lookups.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input autoComplete="off" spellCheck={false} className={input} placeholder="API key" value={apiKey} onChange={e => setApiKey(e.target.value)} />
              <input type="password" autoComplete="off" spellCheck={false} className={input} placeholder="Shared secret" value={secret} onChange={e => setSecret(e.target.value)} />
            </div>
            <button className={primary} disabled={busy || !apiKey.trim() || !secret.trim()}
              onClick={() => run(async () => { await scrobbler.setLastfmKeys(apiKey, secret); setApiKey(''); setSecret(''); })}>
              Save keys
            </button>
          </>
        )}
        {hasKeys && (!s.connected || s.needsReconnect) && !pending && (
          <div className="flex items-center gap-2">
            <button className={primary} disabled={busy}
              onClick={() => run(async () => { await openExternal(await scrobbler.beginLastfmAuth()); })}>
              Connect in browser
            </button>
            <button className={ghost} disabled={busy} onClick={() => run(() => scrobbler.disconnectLastfm(true))}>Forget keys</button>
          </div>
        )}
        {pending && (
          <div className="space-y-2">
            <p className="text-[11px] text-white/45">Approve GuteMusik on the Last.fm page that just opened, then come back here.</p>
            <div className="flex items-center gap-2">
              <button className={primary} disabled={busy} onClick={() => run(() => scrobbler.completeLastfmAuth())}>
                {busy ? 'Checking' : "I've approved it"}
              </button>
              <button className={ghost} disabled={busy} onClick={() => scrobbler.cancelLastfmAuth()}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const ScrobblerSettings: React.FC = () => {
  const snap = useScrobbler();
  const queued = snap.services.listenbrainz.queued + snap.services.lastfm.queued;
  useEffect(() => { scrobbler.load(); }, []);
  if (!snap.loaded) return <p className={crumb}>Loading</p>;
  return (
    <div className="space-y-5">
      <ListenBrainzRow s={snap.services.listenbrainz} />
      <LastfmRow s={snap.services.lastfm} hasKeys={snap.lastfmHasKeys} pending={snap.lastfmPendingToken} />
      <div className="border-t border-white/5 pt-4 space-y-3">
        <label className="flex items-start gap-3 cursor-pointer">
          <button
            role="switch"
            aria-checked={snap.scrobbleSpotify}
            onClick={() => scrobbler.setScrobbleSpotify(!snap.scrobbleSpotify)}
            className={`relative mt-0.5 w-9 h-5 rounded-full transition-colors flex-shrink-0 ${snap.scrobbleSpotify ? 'bg-purple-500' : 'bg-white/10'}`}
          >
            <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${snap.scrobbleSpotify ? 'left-[18px]' : 'left-0.5'}`} />
          </button>
          <span className="text-sm text-white/80">
            Scrobble Spotify plays too
            <span className="block text-[11px] text-white/35 mt-0.5">
              If you connected Last.fm inside Spotify, Spotify already scrobbles its plays there. Turn this off to avoid doubles.
            </span>
          </span>
        </label>
        {queued > 0 && (
          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono text-white/40">{queued} waiting to send</span>
            <button className={ghost} onClick={() => scrobbler.retryNow()}>Retry now</button>
          </div>
        )}
      </div>
    </div>
  );
};
