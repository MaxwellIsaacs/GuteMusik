//! Spotify playback via librespot.
//!
//! Two OAuth logins: GuteMusik's own Spotify app for the Web API (library,
//! search) and librespot's keymaster id for the streaming session. Playback runs beside the Subsonic engine and emits the same
//! `audio:state` / `audio:track-changed` / `audio:track-ended` events, so the
//! normal player bar drives it.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use erggoed_audio_engine::state::TrackInfo;
use librespot_core::{
    authentication::Credentials, config::SessionConfig, session::Session, SpotifyUri,
};
use librespot_oauth::{OAuthClient, OAuthClientBuilder, OAuthToken};
use librespot_playback::{
    audio_backend,
    config::{AudioFormat, Bitrate, NormalisationType, PlayerConfig, VolumeCtrl},
    mixer::{softmixer::SoftMixer, Mixer, MixerConfig},
    player::{Player, PlayerEvent},
};
use serde::Serialize;
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;

/// Client ID of installs that predate the setup wizard. Only used when a
/// refresh token exists but no `client_id` file, so those keep working.
const LEGACY_CLIENT_ID: &str = "2c36fc9b2c3f4e45ae9002e2e72c9ec2";
/// File (in the spotify data dir) holding the user's own Spotify app client ID.
const CLIENT_ID_FILE: &str = "client_id";
const NO_CLIENT_ID: &str = "Add your Spotify app's client ID in Settings first";
/// librespot's client ID. Spotify's internal track endpoints (spclient) only
/// accept sessions opened with this one; third-party app tokens authenticate
/// but then fail every track load with INVALID_CREDENTIALS. Its Web API quota is
/// exhausted though (429), so library calls use GuteMusik's own app.
const STREAM_CLIENT_ID: &str = "65b708073fc0480ea92a077233ca87bd";
const REDIRECT_URI: &str = "http://127.0.0.1:8898/login";
const STREAM_SCOPES: &[&str] = &["streaming"];
const SCOPES: &[&str] = &[
    "user-read-private",
    "user-read-email",
    "user-library-read",
    "user-library-modify",
    "playlist-read-private",
    "playlist-read-collaborative",
    "user-follow-read",
    "user-top-read",
    "user-read-recently-played",
];
/// File (in the spotify data dir) holding the scopes granted at the last
/// interactive Api login, space separated. Refreshed tokens can't be trusted
/// for this: librespot fills `scopes` with the requested ones when Spotify's
/// response omits `scope`.
const API_SCOPES_FILE: &str = "api_scopes";
// policy: how many times one Web API call is retried after HTTP 429. Config
// policy chosen for this app, not an observed Spotify number.
const MAX_429_RETRIES: u32 = 2;
// policy: wait used when a 429 has no usable Retry-After header. Config policy,
// not an observed Spotify number.
const DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(1);
// policy: longest Retry-After we are willing to sleep inside one command call.
// Config policy, not an observed Spotify number.
const MAX_RETRY_AFTER: Duration = Duration::from_secs(30);
const PLAY_FAILED: &str = "Spotify could not play this track";
const LOGIN_PAGE: &str = "<!doctype html><html><body style=\"font-family:sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh\"><h2>GuteMusik is connected to Spotify. You can close this tab.</h2></body></html>";

/// Required scopes absent from `granted`, in `required` order.
fn missing_scopes(granted: &[String], required: &[&str]) -> Vec<String> {
    required
        .iter()
        .filter(|r| !granted.iter().any(|g| g == *r))
        .map(|r| r.to_string())
        .collect()
}

/// Wait before retrying a 429: integer seconds from `Retry-After`, capped.
fn retry_after(header: Option<&str>) -> Duration {
    header
        .and_then(|h| h.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(DEFAULT_RETRY_AFTER)
        .min(MAX_RETRY_AFTER)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApiMethod {
    Get,
    Put,
    Delete,
    Post,
}

fn parse_method(m: Option<&str>) -> Result<ApiMethod, String> {
    match m.map(|m| m.trim().to_ascii_uppercase()).as_deref() {
        None | Some("GET") => Ok(ApiMethod::Get),
        Some("PUT") => Ok(ApiMethod::Put),
        Some("DELETE") => Ok(ApiMethod::Delete),
        Some("POST") => Ok(ApiMethod::Post),
        Some(_) => Err(format!("unsupported method {}", m.unwrap_or_default())),
    }
}

fn api_url(path: &str) -> String {
    if path.starts_with("https://api.spotify.com/") {
        path.to_string()
    } else {
        format!("https://api.spotify.com/v1{path}")
    }
}

/// Successful response body: empty (or whitespace) is `null`, else JSON.
fn parse_body(body: &str) -> Result<serde_json::Value, String> {
    if body.trim().is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(body).map_err(|e| e.to_string())
}

fn play_failure_message(reason: Option<&str>) -> String {
    match reason.map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => format!("{PLAY_FAILED}: {r}"),
        None => PLAY_FAILED.to_string(),
    }
}

fn parse_scopes(s: &str) -> Vec<String> {
    s.split_whitespace().map(str::to_string).collect()
}

/// A Spotify client ID: 32 hex characters.
fn valid_client_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The Web API client ID: env override, then the saved one, then the legacy
/// one for installs that were already signed in before IDs were configurable.
fn client_id(app: &tauri::AppHandle) -> Option<String> {
    if let Ok(id) = std::env::var("GUTEMUSIK_SPOTIFY_CLIENT_ID") {
        return Some(id);
    }
    let path = data_dir(app).ok()?.join(CLIENT_ID_FILE);
    if let Some(id) = std::fs::read_to_string(&path).ok().map(|s| s.trim().to_string()) {
        return valid_client_id(&id).then_some(id);
    }
    let legacy = refresh_path(app, Kind::Api)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .is_some_and(|s| !s.trim().is_empty());
    if legacy {
        let _ = std::fs::write(&path, LEGACY_CLIENT_ID);
        return Some(LEGACY_CLIENT_ID.into());
    }
    None
}

#[derive(Clone, Copy)]
enum Kind {
    /// Web API (library, search): GuteMusik's own app.
    Api,
    /// librespot session (playback).
    Stream,
}

impl Kind {
    fn file(self) -> &'static str {
        match self {
            Kind::Api => "refresh_token",
            Kind::Stream => "stream_refresh_token",
        }
    }
}

fn oauth_client(app: &tauri::AppHandle, kind: Kind) -> Result<OAuthClient, String> {
    let (id, scopes) = match kind {
        Kind::Api => (client_id(app).ok_or(NO_CLIENT_ID)?, SCOPES.to_vec()),
        Kind::Stream => (STREAM_CLIENT_ID.to_string(), STREAM_SCOPES.to_vec()),
    };
    OAuthClientBuilder::new(&id, REDIRECT_URI, scopes)
        .open_in_browser()
        .with_custom_message(LOGIN_PAGE)
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Clone, Serialize, Default)]
struct PlayState {
    current_track: Option<TrackInfo>,
    is_playing: bool,
    position_secs: f64,
    duration_secs: f64,
    volume: f32,
    is_muted: bool,
    is_loading: bool,
    error: Option<String>,
}

struct Live {
    session: Session,
    player: Arc<Player>,
    mixer: Arc<SoftMixer>,
    /// Bumped per session so stale tick loops stop.
    generation: u64,
}

#[derive(Default)]
struct Inner {
    token: Option<OAuthToken>,
    stream_token: Option<OAuthToken>,
    user: Option<String>,
    live: Option<Live>,
    state: PlayState,
    /// Position anchor: (position at anchor, when) while playing.
    anchor: Option<(f64, Instant)>,
    volume: f32,
    muted: bool,
    /// Uri of the track last handed to `player.load`.
    current_uri: Option<SpotifyUri>,
    /// The current track already got its one reconnect-and-reload.
    retried: bool,
    /// Source of `Live::generation`.
    generation: u64,
    /// When the current `player.load` was issued (click-to-sound timing).
    load_started: Option<Instant>,
}

#[derive(Clone)]
pub struct SpotifyState(Arc<Mutex<Inner>>);

impl Default for SpotifyState {
    fn default() -> Self {
        SpotifyState(Arc::new(Mutex::new(Inner {
            volume: 0.8,
            ..Default::default()
        })))
    }
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("spotify");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn refresh_path(app: &tauri::AppHandle, kind: Kind) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(kind.file()))
}

fn scopes_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(API_SCOPES_FILE))
}

/// An Api refresh token exists but the recorded granted scopes are missing or
/// lack some of `SCOPES`, so the user must log in again to grant them.
fn needs_relogin(app: &tauri::AppHandle) -> bool {
    let has_refresh = refresh_path(app, Kind::Api)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .is_some_and(|s| !s.trim().is_empty());
    if !has_refresh {
        return false;
    }
    match scopes_path(app).ok().and_then(|p| std::fs::read_to_string(p).ok()) {
        None => true,
        Some(s) => !missing_scopes(&parse_scopes(&s), SCOPES).is_empty(),
    }
}

fn drop_live(inner: &mut Inner) {
    if let Some(live) = inner.live.take() {
        live.player.stop();
        live.session.shutdown();
    }
}

fn emit_state(app: &tauri::AppHandle, inner: &mut Inner) {
    if let (true, Some((pos, at))) = (inner.state.is_playing, inner.anchor) {
        inner.state.position_secs =
            (pos + at.elapsed().as_secs_f64()).min(inner.state.duration_secs.max(0.0));
    }
    inner.state.volume = inner.volume;
    inner.state.is_muted = inner.muted;
    let _ = app.emit("audio:state", inner.state.clone());
}

fn apply_volume(inner: &Inner) {
    if let Some(live) = &inner.live {
        let v = if inner.muted { 0.0 } else { inner.volume };
        let amp = erggoed_audio_engine::loudness::perceptual(v);
        live.mixer.set_volume((amp * u16::MAX as f32) as u16);
    }
}

/// Make sure we hold a fresh access token, refreshing or logging in as needed.
async fn ensure_token(app: &tauri::AppHandle, inner: &mut Inner, kind: Kind, allow_login: bool) -> Result<String, String> {
    ensure_token_with(app, inner, kind, allow_login, false).await
}

/// `force_login` skips the cached and saved tokens and always runs the browser
/// consent flow: a refresh keeps the scopes of the original grant, so it is the
/// only way to pick up scopes added since (the Settings "Reconnect").
async fn ensure_token_with(
    app: &tauri::AppHandle,
    inner: &mut Inner,
    kind: Kind,
    allow_login: bool,
    force_login: bool,
) -> Result<String, String> {
    let slot = match kind {
        Kind::Api => &mut inner.token,
        Kind::Stream => &mut inner.stream_token,
    };
    if let Some(t) = slot.as_ref().filter(|_| !force_login) {
        if t.expires_at > Instant::now() + Duration::from_secs(60) {
            return Ok(t.access_token.clone());
        }
    }
    let client = oauth_client(app, kind)?;
    let saved = slot
        .as_ref()
        .map(|t| t.refresh_token.clone())
        .or_else(|| std::fs::read_to_string(refresh_path(app, kind).ok()?).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !force_login);

    let saved_rt = saved.clone();
    let (token, interactive) = match saved {
        Some(rt) => match refresh_with_fallback(app, &client, kind, &rt).await {
            Ok(t) => (t, false),
            Err(e) if allow_login => {
                log::warn!("spotify refresh failed ({e}), doing full login");
                (client.get_access_token_async().await.map_err(|e| e.to_string())?, true)
            }
            Err(e) => return Err(format!("not logged in: {e}")),
        },
        None if allow_login => (client.get_access_token_async().await.map_err(|e| e.to_string())?, true),
        None => return Err("not logged in".into()),
    };
    let mut token = token;
    // librespot-oauth yields "" when a response omits refresh_token; keep the old one.
    if token.refresh_token.is_empty() {
        if let Some(rt) = saved_rt {
            token.refresh_token = rt;
        }
    } else {
        let _ = std::fs::write(refresh_path(app, kind)?, &token.refresh_token);
    }
    // Refresh responses carry the grant's real `scope` too, so record it every
    // time: needs_relogin then reflects what Spotify actually granted, even when
    // the scopes file predates this build. Only an interactive login can add scopes.
    if matches!(kind, Kind::Api) && (interactive || !token.scopes.is_empty()) {
        let _ = std::fs::write(scopes_path(app)?, token.scopes.join(" "));
    }
    let access = token.access_token.clone();
    *slot = Some(token);
    Ok(access)
}

/// Refresh with `rt`; if that fails and the token file holds a different
/// refresh token (another GuteMusik process rotated it), try that one. Spotify
/// rotates refresh tokens, so two instances sharing the data dir otherwise log
/// each other out.
async fn refresh_with_fallback(
    app: &tauri::AppHandle,
    client: &OAuthClient,
    kind: Kind,
    rt: &str,
) -> Result<OAuthToken, librespot_oauth::OAuthError> {
    match client.refresh_token_async(rt).await {
        Ok(t) => Ok(t),
        Err(e) => {
            let on_disk = refresh_path(app, kind)
                .ok()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s != rt);
            match on_disk {
                Some(disk_rt) => {
                    log::warn!("spotify refresh failed ({e}), retrying with the on-disk refresh token");
                    client.refresh_token_async(&disk_rt).await
                }
                None => Err(e),
            }
        }
    }
}

async fn ensure_live(app: &tauri::AppHandle, state: &SpotifyState, inner: &mut Inner) -> Result<(), String> {
    if let Some(live) = &inner.live {
        if !live.session.is_invalid() {
            return Ok(());
        }
        log::warn!("spotify session invalid, reconnecting");
        inner.live = None;
    }
    let access = ensure_token(app, inner, Kind::Stream, false).await?;
    let session = Session::new(SessionConfig::default(), None);
    session
        .connect(Credentials::with_access_token(access), false)
        .await
        .map_err(|e| format!("spotify connect failed: {e}"))?;
    inner.user = Some(session.username());

    // Linear mixer fed `loudness::perceptual`: the same slider curve as the
    // Subsonic engine (librespot's default is a 60 dB log curve).
    let mixer = Arc::new(
        SoftMixer::open(MixerConfig { volume_ctrl: VolumeCtrl::Linear, ..MixerConfig::default() })
            .map_err(|e| e.to_string())?,
    );
    let backend = audio_backend::find(None).ok_or("no audio backend")?;
    let config = PlayerConfig {
        bitrate: Bitrate::Bitrate320,
        position_update_interval: Some(Duration::from_millis(1000)),
        // Spotify's per-track gain to its ~-14 LUFS reference, the same target
        // the Subsonic engine measures to (erggoed_audio_engine::loudness).
        normalisation: true,
        normalisation_type: NormalisationType::Track,
        ..Default::default()
    };
    let player = Player::new(config, session.clone(), mixer.get_soft_volume(), move || {
        backend(None, AudioFormat::default())
    });
    inner.generation += 1;
    let generation = inner.generation;
    spawn_event_loop(app.clone(), state.clone(), player.get_player_event_channel(), generation);
    inner.live = Some(Live { session, player, mixer, generation });
    apply_volume(inner);
    Ok(())
}

fn spawn_event_loop(
    app: tauri::AppHandle,
    state: SpotifyState,
    mut events: librespot_playback::player::PlayerEventChannel,
    generation: u64,
) {
    // Player events
    let app2 = app.clone();
    let state2 = state.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(ev) = events.recv().await {
            let mut inner = state2.0.lock().await;
            match ev {
                PlayerEvent::Loading { .. } => {
                    inner.state.is_loading = true;
                }
                PlayerEvent::Playing { position_ms, .. } => {
                    if let Some(t) = inner.load_started.take() {
                        log::info!("spotify: click-to-sound {:?}", t.elapsed());
                    }
                    inner.state.is_loading = false;
                    inner.state.is_playing = true;
                    inner.state.error = None;
                    inner.anchor = Some((position_ms as f64 / 1000.0, Instant::now()));
                }
                PlayerEvent::Paused { position_ms, .. } => {
                    inner.state.is_loading = false;
                    inner.state.is_playing = false;
                    inner.state.position_secs = position_ms as f64 / 1000.0;
                    inner.anchor = None;
                }
                PlayerEvent::PositionChanged { position_ms, .. }
                | PlayerEvent::PositionCorrection { position_ms, .. }
                | PlayerEvent::Seeked { position_ms, .. } => {
                    let pos = position_ms as f64 / 1000.0;
                    inner.state.position_secs = pos;
                    if inner.state.is_playing {
                        inner.anchor = Some((pos, Instant::now()));
                    }
                }
                PlayerEvent::TrackChanged { audio_item } => {
                    let d = audio_item.duration_ms as f64 / 1000.0;
                    inner.state.duration_secs = d;
                    if let Some(t) = inner.state.current_track.as_mut() {
                        t.duration_secs = d;
                    }
                }
                PlayerEvent::Unavailable { track_id, .. } => {
                    if inner.current_uri.as_ref() != Some(&track_id) {
                        continue;
                    }
                    inner.anchor = None;
                    inner.state.is_playing = false;
                    if !inner.retried {
                        // Usually a stale session: reconnect and reload once.
                        inner.retried = true;
                        log::warn!("spotify load failed, reconnecting and retrying once");
                        drop_live(&mut inner);
                        match ensure_live(&app2, &state2, &mut inner).await {
                            Ok(()) => {
                                if let Some(live) = &inner.live {
                                    live.player.load(track_id, true, 0);
                                }
                                inner.state.is_loading = true;
                            }
                            Err(e) => {
                                inner.state.is_loading = false;
                                inner.state.error = Some(play_failure_message(Some(&e)));
                            }
                        }
                    } else {
                        inner.state.is_loading = false;
                        inner.state.error = Some(play_failure_message(None));
                    }
                }
                PlayerEvent::EndOfTrack { .. } => {
                    inner.state.is_playing = false;
                    inner.anchor = None;
                    inner.state.position_secs = inner.state.duration_secs;
                    let id = inner.state.current_track.as_ref().map(|t| t.id.clone());
                    emit_state(&app2, &mut inner);
                    if let Some(track_id) = id {
                        let _ = app2.emit(
                            "audio:track-ended",
                            serde_json::json!({ "track_id": track_id }),
                        );
                    }
                    continue;
                }
                _ => continue,
            }
            emit_state(&app2, &mut inner);
        }
    });

    // 4 Hz position ticks while playing, matching the Subsonic engine.
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        loop {
            tick.tick().await;
            let mut inner = state.0.lock().await;
            if inner.live.as_ref().map(|l| l.generation) != Some(generation) {
                break;
            }
            if inner.state.is_playing {
                emit_state(&app, &mut inner);
            }
        }
    });
}

#[derive(Serialize)]
pub struct SpotifyStatus {
    logged_in: bool,
    user: Option<String>,
    needs_relogin: bool,
    client_id_set: bool,
}

/// Status without prompting: tries the saved refresh token silently.
#[tauri::command]
pub async fn spotify_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<SpotifyStatus, String> {
    let mut inner = state.0.lock().await;
    let ok = ensure_token(&app, &mut inner, Kind::Api, false).await.is_ok()
        && ensure_token(&app, &mut inner, Kind::Stream, false).await.is_ok();
    Ok(SpotifyStatus {
        logged_in: ok,
        user: inner.user.clone(),
        needs_relogin: needs_relogin(&app),
        client_id_set: client_id(&app).is_some(),
    })
}

/// Interactive login: opens the system browser for Spotify consent.
#[tauri::command]
pub async fn spotify_login(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<SpotifyStatus, String> {
    let st = state.inner().clone();
    let mut inner = st.0.lock().await;
    inner.token = None;
    inner.stream_token = None;
    drop_live(&mut inner);
    // Api always goes through consent so new scopes are granted and recorded;
    // Stream only needs `streaming`, so a saved refresh token is fine there.
    ensure_token_with(&app, &mut inner, Kind::Api, true, true).await?;
    ensure_token(&app, &mut inner, Kind::Stream, true).await?;
    ensure_live(&app, &st, &mut inner).await?;
    Ok(SpotifyStatus {
        logged_in: true,
        user: inner.user.clone(),
        needs_relogin: needs_relogin(&app),
        client_id_set: client_id(&app).is_some(),
    })
}

#[tauri::command]
pub async fn spotify_logout(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<(), String> {
    let mut inner = state.0.lock().await;
    drop_live(&mut inner);
    inner.token = None;
    inner.stream_token = None;
    inner.user = None;
    let _ = std::fs::remove_file(refresh_path(&app, Kind::Api)?);
    let _ = std::fs::remove_file(refresh_path(&app, Kind::Stream)?);
    let _ = std::fs::remove_file(scopes_path(&app)?);
    Ok(())
}

/// The saved Web API client ID, if any.
#[tauri::command]
pub async fn spotify_get_client_id(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(client_id(&app))
}

/// Save the user's Spotify app client ID ("" clears it). A refresh token
/// belongs to the client that issued it, so a different ID signs the Web API
/// out; the streaming login is untouched.
#[tauri::command]
pub async fn spotify_set_client_id(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    id: String,
) -> Result<(), String> {
    let id = id.trim().to_ascii_lowercase();
    if !id.is_empty() && !valid_client_id(&id) {
        return Err("A client ID is 32 letters and digits (0-9, a-f)".into());
    }
    if client_id(&app).as_deref() == Some(id.as_str()) {
        return Ok(());
    }
    let mut inner = state.0.lock().await;
    inner.token = None;
    inner.user = None;
    let _ = std::fs::remove_file(refresh_path(&app, Kind::Api)?);
    let _ = std::fs::remove_file(scopes_path(&app)?);
    let path = data_dir(&app)?.join(CLIENT_ID_FILE);
    if id.is_empty() {
        let _ = std::fs::remove_file(path);
        Ok(())
    } else {
        std::fs::write(path, id).map_err(|e| e.to_string())
    }
}

/// Call a Spotify Web API path (e.g. "/me/tracks?limit=50") or full `next` URL.
/// `method` is GET (default), PUT, DELETE or POST; `body` is sent as JSON.
/// Empty success bodies come back as `null`. HTTP 429 is retried after
/// `Retry-After`, at most `MAX_429_RETRIES` times.
#[tauri::command]
pub async fn spotify_api(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    path: String,
    method: Option<String>,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    web_api(&app, state.inner(), parse_method(method.as_deref())?, &path, body).await
}

/// GET helper for the Rust library layer.
pub async fn api_get(app: &tauri::AppHandle, state: &SpotifyState, path: &str) -> Result<serde_json::Value, String> {
    web_api(app, state, ApiMethod::Get, path, None).await
}

async fn web_api(
    app: &tauri::AppHandle,
    state: &SpotifyState,
    method: ApiMethod,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let t0 = Instant::now();
    let access = {
        let mut inner = state.0.lock().await;
        ensure_token(app, &mut inner, Kind::Api, false).await?
    };
    let url = api_url(path);
    let client = crate::http::client();
    let mut attempt = 0;
    loop {
        let req = match method {
            ApiMethod::Get => client.get(&url),
            ApiMethod::Put => client.put(&url),
            ApiMethod::Delete => client.delete(&url),
            ApiMethod::Post => client.post(&url),
        };
        let req = match &body {
            Some(b) => req
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(b.to_string()),
            // Spotify wants a Content-Length on bodyless writes.
            None if method != ApiMethod::Get => req.header(reqwest::header::CONTENT_LENGTH, 0),
            None => req,
        };
        let resp = req.bearer_auth(&access).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt < MAX_429_RETRIES {
            let wait = retry_after(
                resp.headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok()),
            );
            attempt += 1;
            log::warn!("spotify 429 on {url}, retry {attempt}/{MAX_429_RETRIES} in {wait:?}");
            tokio::time::sleep(wait).await;
            continue;
        }
        let text = resp.text().await.map_err(|e| e.to_string())?;
        log::debug!("spotify {method:?} {path} {status} {}B in {:?}", text.len(), t0.elapsed());
        if !status.is_success() {
            return Err(format!("Spotify API {status}: {text}"));
        }
        return parse_body(&text);
    }
}

#[tauri::command]
pub async fn spotify_play(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    track: TrackInfo,
    uri: String,
) -> Result<(), String> {
    let st = state.inner().clone();
    let mut inner = st.0.lock().await;
    let parsed = SpotifyUri::from_uri(&uri).map_err(|e| e.to_string())?;
    inner.retried = false;
    if let Err(first) = ensure_live(&app, &st, &mut inner).await {
        // Reconnect once from scratch before giving up.
        log::warn!("spotify session unusable ({first}), reconnecting once");
        inner.retried = true;
        drop_live(&mut inner);
        if let Err(e) = ensure_live(&app, &st, &mut inner).await {
            let msg = play_failure_message(Some(&e));
            inner.state.current_track = Some(track.clone());
            inner.state.is_loading = false;
            inner.state.is_playing = false;
            inner.anchor = None;
            inner.state.error = Some(msg.clone());
            emit_state(&app, &mut inner);
            return Err(msg);
        }
    }
    inner.current_uri = Some(parsed.clone());
    inner.state.duration_secs = track.duration_secs;
    inner.state.position_secs = 0.0;
    inner.state.is_loading = true;
    inner.state.error = None;
    inner.anchor = None;
    inner.state.current_track = Some(track.clone());
    inner.load_started = Some(Instant::now());
    if let Some(live) = &inner.live {
        live.player.load(parsed, true, 0);
    }
    let _ = app.emit("audio:track-changed", serde_json::json!({ "track": track }));
    emit_state(&app, &mut inner);
    Ok(())
}

/// Open the librespot session ahead of the first play so click-to-sound does
/// not pay the connect handshake. Safe to call repeatedly; errors are logged only.
#[tauri::command]
pub async fn spotify_warm_up(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<(), String> {
    let st = state.inner().clone();
    let mut inner = st.0.lock().await;
    let t0 = Instant::now();
    match ensure_live(&app, &st, &mut inner).await {
        Ok(()) => log::info!("spotify: session warm in {:?}", t0.elapsed()),
        Err(e) => log::warn!("spotify: warm-up skipped: {e}"),
    }
    Ok(())
}

/// Ask librespot to prefetch `uri` so the next track starts without a load gap.
#[tauri::command]
pub async fn spotify_preload(state: tauri::State<'_, SpotifyState>, uri: String) -> Result<(), String> {
    let parsed = SpotifyUri::from_uri(&uri).map_err(|e| e.to_string())?;
    if let Some(live) = &state.0.lock().await.live {
        live.player.preload(parsed);
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_pause(state: tauri::State<'_, SpotifyState>) -> Result<(), String> {
    if let Some(live) = &state.0.lock().await.live {
        live.player.pause();
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_resume(state: tauri::State<'_, SpotifyState>) -> Result<(), String> {
    if let Some(live) = &state.0.lock().await.live {
        live.player.play();
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_toggle_play(state: tauri::State<'_, SpotifyState>) -> Result<(), String> {
    let inner = state.0.lock().await;
    if let Some(live) = &inner.live {
        if inner.state.is_playing {
            live.player.pause();
        } else {
            live.player.play();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<(), String> {
    let mut inner = state.0.lock().await;
    let was_active = inner.state.current_track.is_some();
    if let Some(live) = &inner.live {
        live.player.stop();
    }
    inner.state = PlayState::default();
    inner.anchor = None;
    if was_active {
        emit_state(&app, &mut inner);
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_seek(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    time_secs: f64,
) -> Result<(), String> {
    let mut inner = state.0.lock().await;
    let pos = time_secs.clamp(0.0, inner.state.duration_secs.max(0.0));
    if let Some(live) = &inner.live {
        live.player.seek((pos * 1000.0) as u32);
    }
    inner.state.position_secs = pos;
    if inner.state.is_playing {
        inner.anchor = Some((pos, Instant::now()));
    }
    emit_state(&app, &mut inner);
    Ok(())
}

#[tauri::command]
pub async fn spotify_set_volume(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
    volume: f32,
) -> Result<(), String> {
    let mut inner = state.0.lock().await;
    inner.volume = volume.clamp(0.0, 1.0);
    inner.muted = false;
    apply_volume(&inner);
    emit_state(&app, &mut inner);
    Ok(())
}

#[tauri::command]
pub async fn spotify_toggle_mute(
    app: tauri::AppHandle,
    state: tauri::State<'_, SpotifyState>,
) -> Result<(), String> {
    let mut inner = state.0.lock().await;
    inner.muted = !inner.muted;
    apply_volume(&inner);
    emit_state(&app, &mut inner);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owned(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn missing_scopes_all_granted() {
        assert!(missing_scopes(&owned(SCOPES), SCOPES).is_empty());
    }

    #[test]
    fn missing_scopes_some_missing() {
        let granted = owned(&["user-read-private", "user-library-read", "extra"]);
        assert_eq!(
            missing_scopes(&granted, &["user-read-private", "user-library-modify", "user-top-read"]),
            owned(&["user-library-modify", "user-top-read"])
        );
    }

    #[test]
    fn missing_scopes_empty_granted() {
        assert_eq!(missing_scopes(&[], SCOPES), owned(SCOPES));
    }

    #[test]
    fn missing_scopes_parsed_from_file_format() {
        let granted = parse_scopes(&SCOPES.join(" "));
        assert!(missing_scopes(&granted, SCOPES).is_empty());
        assert!(!missing_scopes(&parse_scopes(""), SCOPES).is_empty());
    }

    #[test]
    fn retry_after_integer() {
        assert_eq!(retry_after(Some("5")), Duration::from_secs(5));
        assert_eq!(retry_after(Some(" 0 ")), Duration::from_secs(0));
    }

    #[test]
    fn retry_after_missing() {
        assert_eq!(retry_after(None), DEFAULT_RETRY_AFTER);
    }

    #[test]
    fn retry_after_garbage() {
        assert_eq!(retry_after(Some("soon")), DEFAULT_RETRY_AFTER);
        assert_eq!(retry_after(Some("-3")), DEFAULT_RETRY_AFTER);
        assert_eq!(retry_after(Some("1.5")), DEFAULT_RETRY_AFTER);
    }

    #[test]
    fn retry_after_above_cap() {
        assert_eq!(retry_after(Some("3600")), MAX_RETRY_AFTER);
    }

    #[test]
    fn parse_method_variants() {
        assert_eq!(parse_method(None), Ok(ApiMethod::Get));
        assert_eq!(parse_method(Some("GET")), Ok(ApiMethod::Get));
        assert_eq!(parse_method(Some("put")), Ok(ApiMethod::Put));
        assert_eq!(parse_method(Some("DELETE")), Ok(ApiMethod::Delete));
        assert_eq!(parse_method(Some("POST")), Ok(ApiMethod::Post));
        assert_eq!(parse_method(Some("PATCH")), Err("unsupported method PATCH".to_string()));
    }

    #[test]
    fn api_url_paths_and_next_links() {
        assert_eq!(api_url("/me/tracks?limit=50"), "https://api.spotify.com/v1/me/tracks?limit=50");
        let next = "https://api.spotify.com/v1/me/tracks?offset=50";
        assert_eq!(api_url(next), next);
    }

    #[test]
    fn parse_body_empty_is_null() {
        assert_eq!(parse_body(""), Ok(serde_json::Value::Null));
        assert_eq!(parse_body("  \n"), Ok(serde_json::Value::Null));
        assert_eq!(parse_body("{\"a\":1}"), Ok(serde_json::json!({ "a": 1 })));
        assert!(parse_body("nope").is_err());
    }

    #[test]
    fn play_failure_message_with_and_without_reason() {
        assert_eq!(play_failure_message(None), "Spotify could not play this track");
        assert_eq!(play_failure_message(Some("  ")), "Spotify could not play this track");
        assert_eq!(
            play_failure_message(Some("spotify connect failed: x")),
            "Spotify could not play this track: spotify connect failed: x"
        );
    }

    #[test]
    fn status_serializes_needs_relogin() {
        let s = SpotifyStatus { logged_in: true, user: None, needs_relogin: true, client_id_set: true };
        assert_eq!(
            serde_json::to_value(s).unwrap(),
            serde_json::json!({ "logged_in": true, "user": null, "needs_relogin": true, "client_id_set": true })
        );
    }

    #[test]
    fn client_id_shape() {
        assert!(valid_client_id("2c36fc9b2c3f4e45ae9002e2e72c9ec2"));
        assert!(!valid_client_id("2c36fc9b2c3f4e45ae9002e2e72c9ec"));
        assert!(!valid_client_id("zc36fc9b2c3f4e45ae9002e2e72c9ec2"));
        assert!(!valid_client_id(""));
    }
}
