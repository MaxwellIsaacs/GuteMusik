import React, { useState, useEffect, useRef, useCallback } from 'react';
import { CaretDown, ChatTeardropText } from '@phosphor-icons/react';
import { ChromeIcon } from './ChromeIcon';
import { useAudio, useAudioProgress, useAudioProgressRef } from '../context/AudioContext';
import { useServer } from '../context/ServerContext';
import { useLibrary } from '../context/LibraryContext';
import { formatTime } from '../utils/formatTime';
import { AlbumArt } from './AlbumArt';
import { TrackArtists } from './ArtistLink';
import { fetchLyrics, findActiveLyricIndex, SyncedLyric } from '../services/lyrics';
import { PLACEHOLDER_COVER } from '../utils/placeholders';
import { coverAt } from '../utils/imageSize';
import { useProgressSweep } from '../hooks/useGlidingProgress';

// ─── 4 Hz subscribers, kept tiny so the rest of the player never re-renders on a tick ───

// Parent must be `container-type: inline-size` so the thumb can ride on cqw.
const Scrubber: React.FC<{ dragging: boolean }> = ({ dragging }) => {
    const fill = useRef<HTMLDivElement>(null);
    const thumb = useRef<HTMLDivElement>(null);
    useProgressSweep([
        { ref: fill, transform: p => `scaleX(${p})` },
        { ref: thumb, transform: p => `translate(calc(${p * 100}cqw - 6px), -50%)${dragging ? ' scale(1.25)' : ''}` },
    ], dragging);
    return (
        <>
            <div ref={fill} className="absolute inset-y-0 left-0 w-full origin-left bg-neutral-800 rounded-full will-change-transform" />
            <div
                ref={thumb}
                className={`absolute top-1/2 left-0 w-3 h-3 bg-neutral-900 rounded-full shadow-lg transition-opacity will-change-transform ${
                    dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                }`}
            />
        </>
    );
};

const Times: React.FC = () => {
    const { currentTime, duration } = useAudioProgress();
    return (
        <div className="flex justify-between mt-1.5 text-[11px] font-mono text-neutral-400">
            <span>{formatTime(currentTime)}</span>
            <span>{formatTime(duration)}</span>
        </div>
    );
};

/** Which lyric line is active; re-checks at most every 300 ms (lyrics don't change faster). */
function useActiveLyric(lyrics: SyncedLyric[], isSynced: boolean): number {
    const { currentTime, duration } = useAudioProgress();
    const [index, setIndex] = useState(0);
    const lastCheck = useRef(0);
    useEffect(() => { setIndex(0); lastCheck.current = 0; }, [lyrics]);
    useEffect(() => {
        if (lyrics.length === 0 || duration === 0) return;
        const now = performance.now();
        if (now - lastCheck.current < 300) return;
        lastCheck.current = now;
        const next = findActiveLyricIndex(lyrics, currentTime, isSynced, duration);
        if (next >= 0) setIndex(i => (i === next ? i : next));
    }, [currentTime, duration, lyrics, isSynced]);
    return index;
}

const LyricsList: React.FC<{ lyrics: SyncedLyric[]; isSynced: boolean; source: 'navidrome' | 'lrclib' | null; seekPercent: (p: number) => void }> =
    ({ lyrics, isSynced, source, seekPercent }) => {
    const activeLyricIndex = useActiveLyric(lyrics, isSynced);
    const progress = useAudioProgressRef();
    const containerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const activeLine = containerRef.current?.querySelector(`[data-lyric-index="${activeLyricIndex}"]`);
        activeLine?.scrollIntoView({ behavior: 'instant', block: 'center' });
    }, [activeLyricIndex, lyrics.length]);
    return (
        <div ref={containerRef} className="h-full overflow-y-auto no-scrollbar space-y-5 py-20 pl-4">
            {source && (
                <p className="text-xs text-neutral-400 mb-4 uppercase tracking-wider">
                    {source === 'lrclib' ? 'via LRCLIB' : 'from server'}
                    {isSynced && ' \u2022 synced'}
                </p>
            )}
            {lyrics.map((lyric, i) => (
                <p
                    key={i}
                    data-lyric-index={i}
                    className={`text-2xl lg:text-4xl font-bold cursor-pointer ${
                        i === activeLyricIndex ? 'text-neutral-900 opacity-100' : 'text-neutral-400/40 hover:text-neutral-600 opacity-60'
                    }`}
                    onClick={() => {
                        const { duration } = progress.current;
                        if (duration <= 0) return;
                        if (isSynced && lyric.time >= 0) seekPercent((lyric.time / duration) * 100);
                        else seekPercent((i / lyrics.length) * 100);
                    }}
                >
                    {lyric.text}
                </p>
            ))}
        </div>
    );
};

interface FullScreenPlayerProps {
    onCollapse: () => void;
    onToast: (msg: string) => void;
    onNavigateToArtist?: (id: string) => void;
}

export const FullScreenPlayer: React.FC<FullScreenPlayerProps> = ({ onCollapse, onToast, onNavigateToArtist }) => {
    const {
        state, togglePlay, next, previous, seekPercent, playTrack,
        setVolume: setAudioVolume, toggleMute,
        isShuffled, repeatMode, toggleShuffle, cycleRepeat
    } = useAudio();
    const { queueTracks, api } = useServer();
    const { toggleStar, starredTracks } = useLibrary();
    const { currentTrack, isPlaying, volume, isMuted } = state;
    const progress = useAudioProgressRef();

    // Lyrics state
    const [lyrics, setLyrics] = useState<SyncedLyric[]>([]);
    const [isSyncedLyrics, setIsSyncedLyrics] = useState(false);
    const [lyricsSource, setLyricsSource] = useState<'navidrome' | 'lrclib' | null>(null);
    const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);
    const [isDraggingProgress, setIsDraggingProgress] = useState(false);
    const progressRef = useRef<HTMLDivElement>(null);

    // Volume popup state
    const [showVolume, setShowVolume] = useState(false);
    const [isDraggingVolume, setIsDraggingVolume] = useState(false);
    const volumeSliderRef = useRef<HTMLDivElement>(null);
    const volumePopupRef = useRef<HTMLDivElement>(null);

    // Track info with fallbacks
    const trackTitle = currentTrack?.title || 'No Track';
    const trackArtist = currentTrack?.artist || 'Select a song';

    // Liked status
    const isLiked = currentTrack
        ? (currentTrack.liked || starredTracks.some(t => t.id === currentTrack.id))
        : false;

    // Fetch lyrics when track changes
    useEffect(() => {
        const loadLyrics = async () => {
            if (!currentTrack) {
                setLyrics([]);
                setIsSyncedLyrics(false);
                setLyricsSource(null);
                return;
            }

            setIsLoadingLyrics(true);

            try {
                // Read, don't subscribe: `duration` goes 0 -> real after load and
                // used to refetch (and re-flash "Loading lyrics") on every track.
                let durationSeconds = progress.current.duration;
                if (durationSeconds <= 0 && currentTrack.duration) {
                    const parts = currentTrack.duration.split(':').map(Number);
                    if (parts.length === 2) {
                        durationSeconds = parts[0] * 60 + parts[1];
                    } else if (parts.length === 3) {
                        durationSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
                    }
                }

                const result = await fetchLyrics({
                    artist: currentTrack.artist,
                    title: currentTrack.title,
                    album: currentTrack.album,
                    duration: durationSeconds,
                    trackId: currentTrack.id,
                    navidromeFetcher: api ? (artist, title) => api.getLyrics(artist, title) : undefined,
                });

                if (result && result.lyrics.length > 0) {
                    setLyrics(result.lyrics);
                    setIsSyncedLyrics(result.isSynced);
                    setLyricsSource(result.source);
                } else {
                    setLyrics([]);
                    setIsSyncedLyrics(false);
                    setLyricsSource(null);
                }
            } catch (error) {
                console.error('Failed to fetch lyrics:', error);
                setLyrics([]);
                setIsSyncedLyrics(false);
                setLyricsSource(null);
            } finally {
                setIsLoadingLyrics(false);
            }
        };

        loadLyrics();
    }, [api, currentTrack?.id, progress]); // eslint-disable-line react-hooks/exhaustive-deps

    // Handle scrubber drag
    const calculateProgressFromEvent = useCallback((e: MouseEvent | React.MouseEvent, rect: DOMRect) => {
        const x = e.clientX - rect.left;
        const pct = (x / rect.width) * 100;
        seekPercent(Math.max(0, Math.min(100, pct)));
    }, [seekPercent]);

    const handleProgressMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsDraggingProgress(true);
        const rect = e.currentTarget.getBoundingClientRect();
        calculateProgressFromEvent(e, rect);
    };

    useEffect(() => {
        if (!isDraggingProgress) return;
        const handleMouseMove = (e: MouseEvent) => {
            if (!progressRef.current) return;
            const rect = progressRef.current.getBoundingClientRect();
            calculateProgressFromEvent(e, rect);
        };
        const handleMouseUp = () => setIsDraggingProgress(false);
        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);
        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDraggingProgress, calculateProgressFromEvent]);

    // Volume drag handlers
    const calculateVolumeFromEvent = useCallback((e: MouseEvent | React.MouseEvent, rect: DOMRect) => {
        const y = rect.bottom - e.clientY;
        const pct = Math.max(0, Math.min(1, y / rect.height));
        setAudioVolume(pct);
    }, [setAudioVolume]);

    const handleVolumeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsDraggingVolume(true);
        const rect = e.currentTarget.getBoundingClientRect();
        calculateVolumeFromEvent(e, rect);
    };

    useEffect(() => {
        if (!isDraggingVolume) return;
        const handleMouseMove = (e: MouseEvent) => {
            if (!volumeSliderRef.current) return;
            const rect = volumeSliderRef.current.getBoundingClientRect();
            calculateVolumeFromEvent(e, rect);
        };
        const handleMouseUp = () => setIsDraggingVolume(false);
        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);
        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDraggingVolume, calculateVolumeFromEvent]);

    // Click outside to close volume popup
    useEffect(() => {
        if (!showVolume) return;
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (
                volumePopupRef.current && !volumePopupRef.current.contains(target) &&
                !target.closest('[data-volume-toggle]')
            ) {
                setShowVolume(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showVolume]);

    return (
        <div className="fixed inset-0 z-[200] flex flex-col overflow-hidden animate-in slide-in-from-bottom duration-500">

            {/* Soft, colorful gradient base — lighter Apple Music inspired */}
            <div className="absolute inset-0 bg-gradient-to-br from-[#e4d4f0] via-[#d9c4ec] to-[#cfd4f5]" />

            {/* Atmospheric orbs: four radial gradients in one static layer (same
                colours/positions as the former blur()'d divs, which WebKit re-filtered
                on the CPU every frame they were on screen) */}
            <div
                className="absolute inset-0 z-0 pointer-events-none"
                style={{
                    backgroundImage: [
                        'radial-gradient(circle at 20% 15%, rgba(232,121,249,0.30) 0%, rgba(232,121,249,0) 45%)',
                        'radial-gradient(circle at 85% 90%, rgba(129,140,248,0.25) 0%, rgba(129,140,248,0) 42%)',
                        'radial-gradient(circle at 80% 38%, rgba(167,139,250,0.25) 0%, rgba(167,139,250,0) 30%)',
                        'radial-gradient(circle at 30% 85%, rgba(251,113,133,0.20) 0%, rgba(251,113,133,0) 32%)',
                    ].join(','),
                }}
            />

            {/* Collapse Button */}
            <button
                onClick={onCollapse}
                className="absolute top-6 left-6 z-50 p-3 rounded-full bg-white/40 backdrop-blur-md hover:bg-black/10 text-neutral-500 hover:text-neutral-800 transition-colors border border-white/30"
            >
                <CaretDown size={24} weight="bold" />
            </button>

            {/* Main two-column layout */}
            <div className="relative z-10 flex flex-1 min-h-0 pt-16 pb-4 px-8 gap-8">

                {/* LEFT COLUMN: Album art + track info + controls */}
                <div className="flex flex-col items-center w-[380px] flex-shrink-0 justify-center">
                    {/* Large square album art */}
                    <div className="w-[300px] h-[300px] rounded-2xl overflow-hidden flex-shrink-0 shadow-2xl shadow-black/15 border border-white/50">
                        <AlbumArt
                            serverCover={currentTrack?.cover}
                            artist={currentTrack?.artist}
                            album={currentTrack?.album}
                            trackId={currentTrack?.id}
                            className="w-full h-full object-cover"
                            alt="Now Playing"
                            onSaveCover={async () => { onToast('Cover saved from iTunes'); }}
                        />
                    </div>

                    {/* Track title + artist */}
                    <div className="mt-6 w-[300px] text-center">
                        <h1 className="text-xl font-bold text-neutral-900 truncate">{trackTitle}</h1>
                        <p className="text-sm text-neutral-500 truncate mt-1">
                            {currentTrack && onNavigateToArtist ? (
                                <TrackArtists
                                    track={currentTrack}
                                    onNavigate={(id) => { onCollapse(); onNavigateToArtist(id); }}
                                    className="!text-neutral-500 !hover:text-neutral-800"
                                />
                            ) : trackArtist}
                        </p>
                    </div>

                    {/* Progress Scrubber */}
                    <div className="w-[300px] mt-5 group">
                        <div
                            ref={progressRef}
                            className={`w-full bg-neutral-900/10 rounded-full overflow-hidden cursor-pointer relative ${
                                isDraggingProgress ? 'h-2' : 'h-1.5'
                            }`}
                            style={{ containerType: 'inline-size' }}
                            onMouseDown={handleProgressMouseDown}
                        >
                            <Scrubber dragging={isDraggingProgress} />
                        </div>
                        <Times />
                    </div>

                    {/* Transport controls */}
                    <div className="flex items-center gap-6 mt-3">
                        <button onClick={previous} className="text-neutral-600 hover:text-neutral-900 transition-colors">
                            <ChromeIcon name="skip-backward" size={26} />
                        </button>
                        <button
                            onClick={togglePlay}
                            className="w-14 h-14 flex items-center justify-center hover:scale-105 transition-transform"
                        >
                            {isPlaying ? <ChromeIcon name="pause" size={34} /> : <ChromeIcon name="play" size={34} className="ml-0.5" />}
                        </button>
                        <button onClick={next} className="text-neutral-600 hover:text-neutral-900 transition-colors">
                            <ChromeIcon name="skip-forward" size={26} />
                        </button>
                    </div>

                    {/* Utility row */}
                    <div className="flex items-center gap-5 mt-4">
                        <button
                            onClick={toggleShuffle}
                            className={`transition-colors ${isShuffled ? 'text-purple-600' : 'text-neutral-400 hover:text-neutral-700'}`}
                            title={isShuffled ? 'Shuffle on' : 'Shuffle off'}
                        >
                            <ChromeIcon name="shuffle" size={18} />
                        </button>
                        <button
                            onClick={cycleRepeat}
                            className={`transition-colors relative ${repeatMode !== 'off' ? 'text-purple-600' : 'text-neutral-400 hover:text-neutral-700'}`}
                            title={`Repeat: ${repeatMode}`}
                        >
                            {repeatMode === 'one' ? <ChromeIcon name="repeat-one" size={18} /> : <ChromeIcon name="repeat" size={18} />}
                        </button>
                        <button
                            onClick={async () => {
                                if (!currentTrack) return;
                                const success = await toggleStar(currentTrack.id, 'song', isLiked);
                                if (success) {
                                    onToast(isLiked ? 'Removed from favorites' : 'Added to favorites');
                                }
                            }}
                            className={`transition-colors ${isLiked ? 'text-rose-500' : 'text-neutral-400 hover:text-neutral-700'}`}
                        >
                            <ChromeIcon name="heart" size={18} className={isLiked ? 'opacity-100' : 'opacity-60'} />
                        </button>
                        <button
                            data-volume-toggle
                            onClick={() => setShowVolume(v => !v)}
                            className={`transition-colors ${showVolume ? 'text-neutral-900' : 'text-neutral-400 hover:text-neutral-700'}`}
                        >
                            {isMuted ? <ChromeIcon name="volume-mute" size={18} /> : <ChromeIcon name="volume-high" size={18} />}
                        </button>
                    </div>
                </div>

                {/* RIGHT COLUMN: Lyrics */}
                <div className="flex-1 flex flex-col min-h-0 min-w-0">
                    <div
                        className="flex-1 relative overflow-hidden"
                        style={{
                            maskImage: 'linear-gradient(to bottom, transparent 0%, black 10%, black 88%, transparent 100%)',
                            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 10%, black 88%, transparent 100%)',
                        }}
                    >
                        {isLoadingLyrics ? (
                            <div className="h-full py-20 pl-4"><p className="text-3xl font-bold text-neutral-400">Loading lyrics...</p></div>
                        ) : lyrics.length > 0 ? (
                            <LyricsList lyrics={lyrics} isSynced={isSyncedLyrics} source={lyricsSource} seekPercent={seekPercent} />
                        ) : (
                            <div className="flex flex-col items-start gap-4 pt-28 pl-8">
                                <ChatTeardropText size={48} weight="light" className="text-neutral-300" />
                                <p className="text-2xl font-bold text-neutral-400">No lyrics available</p>
                                <p className="text-lg text-neutral-400/60">Lyrics not found for this track</p>
                            </div>
                        )}
                    </div>

                    {/* Up Next — fluid, no cards */}
                    <div className="flex-shrink-0 pt-4 pb-2">
                        <h3 className="text-[10px] font-bold uppercase tracking-[0.2em] text-neutral-500 mb-3">Up Next</h3>
                        <div
                            className="flex gap-4 overflow-x-auto no-scrollbar pb-1"
                            style={{
                                maskImage: 'linear-gradient(to right, black 0%, black 80%, transparent 100%)',
                                WebkitMaskImage: 'linear-gradient(to right, black 0%, black 80%, transparent 100%)',
                            }}
                        >
                            {queueTracks.length > 0 ? (
                                queueTracks.map((track) => (
                                    <div
                                        key={track.id}
                                        className="flex-shrink-0 flex items-center gap-3 cursor-pointer group hover:bg-black/5 rounded-lg py-1.5 px-2 transition-colors"
                                        onClick={() => playTrack(track)}
                                    >
                                        <div className="w-9 h-9 overflow-hidden flex-shrink-0 shadow-md shadow-black/10">
                                            <img
                                                src={coverAt(track.cover, 36) || PLACEHOLDER_COVER}
                                                width={36} height={36}
                                                className="w-full h-full object-cover"
                                                alt={track.title}
                                                loading="lazy"
                                                decoding="async"
                                            />
                                        </div>
                                        <div className="min-w-0 max-w-[140px]">
                                            <p className="text-sm font-medium text-neutral-700 group-hover:text-neutral-900 truncate transition-colors">{track.title}</p>
                                            <p className="text-[10px] text-neutral-400 truncate">
                                                {onNavigateToArtist ? (
                                                    <TrackArtists track={track} onNavigate={onNavigateToArtist} />
                                                ) : track.artist}
                                            </p>
                                        </div>
                                    </div>
                                ))
                            ) : (
                                <p className="text-neutral-400 text-sm">Queue is empty</p>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Volume Popup */}
            <div
                ref={volumePopupRef}
                className={`absolute bottom-44 left-[340px] z-50 bg-white/85 border border-white/40 rounded-2xl p-4 flex flex-col items-center gap-3 shadow-xl transition-[opacity,transform] duration-300 origin-bottom ${showVolume ? 'opacity-100 scale-100' : 'opacity-0 scale-90 pointer-events-none'}`}
            >
                <div
                    ref={volumeSliderRef}
                    className="h-32 w-1.5 bg-neutral-900/10 rounded-full relative cursor-pointer group"
                    onMouseDown={handleVolumeMouseDown}
                >
                    <div
                        className="absolute bottom-0 left-0 w-full bg-neutral-800 rounded-full group-hover:bg-purple-600 transition-colors pointer-events-none"
                        style={{ height: `${(isMuted ? 0 : volume) * 100}%` }}
                    />
                </div>
                <button onClick={toggleMute} className="text-neutral-500 hover:text-neutral-800 transition-colors">
                    {isMuted ? <ChromeIcon name="volume-mute" size={16} /> : <ChromeIcon name="volume-high" size={16} />}
                </button>
            </div>
        </div>
    );
};
