import React, { useEffect, useMemo, useState } from 'react';
import { Radio, Stop, ArrowClockwise } from '@phosphor-icons/react';
import { useAudio } from '../../context/AudioContext';
import { useServer } from '../../context/ServerContext';
import { usePluginAPI } from '../../context/PluginContext';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';
import { coverAt } from '../../utils/imageSize';
import { Track } from '../../types';
import { lastfmApiKey } from '../scrobbler/runtime';
import { radio, startRadio, useRadio } from './runtime';
import type { Widening } from './engine';

const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
const btn = 'inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition-colors disabled:opacity-40';

const WIDENED: Record<Widening, string> = {
  similar: 'Widening: picks similar to recent tracks.',
  genre: 'Widening: artists sharing a genre with recent picks.',
  library: 'Widening: random picks from your libraries, so the station keeps going.',
};

const onImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const img = e.target as HTMLImageElement;
  if (img.src !== PLACEHOLDER_COVER) img.src = PLACEHOLDER_COVER;
};

const Cover: React.FC<{ src?: string; px: number; className?: string }> = ({ src, px, className = '' }) => (
  <img src={(src && coverAt(src, px)) || PLACEHOLDER_COVER} alt="" width={px} height={px} loading="lazy" decoding="async" onError={onImgError}
    className={`object-cover bg-white/[0.04] ${className}`} />
);

const PickRow: React.FC<{ t: Track; index: number; onPlay: (t: Track) => void; onContext: (e: React.MouseEvent, t: Track) => void }> = React.memo(({ t, index, onPlay, onContext }) => (
  <li>
    <button onClick={() => onPlay(t)} onContextMenu={e => onContext(e, t)}
      className="group w-full flex items-center gap-4 py-2 px-2 -mx-2 rounded-lg hover:bg-white/[0.04] transition-colors text-left">
      <span className="w-6 text-right text-[10px] font-mono text-white/20 tabular-nums">{String(index + 1).padStart(2, '0')}</span>
      <Cover src={t.cover} px={40} className="w-10 h-10 rounded" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-white group-hover:text-purple-300 transition-colors">{t.title}</span>
        <span className="block truncate text-xs text-white/40">{t.artist}</span>
      </span>
      <span className="text-[10px] font-mono uppercase tracking-wider text-white/25">{t.source === 'spotify' ? 'Spotify' : 'Navidrome'}</span>
      <span className="w-10 text-right text-[10px] font-mono text-white/25">{t.duration}</span>
    </button>
  </li>
));

export const RadioView: React.FC = () => {
  const snap = useRadio();
  const { state, playTrack } = useAudio();
  const { queueTracks, setQueueTracks } = useServer();
  const api = usePluginAPI();
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  useEffect(() => { lastfmApiKey().then(k => setHasKey(!!k)); }, []);

  const upcoming = useMemo(() => queueTracks.filter(t => radio.isStationTrack(t.id)), [queueTracks, snap.issued]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = state.currentTrack;
  const onStation = radio.isStationTrack(current?.id);
  const active = snap.status === 'playing' || snap.status === 'stopped' || snap.status === 'building';

  const startFromCurrent = () => { if (current) startRadio({ kind: 'track', track: current }).then(ok => { if (!ok) api.ui.toast('No station: nothing playable found'); }); };
  const stop = () => {
    setQueueTracks(q => q.filter(t => !radio.isStationTrack(t.id)));
    radio.stop();
  };
  const playFromHere = (t: Track) => {
    const i = upcoming.findIndex(u => u.id === t.id);
    playTrack(t, upcoming.slice(i));
  };
  const onContext = (e: React.MouseEvent, t: Track) => api.ui.contextMenu(e, t, 'Track');

  return (
    <div className="pb-40 max-w-5xl">
      <p className={crumb}>Plugins / Radio</p>
      <h1 className="mt-3 text-6xl font-light tracking-tight text-white" style={{ fontFamily: 'var(--font-serif)' }}>Radio</h1>
      <p className="mt-3 text-sm text-white/40 max-w-xl">
        A station from any track, album or artist (right-click, Start Radio), mixed from your Navidrome and Spotify libraries.
      </p>

      {!active && (
        <div className="mt-10 space-y-4">
          {snap.status === 'empty' && <p className="text-sm text-amber-300/80">{snap.error ?? 'Nothing playable found for that seed.'}</p>}
          <button onClick={startFromCurrent} disabled={!current} className={`${btn} bg-purple-500 text-white hover:bg-purple-400`}>
            <Radio size={14} weight="bold" /> {current ? `Start from "${current.title}"` : 'Play something to start a station'}
          </button>
        </div>
      )}

      {snap.seed && active && (
        <div className="mt-10 flex items-end gap-6">
          <Cover src={snap.seed.cover} px={160} className={`w-40 h-40 ${snap.seed.kind === 'artist' ? 'rounded-full' : 'rounded-lg'}`} />
          <div className="min-w-0 flex-1 pb-1">
            <p className={crumb}>{snap.seed.kind} station · {snap.status === 'building' ? 'tuning' : snap.status === 'stopped' ? 'paused' : 'on air'}</p>
            <h2 className="mt-2 text-4xl font-light text-white truncate" style={{ fontFamily: 'var(--font-serif)' }}>{snap.seed.title}</h2>
            <p className="mt-1 text-sm text-white/40 truncate">{snap.seed.subtitle}</p>
            <div className="mt-4 flex items-center gap-2">
              <button onClick={stop} className={`${btn} bg-white/10 text-white hover:bg-white/20`}><Stop size={12} weight="fill" /> Stop station</button>
              {current && !onStation && (
                <button onClick={startFromCurrent} className={`${btn} text-white/60 hover:text-white hover:bg-white/10`}><ArrowClockwise size={12} /> New station from current track</button>
              )}
            </div>
          </div>
        </div>
      )}

      {active && (
        <p className="mt-6 text-[11px] font-mono text-white/35">
          {snap.mode === 'lastfm' && 'Picks from Last.fm similarity, resolved against your libraries.'}
          {snap.mode === 'library' && (hasKey
            ? 'Last.fm had nothing for this seed: picks from the same artist and artists sharing its tags in your library.'
            : 'Library mode: same artist and artists sharing its tags. Add a Last.fm API key in Scrobbler for similarity picks.')}
        </p>
      )}

      {active && (
        <section className="mt-10">
          <p className={`${crumb} mb-4`}>Up next · {upcoming.length}</p>
          {snap.status === 'building' && upcoming.length === 0 && <p className="text-sm text-white/30">Tuning in.</p>}
          {snap.status === 'stopped' && <p className="text-sm text-white/30 mb-4">Paused while something else plays; it picks up again when a station track comes on.</p>}
          <ol>{upcoming.map((t, i) => <PickRow key={t.id} t={t} index={i} onPlay={playFromHere} onContext={onContext} />)}</ol>
          {snap.widened && <p className="mt-4 text-[11px] font-mono text-white/30">{WIDENED[snap.widened]}</p>}
        </section>
      )}

      {!active && hasKey === false && (
        <p className="mt-8 text-[11px] font-mono text-white/30 max-w-xl">
          Without a Last.fm API key, stations use the same artist plus artists sharing its tags in your library. Save a key in
          the Scrobbler settings for similarity picks (connecting a Last.fm account is not needed for radio).
        </p>
      )}
    </div>
  );
};
