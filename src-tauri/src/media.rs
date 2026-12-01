//! Desktop integration for "now playing": MPRIS (media keys, waybar, playerctl,
//! KDE Connect...), a freedesktop notification on track change (mako, dunst,
//! swaync, GNOME, KDE all speak it), and an optional user hook command.
//!
//! Everything runs on one dedicated thread that owns the MPRIS object and the
//! last notification id; commands only post messages to it, so no D-Bus or
//! HTTP work ever blocks a Tauri command or the webview.
//!
//! Frontend contract:
//! - `media_now_playing` on every track change (and to refresh metadata).
//! - `media_playback` when play/pause/position changes meaningfully.
//! - MPRIS control requests come back as the `media:control` event:
//!   `{ action: "play"|"pause"|"toggle"|"next"|"previous"|"stop"|"seek_by"|"set_position", secs? }`.

use crossbeam_channel::{unbounded, Receiver, Sender};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Remote cover URL (already sized by the frontend); fetched and cached
    /// locally because notification daemons and MPRIS clients want a file.
    pub cover_url: Option<String>,
    pub duration_secs: f64,
    /// "spotify" | "navidrome"
    pub source: String,
    /// Send a desktop notification for this change.
    pub notify: bool,
}

/// File (in the app data dir) holding the user's track-change command. Only
/// Rust writes it, after a native confirmation: anything in the webview,
/// imported plugins included, can call commands, so the command never comes
/// from there with a track.
const HOOK_FILE: &str = "now_playing_hook";

fn hook_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(HOOK_FILE))
}

fn read_hook(app: &AppHandle) -> Option<String> {
    let cmd = std::fs::read_to_string(hook_path(app)?).ok()?;
    let cmd = cmd.trim();
    (!cmd.is_empty()).then(|| cmd.to_string())
}

#[derive(Debug, Clone, Serialize)]
struct ControlEvent {
    action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    secs: Option<f64>,
}

enum Msg {
    NowPlaying(NowPlaying),
    Playback { playing: bool, position_secs: f64 },
    Stopped,
}

pub struct MediaState {
    tx: Sender<Msg>,
}

impl MediaState {
    pub fn new(app: AppHandle) -> Self {
        let (tx, rx) = unbounded();
        std::thread::Builder::new()
            .name("gm-media".into())
            .spawn(move || run(app, rx))
            .expect("spawn media thread");
        Self { tx }
    }
}

#[tauri::command]
pub fn media_now_playing(state: tauri::State<'_, MediaState>, info: NowPlaying) {
    let _ = state.tx.send(Msg::NowPlaying(info));
}

/// The saved track-change command ("" = none).
#[tauri::command]
pub fn media_get_hook(app: AppHandle) -> String {
    read_hook(&app).unwrap_or_default()
}

/// Save the track-change command ("" clears it, no prompt). A new command is
/// only written after the user allows it in a native dialog showing it in
/// full. Returns whether it is now saved.
#[tauri::command]
pub async fn media_set_hook(app: AppHandle, cmd: String) -> Result<bool, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let cmd = cmd.trim().to_string();
    let path = hook_path(&app).ok_or("no app data directory")?;
    if read_hook(&app).as_deref().unwrap_or("") == cmd {
        return Ok(true);
    }
    if cmd.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(true);
    }
    let message = format!(
        "GuteMusik will run this with sh -c on every track change:\n\n{cmd}\n\nOnly allow a command you wrote yourself."
    );
    let dialog_app = app.clone();
    let allowed = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .message(message)
            .title("Allow track-change command?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Cancel".into()))
            .blocking_show()
    })
    .await
    .map_err(|e| e.to_string())?;
    if !allowed {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, &cmd).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn media_playback(state: tauri::State<'_, MediaState>, playing: bool, position_secs: f64) {
    let _ = state.tx.send(Msg::Playback { playing, position_secs });
}

#[tauri::command]
pub fn media_stopped(state: tauri::State<'_, MediaState>) {
    let _ = state.tx.send(Msg::Stopped);
}

fn emit(app: &AppHandle, action: &'static str, secs: Option<f64>) {
    let _ = app.emit("media:control", ControlEvent { action, secs });
}

fn run(app: AppHandle, rx: Receiver<Msg>) {
    let mut controls = make_controls(&app);
    let mut last_notification: Option<u32> = None;
    let http = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .ok();

    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::NowPlaying(np) => {
                let cover = np
                    .cover_url
                    .as_deref()
                    .and_then(|u| http.as_ref().and_then(|c| cached_cover(c, u)));
                if let Some(c) = controls.as_mut() {
                    let cover_uri = cover
                        .as_ref()
                        .map(|p| format!("file://{}", p.display()))
                        .or_else(|| np.cover_url.clone());
                    let _ = c.set_metadata(souvlaki::MediaMetadata {
                        title: Some(&np.title),
                        artist: Some(&np.artist),
                        album: Some(&np.album),
                        cover_url: cover_uri.as_deref(),
                        duration: (np.duration_secs > 0.0)
                            .then(|| Duration::from_secs_f64(np.duration_secs)),
                    });
                }
                if np.notify {
                    last_notification = notify(&np, cover.as_deref(), last_notification);
                }
                if let Some(cmd) = read_hook(&app) {
                    run_hook(&cmd, &np, cover.as_deref());
                }
            }
            Msg::Playback { playing, position_secs } => {
                if let Some(c) = controls.as_mut() {
                    let progress = Some(souvlaki::MediaPosition(Duration::from_secs_f64(
                        position_secs.max(0.0),
                    )));
                    let _ = c.set_playback(if playing {
                        souvlaki::MediaPlayback::Playing { progress }
                    } else {
                        souvlaki::MediaPlayback::Paused { progress }
                    });
                }
            }
            Msg::Stopped => {
                if let Some(c) = controls.as_mut() {
                    let _ = c.set_playback(souvlaki::MediaPlayback::Stopped);
                }
            }
        }
    }
}

fn make_controls(app: &AppHandle) -> Option<souvlaki::MediaControls> {
    let config = souvlaki::PlatformConfig {
        dbus_name: "gutemusik",
        display_name: "GuteMusik",
        hwnd: None,
    };
    let mut controls = match souvlaki::MediaControls::new(config) {
        Ok(c) => c,
        Err(e) => {
            log::warn!("MPRIS unavailable: {e:?}");
            return None;
        }
    };
    let app2 = app.clone();
    let attached = controls.attach(move |ev: souvlaki::MediaControlEvent| {
        use souvlaki::{MediaControlEvent as E, SeekDirection};
        match ev {
            E::Play => emit(&app2, "play", None),
            E::Pause => emit(&app2, "pause", None),
            E::Toggle => emit(&app2, "toggle", None),
            E::Next => emit(&app2, "next", None),
            E::Previous => emit(&app2, "previous", None),
            E::Stop => emit(&app2, "stop", None),
            E::Seek(dir) => {
                let s = if matches!(dir, SeekDirection::Forward) { 10.0 } else { -10.0 };
                emit(&app2, "seek_by", Some(s));
            }
            E::SeekBy(dir, d) => {
                let s = d.as_secs_f64();
                let s = if matches!(dir, SeekDirection::Forward) { s } else { -s };
                emit(&app2, "seek_by", Some(s));
            }
            E::SetPosition(p) => emit(&app2, "set_position", Some(p.0.as_secs_f64())),
            E::Raise => {
                if let Some(w) = app2.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
            E::Quit => app2.exit(0),
            _ => {}
        }
    });
    if let Err(e) = attached {
        log::warn!("MPRIS attach failed: {e:?}");
        return None;
    }
    Some(controls)
}

fn cover_dir() -> Option<PathBuf> {
    let d = dirs::cache_dir()?.join("gutemusik").join("covers");
    std::fs::create_dir_all(&d).ok()?;
    Some(d)
}

/// Cover art as a local file (notification daemons and MPRIS clients read
/// files). Keyed by a hash of the URL minus its query auth params, so
/// Subsonic's per-request salt/token doesn't defeat the cache.
fn cached_cover(http: &reqwest::blocking::Client, url: &str) -> Option<PathBuf> {
    if let Some(path) = url.strip_prefix("file://") {
        return Some(PathBuf::from(path));
    }
    let dir = cover_dir()?;
    let path = dir.join(format!("{:016x}.img", stable_hash(&cache_key(url))));
    if path.exists() {
        return Some(path);
    }
    let resp = http.get(url).send().ok()?.error_for_status().ok()?;
    let bytes = resp.bytes().ok()?;
    if bytes.is_empty() {
        return None;
    }
    let tmp = path.with_extension("part");
    std::fs::write(&tmp, &bytes).ok()?;
    std::fs::rename(&tmp, &path).ok()?;
    prune(&dir, 200);
    Some(path)
}

fn cache_key(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(mut u) => {
            let kept: Vec<(String, String)> = u
                .query_pairs()
                .filter(|(k, _)| !matches!(k.as_ref(), "t" | "s" | "u" | "p" | "c" | "v" | "f"))
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            u.query_pairs_mut().clear().extend_pairs(kept);
            u.to_string()
        }
        Err(_) => url.to_string(),
    }
}

fn stable_hash(s: &str) -> u64 {
    // FNV-1a: stable across runs (std's hasher is randomly seeded).
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn prune(dir: &Path, keep: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort();
    for (_, p) in files.iter().take(files.len() - keep) {
        let _ = std::fs::remove_file(p);
    }
}

fn escape_markup(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// One notification per track, replacing the previous one so they never stack.
/// app-name "GuteMusik" and category "x-gutemusik.now-playing" let daemons
/// style it (mako: `[app-name=GuteMusik]`).
fn notify(np: &NowPlaying, cover: Option<&Path>, replace: Option<u32>) -> Option<u32> {
    let mut n = notify_rust::Notification::new();
    let body = if np.album.is_empty() {
        escape_markup(&np.artist)
    } else {
        format!("{}\n<i>{}</i>", escape_markup(&np.artist), escape_markup(&np.album))
    };
    n.appname("GuteMusik")
        .summary(&np.title)
        .body(&body)
        .timeout(notify_rust::Timeout::Milliseconds(4000));
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        n.hint(notify_rust::Hint::Category("x-gutemusik.now-playing".into()))
            .hint(notify_rust::Hint::DesktopEntry("gutemusik".into()))
            .hint(notify_rust::Hint::Transient(true))
            .hint(notify_rust::Hint::CustomInt("x-gutemusik-source-spotify".into(), (np.source == "spotify") as i32))
            .urgency(notify_rust::Urgency::Low);
        if let Some(id) = replace {
            n.id(id);
        }
    }
    let _ = replace;
    if let Some(p) = cover {
        n.icon(&p.to_string_lossy());
        #[cfg(all(unix, not(target_os = "macos")))]
        n.hint(notify_rust::Hint::ImagePath(p.to_string_lossy().into_owned()));
    }
    match n.show() {
        #[cfg(all(unix, not(target_os = "macos")))]
        Ok(handle) => Some(handle.id()),
        #[cfg(not(all(unix, not(target_os = "macos"))))]
        Ok(_) => None,
        Err(e) => {
            log::warn!("notification failed: {e}");
            replace
        }
    }
}

/// User hook: `sh -c <cmd>` with the track in env vars. Fire and forget; a
/// reaper thread waits so it never leaves a zombie.
fn run_hook(cmd: &str, np: &NowPlaying, cover: Option<&Path>) {
    let mut c = std::process::Command::new("sh");
    c.arg("-c")
        .arg(cmd)
        .env("GUTEMUSIK_EVENT", "track")
        .env("GUTEMUSIK_TITLE", &np.title)
        .env("GUTEMUSIK_ARTIST", &np.artist)
        .env("GUTEMUSIK_ALBUM", &np.album)
        .env("GUTEMUSIK_SOURCE", &np.source)
        .env("GUTEMUSIK_DURATION", format!("{}", np.duration_secs.round() as i64))
        .env("GUTEMUSIK_COVER", cover.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default())
        .env("GUTEMUSIK_COVER_URL", np.cover_url.clone().unwrap_or_default())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    match c.spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(e) => log::warn!("now-playing hook failed to start: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_key_drops_subsonic_auth() {
        let a = cache_key("http://h/rest/getCoverArt?id=al-1&size=256&u=me&t=abc&s=x1&v=1.16&c=gm");
        let b = cache_key("http://h/rest/getCoverArt?id=al-1&size=256&u=me&t=def&s=y2&v=1.16&c=gm");
        assert_eq!(a, b);
        assert!(a.contains("id=al-1") && a.contains("size=256"));
    }

    #[test]
    fn escapes_markup() {
        assert_eq!(escape_markup("A & <B>"), "A &amp; &lt;B&gt;");
    }
}
