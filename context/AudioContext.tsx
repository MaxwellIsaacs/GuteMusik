import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { useServer } from './ServerContext';
import { Track } from '../types';
import { perfMark } from '../utils/perf';
import { isWindowHidden, onWindowHidden } from '../hooks/windowHidden';
import { useMediaIntegration } from '../hooks/useMediaIntegration';

// Types matching Rust AudioState
interface RustTrackInfo {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_secs: number;
  cover_url: string | null;
}

interface RustAudioState {
  current_track: RustTrackInfo | null;
  is_playing: boolean;
  position_secs: number;
  duration_secs: number;
  volume: number;
  is_muted: boolean;
  is_loading: boolean;
  error: string | null;
}

// Frontend state. Progress (currentTime/duration) is deliberately NOT here: it
// changes 4x/s while playing and lives in its own store (`useAudioProgress`) so
// only the progress bar and time labels re-render on ticks.
interface AudioState {
  currentTrack: Track | null;
  isPlaying: boolean;
  volume: number;
  isMuted: boolean;
  isLoading: boolean;
  error: string | null;
}

export interface AudioProgress { currentTime: number; duration: number }

/** External store for the 4 Hz progress ticks from Rust. */
class ProgressStore {
  value: AudioProgress = { currentTime: 0, duration: 0 };
  private listeners = new Set<() => void>();
  // React is told once per media second (what the time label can show anyway),
  // or at once on a jump (seek, track change, duration learned). Every notify is
  // a style recalc + full composite in WebKitGTK plus a GTK redraw in the UI
  // process (~10 ms + ~3 ms measured), so 4 Hz was ~5% of a core for a bar
  // that moves a few px per second.
  private notified: AudioProgress = this.value;
  // While the window is hidden the value keeps tracking the ticks (`.current`
  // readers such as the mini-player bridge stay correct) but React is not told,
  // so nothing lays out or paints off-screen. Unfreezing replays the latest.
  private frozen = false;
  set(currentTime: number, duration: number) {
    if (currentTime === this.value.currentTime && duration === this.value.duration) return;
    this.value = { currentTime, duration };
    if (this.frozen) return;
    const n = this.notified;
    const due = duration !== n.duration
      || currentTime < n.currentTime
      || Math.floor(currentTime) !== Math.floor(n.currentTime);
    if (due) this.notify();
  }
  setFrozen(frozen: boolean) {
    this.frozen = frozen;
    if (!frozen && this.value !== this.notified) this.notify();
  }
  private notify() {
    this.notified = this.value;
    this.listeners.forEach(l => l());
  }
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  get = () => this.value;
  /** Ref-style read for event handlers and timers that must not subscribe. */
  get current(): AudioProgress { return this.value; }
}
const ProgressContext = createContext<ProgressStore | null>(null);

interface AudioContextType {
  state: AudioState;

  // Playback controls
  playTrack: (track: Track, queue?: Track[]) => void;
  pause: () => void;
  resume: () => void;
  togglePlay: () => void;

  // Navigation
  next: () => void;
  previous: () => void;

  // Seeking
  seek: (time: number) => void;
  seekPercent: (percent: number) => void;

  // Volume
  setVolume: (volume: number) => void;
  toggleMute: () => void;

  // Shuffle & Repeat
  isShuffled: boolean;
  repeatMode: 'off' | 'all' | 'one';
  toggleShuffle: () => void;
  cycleRepeat: () => void;

  /**
   * Registers what plays when advancing finds the queue empty (e.g. an active
   * radio station). The handler returns the track to play now, or null to
   * stop as usual. One handler at a time; pass null to clear.
   */
  setQueueEndHandler: (h: QueueEndHandler | null) => void;
}

export type QueueEndHandler = () => Track | null | Promise<Track | null>;

const AudioContext = createContext<AudioContextType | null>(null);

/**
 * Parse duration string "M:SS" or "H:MM:SS" to seconds
 */
function parseDuration(duration: string): number {
  const parts = duration.split(':').map(Number);
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  } else if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return 0;
}

/**
 * Convert frontend Track to Rust TrackInfo
 */
function toRustTrack(track: Track): RustTrackInfo {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration_secs: parseDuration(track.duration),
    cover_url: track.cover || null,
  };
}

export function AudioProvider({ children }: { children: ReactNode }) {
  const { api, queueTracks, setQueueTracks } = useServer();

  const [state, setState] = useState<AudioState>({
    currentTrack: null,
    isPlaying: false,
    volume: 0.8,
    isMuted: false,
    isLoading: false,
    error: null,
  });
  const progressRef = useRef<ProgressStore>(null as unknown as ProgressStore);
  if (!progressRef.current) progressRef.current = new ProgressStore();
  const progress = progressRef.current;
  useEffect(() => {
    progress.setFrozen(isWindowHidden());
    return onWindowHidden(h => progress.setFrozen(h));
  }, [progress]);

  // Apply a Rust state payload: progress goes to its store, the rest only
  // commits when something actually changed (ticks carry identical flags).
  const applyRustState = useCallback((rustState: RustAudioState) => {
    progress.set(rustState.position_secs, rustState.duration_secs);
    setState(s => (
      s.isPlaying === rustState.is_playing && s.volume === rustState.volume && s.isMuted === rustState.is_muted
      && s.isLoading === rustState.is_loading && s.error === rustState.error
    ) ? s : {
      ...s,
      isPlaying: rustState.is_playing,
      volume: rustState.volume,
      isMuted: rustState.is_muted,
      isLoading: rustState.is_loading,
      error: rustState.error,
    });
  }, [progress]);

  // Internal queue tracking
  const [playQueue, setPlayQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState(-1);

  // Shuffle & Repeat
  const [isShuffled, setIsShuffled] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('off');

  // Track the current track separately for queue management
  const currentTrackRef = useRef<Track | null>(null);

  // Spotify tracks (id "spotify:track:...") play through the librespot backend;
  // everything else through the Subsonic engine. Controls route by active source.
  const spotifyActiveRef = useRef(false);
  const cmd = useCallback((name: string, args?: Record<string, unknown>) => {
    const prefix = spotifyActiveRef.current ? 'spotify_' : 'audio_';
    return invoke(prefix + name, args).catch(() => {});
  }, []);

  // Listen to Rust audio events
  useEffect(() => {
    const unlisteners: Promise<UnlistenFn>[] = [];

    // Main state updates from Rust (~4Hz when playing)
    unlisteners.push(
      listen<RustAudioState>('audio:state', (event) => applyRustState(event.payload))
    );

    // Track changed event
    unlisteners.push(
      listen<{ track: RustTrackInfo }>('audio:track-changed', (event) => {
        // Track info comes from Rust, but we maintain the full Track object
        // from our queue for additional fields (liked, format, etc.)
        const rustTrack = event.payload.track;
        const fullTrack = currentTrackRef.current;

        if (fullTrack && fullTrack.id === rustTrack.id) {
          setState(s => ({ ...s, currentTrack: fullTrack }));
        }
      })
    );

    // Track ended event - handle auto-advance
    unlisteners.push(
      listen<{ track_id: string }>('audio:track-ended', () => {
        // This is handled by the handleTrackEnded function below
        handleTrackEndedRef.current?.();
      })
    );

    // Initial state sync
    invoke<RustAudioState>('audio_get_state').then(applyRustState).catch(() => {
      // Audio engine not ready yet, that's OK
    });

    return () => {
      unlisteners.forEach(p => p.then(unlisten => unlisten()));
    };
  }, [applyRustState]);

  // Ref for track ended handler (updated when queue changes)
  const handleTrackEndedRef = useRef<(() => void) | null>(null);

  // Click-to-sound timing (dev log): from playTrack to the first playing state.
  const clickAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (state.isPlaying && !state.isLoading && clickAtRef.current !== null) {
      perfMark(`click-to-sound ${state.currentTrack?.id.startsWith('spotify:') ? 'spotify' : 'navidrome'}`, clickAtRef.current);
      clickAtRef.current = null;
    }
  }, [state.isPlaying, state.isLoading, state.currentTrack]);

  // Prefetch the next queued track so advancing has no load gap: librespot
  // preloads Spotify tracks, the engine starts the Subsonic download early.
  const preloadedRef = useRef<string | null>(null);
  useEffect(() => {
    if (isShuffled || !state.currentTrack) return;
    const next = queueTracks[0];
    if (!next || next.id === preloadedRef.current) return;
    preloadedRef.current = next.id;
    if (next.id.startsWith('spotify:')) {
      invoke('spotify_preload', { uri: next.id }).catch(() => {});
    } else if (api) {
      invoke('audio_preload', { sourceUrl: api.getStreamUrl(next.id) }).catch(() => {});
    }
  }, [queueTracks, state.currentTrack, isShuffled, api]);

  // Internal play function
  const playTrackInternal = useCallback((track: Track) => {
    const rustTrack = toRustTrack(track);
    clickAtRef.current = performance.now();

    if (track.id.startsWith('spotify:')) {
      currentTrackRef.current = track;
      setState(s => ({ ...s, currentTrack: track, error: null }));
      if (!spotifyActiveRef.current) invoke('audio_stop').catch(() => {});
      spotifyActiveRef.current = true;
      invoke('spotify_play', { track: rustTrack, uri: track.id }).catch((err) => {
        setState(s => ({ ...s, error: String(err), isLoading: false }));
      });
      return;
    }

    if (!api) return;
    if (spotifyActiveRef.current) {
      invoke('spotify_stop').catch(() => {});
      spotifyActiveRef.current = false;
    }

    currentTrackRef.current = track;
    setState(s => ({ ...s, currentTrack: track, error: null }));

    const streamUrl = api.getStreamUrl(track.id);

    invoke('audio_play_track', {
      track: rustTrack,
      sourceUrl: streamUrl,
    }).catch((err) => {
      setState(s => ({ ...s, error: String(err), isLoading: false }));
    });
  }, [api]);

  const queueEndRef = useRef<QueueEndHandler | null>(null);
  const setQueueEndHandler = useCallback((h: QueueEndHandler | null) => { queueEndRef.current = h; }, []);

  // Shared queue advancement logic used by both next() and auto-advance on track end
  const advanceQueue = useCallback((isAutoAdvance: boolean) => {
    // Repeat one: only on auto-advance (track ended naturally)
    if (isAutoAdvance && repeatMode === 'one') {
      const track = currentTrackRef.current;
      if (track) {
        playTrackInternal(track);
      }
      return;
    }

    if (queueTracks.length === 0) {
      if (repeatMode === 'all' && playQueue.length > 0) {
        const firstTrack = playQueue[0];
        setPlayQueue(playQueue);
        setQueueIndex(0);
        playTrackInternal(firstTrack);
        setQueueTracks(playQueue.slice(1));
        return;
      }
      // Nothing queued: let a registered source (the radio) supply the next track.
      const h = queueEndRef.current;
      if (!h) return;
      const from = currentTrackRef.current?.id;
      const idx = queueIndex;
      Promise.resolve().then(h).then(t => {
        // Played something else meanwhile: that wins.
        if (!t || currentTrackRef.current?.id !== from) return;
        setPlayQueue(prev => [...prev.slice(0, idx + 1), t]);
        setQueueIndex(idx + 1);
        playTrackInternal(t);
      }).catch(() => {});
      return;
    }

    let nextTrack: Track;
    if (isShuffled) {
      const randomIndex = Math.floor(Math.random() * queueTracks.length);
      nextTrack = queueTracks[randomIndex];
      setQueueTracks(prev => prev.filter((_, i) => i !== randomIndex));
    } else {
      nextTrack = queueTracks[0];
      setQueueTracks(prev => prev.slice(1));
    }

    setPlayQueue(prev => [...prev.slice(0, queueIndex + 1), nextTrack]);
    setQueueIndex(i => i + 1);
    playTrackInternal(nextTrack);
  }, [queueIndex, playQueue, queueTracks, repeatMode, isShuffled, playTrackInternal, setQueueTracks]);

  // Handle track ended - auto-advance
  const handleTrackEnded = useCallback(() => {
    advanceQueue(true);
  }, [advanceQueue]);

  // Keep the ref updated
  useEffect(() => {
    handleTrackEndedRef.current = handleTrackEnded;
  }, [handleTrackEnded]);

  // Public play function with queue support
  const playTrack = useCallback((track: Track, queue?: Track[]) => {
    if (queue && queue.length > 0) {
      setPlayQueue(queue);
      const index = queue.findIndex(t => t.id === track.id);
      setQueueIndex(index >= 0 ? index : 0);
      // Sync remaining tracks to ServerContext queue
      const remaining = queue.slice(index + 1);
      setQueueTracks(remaining);
    } else {
      // Single track - preserve existing queue, just play this track now
      setPlayQueue([track, ...queueTracks]);
      setQueueIndex(0);
    }
    playTrackInternal(track);
  }, [playTrackInternal, setQueueTracks, queueTracks]);

  const pause = useCallback(() => {
    cmd('pause');
  }, [cmd]);

  const resume = useCallback(() => {
    cmd('resume');
  }, [cmd]);

  const togglePlay = useCallback(() => {
    cmd('toggle_play');
  }, [cmd]);

  const next = useCallback(() => {
    advanceQueue(false);
  }, [advanceQueue]);

  const previous = useCallback(() => {
    // If more than 3 seconds in, restart current track
    if (progress.value.currentTime > 3) {
      cmd('seek', { timeSecs: 0 });
      return;
    }
    // Otherwise go to previous
    if (queueIndex > 0) {
      const prevTrack = playQueue[queueIndex - 1];
      setQueueIndex(i => i - 1);
      playTrackInternal(prevTrack);
    }
  }, [queueIndex, playQueue, playTrackInternal, progress, cmd]);

  const seek = useCallback((time: number) => {
    cmd('seek', { timeSecs: time });
  }, [cmd]);

  const seekPercent = useCallback((percent: number) => {
    if (spotifyActiveRef.current) {
      cmd('seek', { timeSecs: progress.value.duration * (percent / 100) });
    } else {
      invoke('audio_seek_percent', { percent }).catch(() => {});
    }
  }, [cmd, progress]);

  const setVolume = useCallback((volume: number) => {
    const clampedVolume = Math.max(0, Math.min(1, volume));
    // Keep both engines in step so switching sources keeps the level.
    invoke('audio_set_volume', { volume: clampedVolume }).catch(() => {});
    invoke('spotify_set_volume', { volume: clampedVolume }).catch(() => {});
  }, []);

  const toggleMute = useCallback(() => {
    cmd('toggle_mute');
  }, [cmd]);

  const toggleShuffle = useCallback(() => {
    setIsShuffled(prev => !prev);
  }, []);

  const cycleRepeat = useCallback(() => {
    setRepeatMode(prev => {
      if (prev === 'off') return 'all';
      if (prev === 'all') return 'one';
      return 'off';
    });
  }, []);

  // Desktop integration: MPRIS, track-change notification, user hook.
  useMediaIntegration(state.currentTrack, state.isPlaying, {
    play: resume,
    pause,
    toggle: togglePlay,
    next,
    previous,
    stop: pause,
    seek,
    position: () => progress.value.currentTime,
  });

  const value = useMemo<AudioContextType>(() => ({
    state,
    playTrack,
    pause,
    resume,
    togglePlay,
    next,
    previous,
    seek,
    seekPercent,
    setVolume,
    toggleMute,
    isShuffled,
    repeatMode,
    toggleShuffle,
    cycleRepeat,
    setQueueEndHandler,
  }), [state, playTrack, pause, resume, togglePlay, next, previous, seek, seekPercent, setVolume, toggleMute, isShuffled, repeatMode, toggleShuffle, cycleRepeat, setQueueEndHandler]);

  return (
    <AudioContext.Provider value={value}>
      <ProgressContext.Provider value={progress}>
        {children}
      </ProgressContext.Provider>
    </AudioContext.Provider>
  );
}

/**
 * Playback position and duration, updated ~4x/s while playing. Subscribe from
 * the smallest component that needs it (progress bar, time label); the rest of
 * the tree never re-renders on a tick.
 */
export function useAudioProgress(): AudioProgress {
  const store = useContext(ProgressContext);
  if (!store) throw new Error('useAudioProgress must be used within an AudioProvider');
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Non-subscribing handle: `.current` is the latest progress. Never triggers a render. */
export function useAudioProgressRef(): { readonly current: AudioProgress } {
  const store = useContext(ProgressContext);
  if (!store) throw new Error('useAudioProgressRef must be used within an AudioProvider');
  return store;
}

export function useAudio() {
  const context = useContext(AudioContext);
  if (!context) {
    throw new Error('useAudio must be used within an AudioProvider');
  }
  return context;
}
