use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MbArtist {
    pub id: String,
    pub name: String,
    pub disambiguation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MbAlbum {
    pub id: String,
    pub title: String,
    pub year: String,
    #[serde(rename = "type")]
    pub release_type: String,
    pub secondary_types: Vec<String>,
}

// ── Release classification ────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ReleaseCategory {
    StudioAlbum,
    Ep,
    Live,
    Compilation,
    Mixtape,
    Single,
    Soundtrack,
    Demo,
    Remix,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassifiedAlbum {
    pub id: String,
    pub title: String,
    pub year: String,
    #[serde(rename = "type")]
    pub release_type: String,
    pub secondary_types: Vec<String>,
    pub category: ReleaseCategory,
    pub confidence: f32,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumRequest {
    pub artist: String,
    pub album: String,
    pub year: String,
    pub genre: String,
    pub tracks: Option<Vec<String>>,
    #[serde(default)]
    pub prefer_clean: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SongRequest {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub year: String,
    pub genre: String,
    pub track_num: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtSearchResult {
    pub id: String,
    pub title: String,
    pub duration: String,
    pub channel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStatus {
    Pending,
    Downloading,
    Complete,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum TrackStatus {
    Searching,
    Downloading,
    Tagging,
    Done,
    Error,
    FetchingCover,
    FetchingTracklist,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgress {
    pub album_index: usize,
    pub total_albums: usize,
    pub artist: String,
    pub album: String,
    pub track_index: usize,
    pub total_tracks: usize,
    pub track_name: String,
    pub status: TrackStatus,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadState {
    pub is_active: bool,
    pub albums: Vec<AlbumDownloadState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveTrack {
    pub track_index: usize,
    pub track_name: String,
    pub status: TrackStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumDownloadState {
    pub artist: String,
    pub album: String,
    pub status: DownloadStatus,
    pub completed_tracks: usize,
    pub total_tracks: usize,
    pub error: Option<String>,
    pub active_tracks: Vec<ActiveTrack>,
}

/// Represents a queued work item for the download worker.
#[derive(Debug, Clone)]
pub enum QueueItem {
    Album(AlbumRequest),
    Song { song: SongRequest, video_id: String },
}
