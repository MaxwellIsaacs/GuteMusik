//! Swift-facing wrapper around GuteMusik's Rust audio engine.
//!
//! The iOS app owns the queue, the audio session and Now Playing; this crate
//! only decodes and plays one stream at a time (plus one preloaded), exactly as
//! the desktop app uses the engine. Callbacks arrive on the engine's audio
//! thread, so the Swift side must hop to its own executor before touching UI.

use std::path::PathBuf;
use std::sync::Arc;

use erggoed_audio_engine::engine::AudioEngineHandle;
use erggoed_audio_engine::events::{AudioStateEvent, EngineHost};
use erggoed_audio_engine::state::TrackInfo;

uniffi::setup_scaffolding!("gutemusik_engine");

mod spotify;
pub use spotify::{SpotifyClient, SpotifyLogin, SpotifyStatus, SpotifyTrack};

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum EngineError {
    #[error("{message}")]
    Failed { message: String },
}

impl From<String> for EngineError {
    fn from(message: String) -> Self {
        EngineError::Failed { message }
    }
}

/// What the engine reports four times a second while playing, and on every change.
#[derive(Debug, Clone, uniffi::Record)]
pub struct EngineState {
    pub track_id: Option<String>,
    pub is_playing: bool,
    pub is_loading: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub volume: f32,
    pub error: Option<String>,
}

impl From<AudioStateEvent> for EngineState {
    fn from(e: AudioStateEvent) -> Self {
        Self {
            track_id: e.current_track.map(|t| t.id),
            is_playing: e.is_playing,
            is_loading: e.is_loading,
            position_secs: e.position_secs,
            duration_secs: e.duration_secs,
            volume: e.volume,
            error: e.error,
        }
    }
}

/// Implemented in Swift (`RustAudioEngine`).
#[uniffi::export(with_foreign)]
pub trait EngineListener: Send + Sync {
    fn on_state(&self, state: EngineState);
    fn on_track_changed(&self, track_id: String);
    fn on_track_ended(&self, track_id: String);
}

struct ListenerHost {
    listener: Arc<dyn EngineListener>,
    cache_dir: Option<PathBuf>,
}

impl EngineHost for ListenerHost {
    fn state_changed(&self, event: AudioStateEvent) {
        self.listener.on_state(event.into());
    }
    fn track_changed(&self, track: TrackInfo) {
        self.listener.on_track_changed(track.id);
    }
    fn track_ended(&self, track_id: String) {
        self.listener.on_track_ended(track_id);
    }
    fn cache_dir(&self) -> Option<PathBuf> {
        self.cache_dir.clone()
    }
}

#[derive(uniffi::Object)]
pub struct GuteMusikEngine {
    handle: AudioEngineHandle,
}

#[uniffi::export]
impl GuteMusikEngine {
    /// `cache_dir` holds the loudness cache (pass the app's Caches directory).
    #[uniffi::constructor]
    pub fn new(listener: Arc<dyn EngineListener>, cache_dir: Option<String>) -> Result<Arc<Self>, EngineError> {
        let host = Arc::new(ListenerHost { listener, cache_dir: cache_dir.map(PathBuf::from) });
        let handle = AudioEngineHandle::with_host(host, "gutemusik-audio")?;
        Ok(Arc::new(Self { handle }))
    }

    /// Plays an http(s) stream or a local file path. Subsonic auth travels in the URL.
    pub fn play(&self, track_id: String, url: String, duration_secs: f64) -> Result<(), EngineError> {
        let track = TrackInfo {
            id: track_id,
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            duration_secs,
            cover_url: None,
        };
        Ok(self.handle.play_track(track, &url)?)
    }

    /// Starts downloading the next track so `play` with the same URL starts from memory.
    pub fn preload(&self, url: String) {
        self.handle.preload(&url);
    }

    pub fn pause(&self) {
        self.handle.pause();
    }

    pub fn resume(&self) {
        self.handle.resume();
    }

    pub fn stop(&self) {
        self.handle.stop();
    }

    pub fn seek(&self, position_secs: f64) {
        self.handle.seek(position_secs);
    }

    /// 0.0 to 1.0, before the engine's own loudness normalisation.
    pub fn set_volume(&self, volume: f32) {
        self.handle.set_volume(volume);
    }

    pub fn state(&self) -> EngineState {
        let s = self.handle.get_state();
        EngineState {
            track_id: s.current_track.map(|t| t.id),
            is_playing: s.is_playing,
            is_loading: s.is_loading,
            position_secs: s.position_secs,
            duration_secs: s.duration_secs,
            volume: s.volume,
            error: s.error,
        }
    }
}
