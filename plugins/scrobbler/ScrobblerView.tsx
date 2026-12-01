import React from 'react';
import { Check, Clock, Prohibit, WarningCircle, SpotifyLogo } from '@phosphor-icons/react';
import { useScrobbler } from './runtime';
import { DeliveryStatus, RecentScrobble, SERVICES, SERVICE_LABEL } from './engine';
import { ScrobblerSettings, ServiceMark, ago, crumb } from './ScrobblerSettings';

const STATUS_COPY: Record<DeliveryStatus, string> = { queued: 'Queued', sent: 'Scrobbled', ignored: 'Ignored by Last.fm', failed: 'Not sent' };

const StatusIcon: React.FC<{ s: DeliveryStatus }> = ({ s }) => {
  if (s === 'sent') return <Check size={12} weight="bold" className="text-purple-300" />;
  if (s === 'queued') return <Clock size={12} className="text-white/40" />;
  if (s === 'ignored') return <Prohibit size={12} className="text-white/40" />;
  return <WarningCircle size={12} className="text-amber-300/80" />;
};

const Row: React.FC<{ r: RecentScrobble }> = React.memo(({ r }) => (
  <li className="flex items-center gap-4 py-2.5 border-b border-white/[0.04]">
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm text-white">{r.title}</p>
      <p className="truncate text-xs text-white/40">{r.artist}{r.album && <span className="text-white/25"> · {r.album}</span>}</p>
    </div>
    {r.source === 'spotify' && <SpotifyLogo size={12} className="text-white/30 flex-shrink-0" aria-label="Spotify" />}
    <div className="flex items-center gap-3 flex-shrink-0">
      {SERVICES.filter(id => r.status[id]).map(id => (
        <span key={id} className="flex items-center gap-1" title={`${SERVICE_LABEL[id]}: ${STATUS_COPY[r.status[id]!]}`}>
          <ServiceMark id={id} size={16} />
          <StatusIcon s={r.status[id]!} />
        </span>
      ))}
    </div>
    <span className="w-20 text-right text-[10px] font-mono text-white/25 flex-shrink-0">{ago(r.at)}</span>
  </li>
));

export const ScrobblerView: React.FC = () => {
  const snap = useScrobbler();
  const connected = SERVICES.filter(id => snap.services[id].connected);
  return (
    <div className="pb-40 max-w-5xl">
      <p className={crumb}>Plugins / Scrobbler</p>
      <h1 className="mt-3 text-6xl font-light tracking-tight text-white" style={{ fontFamily: 'var(--font-serif)' }}>Scrobbler</h1>
      <p className="mt-3 text-sm text-white/40 max-w-xl">
        Sends what you play, from Navidrome and Spotify, to ListenBrainz and Last.fm: half the track or four minutes,
        whichever comes first, for anything longer than 30 seconds.
      </p>
      {snap.nowPlaying && connected.length > 0 && (
        <p className="mt-6 text-xs font-mono text-white/50">
          <span className="text-purple-300 uppercase tracking-[0.2em] text-[10px] mr-3">Now playing</span>
          {snap.nowPlaying.title} · {snap.nowPlaying.artist}
        </p>
      )}

      <div className="mt-10 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-12">
        <section>
          <p className={`${crumb} mb-5`}>01 · Services</p>
          <ScrobblerSettings />
        </section>
        <section>
          <p className={`${crumb} mb-5`}>02 · Recent scrobbles</p>
          {snap.recent.length === 0 ? (
            <p className="text-sm text-white/30">
              {connected.length === 0 ? 'Connect a service to start scrobbling.' : 'Nothing scrobbled yet. Play something for a while.'}
            </p>
          ) : (
            <ul>{snap.recent.map(r => <Row key={r.key} r={r} />)}</ul>
          )}
        </section>
      </div>
    </div>
  );
};
