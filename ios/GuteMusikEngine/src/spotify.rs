//! Spotify for the iOS app: login, Web API calls and librespot playback.
//!
//! Ported from the desktop app's `src-tauri/src/spotify.rs`. Two OAuth logins,
//! as on desktop: GuteMusik's own Spotify app for the Web API (library, search)
//! and librespot's keymaster id for the streaming session, because Spotify's
//! track endpoints only accept sessions opened with that id.
//!
//! Login on a phone has no system browser to hand off to, so the flow is split:
//! `begin_login` binds the redirect listener on 127.0.0.1:8898 and returns the
//! consent URL, Swift shows it in an `ASWebAuthenticationSession`, and
//! `finish_login` waits for Spotify's redirect to reach the listener.
//!
//! Every callback to Swift goes through one plain thread, never a tokio worker,
//! so Swift may call straight back into this object from a callback.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use librespot_core::{authentication::Credentials, config::SessionConfig, session::Session, SpotifyUri};
use librespot_playback::{
    audio_backend,
    config::{AudioFormat, Bitrate, PlayerConfig},
    mixer::{softmixer::SoftMixer, Mixer, MixerConfig},
    player::{Player, PlayerEvent, PlayerEventChannel},
};
use sha2::Digest;
use tokio::sync::Mutex;

use crate::{EngineError, EngineState};

const API_CLIENT_ID: &str = "2c36fc9b2c3f4e45ae9002e2e72c9ec2";
/// librespot's client id; see the module docs.
const STREAM_CLIENT_ID: &str = "65b708073fc0480ea92a077233ca87bd";
const REDIRECT_URI: &str = "http://127.0.0.1:8898/login";
const REDIRECT_ADDR: &str = "127.0.0.1:8898";
const AUTHORIZE_URL: &str = "https://accounts.spotify.com/authorize";
const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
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
const STREAM_SCOPES: &[&str] = &["streaming"];
// policy: how long finish_login waits for the redirect before giving up. Config
// policy for this app, not an observed Spotify number.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
// policy: refresh an access token this long before Spotify says it expires.
const TOKEN_MARGIN: Duration = Duration::from_secs(60);
// policy: retries of one Web API call after HTTP 429, and the longest
// Retry-After we sleep for. Config policy, not observed Spotify numbers.
const MAX_429_RETRIES: u32 = 2;
const MAX_RETRY_AFTER: Duration = Duration::from_secs(30);
// policy: a load with no Playing event after this long is treated as stuck on a
// dead session, and gets one reconnect-and-reload. Basis: the slowest healthy
// cold start seen on the phone over cellular was ~6 s (2026-12-12 syslog:
// reconnect 2.0 s + metadata 2.0 s + first audio 1.8 s); twice that leaves room.
const LOAD_STALL: Duration = Duration::from_secs(12);
// policy: a session younger than this is kept when the app comes to the
// foreground. Launch fires both the startup warm-up and the foreground refresh
// within ~1 s (2026-12-12 syslog: two connects per launch); iOS only kills the
// connection after the app has been suspended, which takes longer than this.
const SESSION_FRESH: Duration = Duration::from_secs(60);
const PLAY_FAILED: &str = "Spotify could not play this track";
const LOGIN_PAGE: &str = "<!doctype html><html><head><meta name=viewport content=\"width=device-width\"></head><body style=\"font-family:-apple-system,sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:90vh;text-align:center\"><h2>GuteMusik is connected to Spotify.</h2></body></html>";

fn err(message: impl Into<String>) -> EngineError {
    EngineError::Failed { message: message.into() }
}

/// Which of the two logins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SpotifyLogin {
    /// Web API: library, playlists, search.
    Library,
    /// librespot session: playback.
    Playback,
}

impl SpotifyLogin {
    fn client_id(self) -> &'static str {
        match self {
            SpotifyLogin::Library => API_CLIENT_ID,
            SpotifyLogin::Playback => STREAM_CLIENT_ID,
        }
    }
    fn scopes(self) -> &'static [&'static str] {
        match self {
            SpotifyLogin::Library => API_SCOPES,
            SpotifyLogin::Playback => STREAM_SCOPES,
        }
    }
    fn file(self) -> &'static str {
        match self {
            SpotifyLogin::Library => "refresh_token",
            SpotifyLogin::Playback => "stream_refresh_token",
        }
    }
}

/// Implemented in Swift.
#[uniffi::export(with_foreign)]
pub trait SpotifyListener: Send + Sync {
    fn on_state(&self, state: EngineState);
    fn on_track_ended(&self, track_id: String);
}

enum Callback {
    State(EngineState),
    Ended(String),
}

#[derive(Clone)]
struct Token {
    access: String,
    refresh: String,
    expires_at: Instant,
}

struct PendingLogin {
    which: SpotifyLogin,
    listener: TcpListener,
    verifier: String,
    state: String,
}

#[derive(Default)]
struct Tokens {
    library: Option<Token>,
    playback: Option<Token>,
}

impl Tokens {
    fn slot(&mut self, which: SpotifyLogin) -> &mut Option<Token> {
        match which {
            SpotifyLogin::Library => &mut self.library,
            SpotifyLogin::Playback => &mut self.playback,
        }
    }
}

struct Live {
    session: Session,
    player: Arc<Player>,
    mixer: Arc<SoftMixer>,
    /// Bumped per session so stale event loops stop.
    generation: u64,
    connected_at: Instant,
}

#[derive(Default)]
struct Play {
    live: Option<Live>,
    track_id: Option<String>,
    uri: Option<SpotifyUri>,
    is_playing: bool,
    is_loading: bool,
    position: f64,
    duration: f64,
    /// (position, when) while playing.
    anchor: Option<(f64, Instant)>,
    error: Option<String>,
    volume: f32,
    /// The current track already got its one reconnect-and-reload.
    retried: bool,
    generation: u64,
    /// Bumped per `play`, so a stall watchdog only acts on its own load.
    load_seq: u64,
}

impl Play {
    fn snapshot(&mut self) -> EngineState {
        if let (true, Some((pos, at))) = (self.is_playing, self.anchor) {
            self.position = (pos + at.elapsed().as_secs_f64()).min(self.duration.max(0.0));
        }
        EngineState {
            track_id: self.track_id.clone(),
            is_playing: self.is_playing,
            is_loading: self.is_loading,
            position_secs: self.position,
            duration_secs: self.duration,
            volume: self.volume,
            error: self.error.clone(),
        }
    }
}

struct Shared {
    dir: PathBuf,
    tokens: std::sync::Mutex<Tokens>,
    pending: std::sync::Mutex<Option<PendingLogin>>,
    cancel_login: AtomicBool,
    play: Mutex<Play>,
    callbacks: mpsc::Sender<Callback>,
    http: reqwest::blocking::Client,
}

#[derive(uniffi::Object)]
pub struct SpotifyClient {
    rt: tokio::runtime::Runtime,
    shared: Arc<Shared>,
}

fn random_string(len: usize) -> String {
    use rand::Rng;
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    let mut rng = rand::thread_rng();
    (0..len).map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char).collect()
}

fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()))
}

fn authorize_url(which: SpotifyLogin, challenge: &str, state: &str) -> String {
    let mut url = url::Url::parse(AUTHORIZE_URL).expect("static url");
    url.query_pairs_mut()
        .append_pair("client_id", which.client_id())
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", REDIRECT_URI)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", challenge)
        .append_pair("state", state)
        .append_pair("scope", &which.scopes().join(" "));
    url.into()
}

/// `code` from a redirect request line's target ("/login?code=..&state=..").
fn code_from_target(target: &str, expected_state: &str) -> Result<Option<String>, EngineError> {
    let url = url::Url::parse(&format!("http://localhost{target}")).map_err(|e| err(e.to_string()))?;
    if url.path() != "/login" {
        return Ok(None);
    }
    let get = |k: &str| url.query_pairs().find(|(key, _)| key == k).map(|(_, v)| v.into_owned());
    if let Some(e) = get("error") {
        return Err(err(format!("Spotify login was refused: {e}")));
    }
    if get("state").as_deref() != Some(expected_state) {
        return Err(err("Spotify login answered with the wrong state"));
    }
    Ok(get("code"))
}

fn retry_after(header: Option<&str>) -> Duration {
    header
        .and_then(|h| h.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(Duration::from_secs(1))
        .min(MAX_RETRY_AFTER)
}

fn api_url(path: &str) -> String {
    if path.starts_with("https://api.spotify.com/") {
        path.to_string()
    } else {
        format!("https://api.spotify.com/v1{path}")
    }
}

impl Shared {
    fn token_path(&self, which: SpotifyLogin) -> PathBuf {
        self.dir.join(which.file())
    }

    fn saved_refresh(&self, which: SpotifyLogin) -> Option<String> {
        std::fs::read_to_string(self.token_path(which))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    /// Posts to Spotify's token endpoint and stores the result.
    fn token_request(&self, which: SpotifyLogin, form: &[(&str, &str)], old_refresh: Option<&str>) -> Result<Token, EngineError> {
        // One retry: a dropped connection shouldn't fail a play.
        let resp = match self.http.post(TOKEN_URL).form(form).send() {
            Ok(r) => r,
            Err(first) => {
                log::warn!("spotify token request failed ({first}), retrying once");
                std::thread::sleep(Duration::from_millis(500));
                self.http.post(TOKEN_URL).form(form).send().map_err(|e| err(e.to_string()))?
            }
        };
        let status = resp.status();
        let text = resp.text().map_err(|e| err(e.to_string()))?;
        if !status.is_success() {
            return Err(err(format!("Spotify login failed ({status}): {text}")));
        }
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| err(e.to_string()))?;
        let access = v["access_token"].as_str().ok_or_else(|| err("Spotify sent no access token"))?;
        let refresh = v["refresh_token"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or(old_refresh)
            .ok_or_else(|| err("Spotify sent no refresh token"))?
            .to_string();
        let expires = v["expires_in"].as_u64().unwrap_or(3600);
        let _ = std::fs::write(self.token_path(which), &refresh);
        let token = Token {
            access: access.to_string(),
            refresh,
            expires_at: Instant::now() + Duration::from_secs(expires),
        };
        *self.tokens.lock().unwrap().slot(which) = Some(token.clone());
        Ok(token)
    }

    /// A fresh access token, refreshed with the saved refresh token if needed.
    fn access_token(&self, which: SpotifyLogin) -> Result<String, EngineError> {
        let held = self.tokens.lock().unwrap().slot(which).clone();
        if let Some(t) = &held {
            if t.expires_at > Instant::now() + TOKEN_MARGIN {
                return Ok(t.access.clone());
            }
        }
        let refresh = held
            .map(|t| t.refresh)
            .or_else(|| self.saved_refresh(which))
            .ok_or_else(|| err("Not logged in to Spotify"))?;
        let token = self.token_request(
            which,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &refresh),
                ("client_id", which.client_id()),
            ],
            Some(&refresh),
        )?;
        Ok(token.access)
    }

    fn emit(&self, play: &mut Play) {
        let _ = self.callbacks.send(Callback::State(play.snapshot()));
    }
}

fn drop_live(play: &mut Play) {
    if let Some(live) = play.live.take() {
        live.player.stop();
        live.session.shutdown();
    }
}

fn apply_volume(play: &Play) {
    if let Some(live) = &play.live {
        live.mixer.set_volume((play.volume.clamp(0.0, 1.0) * u16::MAX as f32) as u16);
    }
}

/// Fetches the client token, the spclient address and the login5 token in the
/// background. A track load needs all three, and on the phone they cost ~2 s
/// when the first load has to fetch them itself.
fn prime(session: &Session) {
    let session = session.clone();
    tokio::spawn(async move {
        let started = Instant::now();
        let sp = session.spclient();
        let (token, base, login5) = tokio::join!(sp.client_token(), sp.base_url(), session.login5().auth_token());
        if let Err(e) = token.as_ref().map(|_| ()).and(base.as_ref().map(|_| ())).and(login5.as_ref().map(|_| ())) {
            log::warn!("spotify priming failed: {e}");
        } else {
            log::info!("spotify session primed in {} ms", started.elapsed().as_millis());
        }
    });
}

/// Drops the session, opens a new one and loads the current track again.
async fn reconnect_and_reload(shared: &Arc<Shared>, play: &mut Play) {
    play.retried = true;
    play.anchor = None;
    play.is_playing = false;
    drop_live(play);
    match ensure_live(shared, play).await {
        Ok(()) => {
            if let (Some(live), Some(uri)) = (&play.live, play.uri.clone()) {
                live.player.load(uri, true, 0);
            }
            play.is_loading = true;
        }
        Err(e) => {
            log::error!("spotify reconnect failed: {e}");
            play.is_loading = false;
            play.error = Some(format!("{PLAY_FAILED}: {e}"));
        }
    }
    shared.emit(play);
}

/// After `LOAD_STALL`, reconnects and reloads once if load `seq` still hasn't
/// started. A session that died while the app was suspended isn't always
/// marked invalid, and a load on it can hang for a minute.
fn spawn_stall_watchdog(shared: Arc<Shared>, seq: u64) {
    tokio::spawn(async move {
        tokio::time::sleep(LOAD_STALL).await;
        let mut play = shared.play.lock().await;
        if play.load_seq != seq || !play.is_loading || play.is_playing || play.retried {
            return;
        }
        log::warn!("spotify load stalled for {} s, reconnecting and retrying once", LOAD_STALL.as_secs());
        reconnect_and_reload(&shared, &mut play).await;
    });
}

async fn ensure_live(shared: &Arc<Shared>, play: &mut Play) -> Result<(), EngineError> {
    if let Some(live) = &play.live {
        if !live.session.is_invalid() {
            return Ok(());
        }
        log::warn!("spotify session invalid, reconnecting");
        play.live = None;
    }
    let s = shared.clone();
    let access = tokio::task::spawn_blocking(move || s.access_token(SpotifyLogin::Playback))
        .await
        .map_err(|e| err(e.to_string()))??;
    // The playback token comes from the keymaster client id. On an iOS build
    // SessionConfig::default() picks Spotify's iPhone client id instead, and the
    // access points reject the mismatched token ("Try another access point").
    let config = SessionConfig { client_id: STREAM_CLIENT_ID.to_string(), ..SessionConfig::default() };
    let session = Session::new(config, None);
    session
        .connect(Credentials::with_access_token(access), false)
        .await
        .map_err(|e| err(format!("Spotify connect failed: {e}")))?;

    log::info!("spotify session connected as {}", session.username());
    prime(&session);
    let mixer = Arc::new(SoftMixer::open(MixerConfig::default()).map_err(|e| err(e.to_string()))?);
    let backend = audio_backend::find(None).ok_or_else(|| err("no audio output"))?;
    log::info!("spotify audio backend: {:?}", audio_backend::BACKENDS.first().map(|b| b.0));
    let config = PlayerConfig {
        bitrate: Bitrate::Bitrate320,
        position_update_interval: Some(Duration::from_millis(1000)),
        ..Default::default()
    };
    let player = Player::new(config, session.clone(), mixer.get_soft_volume(), move || {
        // cpal's iOS (CoreAudio RemoteIO) output only takes 32-bit float; the
        // default S16 sink fails to open there, so nothing ever plays.
        backend(None, AudioFormat::F32)
    });
    play.generation += 1;
    let generation = play.generation;
    spawn_event_loop(shared.clone(), player.get_player_event_channel(), generation);
    play.live = Some(Live { session, player, mixer, generation, connected_at: Instant::now() });
    apply_volume(play);
    Ok(())
}

fn spawn_event_loop(shared: Arc<Shared>, mut events: PlayerEventChannel, generation: u64) {
    let ticker = shared.clone();
    tokio::spawn(async move {
        while let Some(ev) = events.recv().await {
            let mut play = shared.play.lock().await;
            if play.live.as_ref().map(|l| l.generation) != Some(generation) {
                break;
            }
            match ev {
                PlayerEvent::Loading { .. } => play.is_loading = true,
                PlayerEvent::Playing { position_ms, .. } => {
                    play.is_loading = false;
                    play.is_playing = true;
                    play.error = None;
                    play.anchor = Some((position_ms as f64 / 1000.0, Instant::now()));
                }
                PlayerEvent::Paused { position_ms, .. } => {
                    play.is_loading = false;
                    play.is_playing = false;
                    play.position = position_ms as f64 / 1000.0;
                    play.anchor = None;
                }
                PlayerEvent::PositionChanged { position_ms, .. }
                | PlayerEvent::PositionCorrection { position_ms, .. }
                | PlayerEvent::Seeked { position_ms, .. } => {
                    let pos = position_ms as f64 / 1000.0;
                    play.position = pos;
                    if play.is_playing {
                        play.anchor = Some((pos, Instant::now()));
                    }
                }
                PlayerEvent::TrackChanged { audio_item } => {
                    play.duration = audio_item.duration_ms as f64 / 1000.0;
                }
                PlayerEvent::Unavailable { track_id, .. } => {
                    if play.uri.as_ref() != Some(&track_id) {
                        continue;
                    }
                    play.anchor = None;
                    play.is_playing = false;
                    if !play.retried {
                        // Usually a stale session: reconnect and reload once.
                        log::warn!("spotify load failed, reconnecting and retrying once");
                        reconnect_and_reload(&shared, &mut play).await;
                        // The old loop's generation is gone; the new session has its own loop.
                        break;
                    }
                    log::error!("spotify track unavailable after reconnect: {track_id:?}");
                    play.is_loading = false;
                    play.error = Some(PLAY_FAILED.to_string());
                }
                PlayerEvent::EndOfTrack { .. } => {
                    play.is_playing = false;
                    play.anchor = None;
                    play.position = play.duration;
                    shared.emit(&mut play);
                    if let Some(id) = play.track_id.clone() {
                        let _ = shared.callbacks.send(Callback::Ended(id));
                    }
                    continue;
                }
                _ => continue,
            }
            shared.emit(&mut play);
        }
    });

    // 4 Hz position updates while playing, like the main engine.
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        loop {
            tick.tick().await;
            let mut play = ticker.play.lock().await;
            if play.live.as_ref().map(|l| l.generation) != Some(generation) {
                break;
            }
            if play.is_playing {
                ticker.emit(&mut play);
            }
        }
    });
}

#[uniffi::export]
impl SpotifyClient {
    /// `data_dir` keeps the two refresh tokens (pass Application Support).
    #[uniffi::constructor]
    pub fn new(listener: Arc<dyn SpotifyListener>, data_dir: String) -> Result<Arc<Self>, EngineError> {
        #[cfg(target_vendor = "apple")]
        {
            let _ = oslog::OsLogger::new("app.gutemusik.engine")
                .level_filter(log::LevelFilter::Info)
                .init();
        }
        let dir = PathBuf::from(data_dir).join("spotify");
        std::fs::create_dir_all(&dir).map_err(|e| err(e.to_string()))?;
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("gutemusik-spotify")
            .enable_all()
            .build()
            .map_err(|e| err(e.to_string()))?;
        let (tx, rx) = mpsc::channel::<Callback>();
        std::thread::Builder::new()
            .name("gutemusik-spotify-callbacks".into())
            .spawn(move || {
                for cb in rx {
                    match cb {
                        Callback::State(s) => listener.on_state(s),
                        Callback::Ended(id) => listener.on_track_ended(id),
                    }
                }
            })
            .map_err(|e| err(e.to_string()))?;
        let shared = Arc::new(Shared {
            dir,
            tokens: Default::default(),
            pending: Default::default(),
            cancel_login: AtomicBool::new(false),
            play: Mutex::new(Play { volume: 1.0, ..Default::default() }),
            callbacks: tx,
            http: reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .map_err(|e| err(e.to_string()))?,
        });
        Ok(Arc::new(Self { rt, shared }))
    }

    /// Both refresh tokens are saved. Doesn't touch the network.
    pub fn is_logged_in(&self) -> bool {
        self.shared.saved_refresh(SpotifyLogin::Library).is_some()
            && self.shared.saved_refresh(SpotifyLogin::Playback).is_some()
    }

    /// This login's refresh token is saved.
    pub fn has_login(&self, which: SpotifyLogin) -> bool {
        self.shared.saved_refresh(which).is_some()
    }

    /// Starts listening for Spotify's redirect and returns the consent URL to open.
    pub fn begin_login(&self, which: SpotifyLogin) -> Result<String, EngineError> {
        let mut pending = self.shared.pending.lock().unwrap();
        *pending = None; // frees the port from an abandoned attempt
        let listener = TcpListener::bind(REDIRECT_ADDR).map_err(|e| err(format!("Can't listen for the Spotify login: {e}")))?;
        listener.set_nonblocking(true).map_err(|e| err(e.to_string()))?;
        let verifier = random_string(64);
        let state = random_string(16);
        let url = authorize_url(which, &pkce_challenge(&verifier), &state);
        self.shared.cancel_login.store(false, Ordering::SeqCst);
        *pending = Some(PendingLogin { which, listener, verifier, state });
        Ok(url)
    }

    /// Blocks until the redirect from `begin_login`'s URL arrives (or `cancel_login`),
    /// then trades the code for tokens. Call it off the main thread.
    pub fn finish_login(&self) -> Result<(), EngineError> {
        let pending = self.shared.pending.lock().unwrap().take().ok_or_else(|| err("No Spotify login in progress"))?;
        let deadline = Instant::now() + LOGIN_TIMEOUT;
        let code = loop {
            if self.shared.cancel_login.load(Ordering::SeqCst) {
                return Err(err("Spotify login cancelled"));
            }
            if Instant::now() > deadline {
                return Err(err("Spotify login timed out"));
            }
            let mut stream = match pending.listener.accept() {
                Ok((stream, _)) => stream,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                }
                Err(e) => return Err(err(e.to_string())),
            };
            let _ = stream.set_nonblocking(false);
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let mut line = String::new();
            let _ = BufReader::new(&stream).read_line(&mut line);
            let target = line.split_whitespace().nth(1).unwrap_or("/");
            let found = code_from_target(target, &pending.state);
            let body = match &found {
                Ok(Some(_)) => LOGIN_PAGE.to_string(),
                Ok(None) => String::new(),
                Err(e) => format!("<h2>{e}</h2>"),
            };
            let status = if matches!(found, Ok(None)) { "404 Not Found" } else { "200 OK" };
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            match found {
                Ok(Some(code)) => break code,
                Ok(None) => continue, // favicon and the like
                Err(e) => return Err(e),
            }
        };
        drop(pending.listener);
        let which = pending.which;
        self.shared.token_request(
            which,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", REDIRECT_URI),
                ("client_id", which.client_id()),
                ("code_verifier", &pending.verifier),
            ],
            None,
        )?;
        Ok(())
    }

    /// Makes a waiting `finish_login` return.
    pub fn cancel_login(&self) {
        self.shared.cancel_login.store(true, Ordering::SeqCst);
        *self.shared.pending.lock().unwrap() = None;
    }

    pub fn logout(&self) {
        self.stop();
        self.rt.block_on(async {
            drop_live(&mut *self.shared.play.lock().await);
        });
        *self.shared.tokens.lock().unwrap() = Tokens::default();
        for which in [SpotifyLogin::Library, SpotifyLogin::Playback] {
            let _ = std::fs::remove_file(self.shared.token_path(which));
        }
    }

    /// Calls a Web API path ("/me/tracks?limit=50") or a full `next` URL and returns
    /// the JSON body ("null" when empty). Blocks; call it off the main thread.
    pub fn api(&self, path: String, method: Option<String>, body: Option<String>) -> Result<String, EngineError> {
        let access = self.shared.access_token(SpotifyLogin::Library)?;
        let method = match method.as_deref().map(str::to_ascii_uppercase).as_deref() {
            None | Some("GET") => reqwest::Method::GET,
            Some("PUT") => reqwest::Method::PUT,
            Some("DELETE") => reqwest::Method::DELETE,
            Some("POST") => reqwest::Method::POST,
            Some(m) => return Err(err(format!("unsupported method {m}"))),
        };
        let url = api_url(&path);
        let mut attempt = 0;
        loop {
            let mut req = self.shared.http.request(method.clone(), &url).bearer_auth(&access);
            req = match &body {
                Some(b) => req.header(reqwest::header::CONTENT_TYPE, "application/json").body(b.clone()),
                None if method != reqwest::Method::GET => req.header(reqwest::header::CONTENT_LENGTH, 0),
                None => req,
            };
            let resp = req.send().map_err(|e| err(e.to_string()))?;
            let status = resp.status();
            if status == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt < MAX_429_RETRIES {
                attempt += 1;
                std::thread::sleep(retry_after(
                    resp.headers().get(reqwest::header::RETRY_AFTER).and_then(|v| v.to_str().ok()),
                ));
                continue;
            }
            let text = resp.text().map_err(|e| err(e.to_string()))?;
            if !status.is_success() {
                return Err(err(format!("Spotify API {status}: {text}")));
            }
            return Ok(if text.trim().is_empty() { "null".into() } else { text });
        }
    }

    /// Starts `uri` ("spotify:track:…"). Returns at once; progress and errors
    /// arrive through the listener.
    pub fn play(&self, track_id: String, uri: String, duration_secs: f64) -> Result<(), EngineError> {
        let parsed = SpotifyUri::from_uri(&uri).map_err(|e| err(e.to_string()))?;
        let uri = uri.clone();
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            let mut play = shared.play.lock().await;
            play.track_id = Some(track_id);
            play.uri = Some(parsed.clone());
            play.duration = duration_secs;
            play.position = 0.0;
            play.anchor = None;
            play.is_playing = false;
            play.is_loading = true;
            play.error = None;
            play.retried = false;
            play.load_seq += 1;
            let seq = play.load_seq;
            shared.emit(&mut play);
            if let Err(first) = ensure_live(&shared, &mut play).await {
                log::warn!("spotify session unusable ({first}), reconnecting once");
                play.retried = true;
                drop_live(&mut play);
                if let Err(e) = ensure_live(&shared, &mut play).await {
                    log::error!("spotify session failed twice: {e}");
                    play.is_loading = false;
                    play.error = Some(format!("{PLAY_FAILED}: {e}"));
                    shared.emit(&mut play);
                    return;
                }
            }
            log::info!("spotify loading {uri}");
            if let Some(live) = &play.live {
                live.player.load(parsed, true, 0);
            }
            spawn_stall_watchdog(shared.clone(), seq);
        });
        Ok(())
    }

    /// Call when the app comes back to the foreground. iOS kills the access-point
    /// connection while the app is suspended, so unless something is playing,
    /// open a fresh session now (and refresh the token) instead of on the next tap.
    pub fn refresh_session(&self) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            let mut play = shared.play.lock().await;
            if play.is_playing || play.is_loading {
                return;
            }
            if play.live.as_ref().is_some_and(|l| !l.session.is_invalid() && l.connected_at.elapsed() < SESSION_FRESH) {
                return;
            }
            drop_live(&mut play);
            if let Err(e) = ensure_live(&shared, &mut play).await {
                log::warn!("spotify foreground reconnect failed: {e}");
                return;
            }
            // A paused track goes back in, paused at its position, so resume works.
            if let (Some(live), Some(uri)) = (&play.live, play.uri.clone()) {
                live.player.load(uri, false, (play.position * 1000.0) as u32);
            }
        });
    }

    /// Opens the streaming session early so the first play starts faster.
    pub fn warm_up(&self) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            let mut play = shared.play.lock().await;
            if let Err(e) = ensure_live(&shared, &mut play).await {
                log::warn!("spotify warm-up failed: {e}");
            }
        });
    }

    /// Fetches the next track ahead of time so `play` of the same uri starts at once.
    pub fn preload(&self, uri: String) {
        let Ok(parsed) = SpotifyUri::from_uri(&uri) else { return };
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            if let Some(live) = &shared.play.lock().await.live {
                live.player.preload(parsed);
            }
        });
    }

    pub fn pause(&self) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            if let Some(live) = &shared.play.lock().await.live {
                live.player.pause();
            }
        });
    }

    pub fn resume(&self) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            if let Some(live) = &shared.play.lock().await.live {
                live.player.play();
            }
        });
    }

    /// Stops playback but keeps the session for the next track.
    pub fn stop(&self) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            let mut play = shared.play.lock().await;
            if let Some(live) = &play.live {
                live.player.stop();
            }
            play.track_id = None;
            play.uri = None;
            play.is_playing = false;
            play.is_loading = false;
            play.anchor = None;
            play.position = 0.0;
        });
    }

    pub fn seek(&self, position_secs: f64) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            let mut play = shared.play.lock().await;
            let pos = position_secs.clamp(0.0, play.duration.max(0.0));
            if let Some(live) = &play.live {
                live.player.seek((pos * 1000.0) as u32);
            }
            play.position = pos;
            if play.is_playing {
                play.anchor = Some((pos, Instant::now()));
            }
            shared.emit(&mut play);
        });
    }

    pub fn set_volume(&self, volume: f32) {
        let shared = self.shared.clone();
        self.rt.spawn(async move {
            let mut play = shared.play.lock().await;
            play.volume = volume.clamp(0.0, 1.0);
            apply_volume(&play);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn authorize_url_has_pkce_and_scopes() {
        let u = authorize_url(SpotifyLogin::Playback, "abc", "st");
        assert!(u.starts_with("https://accounts.spotify.com/authorize?client_id=65b708073fc0480ea92a077233ca87bd"));
        assert!(u.contains("code_challenge=abc"));
        assert!(u.contains("code_challenge_method=S256"));
        assert!(u.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A8898%2Flogin"));
        assert!(u.contains("scope=streaming"));
    }

    #[test]
    fn redirect_target_parsing() {
        assert_eq!(code_from_target("/login?code=xyz&state=s1", "s1").unwrap(), Some("xyz".into()));
        assert_eq!(code_from_target("/favicon.ico", "s1").unwrap(), None);
        assert!(code_from_target("/login?code=xyz&state=other", "s1").is_err());
        assert!(code_from_target("/login?error=access_denied&state=s1", "s1").is_err());
    }

    #[test]
    fn api_url_paths_and_next_links() {
        assert_eq!(api_url("/me/tracks?limit=50"), "https://api.spotify.com/v1/me/tracks?limit=50");
        let next = "https://api.spotify.com/v1/me/tracks?offset=50";
        assert_eq!(api_url(next), next);
    }

    #[test]
    fn retry_after_caps_and_defaults() {
        assert_eq!(retry_after(Some("5")), Duration::from_secs(5));
        assert_eq!(retry_after(None), Duration::from_secs(1));
        assert_eq!(retry_after(Some("3600")), MAX_RETRY_AFTER);
    }
}
