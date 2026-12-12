//! Tauri commands over the shared library crate (crates/erggoed-library), which
//! owns fetching, caching, merge/dedupe and search. This file only adapts it to
//! Tauri: the data dir, the shared HTTP client, Spotify Web API calls through
//! `SpotifyState`, and the `library:updated` event.

use std::path::PathBuf;
use std::time::Instant;

use tauri::{Emitter, Manager};

pub use erggoed_library::{
    model::{Album, SearchResults},
    subsonic::SubsonicConfig,
    Enabled, Library, LibraryState, SharedLibraryState, SyncScope, UPDATED_EVENT,
};

use crate::spotify::SpotifyState;

/// Loads the persisted snapshots from the app data dir.
pub fn load(app: &tauri::AppHandle) -> SharedLibraryState {
    let dir = app
        .path()
        .app_data_dir()
        .map(|d| d.join("library"))
        .unwrap_or_else(|_| PathBuf::from("library"));
    LibraryState::open(dir)
}

/// Point the Rust library at a Subsonic server (pings it first). Replaces the
/// cached Navidrome snapshot if it belongs to another server/account.
#[tauri::command]
pub async fn library_subsonic_connect(
    state: tauri::State<'_, SharedLibraryState>,
    url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    state
        .subsonic_connect(SubsonicConfig { url, username, password }, crate::http::client().clone())
        .await
}

#[tauri::command]
pub async fn library_subsonic_disconnect(state: tauri::State<'_, SharedLibraryState>) -> Result<(), String> {
    state.subsonic_disconnect();
    Ok(())
}

/// Forget the Spotify snapshot (on logout).
#[tauri::command]
pub async fn library_spotify_forget(state: tauri::State<'_, SharedLibraryState>) -> Result<(), String> {
    state.spotify_forget();
    Ok(())
}

/// The merged library from the in-memory snapshots. Never touches the network.
#[tauri::command]
pub async fn library_get(state: tauri::State<'_, SharedLibraryState>, enabled: Enabled) -> Result<Library, String> {
    let lib = state.get(enabled);
    log::info!(
        "library: get {enabled:?} -> {} albums at +{}ms since launch",
        lib.albums.len(),
        crate::since_start().as_millis()
    );
    Ok(lib)
}

/// Refresh the enabled sources (concurrently), persist, emit `library:updated`
/// as each source lands, and return the merged result.
#[tauri::command]
pub async fn library_sync(
    app: tauri::AppHandle,
    state: tauri::State<'_, SharedLibraryState>,
    spotify: tauri::State<'_, SpotifyState>,
    enabled: Enabled,
    scope: Option<SyncScope>,
) -> Result<Library, String> {
    let (app_ref, sp) = (&app, spotify.inner());
    let get = |path: String| async move { crate::spotify::api_get(app_ref, sp, &path).await };
    let emit = |src| {
        let _ = app.emit(UPDATED_EVENT, src);
    };
    Ok(state.sync(enabled, scope.unwrap_or_default(), &get, emit).await)
}

/// Instant search over the cached, merged library.
#[tauri::command]
pub async fn library_search_local(
    state: tauri::State<'_, SharedLibraryState>,
    enabled: Enabled,
    query: String,
) -> Result<SearchResults, String> {
    Ok(state.search_local(enabled, &query))
}

/// Remote search on every enabled source concurrently, merged, plus local hits
/// the remote did not return.
#[tauri::command]
pub async fn library_search(
    app: tauri::AppHandle,
    state: tauri::State<'_, SharedLibraryState>,
    spotify: tauri::State<'_, SpotifyState>,
    enabled: Enabled,
    query: String,
) -> Result<SearchResults, String> {
    let t0 = Instant::now();
    let (app_ref, sp) = (&app, spotify.inner());
    let get = |path: String| async move { crate::spotify::api_get(app_ref, sp, &path).await };
    let r = state.search(enabled, &query, &get).await;
    log::debug!("library: search command {query:?} in {:?}", t0.elapsed());
    Ok(r)
}

/// Optimistic like/unlike applied to the owning source's snapshot.
#[tauri::command]
pub async fn library_set_liked(
    state: tauri::State<'_, SharedLibraryState>,
    id: String,
    liked: bool,
    album: Option<Album>,
) -> Result<(), String> {
    state.set_liked(&id, liked, album);
    Ok(())
}

/// Stream URL for a Navidrome track id, built in Rust so the frontend need not
/// hold the password.
#[tauri::command]
pub async fn library_stream_url(state: tauri::State<'_, SharedLibraryState>, id: String) -> Result<String, String> {
    state.stream_url(&id)
}
