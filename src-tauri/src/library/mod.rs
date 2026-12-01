//! The library lives in Rust: per-source snapshots (Navidrome, Spotify) are
//! fetched here on a shared keep-alive client, merged/deduped here, persisted
//! as JSON snapshots under app_data/library/, and served to the webview as one
//! ready-to-render payload. Startup shows the last snapshot instantly and a
//! background sync emits `library:updated` (payload: the source id) when fresh
//! data lands; the frontend then re-reads `library_get`.

pub mod merge;
pub mod model;
pub mod normalize;
pub mod search;
pub mod spotify_src;
pub mod subsonic;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::spotify::SpotifyState;
use merge::{merge_albums, merge_artists, merge_search, merge_tracks};
use model::{Album, Artist, Playlist, SearchResults, SourceId, SourceSnapshot, Track};
use search::SearchIndex;
use subsonic::{SubsonicClient, SubsonicConfig};

pub const UPDATED_EVENT: &str = "library:updated";
/// Order in which the Navidrome album wall is listed (what ServerContext used).
const NAVIDROME_ALBUM_ORDER: &str = "newest";

/// Which sources a request wants. Both default to false so a stale cache is
/// never shown for a source the frontend has decided is gone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Deserialize)]
pub struct Enabled {
    #[serde(default)]
    pub navidrome: bool,
    #[serde(default)]
    pub spotify: bool,
}

/// What a sync should refresh.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncScope {
    #[default]
    All,
    Starred,
    Playlists,
}

/// The merged library the frontend renders.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub albums: Vec<Album>,
    pub artists: Vec<Artist>,
    pub playlists: Vec<Playlist>,
    pub starred_tracks: Vec<Track>,
    pub starred_albums: Vec<Album>,
    /// Sources that contributed (have a snapshot and were enabled).
    pub sources: Vec<SourceId>,
    /// Unix seconds each enabled source was last fetched (0 = cache missing).
    pub fetched_at: HashMap<SourceId, u64>,
    /// Per-source failures of the sync that produced this payload.
    pub errors: Vec<String>,
}

#[derive(Default)]
struct Inner {
    subsonic: Option<SubsonicClient>,
    snapshots: HashMap<SourceId, SourceSnapshot>,
    /// Merged view + search index per requested `Enabled`; cleared when a snapshot changes.
    merged: HashMap<Enabled, (Arc<Library>, Arc<SearchIndex>)>,
}

pub struct LibraryState {
    inner: RwLock<Inner>,
    dir: PathBuf,
}

#[derive(Clone)]
pub struct SharedLibraryState(pub Arc<LibraryState>);

impl std::ops::Deref for SharedLibraryState {
    type Target = LibraryState;
    fn deref(&self) -> &LibraryState {
        &self.0
    }
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Merge the enabled snapshots. Navidrome is primary, Spotify secondary.
pub fn merge_snapshots(nav: Option<&SourceSnapshot>, sp: Option<&SourceSnapshot>) -> Library {
    let empty = SourceSnapshot::default();
    let n = nav.unwrap_or(&empty);
    let s = sp.unwrap_or(&empty);
    let mut sources = Vec::new();
    let mut fetched_at = HashMap::new();
    if let Some(n) = nav {
        sources.push(SourceId::Navidrome);
        fetched_at.insert(SourceId::Navidrome, n.fetched_at);
    }
    if let Some(s) = sp {
        sources.push(SourceId::Spotify);
        fetched_at.insert(SourceId::Spotify, s.fetched_at);
    }
    Library {
        albums: merge_albums(&n.albums, &s.albums),
        artists: merge_artists(&n.artists, &s.artists),
        playlists: n.playlists.iter().chain(s.playlists.iter()).cloned().collect(),
        starred_tracks: merge_tracks(&n.starred_tracks, &s.starred_tracks),
        starred_albums: merge_albums(&n.starred_albums, &s.starred_albums),
        sources,
        fetched_at,
        errors: Vec::new(),
    }
}

/// Remote results first (already merged across sources), then local hits the
/// remote did not return, so an instant local match never disappears when the
/// remote answer lands.
pub fn combine_search(local: &SearchResults, remote: SearchResults) -> SearchResults {
    fn extend<T: Clone>(out: &mut Vec<T>, local: &[T], id: impl Fn(&T) -> &str) {
        let seen: std::collections::HashSet<String> = out.iter().map(|x| id(x).to_string()).collect();
        out.extend(local.iter().filter(|x| !seen.contains(id(x))).cloned());
    }
    let mut r = remote;
    extend(&mut r.songs, &local.songs, |t| &t.id);
    extend(&mut r.albums, &local.albums, |a| &a.id);
    extend(&mut r.artists, &local.artists, |a| &a.id);
    r
}

/// Flip `liked` on every copy of `id` in a snapshot and drop unliked items from
/// the starred lists. Used for optimistic updates before the starred re-sync.
pub fn apply_liked(snap: &mut SourceSnapshot, id: &str, liked: bool) {
    for a in snap.albums.iter_mut().chain(snap.starred_albums.iter_mut()) {
        if a.id == id {
            a.liked = Some(liked);
        }
    }
    for t in snap.starred_tracks.iter_mut() {
        if t.id == id {
            t.liked = liked;
        }
    }
    if !liked {
        snap.starred_tracks.retain(|t| t.id != id);
        snap.starred_albums.retain(|a| a.id != id);
    }
}

/// Spotify's album list *is* the saved-albums list, so saving adds the album to
/// it (when the caller passes the album, newest first, like /me/albums) and
/// unsaving removes it. Other ids are left to `apply_liked`.
pub fn apply_spotify_album_save(snap: &mut SourceSnapshot, id: &str, liked: bool, album: Option<Album>) {
    if !id.starts_with("spotify:album:") {
        return;
    }
    if !liked {
        snap.albums.retain(|a| a.id != id);
        return;
    }
    let Some(a) = album.filter(|a| a.id == id) else { return };
    let a = Album { liked: Some(true), source: Some(SourceId::Spotify), alternates: None, ..a };
    if !snap.starred_albums.iter().any(|x| x.id == id) {
        snap.starred_albums.insert(0, a.clone());
    }
    if !snap.albums.iter().any(|x| x.id == id) {
        snap.albums.insert(0, a);
    }
}

impl LibraryState {
    /// Loads the persisted snapshots. Cheap: two small JSON files.
    pub fn load(app: &tauri::AppHandle) -> SharedLibraryState {
        let dir = app
            .path()
            .app_data_dir()
            .map(|d| d.join("library"))
            .unwrap_or_else(|_| PathBuf::from("library"));
        let _ = std::fs::create_dir_all(&dir);
        let t0 = Instant::now();
        let mut snapshots = HashMap::new();
        for src in [SourceId::Navidrome, SourceId::Spotify] {
            if let Some(s) = read_snapshot(&dir, src) {
                snapshots.insert(src, s);
            }
        }
        log::info!(
            "library: loaded {} cached source(s) in {:?}",
            snapshots.len(),
            t0.elapsed()
        );
        let st = SharedLibraryState(Arc::new(LibraryState {
            inner: RwLock::new(Inner { snapshots, ..Default::default() }),
            dir,
        }));
        // Pre-merge off the setup thread so the webview's first `library_get`
        // is a cache hit for whichever source set it asks for.
        let warm = st.clone();
        std::thread::spawn(move || {
            let have = |s| warm.inner.read().snapshots.contains_key(&s);
            let (n, sp) = (have(SourceId::Navidrome), have(SourceId::Spotify));
            for e in [Enabled { navidrome: n, spotify: sp }, Enabled { navidrome: false, spotify: sp }, Enabled { navidrome: n, spotify: false }] {
                warm.merged(e);
            }
        });
        st
    }

    fn subsonic(&self) -> Option<SubsonicClient> {
        self.inner.read().subsonic.clone()
    }

    fn put_snapshot(&self, src: SourceId, snap: SourceSnapshot) {
        write_snapshot(&self.dir, src, &snap);
        let mut g = self.inner.write();
        g.snapshots.insert(src, snap);
        g.merged.clear();
    }

    fn drop_snapshot(&self, src: SourceId) {
        let _ = std::fs::remove_file(snapshot_path(&self.dir, src));
        let mut g = self.inner.write();
        g.snapshots.remove(&src);
        g.merged.clear();
    }

    /// Merged library + index for `enabled`, from cache when unchanged.
    fn merged(&self, enabled: Enabled) -> (Arc<Library>, Arc<SearchIndex>) {
        if let Some((lib, idx)) = self.inner.read().merged.get(&enabled) {
            return (lib.clone(), idx.clone());
        }
        let t0 = Instant::now();
        let mut g = self.inner.write();
        if let Some((lib, idx)) = g.merged.get(&enabled) {
            return (lib.clone(), idx.clone());
        }
        let nav = if enabled.navidrome { g.snapshots.get(&SourceId::Navidrome) } else { None };
        let sp = if enabled.spotify { g.snapshots.get(&SourceId::Spotify) } else { None };
        let lib = merge_snapshots(nav, sp);
        // Search over everything the lists know: starred tracks, albums, artists.
        let idx = SearchIndex::build(&lib.starred_tracks, &lib.albums, &lib.artists);
        log::info!(
            "library: merged {} albums / {} artists / {} tracks / {} playlists in {:?}",
            lib.albums.len(),
            lib.artists.len(),
            lib.starred_tracks.len(),
            lib.playlists.len(),
            t0.elapsed()
        );
        let lib = Arc::new(lib);
        let idx = Arc::new(idx);
        g.merged.insert(enabled, (lib.clone(), idx.clone()));
        (lib, idx)
    }
}

fn snapshot_path(dir: &std::path::Path, src: SourceId) -> PathBuf {
    dir.join(format!("{}.json", src.file_stem()))
}

fn read_snapshot(dir: &std::path::Path, src: SourceId) -> Option<SourceSnapshot> {
    let bytes = std::fs::read(snapshot_path(dir, src)).ok()?;
    match serde_json::from_slice(&bytes) {
        Ok(s) => Some(s),
        Err(e) => {
            log::warn!("library: discarding unreadable {} snapshot: {e}", src.label());
            None
        }
    }
}

/// Atomic write: temp file + rename, so a crash mid-write never leaves a torn cache.
fn write_snapshot(dir: &std::path::Path, src: SourceId, snap: &SourceSnapshot) {
    let path = snapshot_path(dir, src);
    let tmp = path.with_extension("json.tmp");
    let res = serde_json::to_vec(snap)
        .map_err(|e| e.to_string())
        .and_then(|b| std::fs::write(&tmp, b).map_err(|e| e.to_string()))
        .and_then(|_| std::fs::rename(&tmp, &path).map_err(|e| e.to_string()));
    if let Err(e) = res {
        log::warn!("library: could not persist {} snapshot: {e}", src.label());
    }
}

// ─── Fetching ───────────────────────────────────────────────────────────────

async fn fetch_navidrome(
    client: &SubsonicClient,
    prev: Option<SourceSnapshot>,
    scope: SyncScope,
) -> Result<SourceSnapshot, String> {
    let t0 = Instant::now();
    let mut snap = prev.unwrap_or_default();
    match scope {
        SyncScope::All => {
            let (albums, artists, playlists, starred) = tokio::join!(
                client.albums(NAVIDROME_ALBUM_ORDER),
                client.artists(),
                client.playlists(),
                client.starred()
            );
            snap.albums = albums?;
            snap.artists = artists?;
            snap.playlists = playlists?;
            (snap.starred_tracks, snap.starred_albums) = starred?;
        }
        SyncScope::Starred => (snap.starred_tracks, snap.starred_albums) = client.starred().await?,
        SyncScope::Playlists => snap.playlists = client.playlists().await?,
    }
    snap.fetched_at = now_secs();
    snap.key = client.config().key();
    log::info!("library: navidrome {scope:?} fetched in {:?}", t0.elapsed());
    Ok(snap)
}

async fn fetch_spotify(
    app: &tauri::AppHandle,
    sp: &SpotifyState,
    prev: Option<SourceSnapshot>,
    scope: SyncScope,
) -> Result<SourceSnapshot, String> {
    let t0 = Instant::now();
    let get = |path: String| async move { crate::spotify::api_get(app, sp, &path).await };
    let mut snap = prev.unwrap_or_default();
    match scope {
        SyncScope::All => {
            let (albums, songs, artists, playlists) = tokio::join!(
                spotify_src::saved_albums(&get),
                spotify_src::liked_songs(&get),
                spotify_src::followed_artists(&get),
                spotify_src::playlists(&get)
            );
            let albums = albums?;
            snap.starred_albums = albums.clone();
            snap.albums = albums;
            snap.starred_tracks = songs?;
            snap.artists = artists?;
            snap.playlists = playlists?;
        }
        SyncScope::Starred => {
            let (albums, songs) = tokio::join!(spotify_src::saved_albums(&get), spotify_src::liked_songs(&get));
            let albums = albums?;
            snap.starred_albums = albums.clone();
            snap.albums = albums;
            snap.starred_tracks = songs?;
        }
        SyncScope::Playlists => snap.playlists = spotify_src::playlists(&get).await?,
    }
    snap.fetched_at = now_secs();
    snap.key = "spotify".into();
    log::info!("library: spotify {scope:?} fetched in {:?}", t0.elapsed());
    Ok(snap)
}

// ─── Commands ───────────────────────────────────────────────────────────────

/// Point the Rust library at a Subsonic server (pings it first). Replaces the
/// cached Navidrome snapshot if it belongs to another server/account.
#[tauri::command]
pub async fn library_subsonic_connect(
    state: tauri::State<'_, SharedLibraryState>,
    url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    let cfg = SubsonicConfig { url, username, password };
    let client = SubsonicClient::new(cfg.clone(), crate::http::client().clone());
    let t0 = Instant::now();
    client.ping().await?;
    log::info!("library: subsonic ping {:?}", t0.elapsed());
    let stale = {
        let mut g = state.inner.write();
        g.subsonic = Some(client);
        g.snapshots.get(&SourceId::Navidrome).is_some_and(|s| s.key != cfg.key())
    };
    if stale {
        state.drop_snapshot(SourceId::Navidrome);
    }
    Ok(())
}

#[tauri::command]
pub async fn library_subsonic_disconnect(state: tauri::State<'_, SharedLibraryState>) -> Result<(), String> {
    state.inner.write().subsonic = None;
    state.drop_snapshot(SourceId::Navidrome);
    Ok(())
}

/// Forget the Spotify snapshot (on logout).
#[tauri::command]
pub async fn library_spotify_forget(state: tauri::State<'_, SharedLibraryState>) -> Result<(), String> {
    state.drop_snapshot(SourceId::Spotify);
    Ok(())
}

/// The merged library from the in-memory snapshots. Never touches the network.
#[tauri::command]
pub async fn library_get(state: tauri::State<'_, SharedLibraryState>, enabled: Enabled) -> Result<Library, String> {
    let lib = state.merged(enabled).0;
    log::info!(
        "library: get {enabled:?} -> {} albums at +{}ms since launch",
        lib.albums.len(),
        crate::since_start().as_millis()
    );
    Ok((*lib).clone())
}

/// Refresh the enabled sources (concurrently), persist, emit `library:updated`
/// as each source lands, and return the merged result. A failing source keeps
/// its previous snapshot and is reported in `errors`.
#[tauri::command]
pub async fn library_sync(
    app: tauri::AppHandle,
    state: tauri::State<'_, SharedLibraryState>,
    spotify: tauri::State<'_, SpotifyState>,
    enabled: Enabled,
    scope: Option<SyncScope>,
) -> Result<Library, String> {
    let scope = scope.unwrap_or_default();
    let t0 = Instant::now();
    let st = state.inner();
    let prev = |src| st.inner.read().snapshots.get(&src).cloned();

    let nav_task = async {
        if !enabled.navidrome {
            return None;
        }
        let Some(client) = st.subsonic() else {
            return Some(Err("Navidrome is not connected".to_string()));
        };
        let r = fetch_navidrome(&client, prev(SourceId::Navidrome), scope).await;
        if let Ok(snap) = &r {
            st.put_snapshot(SourceId::Navidrome, snap.clone());
            let _ = app.emit(UPDATED_EVENT, SourceId::Navidrome);
        }
        Some(r.map(|_| ()))
    };
    let sp_task = async {
        if !enabled.spotify {
            return None;
        }
        let r = fetch_spotify(&app, spotify.inner(), prev(SourceId::Spotify), scope).await;
        if let Ok(snap) = &r {
            st.put_snapshot(SourceId::Spotify, snap.clone());
            let _ = app.emit(UPDATED_EVENT, SourceId::Spotify);
        }
        Some(r.map(|_| ()))
    };
    let (nav, sp) = tokio::join!(nav_task, sp_task);

    let mut lib = (*st.merged(enabled).0).clone();
    for (label, r) in [("Navidrome", nav), ("Spotify", sp)] {
        if let Some(Err(e)) = r {
            log::warn!("library: {label} sync failed: {e}");
            lib.errors.push(format!("{label}: {e}"));
        }
    }
    log::info!("library: sync {scope:?} {enabled:?} done in {:?}", t0.elapsed());
    Ok(lib)
}

/// Instant search over the cached, merged library.
#[tauri::command]
pub async fn library_search_local(
    state: tauri::State<'_, SharedLibraryState>,
    enabled: Enabled,
    query: String,
) -> Result<SearchResults, String> {
    let t0 = Instant::now();
    let (_, idx) = state.merged(enabled);
    let r = idx.search(&query);
    log::debug!("library: local search {query:?} in {:?}", t0.elapsed());
    Ok(r)
}

/// Remote search on every enabled source concurrently, merged, plus local hits
/// the remote did not return. A failing source contributes nothing.
#[tauri::command]
pub async fn library_search(
    app: tauri::AppHandle,
    state: tauri::State<'_, SharedLibraryState>,
    spotify: tauri::State<'_, SpotifyState>,
    enabled: Enabled,
    query: String,
) -> Result<SearchResults, String> {
    let t0 = Instant::now();
    let st = state.inner();
    let nav = async {
        match (enabled.navidrome, st.subsonic()) {
            (true, Some(c)) => c.search(&query).await.unwrap_or_default(),
            _ => SearchResults::default(),
        }
    };
    let sp = async {
        if !enabled.spotify {
            return SearchResults::default();
        }
        let (app, sp) = (&app, spotify.inner());
        let get = |path: String| async move { crate::spotify::api_get(app, sp, &path).await };
        spotify_src::search(&get, &query).await.unwrap_or_default()
    };
    let (nav, sp) = tokio::join!(nav, sp);
    let remote = merge_search(&nav, &sp);
    let local = st.merged(enabled).1.search(&query);
    log::info!("library: remote search {query:?} in {:?}", t0.elapsed());
    Ok(combine_search(&local, remote))
}

/// Optimistic like/unlike applied to the owning source's snapshot.
#[tauri::command]
pub async fn library_set_liked(
    state: tauri::State<'_, SharedLibraryState>,
    id: String,
    liked: bool,
    album: Option<Album>,
) -> Result<(), String> {
    let src = model::source_of_id(&id);
    let updated = {
        let g = state.inner.read();
        g.snapshots.get(&src).cloned().map(|mut s| {
            apply_liked(&mut s, &id, liked);
            if src == SourceId::Spotify {
                apply_spotify_album_save(&mut s, &id, liked, album);
            }
            s
        })
    };
    if let Some(s) = updated {
        state.put_snapshot(src, s);
    }
    Ok(())
}

/// Stream URL for a Navidrome track id, built in Rust so the frontend need not
/// hold the password.
#[tauri::command]
pub async fn library_stream_url(state: tauri::State<'_, SharedLibraryState>, id: String) -> Result<String, String> {
    state.subsonic().map(|c| c.stream_url(&id)).ok_or_else(|| "Navidrome is not connected".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn album(id: &str, title: &str, artist: &str, src: SourceId) -> Album {
        Album { id: id.into(), title: title.into(), artist: artist.into(), source: Some(src), ..Default::default() }
    }
    fn track(id: &str, title: &str, artist: &str, src: SourceId) -> Track {
        Track { id: id.into(), title: title.into(), artist: artist.into(), liked: true, source: Some(src), ..Default::default() }
    }

    #[test]
    fn merge_snapshots_dedupes_and_reports_sources() {
        let nav = SourceSnapshot {
            albums: vec![album("n1", "Kid A", "Radiohead", SourceId::Navidrome)],
            starred_tracks: vec![track("t1", "Idioteque", "Radiohead", SourceId::Navidrome)],
            playlists: vec![Playlist { id: "p1".into(), ..Default::default() }],
            fetched_at: 5,
            ..Default::default()
        };
        let sp = SourceSnapshot {
            albums: vec![
                album("spotify:album:1", "Kid A", "Radiohead", SourceId::Spotify),
                album("spotify:album:2", "OK Computer", "Radiohead", SourceId::Spotify),
            ],
            starred_albums: vec![album("spotify:album:2", "OK Computer", "Radiohead", SourceId::Spotify)],
            starred_tracks: vec![track("spotify:track:1", "Idioteque", "Radiohead", SourceId::Spotify)],
            playlists: vec![Playlist { id: "spotify:playlist:1".into(), ..Default::default() }],
            fetched_at: 9,
            ..Default::default()
        };
        let lib = merge_snapshots(Some(&nav), Some(&sp));
        assert_eq!(lib.albums.len(), 2);
        assert_eq!(lib.albums[0].alternates.as_ref().unwrap()[0].id, "spotify:album:1");
        assert_eq!(lib.starred_tracks.len(), 1);
        assert_eq!(lib.starred_albums.len(), 1);
        assert_eq!(lib.playlists.len(), 2);
        assert_eq!(lib.sources, vec![SourceId::Navidrome, SourceId::Spotify]);
        assert_eq!(lib.fetched_at[&SourceId::Spotify], 9);

        let only_sp = merge_snapshots(None, Some(&sp));
        assert_eq!(only_sp.albums.len(), 2);
        assert_eq!(only_sp.sources, vec![SourceId::Spotify]);
        let none = merge_snapshots(None, None);
        assert!(none.albums.is_empty() && none.sources.is_empty());
    }

    #[test]
    fn combine_search_keeps_local_only_hits_once() {
        let local = SearchResults {
            songs: vec![track("a", "A", "X", SourceId::Navidrome), track("b", "B", "X", SourceId::Navidrome)],
            ..Default::default()
        };
        let remote = SearchResults { songs: vec![track("b", "B", "X", SourceId::Navidrome), track("c", "C", "X", SourceId::Navidrome)], ..Default::default() };
        let out = combine_search(&local, remote);
        assert_eq!(out.songs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["b", "c", "a"]);
    }

    #[test]
    fn apply_liked_flips_and_removes() {
        let mut s = SourceSnapshot {
            albums: vec![album("spotify:album:1", "X", "Y", SourceId::Spotify)],
            starred_albums: vec![album("spotify:album:1", "X", "Y", SourceId::Spotify)],
            starred_tracks: vec![track("spotify:track:1", "T", "Y", SourceId::Spotify)],
            ..Default::default()
        };
        apply_liked(&mut s, "spotify:track:1", false);
        assert!(s.starred_tracks.is_empty());
        apply_liked(&mut s, "spotify:album:1", false);
        assert!(s.starred_albums.is_empty());
        assert_eq!(s.albums[0].liked, Some(false));
        apply_liked(&mut s, "spotify:album:1", true);
        assert_eq!(s.albums[0].liked, Some(true));
    }

    #[test]
    fn spotify_album_save_adds_and_removes() {
        let mut s = SourceSnapshot {
            albums: vec![album("spotify:album:1", "X", "Y", SourceId::Spotify)],
            starred_albums: vec![album("spotify:album:1", "X", "Y", SourceId::Spotify)],
            ..Default::default()
        };
        let new = album("spotify:album:2", "New", "Y", SourceId::Spotify);
        apply_liked(&mut s, "spotify:album:2", true);
        apply_spotify_album_save(&mut s, "spotify:album:2", true, Some(new.clone()));
        assert_eq!(s.albums[0].id, "spotify:album:2");
        assert_eq!(s.albums[0].liked, Some(true));
        assert_eq!(s.starred_albums[0].id, "spotify:album:2");
        // Idempotent; a mismatched album payload is ignored.
        apply_spotify_album_save(&mut s, "spotify:album:2", true, Some(new));
        apply_spotify_album_save(&mut s, "spotify:album:3", true, Some(album("spotify:album:9", "Z", "Y", SourceId::Spotify)));
        assert_eq!(s.albums.len(), 2);
        apply_liked(&mut s, "spotify:album:1", false);
        apply_spotify_album_save(&mut s, "spotify:album:1", false, None);
        assert!(s.albums.iter().all(|a| a.id != "spotify:album:1"));
        assert!(s.starred_albums.iter().all(|a| a.id != "spotify:album:1"));
        // Tracks are untouched.
        apply_spotify_album_save(&mut s, "spotify:track:1", false, None);
        assert_eq!(s.albums.len(), 1);
    }

    #[test]
    fn snapshot_round_trip_on_disk() {
        let dir = std::env::temp_dir().join(format!("gm-lib-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let snap = SourceSnapshot {
            albums: vec![album("n1", "A", "B", SourceId::Navidrome)],
            fetched_at: 42,
            key: "k".into(),
            ..Default::default()
        };
        write_snapshot(&dir, SourceId::Navidrome, &snap);
        assert_eq!(read_snapshot(&dir, SourceId::Navidrome), Some(snap));
        assert_eq!(read_snapshot(&dir, SourceId::Spotify), None);
        std::fs::write(snapshot_path(&dir, SourceId::Spotify), b"garbage").unwrap();
        assert_eq!(read_snapshot(&dir, SourceId::Spotify), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn enabled_defaults_false() {
        let e: Enabled = serde_json::from_str("{}").unwrap();
        assert_eq!(e, Enabled::default());
        let e: Enabled = serde_json::from_str(r#"{"spotify":true}"#).unwrap();
        assert!(e.spotify && !e.navidrome);
        let s: SyncScope = serde_json::from_str(r#""starred""#).unwrap();
        assert_eq!(s, SyncScope::Starred);
    }
}
