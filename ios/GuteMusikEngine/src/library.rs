//! The desktop app's library (src-tauri/crates/erggoed-library) for Swift:
//! cached per-source snapshots, Navidrome + Spotify merge/dedupe, instant
//! search over your own library, remote search. Payloads cross as JSON in the
//! desktop's `types.ts` shapes, so Swift decodes them with Codable models and
//! the two apps can't drift apart on what a merged library is.
//!
//! Calls block; Swift makes them off the main thread. Spotify Web API calls go
//! through `SpotifyClient`, which holds the Spotify login.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use erggoed_library::{model::Album, subsonic::SubsonicConfig, Enabled, LibraryState, SharedLibraryState, SyncScope};
use serde_json::Value;

use crate::spotify::SpotifyClient;
use crate::EngineError;

// policy: Subsonic request timeout. Config policy matching the desktop app's
// shared client (src-tauri/src/http.rs), not an observed server number.
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

/// Implemented in Swift. Hears each source ("navidrome" / "spotify") whose
/// snapshot a sync replaced, so the UI can re-read `get`.
#[uniffi::export(with_foreign)]
pub trait LibraryListener: Send + Sync {
    fn on_updated(&self, source: String);
}

#[derive(uniffi::Object)]
pub struct LibraryClient {
    rt: tokio::runtime::Runtime,
    state: SharedLibraryState,
    spotify: Arc<SpotifyClient>,
    http: reqwest::Client,
    listener: Arc<dyn LibraryListener>,
}

fn err(message: impl Into<String>) -> EngineError {
    EngineError::Failed { message: message.into() }
}

fn json<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".into())
}

fn source_name(src: erggoed_library::model::SourceId) -> String {
    serde_json::to_value(src).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
}

impl LibraryClient {
    /// The Spotify Web API getter the library fetches with: a path or a full
    /// `next` URL, answered as JSON through `SpotifyClient::api` (blocking, so
    /// it runs on tokio's blocking pool).
    fn spotify_get(&self) -> impl Fn(String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send>> {
        let spotify = self.spotify.clone();
        move |path: String| {
            let spotify = spotify.clone();
            Box::pin(async move {
                let text = tokio::task::spawn_blocking(move || spotify.api(path, None, None))
                    .await
                    .map_err(|e| e.to_string())?
                    .map_err(|e| e.to_string())?;
                serde_json::from_str(&text).map_err(|e| e.to_string())
            })
        }
    }
}

#[uniffi::export]
impl LibraryClient {
    /// `data_dir` holds the snapshots (pass Application Support); they load now.
    #[uniffi::constructor]
    pub fn new(
        data_dir: String,
        spotify: Arc<SpotifyClient>,
        listener: Arc<dyn LibraryListener>,
    ) -> Result<Arc<Self>, EngineError> {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("gutemusik-library")
            .enable_all()
            .build()
            .map_err(|e| err(e.to_string()))?;
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent("GuteMusik")
            .build()
            .map_err(|e| err(e.to_string()))?;
        let state = LibraryState::open(PathBuf::from(data_dir).join("library"));
        Ok(Arc::new(Self { rt, state, spotify, http, listener }))
    }

    /// Points the library at a Subsonic server (pings it first).
    pub fn subsonic_connect(&self, url: String, username: String, password: String) -> Result<(), EngineError> {
        let cfg = SubsonicConfig { url, username, password };
        self.rt.block_on(self.state.subsonic_connect(cfg, self.http.clone())).map_err(err)
    }

    pub fn subsonic_disconnect(&self) {
        self.state.subsonic_disconnect();
    }

    /// Forget the Spotify snapshot (on logout).
    pub fn spotify_forget(&self) {
        self.state.spotify_forget();
    }

    /// The merged library (`RustLibrary` in types.ts) from the cached
    /// snapshots. Never touches the network.
    pub fn get(&self, navidrome: bool, spotify: bool) -> String {
        json(&self.state.get(Enabled { navidrome, spotify }))
    }

    /// Refreshes the enabled sources; `scope` is "all", "starred" or
    /// "playlists". Returns the merged library; failures land in `errors`.
    pub fn sync(&self, navidrome: bool, spotify: bool, scope: String) -> String {
        let scope = match scope.as_str() {
            "starred" => SyncScope::Starred,
            "playlists" => SyncScope::Playlists,
            _ => SyncScope::All,
        };
        let get = self.spotify_get();
        let listener = self.listener.clone();
        let lib = self.rt.block_on(self.state.sync(Enabled { navidrome, spotify }, scope, &get, move |src| {
            listener.on_updated(source_name(src))
        }));
        json(&lib)
    }

    /// Instant search over the cached library (`SearchResults` in types.ts).
    pub fn search_local(&self, navidrome: bool, spotify: bool, query: String) -> String {
        json(&self.state.search_local(Enabled { navidrome, spotify }, &query))
    }

    /// Both sources' remote search, merged, plus local hits they missed.
    pub fn search(&self, navidrome: bool, spotify: bool, query: String) -> String {
        let get = self.spotify_get();
        json(&self.rt.block_on(self.state.search(Enabled { navidrome, spotify }, &query, &get)))
    }

    /// Optimistic like/unlike. `album_json` (an `Album`) adds a newly saved
    /// Spotify album to the list right away.
    pub fn set_liked(&self, id: String, liked: bool, album_json: Option<String>) {
        let album = album_json.and_then(|s| serde_json::from_str::<Album>(&s).ok());
        self.state.set_liked(&id, liked, album);
    }

    /// Stream URL for a Navidrome track id.
    pub fn stream_url(&self, id: String) -> Result<String, EngineError> {
        self.state.stream_url(&id).map_err(err)
    }
}
