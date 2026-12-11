//! Spotify for the iOS app: sign-in, Web API calls and librespot playback.
//!
//! Mirrors `src-tauri/src/spotify.rs` without Tauri. The desktop opens a
//! browser and listens on 127.0.0.1:8898; here Swift shows the sign-in page in
//! a web view, catches the redirect to that address and hands it back to
//! `finish_login`, so nothing listens on a port.
//!
//! Two logins, as on the desktop: the user's own Spotify app (client ID) for
//! the Web API, and librespot's client ID for the streaming session.

use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use librespot_core::{authentication::Credentials, config::SessionConfig, session::Session, SpotifyUri};
use librespot_playback::{
    audio_backend,
    config::{AudioFormat, Bitrate, NormalisationType, PlayerConfig, VolumeCtrl},
    mixer::{softmixer::SoftMixer, Mixer, MixerConfig},
    player::{Player, PlayerEvent},
};
use rand::Rng;
use sha2::Digest;
use tokio::sync::Mutex;

use crate::{EngineError, EngineListener, EngineState};

/// librespot's client ID. Spotify only serves tracks to sessions opened with it.
const STREAM_CLIENT_ID: &str = "65b708073fc0480ea92a077233ca87bd";
/// Same redirect as the desktop app, so the user's Spotify app needs no change.
pub const REDIRECT_URI: &str = "http://127.0.0.1:8898/login";
const STREAM_SCOPES: &[&str] = &["streaming"];
const API_SCOPES: &[&str] = &[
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
const CLIENT_ID_FILE: &str = "client_id";
const NO_CLIENT_ID: &str = "Add your Spotify app's client ID first";
const PLAY_FAILED: &str = "Spotify could not play this track";
// policy: retries for one Web API call after HTTP 429, and the longest wait we accept.
const MAX_429_RETRIES: u32 = 2;
const MAX_RETRY_AFTER: Duration = Duration::from_secs(30);

static RT: LazyLock<tokio::runtime::Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("gutemusik-spotify")
        .enable_all()
        .build()
        .expect("spotify runtime")
});

/// Runs `fut` on our tokio runtime (librespot needs one) and awaits it from Swift.
async fn on_rt<T, F>(fut: F) -> Result<T, EngineError>
where
    T: Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    RT.spawn(fut)
        .await
        .map_err(|e| EngineError::Failed { message: e.to_string() })?
        .map_err(|message| EngineError::Failed { message })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SpotifyLogin {
    /// Library and search, through the user's own Spotify app.
    Api,
    /// Playback, through librespot's client ID.
    Stream,
}

impl SpotifyLogin {
    fn file(self) -> &'static str {
        match self {
            SpotifyLogin::Api => "refresh_token",
            SpotifyLogin::Stream => "stream_refresh_token",
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct SpotifyStatus {
    pub api_signed_in: bool,
    pub stream_signed_in: bool,
    pub user: Option<String>,
    pub client_id: Option<String>,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct SpotifyTrack {
    pub uri: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    pub artwork_url: Option<String>,
}

struct Token {
    access: String,
    refresh: String,
    expires_at: Instant,
}

struct Pending {
    kind: SpotifyLogin,
    verifier: String,
    state: String,
}

struct Live {
    session: Session,
    player: Arc<Player>,
    mixer: Arc<SoftMixer>,
    generation: u64,
}

#[derive(Default, Clone)]
struct PlayState {
    track_id: Option<String>,
    is_playing: bool,
    is_loading: bool,
    position_secs: f64,
    duration_secs: f64,
    error: Option<String>,
}

struct Inner {
    dir: PathBuf,
    listener: Arc<dyn EngineListener>,
    api: Option<Token>,
    stream: Option<Token>,
    pending: Option<Pending>,
    user: Option<String>,
    live: Option<Live>,
    generation: u64,
    state: PlayState,
    anchor: Option<(f64, Instant)>,
    volume: f32,
    current_uri: Option<SpotifyUri>,
    retried: bool,
}

type Shared = Arc<Mutex<Inner>>;

#[derive(uniffi::Object)]
pub struct SpotifyClient {
    inner: Shared,
}

#[uniffi::export]
impl SpotifyClient {
    /// `data_dir` keeps the refresh tokens and client ID (pass Application Support).
    #[uniffi::constructor]
    pub fn new(listener: Arc<dyn EngineListener>, data_dir: String) -> Result<Arc<Self>, EngineError> {
        let dir = PathBuf::from(data_dir).join("spotify");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let inner = Inner {
            dir,
            listener,
            api: None,
            stream: None,
            pending: None,
            user: None,
            live: None,
            generation: 0,
            state: PlayState::default(),
            anchor: None,
            volume: 1.0,
            current_uri: None,
            retried: false,
        };
        Ok(Arc::new(Self { inner: Arc::new(Mutex::new(inner)) }))
    }

    /// The redirect address the web view should catch.
    pub fn redirect_uri(&self) -> String {
        REDIRECT_URI.to_string()
    }

    /// Signed-in state, refreshing saved tokens silently.
    pub async fn status(&self) -> Result<SpotifyStatus, EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            let api = ensure_token(&mut g, SpotifyLogin::Api).await.is_ok();
            let stream = ensure_token(&mut g, SpotifyLogin::Stream).await.is_ok();
            if api && g.user.is_none() {
                if let Ok(me) = web_get(&mut g, "/me").await {
                    g.user = me["display_name"].as_str().or(me["id"].as_str()).map(str::to_string);
                }
            }
            Ok(SpotifyStatus { api_signed_in: api, stream_signed_in: stream, user: g.user.clone(), client_id: client_id(&g.dir) })
        })
        .await
    }

    /// Saves the user's Spotify app client ID ("" clears it) and signs the Web API out.
    pub async fn set_client_id(&self, id: String) -> Result<(), EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let id = id.trim().to_ascii_lowercase();
            if !id.is_empty() && !valid_client_id(&id) {
                return Err("A client ID is 32 letters and digits (0-9, a-f)".into());
            }
            let mut g = inner.lock().await;
            if client_id(&g.dir).as_deref() == Some(id.as_str()) {
                return Ok(());
            }
            g.api = None;
            g.user = None;
            let _ = std::fs::remove_file(g.dir.join(SpotifyLogin::Api.file()));
            let path = g.dir.join(CLIENT_ID_FILE);
            if id.is_empty() {
                let _ = std::fs::remove_file(path);
                Ok(())
            } else {
                std::fs::write(path, id).map_err(|e| e.to_string())
            }
        })
        .await
    }

    /// The Spotify sign-in page for `kind`. Show it, then pass the redirect to `finish_login`.
    pub async fn login_url(&self, kind: SpotifyLogin) -> Result<String, EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            let (id, scopes) = match kind {
                SpotifyLogin::Api => (client_id(&g.dir).ok_or(NO_CLIENT_ID)?, API_SCOPES),
                SpotifyLogin::Stream => (STREAM_CLIENT_ID.to_string(), STREAM_SCOPES),
            };
            let verifier = random_string(64);
            let state = random_string(16);
            let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()));
            let mut url = url::Url::parse("https://accounts.spotify.com/authorize").map_err(|e| e.to_string())?;
            url.query_pairs_mut()
                .append_pair("client_id", &id)
                .append_pair("response_type", "code")
                .append_pair("redirect_uri", REDIRECT_URI)
                .append_pair("code_challenge_method", "S256")
                .append_pair("code_challenge", &challenge)
                .append_pair("scope", &scopes.join(" "))
                .append_pair("state", &state);
            g.pending = Some(Pending { kind, verifier, state });
            Ok(url.to_string())
        })
        .await
    }

    /// Exchanges the redirect the web view caught for tokens, and saves them.
    pub async fn finish_login(&self, redirect_url: String) -> Result<(), EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let url = url::Url::parse(&redirect_url).map_err(|e| e.to_string())?;
            let q = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
            if let Some(err) = q("error") {
                return Err(format!("Spotify sign-in was cancelled ({err})"));
            }
            let code = q("code").ok_or("Spotify sent no sign-in code")?;
            let mut g = inner.lock().await;
            let pending = g.pending.take().ok_or("No Spotify sign-in is in progress")?;
            if q("state").as_deref() != Some(pending.state.as_str()) {
                return Err("Spotify sign-in did not match; try again".into());
            }
            let id = match pending.kind {
                SpotifyLogin::Api => client_id(&g.dir).ok_or(NO_CLIENT_ID)?,
                SpotifyLogin::Stream => STREAM_CLIENT_ID.to_string(),
            };
            let token = token_request(&[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", REDIRECT_URI),
                ("client_id", &id),
                ("code_verifier", &pending.verifier),
            ], None)
            .await?;
            let _ = std::fs::write(g.dir.join(pending.kind.file()), &token.refresh);
            match pending.kind {
                SpotifyLogin::Api => {
                    g.api = Some(token);
                    g.user = None;
                }
                SpotifyLogin::Stream => {
                    g.stream = Some(token);
                    drop_live(&mut g);
                }
            }
            Ok(())
        })
        .await
    }

    pub async fn logout(&self) -> Result<(), EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            drop_live(&mut g);
            g.api = None;
            g.stream = None;
            g.user = None;
            for k in [SpotifyLogin::Api, SpotifyLogin::Stream] {
                let _ = std::fs::remove_file(g.dir.join(k.file()));
            }
            Ok(())
        })
        .await
    }

    /// GET a Web API path (e.g. "/me/tracks?limit=50") and return the JSON text.
    pub async fn api_get(&self, path: String) -> Result<String, EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            Ok(web_get(&mut g, &path).await?.to_string())
        })
        .await
    }

    /// Track search through the Web API.
    pub async fn search_tracks(&self, query: String, limit: u32) -> Result<Vec<SpotifyTrack>, EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            let q = url::form_urlencoded::byte_serialize(query.as_bytes()).collect::<String>();
            let v = web_get(&mut g, &format!("/search?type=track&limit={}&q={q}", limit.clamp(1, 50))).await?;
            Ok(v["tracks"]["items"].as_array().map(|a| a.iter().filter_map(parse_track).collect()).unwrap_or_default())
        })
        .await
    }

    /// The user's saved tracks, newest first.
    pub async fn saved_tracks(&self, offset: u32, limit: u32) -> Result<Vec<SpotifyTrack>, EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            let v = web_get(&mut g, &format!("/me/tracks?limit={}&offset={offset}", limit.clamp(1, 50))).await?;
            Ok(v["items"].as_array().map(|a| a.iter().filter_map(|i| parse_track(&i["track"])).collect()).unwrap_or_default())
        })
        .await
    }

    /// Opens the streaming session early so the first play starts faster.
    pub async fn warm_up(&self) -> Result<(), EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let mut g = inner.lock().await;
            ensure_live(&inner, &mut g).await
        })
        .await
    }

    /// Plays a `spotify:track:…` URI. `track_id` is echoed back in state callbacks.
    pub async fn play(&self, track_id: String, uri: String, duration_secs: f64) -> Result<(), EngineError> {
        let inner = self.inner.clone();
        on_rt(async move {
            let parsed = SpotifyUri::from_uri(&uri).map_err(|e| e.to_string())?;
            let mut g = inner.lock().await;
            g.retried = false;
            if let Err(first) = ensure_live(&inner, &mut g).await {
                log::warn!("spotify session unusable ({first}), reconnecting once");
                g.retried = true;
                drop_live(&mut g);
                if let Err(e) = ensure_live(&inner, &mut g).await {
                    let msg = format!("{PLAY_FAILED}: {e}");
                    g.state = PlayState { track_id: Some(track_id), error: Some(msg.clone()), ..Default::default() };
                    g.anchor = None;
                    emit(&mut g);
                    return Err(msg);
                }
            }
            g.current_uri = Some(parsed.clone());
            g.state = PlayState { track_id: Some(track_id.clone()), is_loading: true, duration_secs, ..Default::default() };
            g.anchor = None;
            if let Some(live) = &g.live {
                live.player.load(parsed, true, 0);
            }
            g.listener.on_track_changed(track_id);
            emit(&mut g);
            Ok(())
        })
        .await
    }

    pub fn preload(&self, uri: String) {
        let inner = self.inner.clone();
        RT.spawn(async move {
            if let (Ok(parsed), Some(live)) = (SpotifyUri::from_uri(&uri), &inner.lock().await.live) {
                live.player.preload(parsed);
            }
        });
    }

    pub fn pause(&self) {
        self.with_player(|p| p.pause());
    }

    pub fn resume(&self) {
        self.with_player(|p| p.play());
    }

    pub fn stop(&self) {
        let inner = self.inner.clone();
        RT.spawn(async move {
            let mut g = inner.lock().await;
            if let Some(live) = &g.live {
                live.player.stop();
            }
            let active = g.state.track_id.is_some();
            g.state = PlayState::default();
            g.anchor = None;
            if active {
                emit(&mut g);
            }
        });
    }

    pub fn seek(&self, position_secs: f64) {
        let inner = self.inner.clone();
        RT.spawn(async move {
            let mut g = inner.lock().await;
            let pos = position_secs.clamp(0.0, g.state.duration_secs.max(0.0));
            if let Some(live) = &g.live {
                live.player.seek((pos * 1000.0) as u32);
            }
            g.state.position_secs = pos;
            if g.state.is_playing {
                g.anchor = Some((pos, Instant::now()));
            }
            emit(&mut g);
        });
    }

    pub fn set_volume(&self, volume: f32) {
        let inner = self.inner.clone();
        RT.spawn(async move {
            let mut g = inner.lock().await;
            g.volume = volume.clamp(0.0, 1.0);
            apply_volume(&g);
        });
    }
}

impl SpotifyClient {
    fn with_player(&self, f: impl FnOnce(&Player) + Send + 'static) {
        let inner = self.inner.clone();
        RT.spawn(async move {
            if let Some(live) = &inner.lock().await.live {
                f(&live.player);
            }
        });
    }
}

fn valid_client_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn client_id(dir: &PathBuf) -> Option<String> {
    std::fs::read_to_string(dir.join(CLIENT_ID_FILE))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| valid_client_id(s))
}

fn random_string(len: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    let mut rng = rand::thread_rng();
    (0..len).map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char).collect()
}

fn http() -> &'static reqwest::Client {
    static C: LazyLock<reqwest::Client> = LazyLock::new(|| {
        reqwest::Client::builder().timeout(Duration::from_secs(20)).build().expect("http client")
    });
    &C
}

/// POST to Spotify's token endpoint. A response without a refresh token keeps `old_refresh`.
async fn token_request(form: &[(&str, &str)], old_refresh: Option<&str>) -> Result<Token, String> {
    let resp = http()
        .post("https://accounts.spotify.com/api/token")
        .form(form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("Spotify sign-in failed ({status}): {text}"));
    }
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let access = v["access_token"].as_str().ok_or("Spotify sent no access token")?.to_string();
    let refresh = v["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| old_refresh.map(str::to_string))
        .unwrap_or_default();
    let secs = v["expires_in"].as_u64().unwrap_or(3600);
    Ok(Token { access, refresh, expires_at: Instant::now() + Duration::from_secs(secs) })
}

/// A fresh access token for `kind`, refreshing from the saved refresh token if needed.
async fn ensure_token(g: &mut Inner, kind: SpotifyLogin) -> Result<String, String> {
    let slot = match kind {
        SpotifyLogin::Api => &g.api,
        SpotifyLogin::Stream => &g.stream,
    };
    if let Some(t) = slot.as_ref().filter(|t| t.expires_at > Instant::now() + Duration::from_secs(60)) {
        return Ok(t.access.clone());
    }
    let refresh = slot
        .as_ref()
        .map(|t| t.refresh.clone())
        .or_else(|| std::fs::read_to_string(g.dir.join(kind.file())).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or("not signed in to Spotify")?;
    let id = match kind {
        SpotifyLogin::Api => client_id(&g.dir).ok_or(NO_CLIENT_ID)?,
        SpotifyLogin::Stream => STREAM_CLIENT_ID.to_string(),
    };
    let token = token_request(
        &[("grant_type", "refresh_token"), ("refresh_token", &refresh), ("client_id", &id)],
        Some(&refresh),
    )
    .await?;
    let _ = std::fs::write(g.dir.join(kind.file()), &token.refresh);
    let access = token.access.clone();
    match kind {
        SpotifyLogin::Api => g.api = Some(token),
        SpotifyLogin::Stream => g.stream = Some(token),
    }
    Ok(access)
}

async fn web_get(g: &mut Inner, path: &str) -> Result<serde_json::Value, String> {
    let access = ensure_token(g, SpotifyLogin::Api).await?;
    let url = if path.starts_with("https://api.spotify.com/") {
        path.to_string()
    } else {
        format!("https://api.spotify.com/v1{path}")
    };
    let mut attempt = 0;
    loop {
        let resp = http().get(&url).bearer_auth(&access).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt < MAX_429_RETRIES {
            let wait = resp
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .map(Duration::from_secs)
                .unwrap_or(Duration::from_secs(1))
                .min(MAX_RETRY_AFTER);
            attempt += 1;
            tokio::time::sleep(wait).await;
            continue;
        }
        let text = resp.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("Spotify API {status}: {text}"));
        }
        if text.trim().is_empty() {
            return Ok(serde_json::Value::Null);
        }
        return serde_json::from_str(&text).map_err(|e| e.to_string());
    }
}

fn parse_track(t: &serde_json::Value) -> Option<SpotifyTrack> {
    let uri = t["uri"].as_str()?.to_string();
    let artist = t["artists"]
        .as_array()
        .map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", "))
        .unwrap_or_default();
    Some(SpotifyTrack {
        id: t["id"].as_str().unwrap_or(&uri).to_string(),
        uri,
        title: t["name"].as_str().unwrap_or_default().to_string(),
        artist,
        album: t["album"]["name"].as_str().unwrap_or_default().to_string(),
        duration_secs: t["duration_ms"].as_f64().unwrap_or(0.0) / 1000.0,
        artwork_url: t["album"]["images"][0]["url"].as_str().map(str::to_string),
    })
}

fn drop_live(g: &mut Inner) {
    if let Some(live) = g.live.take() {
        live.player.stop();
        live.session.shutdown();
    }
}

fn apply_volume(g: &Inner) {
    if let Some(live) = &g.live {
        let amp = erggoed_audio_engine::loudness::perceptual(g.volume);
        live.mixer.set_volume((amp * u16::MAX as f32) as u16);
    }
}

fn emit(g: &mut Inner) {
    if let (true, Some((pos, at))) = (g.state.is_playing, g.anchor) {
        g.state.position_secs = (pos + at.elapsed().as_secs_f64()).min(g.state.duration_secs.max(0.0));
    }
    let s = &g.state;
    g.listener.on_state(EngineState {
        track_id: s.track_id.clone(),
        is_playing: s.is_playing,
        is_loading: s.is_loading,
        position_secs: s.position_secs,
        duration_secs: s.duration_secs,
        volume: g.volume,
        error: s.error.clone(),
    });
}

async fn ensure_live(shared: &Shared, g: &mut Inner) -> Result<(), String> {
    if let Some(live) = &g.live {
        if !live.session.is_invalid() {
            return Ok(());
        }
        g.live = None;
    }
    let access = ensure_token(g, SpotifyLogin::Stream).await?;
    let session = Session::new(SessionConfig::default(), None);
    session
        .connect(Credentials::with_access_token(access), false)
        .await
        .map_err(|e| format!("Spotify connect failed: {e}"))?;
    let mixer = Arc::new(
        SoftMixer::open(MixerConfig { volume_ctrl: VolumeCtrl::Linear, ..MixerConfig::default() })
            .map_err(|e| e.to_string())?,
    );
    let backend = audio_backend::find(None).ok_or("no audio backend")?;
    let config = PlayerConfig {
        bitrate: Bitrate::Bitrate320,
        position_update_interval: Some(Duration::from_millis(1000)),
        normalisation: true,
        normalisation_type: NormalisationType::Track,
        ..Default::default()
    };
    let player = Player::new(config, session.clone(), mixer.get_soft_volume(), move || {
        backend(None, AudioFormat::default())
    });
    g.generation += 1;
    let generation = g.generation;
    spawn_event_loop(shared.clone(), player.get_player_event_channel(), generation);
    g.live = Some(Live { session, player, mixer, generation });
    apply_volume(g);
    Ok(())
}

fn spawn_event_loop(shared: Shared, mut events: librespot_playback::player::PlayerEventChannel, generation: u64) {
    let s2 = shared.clone();
    RT.spawn(async move {
        while let Some(ev) = events.recv().await {
            let mut g = s2.lock().await;
            match ev {
                PlayerEvent::Loading { .. } => g.state.is_loading = true,
                PlayerEvent::Playing { position_ms, .. } => {
                    g.state.is_loading = false;
                    g.state.is_playing = true;
                    g.state.error = None;
                    g.anchor = Some((position_ms as f64 / 1000.0, Instant::now()));
                }
                PlayerEvent::Paused { position_ms, .. } => {
                    g.state.is_loading = false;
                    g.state.is_playing = false;
                    g.state.position_secs = position_ms as f64 / 1000.0;
                    g.anchor = None;
                }
                PlayerEvent::PositionChanged { position_ms, .. }
                | PlayerEvent::PositionCorrection { position_ms, .. }
                | PlayerEvent::Seeked { position_ms, .. } => {
                    let pos = position_ms as f64 / 1000.0;
                    g.state.position_secs = pos;
                    if g.state.is_playing {
                        g.anchor = Some((pos, Instant::now()));
                    }
                }
                PlayerEvent::TrackChanged { audio_item } => {
                    g.state.duration_secs = audio_item.duration_ms as f64 / 1000.0;
                }
                PlayerEvent::Unavailable { track_id, .. } => {
                    if g.current_uri.as_ref() != Some(&track_id) {
                        continue;
                    }
                    g.anchor = None;
                    g.state.is_playing = false;
                    if !g.retried {
                        // Usually a stale session: reconnect and reload once.
                        g.retried = true;
                        drop_live(&mut g);
                        match ensure_live(&s2, &mut g).await {
                            Ok(()) => {
                                if let Some(live) = &g.live {
                                    live.player.load(track_id, true, 0);
                                }
                                g.state.is_loading = true;
                            }
                            Err(e) => {
                                g.state.is_loading = false;
                                g.state.error = Some(format!("{PLAY_FAILED}: {e}"));
                            }
                        }
                    } else {
                        g.state.is_loading = false;
                        g.state.error = Some(PLAY_FAILED.to_string());
                    }
                }
                PlayerEvent::EndOfTrack { .. } => {
                    g.state.is_playing = false;
                    g.anchor = None;
                    g.state.position_secs = g.state.duration_secs;
                    let id = g.state.track_id.clone();
                    emit(&mut g);
                    if let Some(id) = id {
                        g.listener.on_track_ended(id);
                    }
                    continue;
                }
                _ => continue,
            }
            emit(&mut g);
        }
    });

    // 4 Hz position ticks while playing, like the Navidrome engine.
    RT.spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        loop {
            tick.tick().await;
            let mut g = shared.lock().await;
            if g.live.as_ref().map(|l| l.generation) != Some(generation) {
                break;
            }
            if g.state.is_playing {
                emit(&mut g);
            }
        }
    });
}
