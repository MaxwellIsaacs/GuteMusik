//! Runs the iOS app's Spotify client (src/spotify.rs) on a desktop, with
//! librespot's logs on stderr, so login and playback can be debugged without
//! a phone build. Plays through the desktop's default audio output.
//!
//!   cargo run --example spotify_cli -- login
//!   cargo run --example spotify_cli -- play spotify:track:29Pk4XB98ecmEFZXKyQNfj [seconds]
//!   cargo run --example spotify_cli -- api '/me/tracks?limit=3'
//!   cargo run --example spotify_cli -- logout
//!
//! Tokens live in ~/.cache/gutemusik-spotify-cli (RUST_LOG=debug for more).

use std::sync::Arc;
use std::time::Duration;

use gutemusik_engine::spotify::{SpotifyClient, SpotifyListener, SpotifyLogin};
use gutemusik_engine::EngineState;

struct Print;

impl SpotifyListener for Print {
    fn on_state(&self, s: EngineState) {
        println!(
            "state  playing={} loading={} {:.1}/{:.1}s{}",
            s.is_playing,
            s.is_loading,
            s.position_secs,
            s.duration_secs,
            s.error.map(|e| format!("  ERROR: {e}")).unwrap_or_default()
        );
    }
    fn on_track_ended(&self, track_id: String) {
        println!("ended  {track_id}");
    }
}

fn main() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = format!("{}/.cache/gutemusik-spotify-cli", std::env::var("HOME").unwrap_or_else(|_| ".".into()));
    let client = SpotifyClient::new(Arc::new(Print), dir).expect("spotify client");

    match args.first().map(String::as_str) {
        Some("login") => {
            for which in [SpotifyLogin::Library, SpotifyLogin::Playback] {
                let url = client.begin_login(which).expect("begin login");
                println!("{which:?}: opening {url}");
                let _ = std::process::Command::new("xdg-open").arg(&url).status();
                client.finish_login().expect("finish login");
                println!("{which:?}: logged in");
            }
        }
        Some("play") => {
            let uri = args.get(1).expect("play needs a spotify:track: uri").clone();
            let secs = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(30);
            client.play(uri.clone(), uri, 0.0).expect("play");
            std::thread::sleep(Duration::from_secs(secs));
            client.stop();
        }
        Some("api") => {
            let path = args.get(1).expect("api needs a path").clone();
            println!("{}", client.api(path, None, None).expect("api"));
        }
        Some("logout") => client.logout(),
        _ => eprintln!("usage: spotify_cli login | play <uri> [seconds] | api <path> | logout"),
    }
}
