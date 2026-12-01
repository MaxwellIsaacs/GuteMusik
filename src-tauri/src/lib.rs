use erggoed_audio_engine as audio;
#[cfg(feature = "plugins")]
mod plugins;
mod http;
mod library;
mod media;
mod spotify;

use audio::engine::AudioEngineHandle;
#[cfg(feature = "plugins")]
use plugins::downloader::DownloaderState;
#[cfg(feature = "terminal")]
use plugins::terminal::TerminalState;
use tauri::Manager;

/// Process start, for "time since launch" in perf logs.
static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

pub fn since_start() -> std::time::Duration {
    START.get_or_init(std::time::Instant::now).elapsed()
}

/// Dev-only: the webview's perf marks land in the same log as the Rust ones.
#[tauri::command]
fn perf_log(message: String) {
    log::info!("[webview +{}ms] {message}", since_start().as_millis());
}

/// Perf harness: what the frontend should start playing at launch, from
/// `GUTEMUSIK_AUTOPLAY` ("navidrome" = first track of the first Navidrome
/// album, or a track id). Lets a scripted run reproduce "playing, window
/// hidden" without a mouse. Only honoured in `dev-hooks` builds; normal builds
/// always answer `None` and the frontend does nothing.
#[tauri::command]
fn dev_autoplay() -> Option<String> {
    if !cfg!(feature = "dev-hooks") {
        return None;
    }
    std::env::var("GUTEMUSIK_AUTOPLAY").ok().filter(|s| !s.is_empty())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .setup(|app| {
            let _ = since_start();
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Initialize audio engine
            let engine = AudioEngineHandle::new(app.handle().clone(), "lumina-audio")
                .expect("Failed to initialize audio engine");
            app.manage(engine);
            app.manage(spotify::SpotifyState::default());
            app.manage(library::LibraryState::load(app.handle()));
            app.manage(media::MediaState::new(app.handle().clone()));

            #[cfg(feature = "plugins")]
            {
                // Initialize downloader state
                app.manage(DownloaderState::default());
            }
            #[cfg(feature = "terminal")]
            app.manage(TerminalState::default());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            perf_log,
            dev_autoplay,
            audio::audio_play_track,
            audio::audio_preload,
            audio::audio_pause,
            audio::audio_resume,
            audio::audio_toggle_play,
            audio::audio_stop,
            audio::audio_seek,
            audio::audio_seek_percent,
            audio::audio_set_volume,
            audio::audio_toggle_mute,
            audio::audio_toggle_shuffle,
            audio::audio_cycle_repeat,
            audio::audio_get_state,
            spotify::spotify_status,
            spotify::spotify_login,
            spotify::spotify_logout,
            spotify::spotify_get_client_id,
            spotify::spotify_set_client_id,
            spotify::spotify_api,
            spotify::spotify_play,
            spotify::spotify_pause,
            spotify::spotify_resume,
            spotify::spotify_toggle_play,
            spotify::spotify_stop,
            spotify::spotify_seek,
            spotify::spotify_set_volume,
            spotify::spotify_toggle_mute,
            spotify::spotify_warm_up,
            spotify::spotify_preload,
            library::library_subsonic_connect,
            library::library_subsonic_disconnect,
            library::library_spotify_forget,
            library::library_get,
            library::library_sync,
            library::library_search_local,
            library::library_search,
            library::library_set_liked,
            library::library_stream_url,
            media::media_now_playing,
            media::media_get_hook,
            media::media_set_hook,
            media::media_playback,
            media::media_stopped,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_search_artist,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_get_discography,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_get_full_discography,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_get_tracklist,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_search_songs,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_download_songs,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_start,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_get_status,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_cancel,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_clear_finished,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_trigger_scan,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_get_music_dir,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_set_music_dir,
            #[cfg(feature = "plugins")]
            plugins::downloader::downloader_retry_album,
            #[cfg(feature = "terminal")]
            plugins::terminal::terminal_spawn,
            #[cfg(feature = "terminal")]
            plugins::terminal::terminal_write,
            #[cfg(feature = "terminal")]
            plugins::terminal::terminal_resize,
            #[cfg(feature = "terminal")]
            plugins::terminal::terminal_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
