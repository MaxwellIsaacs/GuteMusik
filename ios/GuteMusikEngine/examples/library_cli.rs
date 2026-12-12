//! Runs the iOS app's shared library bridge (src/library.rs) on a desktop, so
//! sync, cache and search can be checked without a phone build. Spotify only
//! (uses spotify_cli's saved login); Navidrome when NAVIDROME_URL,
//! NAVIDROME_USER and NAVIDROME_PASSWORD are set.
//!
//!   cargo run --example library_cli -- sync
//!   cargo run --example library_cli -- get
//!   cargo run --example library_cli -- local 'radiohead'
//!   cargo run --example library_cli -- search 'radiohead'
//!
//! Snapshots live in ~/.cache/gutemusik-library-cli.

use std::sync::Arc;
use std::time::Instant;

use gutemusik_engine::library::{LibraryClient, LibraryListener};
use gutemusik_engine::spotify::{SpotifyClient, SpotifyListener};
use gutemusik_engine::EngineState;

struct Quiet;
impl SpotifyListener for Quiet {
    fn on_state(&self, _: EngineState) {}
    fn on_track_ended(&self, _: String) {}
}

struct Print;
impl LibraryListener for Print {
    fn on_updated(&self, source: String) {
        eprintln!("updated: {source}");
    }
}

fn summarize(json: &str) {
    let v: serde_json::Value = serde_json::from_str(json).expect("json");
    for key in ["albums", "artists", "playlists", "starredTracks", "starredAlbums", "songs"] {
        if let Some(items) = v.get(key).and_then(|x| x.as_array()) {
            let first: Vec<String> = items
                .iter()
                .take(4)
                .map(|i| {
                    let name = i.get("title").or(i.get("name")).and_then(|x| x.as_str()).unwrap_or("?");
                    let src = i.get("source").and_then(|x| x.as_str()).unwrap_or("-");
                    let liked = i.get("liked").and_then(|x| x.as_bool()).map(|l| if l { " ♥" } else { "" }).unwrap_or("");
                    format!("{name} [{src}]{liked}")
                })
                .collect();
            println!("{key:14} {:5}  {}", items.len(), first.join(" | "));
        }
    }
    if let Some(e) = v.get("errors").and_then(|x| x.as_array()).filter(|e| !e.is_empty()) {
        println!("errors: {e:?}");
    }
}

fn main() {
    env_logger::init();
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    let spotify = SpotifyClient::new(Arc::new(Quiet), format!("{home}/.cache/gutemusik-spotify-cli")).expect("spotify");
    let lib = LibraryClient::new(format!("{home}/.cache/gutemusik-library-cli"), spotify, Arc::new(Print)).expect("library");
    let nav = match (std::env::var("NAVIDROME_URL"), std::env::var("NAVIDROME_USER"), std::env::var("NAVIDROME_PASSWORD")) {
        (Ok(u), Ok(n), Ok(p)) => {
            lib.subsonic_connect(u, n, p).expect("navidrome connect");
            true
        }
        _ => false,
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let t0 = Instant::now();
    let out = match args.first().map(String::as_str) {
        Some("sync") => lib.sync(nav, true, "all".into()),
        Some("get") => lib.get(nav, true),
        Some("local") => lib.search_local(nav, true, args.get(1).cloned().unwrap_or_default()),
        Some("search") => lib.search(nav, true, args.get(1).cloned().unwrap_or_default()),
        _ => {
            eprintln!("usage: library_cli sync|get|local <q>|search <q>");
            std::process::exit(2);
        }
    };
    println!("({} ms)", t0.elapsed().as_millis());
    summarize(&out);
}
