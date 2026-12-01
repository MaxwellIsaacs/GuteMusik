import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowsClockwise, Play, Playlist as PlaylistIcon, SpotifyLogo } from '@phosphor-icons/react';
import { usePluginAPI } from '../../context/PluginContext';
import { useLibrary } from '../../context/LibraryContext';
import { useServer } from '../../context/ServerContext';
import { useAudio } from '../../context/AudioContext';
import { tauriSpotifyCall } from '../../services/library/spotifyCall';
import { sourceOfId } from '../../services/library/ids';
import { SubsonicAPI } from '../../services/subsonic';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';
import { coverAt } from '../../utils/imageSize';
import { Album, Track } from '../../types';
import {
  CrateSections, crateOf, crateSeed, isoWeek, mulberry32, navidromeSections, pickFromAlbum, staleSpotifyAlbums, CRATE_MIN,
} from './crate';
import { NavidromeStats, loadNavidromeStats, spotifyRecentAlbumIds } from './data';

const crumb = 'text-[10px] font-mono uppercase tracking-[0.2em] text-white/30';
const serif = { fontFamily: 'var(--font-serif)' } as const;

/** What the view persists: this week's crate, so plays during the week do not reshuffle it. */
export interface StoredCrate {
  week: string;
  roll: number;
  builtWith: { navidrome: boolean; spotify: boolean };
  sections: CrateSections;
  /** Navidrome playlist saved from this crate, if any. */
  savedPlaylistId?: string;
}

const STORE_KEY = 'crate';

// Session cache per server connection: reopening the view does not refetch.
const statsCache = new WeakMap<SubsonicAPI, Promise<NavidromeStats>>();
function navidromeStats(api: SubsonicAPI): Promise<NavidromeStats> {
  let p = statsCache.get(api);
  if (!p) {
    p = loadNavidromeStats(api);
    statsCache.set(api, p);
    p.catch(() => statsCache.delete(api));
  }
  return p;
}

const onImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const img = e.target as HTMLImageElement;
  if (img.src !== PLACEHOLDER_COVER) img.src = PLACEHOLDER_COVER;
};

const SectionHeader: React.FC<{ index: number; title: string; sub: string }> = ({ index, title, sub }) => (
  <div className="mb-5 flex items-baseline gap-4">
    <span className="text-[10px] font-mono text-white/20 tabular-nums">{String(index).padStart(2, '0')}</span>
    <h2 className="text-2xl font-medium tracking-tight text-white">{title}</h2>
    <span className={`${crumb} truncate`}>{sub}</span>
  </div>
);

const Row: React.FC<{ track: Track; rank?: number; isCurrent: boolean; onPlay: (t: Track) => void; onAlbum: (id: string) => void }> = React.memo(
  ({ track: t, rank, isCurrent, onPlay, onAlbum }) => (
    <div
      onClick={() => onPlay(t)}
      className={`group flex items-center gap-4 rounded-lg p-2 cursor-pointer transition-colors ${isCurrent ? 'bg-purple-500/10' : 'hover:bg-white/[0.05]'}`}
    >
      {rank !== undefined && (
        <span className={`w-6 text-right text-[10px] font-mono flex-shrink-0 tabular-nums ${isCurrent ? 'text-purple-300' : 'text-white/20'}`}>
          {String(rank).padStart(2, '0')}
        </span>
      )}
      <img
        src={coverAt(t.cover, 40) || PLACEHOLDER_COVER} alt="" width={40} height={40} loading="lazy" decoding="async" onError={onImgError}
        className="h-10 w-10 rounded object-cover flex-shrink-0"
        onClick={(e) => { if (t.albumId) { e.stopPropagation(); onAlbum(t.albumId); } }}
      />
      <div className="min-w-0 flex-1">
        <p className={`truncate text-sm ${isCurrent ? 'text-purple-300' : 'text-white'}`}>{t.title}</p>
        <p className="truncate text-xs text-white/40">{t.artist}{t.album && <span className="text-white/25"> · {t.album}</span>}</p>
      </div>
      {sourceOfId(t.id) === 'spotify' && <SpotifyLogo size={12} weight="fill" className="text-white/30 flex-shrink-0" aria-label="Spotify" />}
      <span className="text-[10px] font-mono text-white/25 flex-shrink-0 tabular-nums">{t.duration}</span>
    </div>
  ),
);

const AlbumChips: React.FC<{ albums: Album[]; onAlbum: (id: string) => void }> = ({ albums, onAlbum }) => (
  <div className="mb-4 flex flex-wrap gap-2">
    {albums.map(a => (
      <button key={a.id} onClick={() => onAlbum(a.id)} className="flex items-center gap-2 rounded-full border border-white/10 py-1 pl-1 pr-3 hover:border-purple-400/40 transition-colors">
        <img src={coverAt(a.cover, 24) || PLACEHOLDER_COVER} alt="" width={24} height={24} loading="lazy" decoding="async" onError={onImgError} className="h-6 w-6 rounded-full object-cover" />
        <span className="text-xs text-white/70 truncate max-w-[14rem]">{a.title}</span>
        <span className="text-[10px] font-mono text-white/30 truncate max-w-[10rem]">{a.artist}</span>
      </button>
    ))}
  </div>
);

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="text-sm font-mono text-white/40">{children}</p>;

export const CrateDiggerView: React.FC = () => {
  const api = usePluginAPI();
  const library = useLibrary();
  const server = useServer();
  const { state: audioState } = useAudio();
  const { hasNavidrome, hasSpotify, spotify, isLoadingAlbums } = library;
  const week = useMemo(() => isoWeek(new Date()), []);

  const [stored, setStored] = useState<StoredCrate | null>(() => {
    const s = api.storage.get<StoredCrate>(STORE_KEY);
    return s && s.week === week.key && s.sections ? s : null;
  });
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const buildId = useRef(0);

  const ready = !server.state.isConnecting && spotify.status !== 'checking' && !isLoadingAlbums;
  const subsonic = server.api;

  const persist = useCallback((next: StoredCrate) => {
    api.storage.set(STORE_KEY, next);
    setStored(next);
  }, [api.storage]);

  const build = useCallback(async (roll: number) => {
    const id = ++buildId.current;
    setBuilding(true);
    setError(null);
    const seed = crateSeed(week.key, roll);
    try {
      const stats = hasNavidrome && subsonic ? await navidromeStats(subsonic) : { songs: [], albums: [] };
      const nav = navidromeSections(stats.songs, stats.albums, Date.now(), seed);
      let sp: CrateSections['spotify'] = null;
      if (hasSpotify) {
        try {
          const recent = await spotifyRecentAlbumIds(tauriSpotifyCall);
          const rng = mulberry32(seed ^ 0x4);
          const albums = staleSpotifyAlbums(library.albums, recent, rng);
          const lists = await Promise.all(albums.map(a => library.getAlbum(a.id).then(d => d.tracks).catch(() => [] as Track[])));
          sp = { albums, tracks: lists.flatMap(ts => pickFromAlbum(ts, rng)) };
        } catch {
          sp = null; // recent plays unavailable: the section is skipped
        }
      }
      if (id !== buildId.current) return;
      persist({ week: week.key, roll, builtWith: { navidrome: hasNavidrome, spotify: sp !== null }, sections: { ...nav, spotify: sp } });
    } catch (e) {
      if (id === buildId.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === buildId.current) setBuilding(false);
    }
  }, [week.key, hasNavidrome, hasSpotify, subsonic, library, persist]);

  // Build once the sources are known: no crate for this week yet, or one built
  // before a source that is now connected was available.
  useEffect(() => {
    if (!ready || building) return;
    if (!hasNavidrome && !hasSpotify) return;
    const stale = !stored
      || (hasNavidrome && !stored.builtWith.navidrome)
      || (hasSpotify && !stored.builtWith.spotify && !stored.sections.spotify);
    if (stale && !error) build(stored?.roll ?? 0);
  }, [ready, hasNavidrome, hasSpotify]); // eslint-disable-line react-hooks/exhaustive-deps

  const sections = stored?.sections;
  const crate = useMemo(() => (sections ? crateOf(sections) : []), [sections]);
  const navidromeIds = useMemo(() => crate.filter(t => sourceOfId(t.id) === 'navidrome').map(t => t.id), [crate]);
  const currentId = audioState.currentTrack?.id;

  const playFrom = useCallback((t: Track) => api.audio.playTrack(t, crate.some(c => c.id === t.id) ? crate : [t]), [api.audio, crate]);
  const playCrate = () => { if (crate.length) api.audio.playTrack(crate[0], crate); };
  const onAlbum = api.nav.navigateToAlbum;

  const reroll = () => build((stored?.roll ?? 0) + 1);

  const savePlaylist = async () => {
    if (!stored || navidromeIds.length === 0 || saving) return;
    setSaving(true);
    try {
      const name = `Crate Digger · ${week.key}${stored.roll ? ` · ${stored.roll + 1}` : ''}`;
      const pl = await server.createPlaylist(name);
      if (!pl) throw new Error('create failed');
      await server.addToPlaylist(pl.id, navidromeIds);
      persist({ ...stored, savedPlaylistId: pl.id });
      api.ui.toast(`Saved "${name}" to Navidrome`);
    } catch {
      api.ui.toast("Couldn't save the playlist to Navidrome");
    } finally {
      setSaving(false);
    }
  };

  const spotifyCount = crate.length - navidromeIds.length;
  const header = (
    <header className="mb-12 flex items-end justify-between gap-8 select-none">
      <div className="min-w-0">
        <p className={`mb-3 ${crumb}`}>Crate Digger · {week.key}{stored?.roll ? ` · reroll ${stored.roll}` : ''}</p>
        <h1 className="text-7xl tracking-tight text-white mb-2" style={serif}>This week's crate</h1>
        <p className="text-white/50 text-sm font-mono">Deep cuts from your own library. A new crate every Monday.</p>
      </div>
      {crate.length > 0 && (
        <div className="flex flex-col items-end gap-2 flex-shrink-0">
          <div className="flex items-center gap-3">
            <button onClick={playCrate} className="flex items-center gap-2 rounded-full bg-purple-500/90 px-5 py-2 text-sm font-medium text-white hover:bg-purple-500 transition-colors">
              <Play size={14} weight="fill" /> Play crate
            </button>
            <button
              onClick={savePlaylist}
              disabled={!hasNavidrome || navidromeIds.length === 0 || saving || !!stored?.savedPlaylistId}
              className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm text-white/80 hover:border-purple-400/50 hover:text-white disabled:opacity-40 disabled:hover:border-white/15 transition-colors"
            >
              <PlaylistIcon size={14} /> {stored?.savedPlaylistId ? 'Saved' : saving ? 'Saving' : 'Save as playlist'}
            </button>
            <button onClick={reroll} disabled={building} className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-white/30 hover:text-white/70 disabled:opacity-40 transition-colors">
              <ArrowsClockwise size={12} weight="bold" /> Reroll
            </button>
          </div>
          <p className="text-[10px] font-mono text-white/30">
            Playlist saves to Navidrome only: {navidromeIds.length} of {crate.length} tracks{spotifyCount > 0 ? `, the ${spotifyCount} from Spotify stay out` : ''}.
          </p>
        </div>
      )}
    </header>
  );

  if (!hasNavidrome && !hasSpotify) {
    return (
      <div className="animate-fade-in pb-40">
        {header}
        <p className="text-3xl font-light tracking-tight text-white/70 max-w-xl">
          {ready ? 'Connect Navidrome or Spotify in Settings and this page digs a crate of deep cuts from your library each week.' : 'Checking your sources'}
        </p>
      </div>
    );
  }

  if (!sections) {
    return (
      <div className="animate-fade-in pb-40">
        {header}
        {error ? (
          <Empty>Couldn't read your play counts. <button onClick={() => build(0)} className="text-purple-300 hover:text-purple-200 transition-colors">Try again</button></Empty>
        ) : <p className={crumb}>Digging through your library</p>}
      </div>
    );
  }

  let n = 0;
  return (
    <div className="animate-fade-in pb-40">
      {header}
      <div className="space-y-16">
        <section>
          <SectionHeader index={++n} title="The crate" sub={`${crate.length} tracks`} />
          {crate.length === 0 ? <Empty>Nothing to dig up yet: play some albums and come back.</Empty> : (
            <>
              {crate.length < CRATE_MIN && <p className="mb-4 text-[11px] text-white/30">A thin crate this week: the library has few deep cuts by these rules.</p>}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-6">
                {crate.map((t, i) => <Row key={t.id} track={t} rank={i + 1} isCurrent={t.id === currentId} onPlay={playFrom} onAlbum={onAlbum} />)}
              </div>
            </>
          )}
        </section>

        {hasNavidrome && (
          <>
            <section>
              <SectionHeader index={++n} title="Never played" sub="Unplayed tracks on albums you play" />
              {sections.neverPlayed.length ? sections.neverPlayed.map(t => <Row key={t.id} track={t} isCurrent={t.id === currentId} onPlay={playFrom} onAlbum={onAlbum} />)
                : <Empty>Every track on the albums you play has been played. Impressive.</Empty>}
            </section>
            <section>
              <SectionHeader index={++n} title="Added and forgotten" sub="On the server 60+ days, barely played" />
              {sections.forgotten.albums.length ? (
                <>
                  <AlbumChips albums={sections.forgotten.albums} onAlbum={onAlbum} />
                  {sections.forgotten.tracks.map(t => <Row key={t.id} track={t} isCurrent={t.id === currentId} onPlay={playFrom} onAlbum={onAlbum} />)}
                </>
              ) : <Empty>No forgotten albums: everything older than two months has had a spin.</Empty>}
            </section>
            <section>
              <SectionHeader index={++n} title="B-sides" sub="Least-played album tracks of your most-played artists" />
              {sections.bSides.tracks.length ? (
                <>
                  <p className="mb-4 text-[11px] font-mono text-white/30 truncate">{sections.bSides.artists.join(' · ')}</p>
                  {sections.bSides.tracks.map(t => <Row key={t.id} track={t} isCurrent={t.id === currentId} onPlay={playFrom} onAlbum={onAlbum} />)}
                </>
              ) : <Empty>No play history to rank artists by yet.</Empty>}
            </section>
          </>
        )}

        {sections.spotify && (
          <section>
            <SectionHeader index={++n} title="Saved, not lately" sub="Spotify albums outside your last 50 plays" />
            {sections.spotify.albums.length ? (
              <>
                <AlbumChips albums={sections.spotify.albums} onAlbum={onAlbum} />
                {sections.spotify.tracks.map(t => <Row key={t.id} track={t} isCurrent={t.id === currentId} onPlay={playFrom} onAlbum={onAlbum} />)}
              </>
            ) : <Empty>Every saved Spotify album turned up in your recent plays.</Empty>}
          </section>
        )}
      </div>
    </div>
  );
};

export default CrateDiggerView;
