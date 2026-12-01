//! Library data model. Serializes to exactly the shapes in `types.ts`
//! (camelCase, optional fields omitted) so the frontend renders it as is.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceId {
    Navidrome,
    Spotify,
}

impl SourceId {
    pub fn label(self) -> &'static str {
        match self {
            SourceId::Navidrome => "Navidrome",
            SourceId::Spotify => "Spotify",
        }
    }

    pub fn file_stem(self) -> &'static str {
        match self {
            SourceId::Navidrome => "navidrome",
            SourceId::Spotify => "spotify",
        }
    }
}

/// The single source of truth for which source owns an id: `spotify:` prefix = Spotify.
pub fn source_of_id(id: &str) -> SourceId {
    if id.starts_with("spotify:") {
        SourceId::Spotify
    } else {
        SourceId::Navidrome
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceRef {
    pub source: SourceId,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    pub album: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    /// "M:SS"
    pub duration: String,
    pub bitrate: String,
    pub format: String,
    pub liked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceId>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<String>,
    pub track_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// 'xl' | 'large' | 'medium' | 'small'
    pub size: String,
    pub cover: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub liked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternates: Option<Vec<SourceRef>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Artist {
    pub id: String,
    pub name: String,
    pub genre: String,
    pub album_count: u32,
    pub cover: String,
    pub desc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternates: Option<Vec<SourceRef>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub title: String,
    pub cover: String,
    pub desc: String,
    pub count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items_hidden: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SearchResults {
    pub songs: Vec<Track>,
    pub albums: Vec<Album>,
    pub artists: Vec<Artist>,
}

/// Everything one source contributes to the library lists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourceSnapshot {
    pub albums: Vec<Album>,
    pub artists: Vec<Artist>,
    pub playlists: Vec<Playlist>,
    pub starred_tracks: Vec<Track>,
    pub starred_albums: Vec<Album>,
    /// Unix seconds when this was fetched; 0 = never.
    #[serde(default)]
    pub fetched_at: u64,
    /// Identifies the account/server the snapshot belongs to (e.g. url|user).
    #[serde(default)]
    pub key: String,
}

/// Album display size from track count (same thresholds as services/subsonic.ts).
pub fn album_size(track_count: u32) -> &'static str {
    if track_count >= 20 {
        "xl"
    } else if track_count >= 14 {
        "large"
    } else if track_count >= 8 {
        "medium"
    } else {
        "small"
    }
}

/// "M:SS" from whole seconds.
pub fn format_duration_secs(secs: u64) -> String {
    format!("{}:{:02}", secs / 60, secs % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn track_serializes_like_types_ts() {
        let t = Track {
            id: "spotify:track:x".into(),
            title: "T".into(),
            artist: "A".into(),
            album: "B".into(),
            duration: "3:05".into(),
            bitrate: "320".into(),
            format: "Spotify".into(),
            liked: true,
            source: Some(SourceId::Spotify),
            ..Default::default()
        };
        let v = serde_json::to_value(&t).unwrap();
        assert_eq!(v["source"], "spotify");
        assert_eq!(v["duration"], "3:05");
        assert!(v.get("artistId").is_none());
        assert!(v.get("cover").is_none());
    }

    #[test]
    fn album_round_trips_with_alternates() {
        let a = Album {
            id: "n1".into(),
            title: "X".into(),
            artist: "Y".into(),
            track_count: 10,
            size: "medium".into(),
            cover: "c".into(),
            source: Some(SourceId::Navidrome),
            alternates: Some(vec![SourceRef { source: SourceId::Spotify, id: "spotify:album:1".into() }]),
            ..Default::default()
        };
        let s = serde_json::to_string(&a).unwrap();
        assert!(s.contains("\"trackCount\":10"));
        let back: Album = serde_json::from_str(&s).unwrap();
        assert_eq!(back, a);
    }

    #[test]
    fn sizes_and_durations() {
        assert_eq!(album_size(25), "xl");
        assert_eq!(album_size(14), "large");
        assert_eq!(album_size(8), "medium");
        assert_eq!(album_size(3), "small");
        assert_eq!(format_duration_secs(185), "3:05");
        assert_eq!(format_duration_secs(0), "0:00");
    }

    #[test]
    fn source_routing() {
        assert_eq!(source_of_id("spotify:track:1"), SourceId::Spotify);
        assert_eq!(source_of_id("abc"), SourceId::Navidrome);
    }
}
