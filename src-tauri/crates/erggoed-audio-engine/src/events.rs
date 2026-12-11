use serde::Serialize;
use std::path::PathBuf;

use crate::state::{AudioState, TrackInfo};

#[derive(Clone, Serialize)]
pub struct AudioStateEvent {
    pub current_track: Option<TrackInfo>,
    pub is_playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub volume: f32,
    pub is_muted: bool,
    pub is_loading: bool,
    pub error: Option<String>,
}

impl From<&AudioState> for AudioStateEvent {
    fn from(state: &AudioState) -> Self {
        Self {
            current_track: state.current_track.clone(),
            is_playing: state.is_playing,
            position_secs: state.position_secs,
            duration_secs: state.duration_secs,
            volume: state.volume,
            is_muted: state.is_muted,
            is_loading: state.is_loading,
            error: state.error.clone(),
        }
    }
}

#[derive(Clone, Serialize)]
pub struct TrackChangedEvent {
    pub track: TrackInfo,
}

#[derive(Clone, Serialize)]
pub struct TrackEndedEvent {
    pub track_id: String,
}

/// Where the engine reports to. The desktop app passes its Tauri `AppHandle`
/// (see `TauriHost`); the iOS app implements this over UniFFI. Called from the
/// audio thread, so implementations must not block.
pub trait EngineHost: Send + Sync + 'static {
    fn state_changed(&self, event: AudioStateEvent);
    fn track_changed(&self, track: TrackInfo);
    fn track_ended(&self, track_id: String);
    /// Directory for the loudness cache, if the host has one.
    fn cache_dir(&self) -> Option<PathBuf>;
}

#[cfg(feature = "tauri")]
pub struct TauriHost(pub tauri::AppHandle);

#[cfg(feature = "tauri")]
impl EngineHost for TauriHost {
    fn state_changed(&self, event: AudioStateEvent) {
        use tauri::Emitter;
        let _ = self.0.emit("audio:state", event);
    }

    fn track_changed(&self, track: TrackInfo) {
        use tauri::Emitter;
        let _ = self.0.emit("audio:track-changed", TrackChangedEvent { track });
    }

    fn track_ended(&self, track_id: String) {
        use tauri::Emitter;
        let _ = self.0.emit("audio:track-ended", TrackEndedEvent { track_id });
    }

    fn cache_dir(&self) -> Option<PathBuf> {
        use tauri::Manager;
        self.0.path().app_cache_dir().ok()
    }
}
