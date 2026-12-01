import React, { useEffect, useState, useMemo, useRef } from 'react';
import { CircleNotch, CloudSlash } from '@phosphor-icons/react';
import { ChromeIcon } from '../components/ChromeIcon';
import { useLibrary } from '../context/LibraryContext';
import { useAudio } from '../context/AudioContext';
import { Artist, Album, Track } from '../types';
import { ArtistImage } from '../components/ArtistImage';
import { ArtistLink, TrackArtists } from '../components/ArtistLink';
import { useArtistInfo } from '../hooks/useArtistInfo';
import { SourceBadge } from '../components/SourceBadge';
import { PLACEHOLDER_COVER } from '../utils/placeholders';
import { coverAt } from '../utils/imageSize';
import { useArtistTopTracks, TOP_TRACKS_MAX } from '../hooks/useArtistTopTracks';
import { ArtistIndex } from './ArtistIndex';

import { SourceDot } from '../components/SourceDot';
import { sourceOfId } from '../services/library/ids';
import { RELEASE_SECTIONS, releaseSection } from '../services/library/releaseType';
import {
    artistCrumb, artistSources, AVAILABILITY_LABEL, AVAILABILITY_ORDER, Availability, filterAlbumsByAvailability,
    filterTracksByAvailability, hasOtherCredits, kindCounts, releaseKind, ReleaseKind, RELEASE_KIND_LABEL,
} from '../services/library/artistPage';

/** Filter and kind pills share the album page's pill style. */
const pillClass = (active: boolean) =>
    `px-4 py-1.5 rounded-full border text-[11px] uppercase tracking-[0.18em] transition-colors duration-300 ${
        active
            ? 'border-purple-400/50 text-purple-300 bg-purple-500/10'
            : 'border-white/15 text-white/50 hover:border-purple-400/60 hover:text-white'
    }`;

/** The artist's own releases (Albums, Singles & EPs); Appears On stays out of play-all, counts and previews. */
const ownReleases = (albums: Album[]) => albums.filter(a => releaseSection(a) !== 'appears_on');

// ═══════════════════════════════════════════════════════════════════════════════
// Inline Album Card — horizontal filmstrip item (detail page)
// ═══════════════════════════════════════════════════════════════════════════════
interface AlbumCardProps {
    album: Album;
    artistName: string;
    isPlaying: boolean;
    onPlay: () => void;
    onSelect: () => void;
    isExpanded: boolean;
    onToggle: () => void;
    tracks: Track[];
    isLoadingTracks: boolean;
    onPlayTrack?: (track: Track, queue?: Track[]) => void;
    currentTrackId?: string;
}

const AlbumCard: React.FC<AlbumCardProps> = ({
    album, artistName, isPlaying, onPlay, onSelect, isExpanded, onToggle, tracks, isLoadingTracks, onPlayTrack, currentTrackId
}) => {
    // Release kind comes from the source (releaseSection); the per-card
    // MusicBrainz -> Discogs -> Last.fm -> TheAudioDB chain was 50+ chained
    // requests per artist page just to print "EP"/"Single".
    const section = releaseSection(album);
    const releaseLabel = section === 'singles' ? (album.releaseType === 'ep' ? 'EP' : 'Single') : album.releaseType === 'compilation' ? 'Compilation' : null;

    return (
        <div className="group">
            {/* Cover */}
            <div
                className="relative cursor-pointer overflow-hidden aspect-square w-full"
                onClick={onSelect}
                onContextMenu={(e) => { e.preventDefault(); onToggle(); }}
            >
                <img
                    src={coverAt(album.cover, 220)}
                    alt={album.title}
                    loading="lazy"
                    decoding="async"
                    className="relative cover-zoom cover-zoom-sm object-cover"
                    onError={(e) => { (e.target as HTMLImageElement).src = PLACEHOLDER_COVER; }}
                />
                {isPlaying && (
                    <div className="absolute top-3 left-3 w-2 h-2 rounded-full bg-white" />
                )}
                {/* Hover play */}
                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                    <button
                        onClick={(e) => { e.stopPropagation(); onPlay(); }}
                        className="w-10 h-10 rounded-full bg-white/90 flex items-center justify-center hover:scale-110 transition-transform"
                    >
                        <ChromeIcon name="play" size={16} className="ml-0.5" />
                    </button>
                </div>
            </div>

            {/* Meta below cover */}
            <div className="mt-3">
                <h4
                    className="text-white text-sm font-normal leading-snug cursor-pointer hover:text-white/70 transition-colors truncate"
                    onClick={onSelect}
                >
                    {album.title}
                </h4>
                <p className="text-white/30 text-xs mt-1 flex items-center gap-2">
                    <SourceDot source={album.source} alternates={album.alternates} />
                    {album.year && <span>{album.year}</span>}
                    {album.year && album.trackCount && <span className="text-white/10">|</span>}
                    <span>{album.trackCount} tracks</span>
                    {releaseLabel && (
                        <>
                            <span className="text-white/10">|</span>
                            <span className="uppercase text-[10px] tracking-wider">{releaseLabel}</span>
                        </>
                    )}
                </p>
            </div>

            {/* Expanded tracklist */}
            {isExpanded && (
                <div className="mt-4 space-y-0.5">
                    {isLoadingTracks ? (
                        <div className="flex items-center gap-2 py-4">
                            <CircleNotch size={14} weight="light" className="animate-spin text-white/30" />
                            <span className="text-xs text-white/30">Loading tracks...</span>
                        </div>
                    ) : (
                        tracks.map((track, i) => {
                            const isCurrent = currentTrackId === track.id;
                            return (
                                <button
                                    key={track.id}
                                    onClick={() => onPlayTrack?.(track, tracks)}
                                    className={`w-full flex items-center gap-3 py-1.5 px-1 text-left group/track hover:bg-white/[0.04] rounded transition-colors ${isCurrent ? 'text-white' : 'text-white/50'}`}
                                >
                                    <span className={`text-[10px] font-mono w-5 text-right flex-shrink-0 ${isCurrent ? 'text-white' : 'text-white/20'}`}>
                                        {isCurrent ? <span className="inline-block w-1.5 h-1.5 rounded-full bg-white" /> : String(i + 1).padStart(2, '0')}
                                    </span>
                                    <span className="text-xs truncate flex-1">{track.title}</span>
                                    <span className="text-[10px] font-mono text-white/20 flex-shrink-0">{track.duration}</span>
                                </button>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
};


interface ArtistViewProps {
    artistId?: string;
    onSelectArtist: (id: string | undefined) => void;
    onSelectAlbum?: (id: string) => void;
    onPlayTrack?: (track: Track, queue?: Track[]) => void;
    onContextMenu?: (e: React.MouseEvent, item: any, type: string) => void;
    onToast: (m: string) => void;
}

export const ArtistView: React.FC<ArtistViewProps> = ({ artistId, onSelectArtist, onSelectAlbum, onPlayTrack, onContextMenu, onToast }) => {
    const { hasAnySource, hasNavidrome, hasSpotify, getArtist, getAlbum, artists } = useLibrary();
    // Only fetch once the id's own source is connected (avoids a spurious error toast while Spotify status is still being checked).
    const artistSourceReady = !!artistId && (sourceOfId(artistId) === 'spotify' ? hasSpotify : hasNavidrome);
    const { state: audioState } = useAudio();
    const [artistAlbums, setArtistAlbums] = useState<Album[]>([]);
    const [albumTracks, setAlbumTracks] = useState<Record<string, Track[]>>({});
    const [selectedArtist, setSelectedArtist] = useState<Artist | null>(null);
    const [isLoadingArtist, setIsLoadingArtist] = useState(false);
    const [imageLoaded, setImageLoaded] = useState(false);
    const [expandedAlbum, setExpandedAlbum] = useState<string | null>(null);
    const [loadingTracks, setLoadingTracks] = useState<string | null>(null);
    const [isLiked, setIsLiked] = useState(false);
    const [showFullBio, setShowFullBio] = useState(false);
    const [availability, setAvailability] = useState<Availability>('all');

    // Get artist name for multi-source lookup (must be called unconditionally)
    const artistForInfo = selectedArtist || artists.find(a => a.id === artistId);
    const { info: artistInfo, source: artistInfoSource, isLoading: isLoadingInfo } = useArtistInfo(artistForInfo?.name);

    // getArtist changes when the merged artist list does (e.g. Spotify's arrives):
    // refetch quietly then, keeping the expanded tracklist; reset only on a new artist.
    const loadedArtistRef = useRef<string | null>(null);
    useEffect(() => {
        if (artistId && artistSourceReady) {
            const isNewArtist = loadedArtistRef.current !== artistId;
            loadedArtistRef.current = artistId;
            if (isNewArtist) {
                setIsLoadingArtist(true);
                setAlbumTracks({});
                setExpandedAlbum(null);
                // Drop the previous artist's detail so the hero comes from the list entry for this id.
                setSelectedArtist(null);
                setArtistAlbums([]);
            }
            let cancelled = false;
            getArtist(artistId)
                .then(data => {
                    if (cancelled) return;
                    setSelectedArtist(data.artist);
                    setArtistAlbums(data.albums);
                })
                .catch(err => {
                    if (cancelled) return;
                    console.error('Failed to load artist:', err);
                    if (isNewArtist) onToast('Failed to load artist');
                })
                .finally(() => { if (!cancelled) setIsLoadingArtist(false); });
            return () => { cancelled = true; };
        } else {
            loadedArtistRef.current = null;
            setArtistAlbums([]);
            setSelectedArtist(null);
        }
    }, [artistId, artistSourceReady, getArtist, onToast]);

    useEffect(() => {
        setImageLoaded(false);
        const timer = setTimeout(() => setImageLoaded(true), 100);
        return () => clearTimeout(timer);
    }, [artistId]);

    // Load tracks for an album
    const loadAlbumTracks = async (albumId: string) => {
        if (albumTracks[albumId]) return albumTracks[albumId];

        setLoadingTracks(albumId);
        try {
            const data = await getAlbum(albumId);
            setAlbumTracks(prev => ({ ...prev, [albumId]: data.tracks }));
            return data.tracks;
        } catch (err) {
            console.error('Failed to load tracks:', err);
            return [];
        } finally {
            setLoadingTracks(null);
        }
    };

    const ownAlbums = ownReleases(artistAlbums);
    // The filter only offers itself when the artist has both downloaded and streaming releases.
    const hasDownloaded = filterAlbumsByAvailability(artistAlbums, 'downloaded').length > 0;
    const hasStreaming = filterAlbumsByAvailability(artistAlbums, 'not-downloaded').length > 0;
    const showAvailability = hasDownloaded && hasStreaming;
    const activeAvailability: Availability = showAvailability ? availability : 'all';
    const playableAlbums = filterAlbumsByAvailability(ownAlbums, activeAvailability);

    // Play all tracks from artist
    const playAllTracks = async () => {
        if (!onPlayTrack || playableAlbums.length === 0) return;

        const allTracks: Track[] = [];
        for (const album of playableAlbums) {
            const tracks = await loadAlbumTracks(album.id);
            allTracks.push(...tracks);
        }

        if (allTracks.length > 0) {
            onPlayTrack(allTracks[0], allTracks);
            onToast(`Playing ${allTracks.length} tracks`);
        }
    };

    // Shuffle all tracks
    const shuffleAllTracks = async () => {
        if (!onPlayTrack || playableAlbums.length === 0) return;

        const allTracks: Track[] = [];
        for (const album of playableAlbums) {
            const tracks = await loadAlbumTracks(album.id);
            allTracks.push(...tracks);
        }

        if (allTracks.length > 0) {
            const shuffled = [...allTracks].sort(() => Math.random() - 0.5);
            onPlayTrack(shuffled[0], shuffled);
            onToast(`Shuffling ${shuffled.length} tracks`);
        }
    };

    // Play album
    const playAlbum = async (albumId: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!onPlayTrack) return;

        const tracks = await loadAlbumTracks(albumId);
        if (tracks.length > 0) {
            onPlayTrack(tracks[0], tracks);
            const album = artistAlbums.find(a => a.id === albumId);
            onToast(`Playing ${album?.title}`);
        }
    };

    // Toggle album expansion to show tracks
    const toggleAlbumExpand = async (albumId: string) => {
        if (expandedAlbum === albumId) {
            setExpandedAlbum(null);
        } else {
            await loadAlbumTracks(albumId);
            setExpandedAlbum(albumId);
        }
    };

    if (!hasAnySource) {
        return (
            <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
                <CloudSlash size={64} weight="light" className="text-white/20 mb-6" />
                <h2 className="text-2xl font-bold text-white/60 mb-2">Not Connected</h2>
                <p className="text-white/40 text-sm">Connect Navidrome or Spotify in Settings.</p>
            </div>
        );
    }

    // ══════════════════════════════════════════════════════════════════════════════
    // INDEX VIEW — portrait grid (views/ArtistIndex.tsx)
    // ══════════════════════════════════════════════════════════════════════════════
    if (!artistId) {
        return <ArtistIndex onSelectArtist={onSelectArtist} onPlayTrack={onPlayTrack} onContextMenu={onContextMenu} onToast={onToast} />;
    }

    // ══════════════════════════════════════════════════════════════════════════════
    // DETAIL VIEW — Name left, portrait right, editorial scroll
    // ══════════════════════════════════════════════════════════════════════════════
    // The hero renders from the cached list entry immediately; only when the
    // artist is not in the library at all do we wait for the fetch.
    const artist = artistForInfo;

    if (!artist && isLoadingArtist) {
        return (
            <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
                <CircleNotch size={32} weight="light" className="text-white/40 animate-spin" />
            </div>
        );
    }

    if (!artist) {
        return (
            <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
                <p className="text-white/40 text-sm">Artist not found.</p>
            </div>
        );
    }

    const totalTracks = ownAlbums.reduce((acc, a) => acc + (a.trackCount || 0), 0);
    const currentlyPlayingAlbum = audioState.currentTrack ? artistAlbums.find(a =>
        albumTracks[a.id]?.some(t => t.id === audioState.currentTrack?.id)
    ) : null;

    // The list entry carries the merged alternates; the fetched detail comes from one source.
    const listEntry = artists.find(a => a.id === artistId);
    const mergedArtist: Artist = { ...artist, alternates: listEntry?.alternates ?? artist.alternates };
    // Sources · years active · album count (artistCrumb's leading "ARTIST" is the page itself).
    const crumbs = [
        ...artistCrumb(artistSources([listEntry, artist, ...artistAlbums]), artistAlbums).slice(1),
        ...(totalTracks ? [`${totalTracks} tracks`] : []),
        ...(artistInfo?.origin ? [artistInfo.origin] : []),
    ];
    // Releases are in (or failed) for this id: the first render after a new id still has the old flags.
    const albumsReady = artistSourceReady && !isLoadingArtist && loadedArtistRef.current === artistId;

    return (
        <div className="artist-detail-view animate-fade-in -mx-10 -mt-4 pb-40">
            {/* ═══════════════ HERO — Art + Info side by side (matching album page) ═══════════════ */}
            <div className="px-10 lg:px-14 pt-8 pb-12">
                <div className="flex gap-10 lg:gap-14 items-start">
                    {/* Artist photo — portrait, prominent */}
                    <div className="flex-shrink-0">
                        <div className="w-64 h-80 lg:w-80 lg:h-[400px] xl:w-96 xl:h-[480px] overflow-hidden shadow-2xl shadow-black/50 relative">
                            <ArtistImage
                                artistName={artist.name}
                                src={artist.cover}
                                className={`w-full h-full object-cover object-top transition-opacity duration-700 ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
                                alt={artist.name}
                            />
                        </div>
                    </div>

                    {/* Artist metadata — breathes alongside the photo */}
                    <div className="flex-1 min-w-0 pt-4 lg:pt-8">
                        {/* Tiny metadata crumbs — matching album page style */}
                        <div className="flex items-center gap-2.5 mb-5 flex-wrap uppercase">
                            {crumbs.map((part, i) => (
                                <React.Fragment key={i}>
                                    {i > 0 && <span className="w-0.5 h-0.5 rounded-full bg-white/15" />}
                                    <span className="text-[10px] font-mono tracking-wider text-white/25">{part}</span>
                                </React.Fragment>
                            ))}
                        </div>

                        {/* Name */}
                        <h1
                            className="text-4xl sm:text-5xl lg:text-6xl xl:text-7xl font-light text-white leading-[0.95] tracking-tight mb-4 max-w-2xl"
                            style={{ fontFamily: 'var(--font-serif)' }}
                        >
                            {artist.name}
                        </h1>

                        {/* Tags — subtle, below name */}
                        {artistInfo?.tags && artistInfo.tags.length > 0 && (
                            <p className="text-lg text-white/50 font-light mb-8">
                                {artistInfo.tags.slice(0, 3).join(' / ')}
                            </p>
                        )}

                        {/* Actions — icon-only, matching album page */}
                        <div className="flex items-center gap-6 mb-8">
                            <button
                                onClick={playAllTracks}
                                className="flex items-center justify-center text-white/50 hover:text-white transition-colors duration-300"
                            >
                                <ChromeIcon name="play" size={22} />
                            </button>
                            <button
                                onClick={shuffleAllTracks}
                                className="flex items-center justify-center text-white/50 hover:text-white transition-colors duration-300"
                            >
                                <ChromeIcon name="shuffle" size={22} />
                            </button>
                            <button
                                onClick={() => { setIsLiked(!isLiked); onToast(isLiked ? "Removed from favorites" : "Added to favorites"); }}
                                className="flex items-center justify-center text-white/50 hover:text-white transition-colors duration-300"
                            >
                                <ChromeIcon name="heart" size={22} />
                            </button>
                        </div>

                        {/* Bio */}
                        {artistInfo?.bio && artistInfo.bio.length > 100 && (
                            <div className="max-w-lg">
                                <p
                                    className={`text-sm text-white/35 leading-relaxed ${!showFullBio ? 'line-clamp-3' : ''}`}
                                    style={{ fontFamily: 'var(--font-serif)' }}
                                >
                                    {artistInfo.bio}
                                </p>
                                {artistInfo.bio.length > 300 && (
                                    <button
                                        onClick={() => setShowFullBio(!showFullBio)}
                                        className="mt-2 text-[10px] font-mono text-white/25 hover:text-white/50 transition-colors uppercase tracking-wider"
                                    >
                                        {showFullBio ? 'Less' : 'More'}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* ═══════════════ AVAILABILITY — one filter for top tracks and releases ═══════════════ */}
            {showAvailability && (
                <div className="px-10 lg:px-14 pb-12 flex items-center gap-2 flex-wrap">
                    {AVAILABILITY_ORDER.map(f => (
                        <button key={f} onClick={() => setAvailability(f)} aria-pressed={activeAvailability === f} className={pillClass(activeAvailability === f)}>
                            {AVAILABILITY_LABEL[f]}
                        </button>
                    ))}
                </div>
            )}

            {/* ═══════════════ TOP TRACKS ═══════════════ */}
            <ArtistTopTracks
                key={`top-${artist.id}`}
                artist={mergedArtist}
                ownAlbums={ownAlbums}
                albumsReady={albumsReady}
                availability={activeAvailability}
                currentTrackId={audioState.currentTrack?.id}
                onPlayTrack={onPlayTrack}
                onContextMenu={onContextMenu}
                onNavigateArtist={onSelectArtist}
            />

            {/* ═══════════════ DISCOGRAPHY — Albums / Singles & EPs / Appears On, each chronological ═══════════════ */}
            <ArtistDiscography
                key={`disc-${artist.id}`}
                albums={filterAlbumsByAvailability(artistAlbums, activeAvailability)}
                filtered={activeAvailability !== 'all'}
                renderAlbum={(album) => (
                    <AlbumCard
                        key={album.id}
                        album={album}
                        artistName={artist.name}
                        isPlaying={currentlyPlayingAlbum?.id === album.id}
                        onPlay={() => playAlbum(album.id)}
                        onSelect={() => onSelectAlbum?.(album.id)}
                        isExpanded={expandedAlbum === album.id}
                        onToggle={() => toggleAlbumExpand(album.id)}
                        tracks={albumTracks[album.id] || []}
                        isLoadingTracks={loadingTracks === album.id}
                        onPlayTrack={onPlayTrack}
                        currentTrackId={audioState.currentTrack?.id}
                    />
                )}
            />

            {/* ═══════════════ SIMILAR ARTISTS ═══════════════ */}
            {artistInfo?.similarArtists && artistInfo.similarArtists.length > 0 && (
                <div className="px-10 lg:px-14 pb-20">
                    <div className="max-w-2xl">
                        <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-white/20 mb-6 block">Similar</span>
                        <div className="flex flex-wrap gap-x-6 gap-y-2">
                            {artistInfo.similarArtists.slice(0, 8).map(similar => (
                                <span
                                    key={similar.name}
                                    className="text-white/40 hover:text-white transition-colors text-sm"
                                    style={{ fontFamily: 'var(--font-serif)' }}
                                >
                                    <ArtistLink artistName={similar.name} onNavigate={(id) => onSelectArtist(id)} />
                                </span>
                            ))}
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
};


// ═══════════════════════════════════════════════════════════════════════════════
// Detail page sections (top tracks, discography)
// ═══════════════════════════════════════════════════════════════════════════════

/** The section header, same label as the album and playlist pages: mono caps, faint count/note. */
const DetailSectionLabel: React.FC<{ label: string; note?: React.ReactNode; children?: React.ReactNode }> = ({ label, note, children }) => (
    <div className="flex items-center gap-3 mb-8 flex-wrap">
        <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-white/20">{label}</span>
        {note !== undefined && note !== '' && <span className="text-[10px] font-mono text-white/10">{note}</span>}
        {children}
    </div>
);

/** policy: rows before "Show more" (which opens TOP_TRACKS_MAX). */
const TOP_TRACKS_SHOWN = 5;

const ArtistTopTracks: React.FC<{
    artist: Artist;
    ownAlbums: Album[];
    albumsReady: boolean;
    availability: Availability;
    currentTrackId?: string;
    onPlayTrack?: (track: Track, queue?: Track[]) => void;
    onContextMenu?: (e: React.MouseEvent, item: any, type: string) => void;
    onNavigateArtist: (id: string) => void;
}> = ({ artist, ownAlbums, albumsReady, availability, currentTrackId, onPlayTrack, onContextMenu, onNavigateArtist }) => {
    const { tracks: allTracks, origin, albumTitle, isLoading } = useArtistTopTracks(artist, ownAlbums, albumsReady);
    const tracks = filterTracksByAvailability(allTracks, availability);
    const [expanded, setExpanded] = useState(false);
    if (!isLoading && tracks.length === 0) return null;
    const shown = tracks.slice(0, expanded ? TOP_TRACKS_MAX : TOP_TRACKS_SHOWN);
    // Fallback sources say where the list came from.
    const label = origin === 'liked' ? 'Your liked tracks' : origin === 'album' ? 'From the record' : 'Top tracks';
    const note = origin === 'album' ? albumTitle : undefined;

    return (
        <div className="px-10 lg:px-14 pb-16">
            <div className="max-w-2xl">
                <DetailSectionLabel label={label} note={note} />
                {isLoading && tracks.length === 0 ? (
                    <div className="flex items-center gap-2 py-4">
                        <CircleNotch size={14} weight="light" className="animate-spin text-white/30" />
                        <span className="text-xs text-white/30">Loading tracks...</span>
                    </div>
                ) : (
                    <div className="space-y-0.5">
                        {shown.map((track, i) => {
                            const isCurrent = currentTrackId === track.id;
                            return (
                                <button
                                    key={track.id}
                                    onClick={() => onPlayTrack?.(track, tracks)}
                                    onContextMenu={(e) => onContextMenu?.(e, track, 'Track')}
                                    className={`w-full flex items-center gap-3 py-2 px-2 -mx-2 text-left group/track hover:bg-white/[0.04] rounded transition-colors ${isCurrent ? 'text-white' : 'text-white/60'}`}
                                >
                                    <span className={`text-[10px] font-mono w-5 text-right flex-shrink-0 ${isCurrent ? 'text-white' : 'text-white/20'}`}>
                                        {isCurrent ? <span className="inline-block w-1.5 h-1.5 rounded-full bg-white" /> : String(i + 1).padStart(2, '0')}
                                    </span>
                                    <span className="min-w-0 flex-1 flex items-baseline gap-3">
                                        <span className="text-sm truncate group-hover/track:text-white transition-colors">{track.title}</span>
                                        {hasOtherCredits(track, artist) && (
                                            <span className="text-xs text-white/30 truncate shrink-[2]" onClick={(e) => e.stopPropagation()}>
                                                <TrackArtists track={track} onNavigate={onNavigateArtist} />
                                            </span>
                                        )}
                                    </span>
                                    <SourceDot source={track.source} className="flex-shrink-0" />
                                    <span className="text-[10px] font-mono text-white/20 flex-shrink-0">{track.duration}</span>
                                </button>
                            );
                        })}
                    </div>
                )}
                {tracks.length > TOP_TRACKS_SHOWN && (
                    <button
                        onClick={() => setExpanded(v => !v)}
                        className="mt-4 text-[10px] font-mono text-white/25 hover:text-white/50 transition-colors uppercase tracking-wider"
                    >
                        {expanded ? 'Show less' : 'Show more'}
                    </button>
                )}
            </div>
        </div>
    );
};

/**
 * Albums / Singles & EPs / Appears On, each chronological, with kind chips
 * (only kinds the releases have) filtering all sections.
 */
const ArtistDiscography: React.FC<{ albums: Album[]; filtered: boolean; renderAlbum: (album: Album) => React.ReactNode }> = ({ albums, filtered, renderAlbum }) => {
    const [kind, setKind] = useState<ReleaseKind | 'all'>('all');
    const kinds = useMemo(() => kindCounts(albums), [albums]);
    const active = kind !== 'all' && kinds.some(k => k.kind === kind) ? kind : 'all';
    const sections = useMemo(() => {
        // Chronological (oldest first) within each section, as the page always sorted.
        const sorted = albums
            .filter(a => active === 'all' || releaseKind(a) === active)
            .sort((a, b) => parseInt(a.year || '0') - parseInt(b.year || '0'));
        return RELEASE_SECTIONS
            .map(section => ({ ...section, albums: sorted.filter(a => releaseSection(a) === section.id) }))
            .filter(section => section.albums.length > 0);
    }, [albums, active]);

    if (albums.length === 0) {
        return filtered ? <p className="px-10 lg:px-14 pb-20 text-xs font-mono text-white/25">Nothing in this view.</p> : null;
    }

    const chip = (id: ReleaseKind | 'all', label: string, count: number) => (
        <button key={id} onClick={() => setKind(id)} aria-pressed={active === id} className={pillClass(active === id)}>
            {label} <span className="text-white/30 ml-1">{count}</span>
        </button>
    );

    return (
        <div className="px-10 lg:px-14 pb-20">
            {kinds.length > 1 && (
                <div className="flex items-center gap-2 flex-wrap mb-10">
                    {chip('all', 'All', albums.length)}
                    {kinds.map(k => chip(k.kind, RELEASE_KIND_LABEL[k.kind], k.count))}
                </div>
            )}
            {sections.map(section => (
                <div key={section.id} className="mb-14 last:mb-0">
                    <DetailSectionLabel label={section.label} note={section.albums.length} />
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-x-5 gap-y-8">
                        {section.albums.map(renderAlbum)}
                    </div>
                </div>
            ))}
        </div>
    );
};
