import React, { useEffect, useMemo, useState } from 'react';
import { CircleNotch, HardDrives, ArrowClockwise, SlidersHorizontal, CaretUp, CaretDown, Eye, EyeSlash, X } from '@phosphor-icons/react';
import { useLibrary } from '../context/LibraryContext';
import { useServer } from '../context/ServerContext';
import { useAudio } from '../context/AudioContext';
import { tauriSpotifyCall } from '../services/library/spotifyCall';
import { sourcesLabel } from '../services/library/library';
import {
  Shelves, ShelfId, FETCHED_SHELVES, SHELF_SIZE, cacheKey, getCached, isStale, isRevalidating, missingShelves,
  revalidateShelves, shelvesFor, subscribeShelves,
} from '../services/discover';
import { SourceDot } from '../components/SourceDot';
import { ArtistImage } from '../components/ArtistImage';
import { ArtistLink, TrackArtists } from '../components/ArtistLink';
import { Album, Artist, Track } from '../types';
import { PLACEHOLDER_COVER } from '../utils/placeholders';
import { coverAt } from '../utils/imageSize';
import {
  HomeLayout, HeroSource, PinnedItem, ShelfStyle, TileSize, DEFAULT_HOME_LAYOUT, getHomeLayout, onHomeLayout, setHomeLayout,
  orderedShelves, visibleShelves, moveShelf, toggleShelf, isShelfHidden, shelfStyle, setShelfStyle, movePin, unpinItem,
} from '../services/homeLayout';
import { dayKey, dailyServerAlbum, groupByDecade, pickDecade, pickSpotlight, pinAsAlbum } from '../services/homePicks';

interface DiscoverViewProps {
  onNavigateToAlbum: (id: string) => void;
  onNavigateToArtist: (id: string) => void;
  onNavigateToPlaylist?: (id: string) => void;
  onPlayTrack: (track: Track, queue?: Track[]) => void;
  onContextMenu: (e: React.MouseEvent, item: any, type: string) => void;
  onOpenSettings?: () => void;
}

const SHELF_COPY: Record<ShelfId, { title: string; crumb: string }> = {
  pinned: { title: 'Pinned', crumb: 'Kept on Home by you' },
  jumpBackIn: { title: 'Jump back in', crumb: 'Recently played' },
  topArtists: { title: 'Your top artists', crumb: 'Last six months' },
  topTracks: { title: 'On repeat', crumb: 'Your top tracks, last four weeks' },
  newFromArtists: { title: 'New from your artists', crumb: 'Releases from artists you play and follow' },
  newReleases: { title: 'New releases', crumb: 'Fresh on Spotify' },
  heavyRotation: { title: 'Heavy rotation', crumb: 'Most played on your server' },
  recentlyAdded: { title: 'Recently added', crumb: 'Newest on your server' },
  randomPicks: { title: 'Pulled from the shelves', crumb: 'Random picks from your server' },
  recentlyLiked: { title: 'Recently liked', crumb: 'Your newest likes and stars' },
  spotlight: { title: 'Spotlight', crumb: 'One artist from your library, every day' },
  decadePick: { title: 'Decade pick', crumb: 'Albums from one decade of your library' },
};

const HERO_OPTIONS: { v: HeroSource; label: string }[] = [
  { v: 'new', label: 'New' }, { v: 'pinned', label: 'Pinned' }, { v: 'random', label: 'Random' }, { v: 'off', label: 'Off' },
];
const HERO_LABEL: Record<Exclude<HeroSource, 'off'>, string> = { new: 'New release', pinned: 'Pinned', random: 'From your shelves today' };

type Kind = 'album' | 'artist' | 'track';
const kindOf = (id: ShelfId): Kind =>
  id === 'topArtists' ? 'artist' : id === 'topTracks' || id === 'recentlyLiked' ? 'track' : 'album';

/** Tile widths in px per size (cover = width). */
const ALBUM_PX: Record<TileSize, number> = { large: 176, small: 128 };
const ARTIST_PX: Record<TileSize, number> = { large: 144, small: 112 };

interface Spacing { section: string; header: string; shelfHeader: string; gapX: string; gapY: string }
const DENSITY: Record<HomeLayout['density'], Spacing> = {
  comfortable: { section: 'space-y-14', header: 'mb-12', shelfHeader: 'mb-5', gapX: 'gap-x-5', gapY: 'gap-y-6' },
  compact: { section: 'space-y-8', header: 'mb-8', shelfHeader: 'mb-3', gapX: 'gap-x-3', gapY: 'gap-y-4' },
};

function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return 'Up late';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Session-cached shelves for the connected sources. Only `wanted` shelves are
 * fetched: everything wanted when the cache is stale, else just the wanted
 * shelves the cache lacks (one that was switched on).
 */
function useDiscoverShelves(wanted: ShelfId[]) {
  const { hasSpotify, hasNavidrome, artists } = useLibrary();
  const { api, state } = useServer();
  const key = cacheKey(hasSpotify, hasNavidrome ? state.serverUrl : null);
  const [shelves, setShelves] = useState<Partial<Shelves>>(() => getCached(key)?.shelves ?? {});
  const [loading, setLoading] = useState(false);

  const deps = useMemo(() => ({
    spotify: hasSpotify ? tauriSpotifyCall : null,
    navidrome: hasNavidrome ? api : null,
    followed: artists,
  }), [hasSpotify, hasNavidrome, api, artists]);
  const depsRef = React.useRef(deps);
  depsRef.current = deps;
  const wantedKey = wanted.join(',');
  const wantedRef = React.useRef(wanted);
  wantedRef.current = wanted;

  const run = React.useCallback((force: boolean) => {
    if (!depsRef.current.spotify && !depsRef.current.navidrome) return;
    const want = wantedRef.current;
    if (want.length === 0) return;
    const entry = getCached(key);
    let p: Promise<void>;
    if (force || isStale(entry)) p = revalidateShelves(key, depsRef.current, want, true);
    else {
      const miss = missingShelves(entry, want);
      if (miss.length === 0) return;
      p = revalidateShelves(key, depsRef.current, miss, false);
    }
    setLoading(true);
    p.finally(() => setLoading(isRevalidating(key)));
  }, [key]);

  useEffect(() => {
    setShelves(getCached(key)?.shelves ?? {});
    setLoading(isRevalidating(key));
    return subscribeShelves(key, (id, items) => setShelves(s => ({ ...s, [id]: items })));
  }, [key]);

  useEffect(() => { run(false); }, [run, wantedKey]);

  return { shelves, loading, refresh: () => run(true), hasSpotify, hasNavidrome };
}

// ─── Pieces ─────────────────────────────────────────────────────────

const ShelfHeader: React.FC<{ index: number; title: string; crumb: string; className: string }> = ({ index, title, crumb, className }) => (
  <div className={`${className} flex items-baseline gap-4`}>
    <span className="text-[10px] font-mono text-white/20 tabular-nums">{String(index).padStart(2, '0')}</span>
    <h2 className="text-2xl font-medium tracking-tight text-white">{title}</h2>
    <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-white/25 truncate">{crumb}</span>
  </div>
);

/** A horizontally scrolling shelf: one row of tiles, or two rows filled column by column. */
const Row: React.FC<{ rows?: 1 | 2; sp: Spacing; children: React.ReactNode }> = ({ rows = 1, sp, children }) => (
  rows === 2
    ? <div className={`grid grid-flow-col grid-rows-2 auto-cols-max ${sp.gapX} ${sp.gapY} overflow-x-auto no-scrollbar pb-2 -mx-1 px-1 snap-x`}>{children}</div>
    : <div className={`flex ${sp.gapX} overflow-x-auto no-scrollbar pb-2 -mx-1 px-1 snap-x`}>{children}</div>
);

const AlbumTile: React.FC<{
  album: Album;
  size?: TileSize;
  onOpen: (id: string) => void;
  onArtist: (id: string) => void;
  onContextMenu: DiscoverViewProps['onContextMenu'];
}> = React.memo(({ album, size = 'large', onOpen, onArtist, onContextMenu }) => {
  const px = ALBUM_PX[size];
  return (
    <div
      onClick={() => onOpen(album.id)}
      onContextMenu={(e) => onContextMenu(e, album, 'Album')}
      className="group flex-shrink-0 cursor-pointer snap-start"
      style={{ width: px }}
    >
      <div className="relative aspect-square overflow-hidden rounded-md bg-white/[0.04]">
        <img
          src={coverAt(album.cover, px) || PLACEHOLDER_COVER}
          alt={album.title}
          width={px} height={px}
          loading="lazy"
          decoding="async"
          className="absolute cover-zoom object-cover"
          onError={(e) => { (e.target as HTMLImageElement).src = PLACEHOLDER_COVER; }}
        />
        <div className="absolute inset-0 ring-1 ring-inset ring-white/5 rounded-md" />
      </div>
      <p className={`${size === 'small' ? 'mt-2 text-xs' : 'mt-3 text-sm'} font-medium text-white truncate group-hover:text-purple-300 transition-colors`}>{album.title}</p>
      <p className="mt-0.5 text-[11px] text-white/40 truncate flex items-center gap-1.5">
        <SourceDot source={album.source} alternates={album.alternates} className="shrink-0" />
        <ArtistLink artistName={album.artist} artistId={album.artistId} onNavigate={onArtist} />
        {album.year && <span className="font-mono text-white/20 shrink-0">{album.year}</span>}
      </p>
    </div>
  );
});

const ArtistTile: React.FC<{
  artist: Artist;
  size?: TileSize;
  onOpen: (id: string) => void;
  onContextMenu: DiscoverViewProps['onContextMenu'];
}> = React.memo(({ artist, size = 'large', onOpen, onContextMenu }) => {
  const px = ARTIST_PX[size];
  return (
    <button
      onClick={() => onOpen(artist.id)}
      onContextMenu={(e) => onContextMenu(e, artist, 'Artist')}
      className="group flex-shrink-0 text-center snap-start"
      style={{ width: px }}
    >
      <div className="aspect-square overflow-hidden rounded-full bg-white/[0.04] ring-1 ring-white/5">
        <ArtistImage
          artistName={artist.name}
          src={coverAt(artist.cover, px)}
          className="relative cover-zoom object-cover grayscale-[35%] group-hover:grayscale-0"
        />
      </div>
      <p className={`${size === 'small' ? 'mt-2 text-xs' : 'mt-3 text-sm'} font-medium text-white truncate group-hover:text-purple-300 transition-colors`}>{artist.name}</p>
      <p className="mt-0.5 text-[10px] font-mono uppercase tracking-wider text-white/25 truncate flex items-center justify-center gap-1.5">
        <SourceDot source={artist.source} alternates={artist.alternates} />
        {artist.genre || 'Artist'}
      </p>
    </button>
  );
});

const PlaylistTile: React.FC<{
  pin: PinnedItem;
  size?: TileSize;
  onOpen: (id: string) => void;
  onContextMenu: DiscoverViewProps['onContextMenu'];
}> = React.memo(({ pin, size = 'large', onOpen, onContextMenu }) => {
  const px = ALBUM_PX[size];
  return (
    <div
      onClick={() => onOpen(pin.id)}
      onContextMenu={(e) => onContextMenu(e, { id: pin.id, title: pin.title, cover: pin.cover, source: pin.source }, 'Playlist')}
      className="group flex-shrink-0 cursor-pointer snap-start"
      style={{ width: px }}
    >
      <div className="relative aspect-square overflow-hidden rounded-md bg-white/[0.04]">
        <img
          src={coverAt(pin.cover, px) || PLACEHOLDER_COVER}
          alt={pin.title}
          width={px} height={px}
          loading="lazy"
          decoding="async"
          className="absolute cover-zoom object-cover"
          onError={(e) => { (e.target as HTMLImageElement).src = PLACEHOLDER_COVER; }}
        />
        <div className="absolute inset-0 ring-1 ring-inset ring-white/5 rounded-md" />
      </div>
      <p className={`${size === 'small' ? 'mt-2 text-xs' : 'mt-3 text-sm'} font-medium text-white truncate group-hover:text-purple-300 transition-colors`}>{pin.title}</p>
      <p className="mt-0.5 text-[10px] font-mono uppercase tracking-wider text-white/25 truncate flex items-center gap-1.5">
        <SourceDot source={pin.source} className="shrink-0" />
        Playlist{pin.subtitle ? ` · ${pin.subtitle}` : ''}
      </p>
    </div>
  );
});

const TrackGrid: React.FC<{
  tracks: Track[];
  count: number;
  sp: Spacing;
  onPlay: (t: Track, q: Track[]) => void;
  onArtist: (id: string) => void;
  onAlbum: (id: string) => void;
  onContextMenu: DiscoverViewProps['onContextMenu'];
}> = ({ tracks, count, sp, onPlay, onArtist, onAlbum, onContextMenu }) => {
  const { state } = useAudio();
  const current = state.currentTrack?.id;
  return (
    <div className={`grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 ${sp.gapX} gap-y-1`}>
      {tracks.slice(0, count).map((t, i) => {
        const isCurrent = t.id === current;
        return (
          <div
            key={t.id}
            onClick={() => onPlay(t, tracks)}
            onContextMenu={(e) => onContextMenu(e, t, 'Track')}
            className={`group flex items-center gap-4 rounded-lg p-2 cursor-pointer transition-colors ${isCurrent ? 'bg-purple-500/10' : 'hover:bg-white/[0.05]'}`}
          >
            <span className={`w-5 text-right text-[10px] font-mono flex-shrink-0 ${isCurrent ? 'text-purple-300' : 'text-white/20'}`}>
              {String(i + 1).padStart(2, '0')}
            </span>
            <img
              src={coverAt(t.cover, 44) || PLACEHOLDER_COVER}
              alt=""
              width={44} height={44}
              loading="lazy"
              decoding="async"
              className="h-11 w-11 rounded object-cover flex-shrink-0 cursor-pointer"
              onClick={(e) => { if (t.albumId) { e.stopPropagation(); onAlbum(t.albumId); } }}
              onError={(e) => { (e.target as HTMLImageElement).src = PLACEHOLDER_COVER; }}
            />
            <div className="min-w-0 flex-1">
              <p className={`truncate text-sm flex items-center gap-2 ${isCurrent ? 'text-purple-300' : 'text-white'}`}>
                <span className="truncate">{t.title}</span>
                <SourceDot source={t.source} className="shrink-0" />
              </p>
              <p className="truncate text-xs text-white/40">
                <TrackArtists track={t} onNavigate={onArtist} />
                {t.album && <span className="text-white/25"> · {t.album}</span>}
              </p>
            </div>
            <span className="text-[10px] font-mono text-white/25 flex-shrink-0">{t.duration}</span>
          </div>
        );
      })}
    </div>
  );
};

const Skeleton: React.FC<{ kind: Kind; st: ShelfStyle; sp: Spacing }> = ({ kind, st, sp }) => {
  if (kind === 'track') {
    return (
      <div className={`grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 ${sp.gapX} gap-y-1 animate-pulse`}>
        {Array.from({ length: st.rows === 1 ? 6 : 12 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 p-2">
            <div className="w-5" />
            <div className="h-11 w-11 rounded bg-white/[0.05]" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-2/3 rounded bg-white/[0.05]" />
              <div className="h-2.5 w-1/3 rounded bg-white/[0.04]" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  const round = kind === 'artist';
  const px = round ? ARTIST_PX[st.size] : ALBUM_PX[st.size];
  return (
    <div className="animate-pulse">
    <Row rows={st.rows} sp={sp}>
      {Array.from({ length: 8 * st.rows }, (_, i) => (
        <div key={i} className="flex-shrink-0" style={{ width: px }}>
          <div className={`aspect-square bg-white/[0.05] ${round ? 'rounded-full' : 'rounded-md'}`} />
          <div className={`mt-3 h-3 w-3/4 rounded bg-white/[0.05] ${round ? 'mx-auto' : ''}`} />
          <div className={`mt-2 h-2.5 w-1/2 rounded bg-white/[0.04] ${round ? 'mx-auto' : ''}`} />
        </div>
      ))}
    </Row>
    </div>
  );
};

const Hero: React.FC<{ album: Album; label: string; onOpen: (id: string) => void; onArtist: (id: string) => void }> = ({ album, label, onOpen, onArtist }) => (
  <div
    onClick={() => onOpen(album.id)}
    className="group relative mb-14 flex cursor-pointer items-end gap-8 overflow-hidden rounded-2xl border border-white/5 bg-white/[0.02] p-6"
  >
    {/* Backdrop: the 64 px cover variant stretched over the card. Bilinear upscaling
        gives the soft wash the old blur-3xl filter did, without a per-frame blur. */}
    <img src={coverAt(album.cover, 16, 1)} alt="" aria-hidden decoding="async" className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20" />
    <img
      src={coverAt(album.cover, 192) || PLACEHOLDER_COVER}
      alt={album.title}
      width={192} height={192}
      decoding="async"
      className="relative h-48 w-48 flex-shrink-0 rounded-lg object-cover shadow-2xl transition-transform duration-500 group-hover:scale-[1.02]"
      onError={(e) => { (e.target as HTMLImageElement).src = PLACEHOLDER_COVER; }}
    />
    <div className="relative min-w-0 pb-2">
      <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-purple-300/80">{label}{album.year ? ` · ${album.year}` : ''}</span>
      <h2 className="mt-3 text-5xl font-light leading-[0.95] tracking-tight text-white line-clamp-2">{album.title}</h2>
      <p className="mt-3 flex items-center gap-2 text-sm text-white/60">
        <SourceDot source={album.source} alternates={album.alternates} />
        <ArtistLink artistName={album.artist} artistId={album.artistId} onNavigate={onArtist} />
        {album.trackCount > 0 && <span className="font-mono text-[10px] text-white/30">{album.trackCount} TRACKS</span>}
      </p>
    </div>
  </div>
);

/** Today's artist: photo and name on the left, their library albums as a row. */
const Spotlight: React.FC<{
  artist: Artist;
  albums: Album[];
  st: ShelfStyle;
  sp: Spacing;
  onArtist: (id: string) => void;
  onAlbum: (id: string) => void;
  onContextMenu: DiscoverViewProps['onContextMenu'];
}> = ({ artist, albums, st, sp, onArtist, onAlbum, onContextMenu }) => (
  <div className="flex items-start gap-8">
    <button
      onClick={() => onArtist(artist.id)}
      onContextMenu={(e) => onContextMenu(e, artist, 'Artist')}
      className="group w-44 flex-shrink-0 text-left"
    >
      <div className="aspect-square overflow-hidden rounded-full bg-white/[0.04] ring-1 ring-white/5">
        <ArtistImage artistName={artist.name} src={coverAt(artist.cover, 176)} className="relative cover-zoom object-cover" />
      </div>
      <p className="mt-4 text-[10px] font-mono uppercase tracking-[0.3em] text-purple-300/80">Today's artist</p>
      <p className="mt-1 text-3xl leading-tight text-white line-clamp-2 group-hover:text-purple-200 transition-colors" style={{ fontFamily: 'var(--font-serif)' }}>{artist.name}</p>
      <p className="mt-1 text-[10px] font-mono uppercase tracking-wider text-white/30 flex items-center gap-1.5">
        <SourceDot source={artist.source} alternates={artist.alternates} />
        {albums.length} in your library
      </p>
    </button>
    <div className="min-w-0 flex-1">
      <Row rows={st.rows} sp={sp}>
        {albums.slice(0, SHELF_SIZE).map(a => (
          <AlbumTile key={a.id} album={a} size={st.size} onOpen={onAlbum} onArtist={onArtist} onContextMenu={onContextMenu} />
        ))}
      </Row>
    </div>
  </div>
);

// ─── Customize ──────────────────────────────────────────────────────

/** A tiny mono segmented control. */
function Seg<T extends string | number>({ label, options, value, onChange }: {
  label?: string;
  options: { v: T; label: string; disabled?: boolean }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-wider">
      {label && <span className="text-white/20">{label}</span>}
      {options.map(o => (
        <button
          key={String(o.v)}
          disabled={o.disabled}
          onClick={() => onChange(o.v)}
          className={`px-1.5 py-0.5 rounded transition-colors disabled:opacity-20 ${value === o.v ? 'bg-purple-500/20 text-purple-200' : 'text-white/35 hover:text-white/80'}`}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

const ROWS_OPTS: { v: 1 | 2; label: string }[] = [{ v: 1, label: '1' }, { v: 2, label: '2' }];
const SIZE_OPTS: { v: TileSize; label: string }[] = [{ v: 'small', label: 'S' }, { v: 'large', label: 'L' }];
const ON_OFF: { v: 'on' | 'off'; label: string }[] = [{ v: 'on', label: 'On' }, { v: 'off', label: 'Off' }];

const CustomizePanel: React.FC<{
  available: ShelfId[];
  layout: HomeLayout;
  decades: number[];
  onDone: () => void;
}> = ({ available, layout, decades, onDone }) => {
  const list = orderedShelves(available, layout);
  const set = setHomeLayout;
  const btn = 'w-7 h-7 flex items-center justify-center rounded-lg text-white/40 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:hover:bg-transparent transition-colors';
  const smallBtn = 'w-5 h-5 flex items-center justify-center rounded text-white/30 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:hover:bg-transparent transition-colors';
  const line = 'flex items-center justify-between gap-4 py-2 border-b border-white/5';
  return (
    <div className="mb-12 max-w-2xl rounded-2xl border border-white/10 bg-white/[0.03] p-5 select-none">
      <div className="mb-4 flex items-center justify-between">
        <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-white/40">Customize home</span>
        <div className="flex items-center gap-4">
          <button onClick={() => set({ ...DEFAULT_HOME_LAYOUT, pins: layout.pins })} className="text-[10px] font-mono uppercase tracking-wider text-white/30 hover:text-white/70 transition-colors" title="Reset the layout (pins stay)">Reset</button>
          <button onClick={onDone} className="px-3 py-1 rounded-full bg-purple-500/20 border border-purple-400/40 text-[10px] font-mono uppercase tracking-wider text-white hover:bg-purple-500/30 transition-colors">Done</button>
        </div>
      </div>

      <div className={line}>
        <span className="text-sm text-white/80">Greeting</span>
        <Seg options={ON_OFF} value={layout.greeting ? 'on' : 'off'} onChange={v => set({ ...layout, greeting: v === 'on' })} />
      </div>
      <div className={line}>
        <span className="text-sm text-white/80">Sources line</span>
        <Seg options={ON_OFF} value={layout.sourcesLine ? 'on' : 'off'} onChange={v => set({ ...layout, sourcesLine: v === 'on' })} />
      </div>
      <div className={line}>
        <span className="text-sm text-white/80">Featured banner</span>
        <Seg options={HERO_OPTIONS} value={layout.heroSource} onChange={v => set({ ...layout, heroSource: v })} />
      </div>
      <div className={`${line} mb-2`}>
        <span className="text-sm text-white/80">Density</span>
        <Seg
          options={[{ v: 'compact', label: 'Compact' }, { v: 'comfortable', label: 'Comfortable' }]}
          value={layout.density}
          onChange={v => set({ ...layout, density: v })}
        />
      </div>

      <ul>
        {list.map((id, i) => {
          const hidden = isShelfHidden(layout, id);
          const kind = kindOf(id);
          const st = shelfStyle(layout, id, kind);
          return (
            <li key={id} className="py-2 border-b border-white/5 last:border-0">
              <div className="flex items-center gap-3">
                <span className="w-5 text-[10px] font-mono text-white/25">{String(i + 1).padStart(2, '0')}</span>
                <span className={`flex-1 truncate text-sm ${hidden ? 'text-white/30 line-through' : 'text-white/80'}`}>{SHELF_COPY[id].title}</span>
                {!hidden && (
                  <span className="flex items-center gap-3">
                    <Seg label="Rows" options={ROWS_OPTS} value={st.rows} onChange={v => set(setShelfStyle(layout, id, { rows: v }))} />
                    {kind !== 'track' && <Seg label="Size" options={SIZE_OPTS} value={st.size} onChange={v => set(setShelfStyle(layout, id, { size: v }))} />}
                  </span>
                )}
                <button className={btn} disabled={i === 0} onClick={() => set(moveShelf(available, layout, id, -1))} title="Move up"><CaretUp size={14} weight="bold" /></button>
                <button className={btn} disabled={i === list.length - 1} onClick={() => set(moveShelf(available, layout, id, 1))} title="Move down"><CaretDown size={14} weight="bold" /></button>
                <button className={btn} onClick={() => set(toggleShelf(layout, id))} title={hidden ? 'Show' : 'Hide'}>
                  {hidden ? <EyeSlash size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {id === 'decadePick' && !hidden && decades.length > 0 && (
                <div className="mt-1.5 pl-8 flex flex-wrap">
                  <Seg
                    label="Decade"
                    options={[{ v: 0, label: 'Daily' }, ...decades.map(d => ({ v: d, label: `${String(d).slice(2)}s` }))]}
                    value={layout.decade ?? 0}
                    onChange={v => set({ ...layout, decade: v === 0 ? null : v })}
                  />
                </div>
              )}
              {id === 'pinned' && layout.pins.length > 0 && (
                <ol className="mt-1.5 pl-8 space-y-0.5">
                  {layout.pins.map((p, j) => (
                    <li key={`${p.kind}:${p.id}`} className="flex items-center gap-2 text-xs text-white/50">
                      <span className="w-14 text-[9px] font-mono uppercase tracking-wider text-white/20">{p.kind}</span>
                      <span className="flex-1 truncate">{p.title}</span>
                      <button className={smallBtn} disabled={j === 0} onClick={() => set(movePin(layout, j, -1))} title="Move up"><CaretUp size={11} weight="bold" /></button>
                      <button className={smallBtn} disabled={j === layout.pins.length - 1} onClick={() => set(movePin(layout, j, 1))} title="Move down"><CaretDown size={11} weight="bold" /></button>
                      <button className={smallBtn} onClick={() => set(unpinItem(layout, p.kind, p.id))} title="Unpin"><X size={11} weight="bold" /></button>
                    </li>
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

// ─── View ───────────────────────────────────────────────────────────

export const DiscoverView: React.FC<DiscoverViewProps> = ({
  onNavigateToAlbum, onNavigateToArtist, onNavigateToPlaylist, onPlayTrack, onContextMenu, onOpenSettings,
}) => {
  const [layout, setLayout] = useState<HomeLayout>(getHomeLayout);
  useEffect(() => onHomeLayout(setLayout), []);
  const lib = useLibrary();
  const ids = shelvesFor(lib.hasSpotify, lib.hasNavidrome, layout.pins.length > 0);
  const shown = visibleShelves(ids, layout);
  // Fetch only what is on screen (plus the source of the "new" banner).
  const wanted = FETCHED_SHELVES.filter(id =>
    shown.includes(id) || (id === 'newFromArtists' && layout.heroSource === 'new' && ids.includes(id)));
  const { shelves, loading, refresh, hasSpotify, hasNavidrome } = useDiscoverShelves(wanted);
  const [customizing, setCustomizing] = useState(false);
  const sp = DENSITY[layout.density];
  const day = dayKey();

  // Locally derived shelves: no requests, recomputed when the library or the day changes.
  const showSpotlight = shown.includes('spotlight');
  const showDecade = shown.includes('decadePick');
  const spotlight = useMemo(
    () => (showSpotlight ? pickSpotlight(lib.artists, lib.albums, day) : null),
    [showSpotlight, lib.artists, lib.albums, day]);
  const decades = useMemo(
    () => (showDecade && customizing ? [...groupByDecade(lib.albums).keys()] : []),
    [showDecade, customizing, lib.albums]);
  const decade = useMemo(
    () => (showDecade ? pickDecade(lib.albums, day, layout.decade, SHELF_SIZE) : null),
    [showDecade, lib.albums, day, layout.decade]);
  const randomHero = useMemo(
    () => (layout.heroSource === 'random' ? dailyServerAlbum(lib.albums, day) : undefined),
    [layout.heroSource, lib.albums, day]);

  let hero: Album | undefined;
  if (layout.heroSource === 'new') hero = shelves.newFromArtists?.[0];
  else if (layout.heroSource === 'pinned') {
    const p = layout.pins.find(x => x.kind === 'album');
    hero = p && pinAsAlbum(p);
  } else if (layout.heroSource === 'random') hero = randomHero;
  const heroLabel = layout.heroSource === 'off' ? '' : HERO_LABEL[layout.heroSource];
  const heroFromNew = !!hero && layout.heroSource === 'new';

  const itemsOf = (id: ShelfId): unknown[] | undefined => {
    if (id === 'pinned') return layout.pins;
    // Library-derived shelves skeleton until the library snapshot arrives.
    if (id === 'spotlight') return spotlight ? spotlight.albums : (lib.albums.length ? [] : undefined);
    if (id === 'decadePick') return decade ? decade.albums : (lib.albums.length ? [] : undefined);
    return shelves[id as keyof Shelves] as unknown[] | undefined;
  };
  // A shelf shows while loading (skeleton) and when it has items; empty shelves hide.
  const visible = shown.filter(id => {
    const items = itemsOf(id);
    if (items === undefined) return true;
    return items.length > (id === 'newFromArtists' && heroFromNew ? 1 : 0); // its first item is the hero
  });

  const header = (
    <header className={`${sp.header} flex items-end justify-between select-none`}>
      <div>
        <p className="mb-3 text-[10px] font-mono uppercase tracking-[0.3em] text-white/30">
          {layout.greeting ? 'Home' : new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}
        </p>
        <h1 className="text-7xl font-medium tracking-tighter text-white mb-2">{layout.greeting ? greeting() : 'Home'}</h1>
        {(layout.sourcesLine || loading) && (
          <p className="text-white/50 text-sm tracking-wide font-mono flex items-center gap-3">
            {layout.sourcesLine && <span className="flex items-center gap-1.5"><HardDrives size={14} weight="light" /> {sourcesLabel(hasNavidrome, hasSpotify)}</span>}
            {loading && <CircleNotch size={12} weight="bold" className="animate-spin" />}
          </p>
        )}
      </div>
      {ids.length > 0 && (
        <div className="flex items-center gap-6">
        <button
          onClick={() => setCustomizing(c => !c)}
          className={`flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider transition-colors ${customizing ? 'text-white' : 'text-white/30 hover:text-white/70'}`}
        >
          <SlidersHorizontal size={12} weight="bold" /> Customize
        </button>
        <button
          onClick={refresh}
          disabled={loading}
          className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-white/30 hover:text-white/70 disabled:opacity-40 transition-colors"
        >
          <ArrowClockwise size={12} weight="bold" /> Refresh
        </button>
        </div>
      )}
    </header>
  );

  if (ids.length === 0) {
    return (
      <div className="animate-fade-in pb-40">
        {header}
        <div className="flex min-h-[40vh] flex-col items-start justify-center">
          <p className="text-3xl font-light tracking-tight text-white/70 max-w-xl">Connect Navidrome or Spotify and this page fills with what you play, who you love and what just came out.</p>
          {onOpenSettings && (
            <button onClick={onOpenSettings} className="mt-8 px-6 py-2 rounded-full border border-white/20 text-xs font-bold uppercase text-white/70 hover:bg-white hover:text-black transition-colors">
              Open settings
            </button>
          )}
        </div>
      </div>
    );
  }

  const openPlaylist = onNavigateToPlaylist ?? (() => {});

  return (
    <div className="animate-fade-in pb-40">
      {header}
      {customizing && <CustomizePanel available={ids} layout={layout} decades={decades} onDone={() => setCustomizing(false)} />}
      {hero && <Hero album={hero} label={heroLabel} onOpen={onNavigateToAlbum} onArtist={onNavigateToArtist} />}
      {visible.length === 0 && !loading && (
        <p className="text-white/40 text-sm font-mono">Nothing to show yet. Play something and come back.</p>
      )}
      <div className={sp.section}>
        {visible.map((id, i) => {
          const items = itemsOf(id);
          const kind = kindOf(id);
          const st = shelfStyle(layout, id, kind);
          let { title, crumb } = SHELF_COPY[id];
          if (id === 'decadePick' && decade) {
            title = `The ${decade.decade}s`;
            crumb = layout.decade === null ? 'From your library, a different decade every day' : 'From your library';
          }
          let body: React.ReactNode;
          if (items === undefined) body = <Skeleton kind={kind} st={st} sp={sp} />;
          else if (id === 'spotlight' && spotlight) {
            body = <Spotlight artist={spotlight.artist} albums={spotlight.albums} st={st} sp={sp} onArtist={onNavigateToArtist} onAlbum={onNavigateToAlbum} onContextMenu={onContextMenu} />;
          } else if (id === 'pinned') {
            body = (
              <Row rows={st.rows} sp={sp}>
                {layout.pins.map(p => {
                  const k = `${p.kind}:${p.id}`;
                  if (p.kind === 'album') return <AlbumTile key={k} album={pinAsAlbum(p)} size={st.size} onOpen={onNavigateToAlbum} onArtist={onNavigateToArtist} onContextMenu={onContextMenu} />;
                  if (p.kind === 'artist') {
                    const artist: Artist = { id: p.id, name: p.title, genre: p.subtitle ?? '', albumCount: 0, cover: p.cover ?? '', desc: '', source: p.source };
                    return <ArtistTile key={k} artist={artist} size={st.size} onOpen={onNavigateToArtist} onContextMenu={onContextMenu} />;
                  }
                  return <PlaylistTile key={k} pin={p} size={st.size} onOpen={openPlaylist} onContextMenu={onContextMenu} />;
                })}
              </Row>
            );
          } else if (kind === 'artist') {
            body = <Row rows={st.rows} sp={sp}>{(items as Artist[]).map(a => <ArtistTile key={a.id} artist={a} size={st.size} onOpen={onNavigateToArtist} onContextMenu={onContextMenu} />)}</Row>;
          } else if (kind === 'track') {
            body = <TrackGrid tracks={items as Track[]} count={st.rows === 1 ? 6 : 12} sp={sp} onPlay={onPlayTrack} onArtist={onNavigateToArtist} onAlbum={onNavigateToAlbum} onContextMenu={onContextMenu} />;
          } else {
            const albums = id === 'newFromArtists' && heroFromNew ? (items as Album[]).slice(1) : (items as Album[]);
            body = (
              <Row rows={st.rows} sp={sp}>
                {albums.map(a => (
                  <AlbumTile key={a.id} album={a} size={st.size} onOpen={onNavigateToAlbum} onArtist={onNavigateToArtist} onContextMenu={onContextMenu} />
                ))}
              </Row>
            );
          }
          return (
            <section key={id}>
              <ShelfHeader index={i + 1} title={title} crumb={crumb} className={sp.shelfHeader} />
              {body}
            </section>
          );
        })}
      </div>
    </div>
  );
};

export default DiscoverView;
