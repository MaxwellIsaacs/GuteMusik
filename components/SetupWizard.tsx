import React, { useState } from 'react';
import { ArrowRight, Check, CircleNotch, HardDrives, ShieldWarning, SpotifyLogo, Warning } from '@phosphor-icons/react';
import { useServer } from '../context/ServerContext';
import { useLibrary } from '../context/LibraryContext';
import { SpotifyAppSetup } from './SpotifyAppSetup';

export const SETUP_DONE_KEY = 'gutemusik:setup-done';

type Step = 'welcome' | 'navidrome' | 'spotify' | 'done';

const crumb = 'text-[10px] font-mono uppercase tracking-[0.25em] text-white/35';
const field = 'w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3.5 text-white placeholder:text-white/20 focus:outline-none focus:border-white/30 transition-colors font-mono text-sm disabled:opacity-50';
const primary = 'px-8 py-4 bg-white text-black rounded-full font-bold flex items-center gap-2 hover:scale-105 transition-transform disabled:opacity-40 disabled:hover:scale-100';

/**
 * First-run setup: pick sources, connect Navidrome, make and connect a Spotify
 * app. Every step can be skipped; Settings has the same controls and can
 * reopen this. `onFinish` marks setup done.
 */
export const SetupWizard: React.FC<{ onFinish: () => void }> = ({ onFinish }) => {
  const { state: server, connect } = useServer();
  const { spotify, spotifyLogin } = useLibrary();

  const [step, setStep] = useState<Step>('welcome');
  const [useNavidrome, setUseNavidrome] = useState(true);
  const [useSpotify, setUseSpotify] = useState(true);

  const [url, setUrl] = useState('');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');

  const order: Step[] = ['welcome', ...(useNavidrome ? ['navidrome' as Step] : []), ...(useSpotify ? ['spotify' as Step] : []), 'done'];
  const index = order.indexOf(step);
  const next = () => setStep(order[Math.min(index + 1, order.length - 1)]);
  const back = () => setStep(order[Math.max(index - 1, 0)]);
  const number = String(index + 1).padStart(2, '0');

  const insecure = /^http:\/\//.test(url) && !/localhost|127\.0\.0\.1/.test(url);
  const canConnect = url.trim() && user.trim() && pass.trim() && !server.isConnecting;
  const connectNavidrome = async () => {
    if (!canConnect) return;
    if (await connect({ url: url.trim(), username: user.trim(), password: pass.trim() })) next();
  };

  const option = (on: boolean, toggle: () => void, title: string, sub: string, mark: React.ReactNode) => (
    <button
      type="button"
      onClick={toggle}
      className={`flex-1 text-left rounded-2xl border px-5 py-4 transition-colors ${on ? 'border-purple-400/60 bg-purple-500/10' : 'border-white/10 hover:border-white/25'}`}
    >
      <span className="flex items-center gap-2 text-sm text-white">
        {mark}{title}
        <span className={`ml-auto w-4 h-4 rounded-full border flex items-center justify-center ${on ? 'bg-purple-400 border-purple-400' : 'border-white/25'}`}>
          {on && <Check size={10} weight="bold" className="text-black" />}
        </span>
      </span>
      <span className="block mt-1 text-xs text-white/40">{sub}</span>
    </button>
  );

  const footer = (action: React.ReactNode, showBack = true) => (
    <div className="mt-10 flex items-center justify-between">
      {showBack ? <button onClick={back} className="px-2 py-4 text-white/40 hover:text-white font-bold transition-colors">Back</button> : <span />}
      {action}
    </div>
  );

  return (
    <div className="absolute inset-0 z-[110] flex items-center justify-center bg-[#050505] p-8 overflow-y-auto">
      <div className="w-full max-w-2xl bg-[#0a0a0a] border border-white/10 rounded-3xl p-12 relative shadow-2xl my-auto">
        {step !== 'done' && (
          <button onClick={onFinish} className="absolute top-9 right-10 text-xs text-white/30 hover:text-white transition-colors">Skip setup</button>
        )}

        {step === 'welcome' && (
          <div className="animate-in fade-in duration-500">
            <p className={`${crumb} mb-4`}>Setup · {number}</p>
            <h1 className="text-5xl text-white mb-4 tracking-tight" style={{ fontFamily: 'var(--font-serif)' }}>Welcome to GuteMusik.</h1>
            <p className="text-white/45 mb-8">One library for your own server and Spotify. Pick where your music lives; you can add the other later in Settings.</p>
            <div className="flex gap-3">
              {option(useNavidrome, () => setUseNavidrome(v => !v), 'Navidrome', 'Or any Subsonic server.', <HardDrives size={14} weight="light" className="text-white/60" />)}
              {option(useSpotify, () => setUseSpotify(v => !v), 'Spotify', 'Premium, through your own free Spotify app.', <SpotifyLogo size={14} weight="fill" className="text-white/60" />)}
            </div>
            {footer(
              <button onClick={next} disabled={!useNavidrome && !useSpotify} className={primary}>Next <ArrowRight size={18} weight="bold" /></button>,
              false,
            )}
          </div>
        )}

        {step === 'navidrome' && (
          <div className="animate-in slide-in-from-right-8 fade-in duration-500">
            <p className={`${crumb} mb-4`}>Setup · {number} · Navidrome</p>
            <h1 className="text-5xl text-white mb-8 tracking-tight" style={{ fontFamily: 'var(--font-serif)' }}>Your server.</h1>
            {server.isConnected ? (
              <p className="flex items-center gap-2 text-purple-300"><Check size={16} weight="bold" /> Connected to {server.serverUrl}</p>
            ) : (
              <div className="space-y-4">
                <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://music.example.com" disabled={server.isConnecting} className={field} />
                <div className="grid grid-cols-2 gap-4">
                  <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="username" disabled={server.isConnecting} className={field} />
                  <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && connectNavidrome()} placeholder="password" disabled={server.isConnecting} className={field} />
                </div>
                {insecure && (
                  <p className="flex items-center gap-2 text-xs text-yellow-400"><ShieldWarning size={14} /> Plain HTTP: your password crosses the network unencrypted.</p>
                )}
                {server.error && (
                  <p className="flex items-center gap-2 text-sm text-red-400"><Warning size={14} /> {server.error}</p>
                )}
              </div>
            )}
            {footer(server.isConnected ? (
              <button onClick={next} className={primary}>Next <ArrowRight size={18} weight="bold" /></button>
            ) : (
              <div className="flex items-center gap-5">
                <button onClick={next} className="text-sm text-white/30 hover:text-white transition-colors">Later</button>
                <button onClick={connectNavidrome} disabled={!canConnect} className={primary}>
                  {server.isConnecting ? <><CircleNotch size={18} weight="bold" className="animate-spin" /> Connecting</> : <>Connect <ArrowRight size={18} weight="bold" /></>}
                </button>
              </div>
            ))}
          </div>
        )}

        {step === 'spotify' && (
          <div className="animate-in slide-in-from-right-8 fade-in duration-500">
            <p className={`${crumb} mb-4`}>Setup · {number} · Spotify</p>
            <h1 className="text-5xl text-white mb-8 tracking-tight" style={{ fontFamily: 'var(--font-serif)' }}>Your Spotify app.</h1>
            {spotify.status === 'signed-in' ? (
              <p className="flex items-center gap-2 text-purple-300"><Check size={16} weight="bold" /> Connected as {spotify.user ?? 'Spotify user'}</p>
            ) : (
              <>
                <SpotifyAppSetup />
                {spotify.error && <p className="mt-4 flex items-center gap-2 text-sm text-red-400"><Warning size={14} /> {spotify.error}</p>}
              </>
            )}
            {footer(spotify.status === 'signed-in' ? (
              <button onClick={next} className={primary}>Next <ArrowRight size={18} weight="bold" /></button>
            ) : (
              <div className="flex items-center gap-5">
                <button onClick={next} className="text-sm text-white/30 hover:text-white transition-colors">Later</button>
                <button onClick={() => { void spotifyLogin(); }} disabled={!spotify.clientIdSet || spotify.status === 'signing-in'} className={primary}>
                  {spotify.status === 'signing-in'
                    ? <><CircleNotch size={18} weight="bold" className="animate-spin" /> Finish in your browser</>
                    : <>Connect Spotify <ArrowRight size={18} weight="bold" /></>}
                </button>
              </div>
            ))}
          </div>
        )}

        {step === 'done' && (
          <div className="animate-in fade-in duration-500">
            <p className={`${crumb} mb-4`}>Setup · {number}</p>
            <h1 className="text-5xl text-white mb-8 tracking-tight" style={{ fontFamily: 'var(--font-serif)' }}>
              {server.isConnected || spotify.status === 'signed-in' ? 'All set.' : 'Nothing connected yet.'}
            </h1>
            <ul className="space-y-2 text-sm">
              <li className={server.isConnected ? 'text-white' : 'text-white/35'}>Navidrome · {server.isConnected ? 'connected' : 'not connected'}</li>
              <li className={spotify.status === 'signed-in' ? 'text-white' : 'text-white/35'}>Spotify · {spotify.status === 'signed-in' ? `connected as ${spotify.user ?? 'you'}` : 'not connected'}</li>
            </ul>
            <p className="mt-6 text-white/40 text-sm">Settings has everything here, plus plugins and now-playing options.</p>
            {footer(<button onClick={onFinish} className={primary}>Start listening <ArrowRight size={18} weight="bold" /></button>)}
          </div>
        )}
      </div>
    </div>
  );
};
