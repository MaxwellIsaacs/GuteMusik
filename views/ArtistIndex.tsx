import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CircleNotch, HardDrives } from '@phosphor-icons/react';
import { ChromeIcon } from '../components/ChromeIcon';
import { SourceDot } from '../components/SourceDot';
import { FilterBar, OptionPill } from '../components/FilterBar';
import { DockColumn, TemporalDock } from '../components/TemporalDock';
import { sourcesLabel } from '../services/library/library';
import { COLLECTION_GAP, COLLECTION_GROUP_MB, COLLECTION_HEADING_H, COLLECTION_TILE } from '../utils/collectionGrid';
import { sourcePhoto } from '../components/ArtistImage';
import { useLibrary } from '../context/LibraryContext';
import { ARTIST_PLACEHOLDER, useArtistImage } from '../hooks/useArtistImage';
import { Artist, Track } from '../types';
import { coverAt } from '../utils/imageSize';
import { releaseSection } from '../services/library/releaseType';
import {
    albumCountLabel, artistInitials, buildRows, columnsFor, filterArtists, headerRowOf, INDEX_LETTERS, indexLetter,
    IndexFilter, IndexSort, layoutRows, letterAt, sectionsOf, sortArtists, visibleRange,
} from '../services/library/artistIndex';

// policy: tile geometry is Collection's grid (utils/collectionGrid): tiles at
// least COLLECTION_TILE wide, COLLECTION_GAP between them, kept square so every
// row has the same height and can be windowed. Letter sections space like
// Collection's year groups: a 64 px heading, then mb-8 after the grid.
const MIN_TILE = COLLECTION_TILE;
const GAP = COLLECTION_GAP;
const HEADER_H = COLLECTION_HEADING_H;
const SECTION_GAP = COLLECTION_GROUP_MB - COLLECTION_GAP; // last tile row already carries one gap
// policy: render rows within one viewport-ish band above/below, so fast scrolls don't show blanks
// but offscreen tiles never mount (and never start a photo lookup).
const BUFFER_PX = 600;
// policy: photo variant requested for a tile (coverAt picks the source's nearest size at the DPR).
const PHOTO_PX = COLLECTION_TILE;

interface ArtistIndexProps {
    onSelectArtist: (id: string | undefined) => void;
    onPlayTrack?: (track: Track, queue?: Track[]) => void;
    onContextMenu?: (e: React.MouseEvent, item: any, type: string) => void;
    onToast: (m: string) => void;
}

/** Nearest scrolling ancestor (the app's view container), or null for the window. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
    for (let p = el?.parentElement; p; p = p.parentElement) {
        const oy = getComputedStyle(p).overflowY;
        if (oy === 'auto' || oy === 'scroll') return p;
    }
    return null;
}

// ── Portrait: source photo, else the cached name lookup, else initials ──────────
const ArtistPortrait: React.FC<{ artist: Artist }> = ({ artist }) => {
    const photo = sourcePhoto(artist.cover);
    const [photoFailed, setPhotoFailed] = useState(false);
    const [lookupFailed, setLookupFailed] = useState(false);
    useEffect(() => { setPhotoFailed(false); setLookupFailed(false); }, [artist.id, photo]);
    const usePhoto = !!photo && !photoFailed;
    // Only mounted (on-screen) tiles get here, so only they start a lookup; results are cached by the hook.
    const { imageUrl } = useArtistImage(usePhoto ? undefined : artist.name);
    const lookup = !lookupFailed && imageUrl !== ARTIST_PLACEHOLDER ? sourcePhoto(imageUrl) : undefined;
    const src = usePhoto ? coverAt(photo, PHOTO_PX) : lookup;

    return (
        <>
            <div className="absolute inset-0 flex items-center justify-center bg-[#141414]" aria-hidden>
                <span className="font-serif font-light text-5xl text-white/20 select-none">{artistInitials(artist.name)}</span>
            </div>
            {src && (
                <img
                    key={src}
                    src={src}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={() => (usePhoto ? setPhotoFailed(true) : setLookupFailed(true))}
                    className="absolute cover-zoom object-cover"
                />
            )}
        </>
    );
};

// ── Tile ───────────────────────────────────────────────────────────────────────
interface TileProps {
    artist: Artist;
    width: number;
    onOpen: (id: string) => void;
    onPlay?: (artist: Artist) => void;
    onContextMenu?: (e: React.MouseEvent, item: any, type: string) => void;
}

// Same treatment as Collection's AlbumCard: square cover, metadata and play
// overlaid on hover, zoom via `.cover-zoom`, contained so hover stays cheap.
const ArtistTile = memo<TileProps>(({ artist, width, onOpen, onPlay, onContextMenu }) => {
    const albums = albumCountLabel(artist.albumCount);
    return (
        <div
            className="relative group overflow-hidden cursor-pointer select-none"
            style={{ width, height: width, contain: 'strict' }}
            onClick={() => onOpen(artist.id)}
            onContextMenu={onContextMenu ? (e) => onContextMenu(e, artist, 'Artist') : undefined}
        >
            <ArtistPortrait artist={artist} />
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
            <div className="absolute inset-0 flex flex-col justify-end p-3 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                <div className="transform translate-y-2 group-hover:translate-y-0 transition-transform duration-200">
                    <h3 className="font-semibold text-white leading-tight line-clamp-2 text-sm">{artist.name}</h3>
                    <p className="text-white/60 text-[10px] truncate mt-0.5 flex items-center gap-1.5">
                        <SourceDot source={artist.source} alternates={artist.alternates} className="shrink-0" />
                        {albums && <span className="font-mono">{albums}</span>}
                    </p>
                </div>
            </div>
            {onPlay && (
                <button
                    onClick={(e) => { e.stopPropagation(); onPlay(artist); }}
                    aria-label={`Play ${artist.name}`}
                    className="absolute top-2 right-2 w-8 h-8 flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200"
                >
                    <ChromeIcon name="play" size={12} />
                </button>
            )}
        </div>
    );
});
ArtistTile.displayName = 'ArtistTile';

// ── Index ──────────────────────────────────────────────────────────────────────
export const ArtistIndex: React.FC<ArtistIndexProps> = ({ onSelectArtist, onPlayTrack, onContextMenu, onToast }) => {
    const { artists, isLoadingArtists, hasNavidrome, hasSpotify, getArtist, getAlbum } = useLibrary();
    const [filter, setFilter] = useState<IndexFilter>('all');
    const [sort, setSort] = useState<IndexSort>('az');
    const rootRef = useRef<HTMLDivElement>(null);
    const headerRef = useRef<HTMLElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const scrollElRef = useRef<HTMLElement | null>(null);
    const [width, setWidth] = useState(0);

    // Source chips only make sense with both connected; drop a stale filter otherwise.
    const bothSources = hasNavidrome && hasSpotify;
    const activeFilter: IndexFilter = bothSources ? filter : 'all';
    const sorted = useMemo(() => sortArtists(filterArtists(artists, activeFilter), sort), [artists, activeFilter, sort]);
    const letters = useMemo(() => new Set(sorted.map(a => indexLetter(a.name))), [sorted]);

    const columns = columnsFor(width, MIN_TILE, GAP);
    const tileW = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : MIN_TILE;
    const rowH = tileW + GAP;
    const rows = useMemo(() => buildRows(sorted, sort, columns), [sorted, sort, columns]);
    const layout = useMemo(() => layoutRows(rows, rowH, HEADER_H, SECTION_GAP), [rows, rowH]);
    const sections = useMemo(() => sectionsOf(rows, layout), [rows, layout]);
    const railLetters = useMemo(() => INDEX_LETTERS.filter(l => letters.has(l)), [letters]);

    // Container width (columns) from a ResizeObserver; measured before first paint.
    useLayoutEffect(() => {
        const el = listRef.current;
        if (!el) return;
        scrollElRef.current = scrollParent(rootRef.current);
        setWidth(el.clientWidth);
        const ro = new ResizeObserver(entries => {
            const w = Math.round(entries[0].contentRect.width);
            setWidth(prev => (prev === w ? prev : w));
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [sorted.length > 0]);

    // Window + active letter from the scroll position. State only changes when
    // the rendered range or the letter does, so scrolling doesn't re-render tiles.
    const [win, setWin] = useState<{ start: number; end: number; letter: string | null }>({ start: 0, end: 0, letter: null });
    useLayoutEffect(() => {
        if (!scrollElRef.current) scrollElRef.current = scrollParent(rootRef.current);
        const scrollEl = scrollElRef.current;
        let raf: number | null = null;
        const update = () => {
            raf = null;
            const listEl = listRef.current;
            if (!listEl) return;
            const viewTop = scrollEl ? scrollEl.getBoundingClientRect().top : 0;
            const viewH = scrollEl?.clientHeight ?? window.innerHeight;
            const offset = viewTop - listEl.getBoundingClientRect().top;
            const { start, end } = visibleRange(layout, offset, viewH, BUFFER_PX);
            const stickyH = headerRef.current?.offsetHeight ?? 0;
            const letter = sort === 'az' ? letterAt(rows, layout, offset + stickyH + 1) : null;
            setWin(w => (w.start === start && w.end === end && w.letter === letter ? w : { start, end, letter }));
        };
        const schedule = () => { if (raf === null) raf = requestAnimationFrame(update); };
        update();
        const target: EventTarget = scrollEl ?? window;
        target.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('resize', schedule);
        return () => {
            if (raf !== null) cancelAnimationFrame(raf);
            target.removeEventListener('scroll', schedule);
            window.removeEventListener('resize', schedule);
        };
    }, [layout, rows, sort]);

    const jumpTo = useCallback((letter: string) => {
        const i = headerRowOf(rows, letter);
        const listEl = listRef.current;
        if (i < 0 || !listEl) return;
        const scrollEl = scrollElRef.current;
        const viewTop = scrollEl ? scrollEl.getBoundingClientRect().top : 0;
        const listTop = listEl.getBoundingClientRect().top - viewTop;
        const stickyH = headerRef.current?.offsetHeight ?? 0;
        const delta = listTop + layout.tops[i] - stickyH;
        if (scrollEl) scrollEl.scrollTo({ top: scrollEl.scrollTop + delta, behavior: 'smooth' });
        else window.scrollBy({ top: delta, behavior: 'smooth' });
    }, [rows, layout]);

    const openArtist = useCallback((id: string) => onSelectArtist(id), [onSelectArtist]);

    // Play: the artist's largest own release (the old hover preview's "top tracks" source).
    const playingRef = useRef<string | null>(null);
    const playArtist = useCallback(async (artist: Artist) => {
        if (!onPlayTrack || playingRef.current === artist.id) return;
        playingRef.current = artist.id;
        try {
            const { albums } = await getArtist(artist.id);
            const own = albums.filter(a => releaseSection(a) !== 'appears_on');
            const pick = (own.length ? own : albums).slice().sort((a, b) => b.trackCount - a.trackCount)[0];
            if (!pick) { onToast(`No tracks for ${artist.name}`); return; }
            const { tracks } = await getAlbum(pick.id);
            if (tracks.length === 0) { onToast(`No tracks for ${artist.name}`); return; }
            onPlayTrack(tracks[0], tracks);
            onToast(`Playing ${artist.name}`);
        } catch (err) {
            console.error('Failed to play artist:', err);
            onToast('Failed to play artist');
        } finally {
            playingRef.current = null;
        }
    }, [getArtist, getAlbum, onPlayTrack, onToast]);

    if (isLoadingArtists && artists.length === 0) {
        return (
            <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
                <CircleNotch size={48} weight="light" className="text-white/40 animate-spin mb-4" />
                <p className="text-white/40 text-sm">Loading artists...</p>
            </div>
        );
    }

    const showRail = sort === 'az' && sorted.length > 0;
    const sourceName = activeFilter === 'navidrome' ? 'Navidrome' : activeFilter === 'spotify' ? 'Spotify' : '';
    const toggleSource = (src: 'navidrome' | 'spotify') => setFilter(activeFilter === src ? 'all' : src);
    // Letter headings: one box per on-screen section spanning header to last
    // row, so the sticky heading rides over its section like Collection's years.
    const shownSections = sections.filter(sec => sec.header < win.end && sec.end > win.start);

    return (
        <div ref={rootRef} className="animate-fade-in pb-40">
            <header ref={headerRef} className="flex items-end justify-between mb-8 sticky top-0 z-20 py-4 select-none sticky-scrim">
                <div>
                    <h1 className="text-7xl font-medium tracking-tighter text-white mb-2">Artists</h1>
                    <p className="text-white/50 text-sm tracking-wide font-mono flex items-center gap-3">
                        <span className="flex items-center gap-1.5"><HardDrives size={14} weight="light"/> {sourcesLabel(hasNavidrome, hasSpotify)}</span>
                        <span className="w-1 h-1 rounded-full bg-white/30"></span>
                        <span>{sorted.length} {sorted.length === 1 ? 'ARTIST' : 'ARTISTS'}</span>
                        {sourceName && (
                            <>
                                <span className="w-1 h-1 rounded-full bg-white/30"></span>
                                <span className="text-purple-400">{sourceName}</span>
                            </>
                        )}
                        {sort === 'albums' && (
                            <>
                                <span className="w-1 h-1 rounded-full bg-white/30"></span>
                                <button onClick={() => setSort('az')} className="text-purple-400 hover:text-purple-300">
                                    Most albums ✕
                                </button>
                            </>
                        )}
                        {isLoadingArtists && <CircleNotch size={12} weight="bold" className="animate-spin ml-2" />}
                    </p>
                </div>
                <FilterBar
                    allActive={activeFilter === 'all'}
                    onAll={() => setFilter('all')}
                    filterActive={activeFilter !== 'all' || sort === 'az'}
                    filterLabel={sourceName || 'Filter'}
                    options={(close) => (
                        <>
                            {bothSources && (
                                <>
                                    <OptionPill active={activeFilter === 'navidrome'} onClick={() => { toggleSource('navidrome'); close(); }}>
                                        Navidrome
                                    </OptionPill>
                                    <OptionPill active={activeFilter === 'spotify'} onClick={() => { toggleSource('spotify'); close(); }}>
                                        Spotify
                                    </OptionPill>
                                </>
                            )}
                            <OptionPill active={sort === 'az'} onClick={() => { setSort(sort === 'az' ? 'albums' : 'az'); close(); }}>
                                A–Z
                            </OptionPill>
                            <OptionPill active={sort === 'albums'} onClick={() => { setSort(sort === 'albums' ? 'az' : 'albums'); close(); }}>
                                Most albums
                            </OptionPill>
                        </>
                    )}
                />
            </header>

            {sorted.length === 0 ? (
                <div className="flex flex-col items-center justify-center min-h-[40vh]">
                    <p className="text-white/40 text-sm">No artists found.</p>
                </div>
            ) : (
                <div className="flex">
                    <div ref={listRef} className="flex-1 min-w-0 relative" style={{ height: layout.total }}>
                        {width > 0 && shownSections.map(sec => (
                            <div
                                key={`h:${sec.letter}`}
                                className="absolute left-0 right-0 pointer-events-none"
                                style={{ top: sec.top, height: sec.bottom - sec.top }}
                            >
                                <div className="sticky top-28 z-10 mb-4">
                                    <span className="text-4xl font-light text-white/20">{sec.letter}</span>
                                </div>
                            </div>
                        ))}
                        {width > 0 && rows.slice(win.start, win.end).map((row, k) => {
                            if (row.kind === 'header') return null;
                            const top = layout.tops[win.start + k];
                            return (
                                <div
                                    key={`r:${row.items[0].id}`}
                                    className="absolute left-0 right-0 flex"
                                    style={{ top, height: rowH, columnGap: GAP }}
                                >
                                    {row.items.map(a => (
                                        <ArtistTile
                                            key={a.id}
                                            artist={a}
                                            width={tileW}
                                            onOpen={openArtist}
                                            onPlay={onPlayTrack ? playArtist : undefined}
                                            onContextMenu={onContextMenu}
                                        />
                                    ))}
                                </div>
                            );
                        })}
                    </div>
                    {showRail && (
                        <DockColumn>
                            <TemporalDock items={railLetters} active={win.letter} onItemClick={jumpTo} label="Jump to letter" />
                        </DockColumn>
                    )}
                </div>
            )}
        </div>
    );
};

export default ArtistIndex;
