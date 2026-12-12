//! Subsonic (Navidrome) client for the library lists, run in Rust on one
//! keep-alive `reqwest::Client`. Mirrors services/subsonic.ts field for field so
//! ids, cover URLs and display strings stay identical to what the webview built.

use std::time::Duration;

use serde_json::Value;

use super::model::{album_size, format_duration_secs, Album, Artist, Playlist, SearchResults, SourceId, Track};

const CLIENT_NAME: &str = "Lumina";
const API_VERSION: &str = "1.16.1";
// policy: same retry/backoff as services/subsonic.ts (3 tries, 500ms * 2^attempt).
const RETRIES: u32 = 3;
const BACKOFF_BASE: Duration = Duration::from_millis(500);
// policy: page size for getAlbumList2, as in services/subsonic.ts.
const ALBUM_PAGE: usize = 500;
// policy: search3 counts, as in services/subsonic.ts.
const SEARCH_SONGS: u32 = 20;
const SEARCH_ALBUMS: u32 = 10;
const SEARCH_ARTISTS: u32 = 10;
/// Cover size requested from getCoverArt, as in services/subsonic.ts.
pub const COVER_SIZE: u32 = 300;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubsonicConfig {
    pub url: String,
    pub username: String,
    pub password: String,
}

impl SubsonicConfig {
    /// Identifies this server+account for cache validity.
    pub fn key(&self) -> String {
        format!("{}|{}", self.url.trim_end_matches('/'), self.username)
    }
}

#[derive(Clone)]
pub struct SubsonicClient {
    cfg: SubsonicConfig,
    http: reqwest::Client,
}

fn hex_encode(s: &str) -> String {
    // services/subsonic.ts hex-encodes UTF-16 code units; for the BMP that is
    // the code point, which is what Navidrome decodes. Match that.
    s.encode_utf16().map(|u| format!("{u:02x}")).collect()
}

fn s(v: &Value, key: &str) -> Option<String> {
    match v.get(key) {
        Some(Value::String(x)) => Some(x.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn u(v: &Value, key: &str) -> u32 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0) as u32
}

fn or(v: Option<String>, dflt: &str) -> String {
    v.filter(|x| !x.is_empty()).unwrap_or_else(|| dflt.to_string())
}

impl SubsonicClient {
    pub fn new(cfg: SubsonicConfig, http: reqwest::Client) -> Self {
        Self { cfg, http }
    }

    pub fn config(&self) -> &SubsonicConfig {
        &self.cfg
    }

    pub fn build_url(&self, endpoint: &str, params: &[(&str, &str)]) -> String {
        let base = format!("{}/rest/{endpoint}", self.cfg.url.trim_end_matches('/'));
        let mut url = url::Url::parse(&base).unwrap_or_else(|_| url::Url::parse("http://invalid/rest/x").unwrap());
        {
            let mut q = url.query_pairs_mut();
            q.append_pair("u", &self.cfg.username);
            q.append_pair("p", &format!("enc:{}", hex_encode(&self.cfg.password)));
            q.append_pair("v", API_VERSION);
            q.append_pair("c", CLIENT_NAME);
            q.append_pair("f", "json");
            for (k, v) in params {
                q.append_pair(k, v);
            }
        }
        url.to_string()
    }

    pub fn cover_art_url(&self, id: &str) -> String {
        let size = COVER_SIZE.to_string();
        self.build_url("getCoverArt", &[("id", id), ("size", &size)])
    }

    pub fn stream_url(&self, id: &str) -> String {
        self.build_url("stream", &[("id", id)])
    }

    async fn request(&self, endpoint: &str, params: &[(&str, &str)]) -> Result<Value, String> {
        let url = self.build_url(endpoint, params);
        let mut last = String::from("Request failed");
        for attempt in 0..RETRIES {
            match self.request_once(&url).await {
                Ok(v) => return Ok(v),
                Err(e) => {
                    last = e;
                    // Don't retry client errors or API errors.
                    if last.starts_with("HTTP 4") || last.starts_with("api:") {
                        break;
                    }
                    if attempt + 1 < RETRIES {
                        tokio::time::sleep(BACKOFF_BASE * 2u32.pow(attempt)).await;
                    }
                }
            }
        }
        Err(last.trim_start_matches("api:").to_string())
    }

    async fn request_once(&self, url: &str) -> Result<Value, String> {
        let resp = self.http.get(url).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        if !status.is_success() {
            return Err(format!("HTTP {}: {}", status.as_u16(), status.canonical_reason().unwrap_or("")));
        }
        let text = resp.text().await.map_err(|e| e.to_string())?;
        let body: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let sr = body.get("subsonic-response").cloned().unwrap_or(Value::Null);
        if sr.get("status").and_then(Value::as_str) == Some("failed") {
            let msg = sr
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("Unknown error");
            return Err(format!("api:{msg}"));
        }
        Ok(sr)
    }

    pub async fn ping(&self) -> Result<(), String> {
        self.request("ping", &[]).await.map(|_| ())
    }

    fn album_from(&self, a: &Value, artist_override: Option<(&str, &str)>) -> Album {
        let id = s(a, "id").unwrap_or_default();
        let count = u(a, "songCount");
        let (artist, artist_id) = match artist_override {
            Some((name, aid)) => (or(Some(name.to_string()), "Unknown Artist"), Some(aid.to_string())),
            None => (or(s(a, "artist"), "Unknown Artist"), s(a, "artistId")),
        };
        Album {
            id: id.clone(),
            title: or(s(a, "name").or_else(|| s(a, "title")), "Unknown Album"),
            artist,
            artist_id,
            year: s(a, "year"),
            track_count: count,
            format: None,
            size: album_size(count).into(),
            cover: self.cover_art_url(&s(a, "coverArt").unwrap_or(id)),
            liked: None,
            source: Some(SourceId::Navidrome),
            alternates: None,
        }
    }

    fn track_from(&self, t: &Value, liked: Option<bool>) -> Track {
        let id = s(t, "id").unwrap_or_default();
        Track {
            id: id.clone(),
            title: or(s(t, "title"), "Unknown Track"),
            artist: or(s(t, "artist"), "Unknown Artist"),
            artist_id: s(t, "artistId"),
            album: or(s(t, "album"), "Unknown Album"),
            album_id: s(t, "albumId"),
            duration: format_duration_secs(t.get("duration").and_then(Value::as_u64).unwrap_or(0)),
            bitrate: match t.get("bitRate").and_then(Value::as_u64) {
                Some(b) if b > 0 => format!("{b} kbps"),
                _ => "Unknown".into(),
            },
            format: s(t, "suffix").map(|x| x.to_uppercase()).unwrap_or_else(|| "Unknown".into()),
            liked: liked.unwrap_or_else(|| t.get("starred").is_some()),
            cover: Some(self.cover_art_url(&s(t, "coverArt").unwrap_or(id))),
            source: Some(SourceId::Navidrome),
        }
    }

    fn artist_from(&self, a: &Value) -> Artist {
        let id = s(a, "id").unwrap_or_default();
        Artist {
            id: id.clone(),
            name: or(s(a, "name"), "Unknown Artist"),
            genre: String::new(),
            album_count: u(a, "albumCount"),
            cover: self.cover_art_url(&s(a, "coverArt").unwrap_or(id)),
            desc: String::new(),
            source: Some(SourceId::Navidrome),
            alternates: None,
        }
    }

    fn playlist_from(&self, p: &Value) -> Playlist {
        let id = s(p, "id").unwrap_or_default();
        Playlist {
            id: id.clone(),
            title: or(s(p, "name"), "Unknown Playlist"),
            cover: self.cover_art_url(&s(p, "coverArt").unwrap_or(id)),
            desc: s(p, "comment").unwrap_or_default(),
            count: u(p, "songCount"),
            source: Some(SourceId::Navidrome),
            read_only: None,
            items_hidden: None,
        }
    }

    /// All albums of `kind` ("newest", "alphabeticalByName", ...), paged by ALBUM_PAGE.
    pub async fn albums(&self, kind: &str) -> Result<Vec<Album>, String> {
        let mut out = Vec::new();
        let mut offset = 0usize;
        loop {
            let size = ALBUM_PAGE.to_string();
            let off = offset.to_string();
            let data = self
                .request("getAlbumList2", &[("type", kind), ("size", &size), ("offset", &off)])
                .await?;
            let page = data.pointer("/albumList2/album").and_then(Value::as_array).cloned().unwrap_or_default();
            if page.is_empty() {
                break;
            }
            let n = page.len();
            out.extend(page.iter().map(|a| self.album_from(a, None)));
            if n < ALBUM_PAGE {
                break;
            }
            offset += ALBUM_PAGE;
        }
        Ok(out)
    }

    pub async fn artists(&self) -> Result<Vec<Artist>, String> {
        let data = self.request("getArtists", &[]).await?;
        let mut out = Vec::new();
        for index in data.pointer("/artists/index").and_then(Value::as_array).into_iter().flatten() {
            for a in index.get("artist").and_then(Value::as_array).into_iter().flatten() {
                out.push(self.artist_from(a));
            }
        }
        Ok(out)
    }

    pub async fn playlists(&self) -> Result<Vec<Playlist>, String> {
        let data = self.request("getPlaylists", &[]).await?;
        Ok(data
            .pointer("/playlists/playlist")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|p| self.playlist_from(p))
            .collect())
    }

    pub async fn starred(&self) -> Result<(Vec<Track>, Vec<Album>), String> {
        let data = self.request("getStarred2", &[]).await?;
        let songs = data
            .pointer("/starred2/song")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|t| self.track_from(t, Some(true)))
            .collect();
        let albums = data
            .pointer("/starred2/album")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|a| {
                let mut al = self.album_from(a, None);
                al.format = Some("FLAC".into());
                al
            })
            .collect();
        Ok((songs, albums))
    }

    pub async fn search(&self, query: &str) -> Result<SearchResults, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(SearchResults::default());
        }
        let (sc, ac, arc) = (SEARCH_SONGS.to_string(), SEARCH_ALBUMS.to_string(), SEARCH_ARTISTS.to_string());
        let data = self
            .request(
                "search3",
                &[("query", q), ("songCount", &sc), ("albumCount", &ac), ("artistCount", &arc)],
            )
            .await?;
        let r = data.get("searchResult3").cloned().unwrap_or(Value::Null);
        let arr = |k: &str| r.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        Ok(SearchResults {
            songs: arr("song").iter().map(|t| self.track_from(t, None)).collect(),
            albums: arr("album")
                .iter()
                .map(|a| {
                    let mut al = self.album_from(a, None);
                    al.format = Some("FLAC".into());
                    al
                })
                .collect(),
            artists: arr("artist").iter().map(|a| self.artist_from(a)).collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client() -> SubsonicClient {
        SubsonicClient::new(
            SubsonicConfig { url: "http://h:4533/".into(), username: "me".into(), password: "pw".into() },
            reqwest::Client::new(),
        )
    }

    #[test]
    fn hex_matches_ts() {
        assert_eq!(hex_encode("pw"), "7077");
        assert_eq!(hex_encode("é"), "e9");
    }

    #[test]
    fn url_has_auth_and_params() {
        let u = client().build_url("getAlbum", &[("id", "a b")]);
        assert!(u.starts_with("http://h:4533/rest/getAlbum?"));
        assert!(u.contains("u=me"));
        assert!(u.contains("p=enc%3A7077"));
        assert!(u.contains("v=1.16.1"));
        assert!(u.contains("c=Lumina"));
        assert!(u.contains("f=json"));
        assert!(u.contains("id=a+b"));
        assert!(client().cover_art_url("x").contains("getCoverArt?") && client().cover_art_url("x").contains("size=300"));
    }

    #[test]
    fn maps_album_track_like_ts() {
        let c = client();
        let a = c.album_from(
            &serde_json::json!({ "id": "al1", "name": "N", "artist": "A", "artistId": "ar1", "year": 1999, "songCount": 15, "coverArt": "cov" }),
            None,
        );
        assert_eq!(a.year.as_deref(), Some("1999"));
        assert_eq!(a.size, "large");
        assert!(a.cover.contains("id=cov"));
        assert_eq!(a.source, Some(SourceId::Navidrome));

        let t = c.track_from(
            &serde_json::json!({ "id": "t1", "title": "T", "artist": "A", "album": "N", "albumId": "al1", "duration": 185, "bitRate": 900, "suffix": "flac", "starred": "2020" }),
            None,
        );
        assert_eq!(t.duration, "3:05");
        assert_eq!(t.bitrate, "900 kbps");
        assert_eq!(t.format, "FLAC");
        assert!(t.liked);
        let t2 = c.track_from(&serde_json::json!({ "id": "t2" }), None);
        assert_eq!(t2.title, "Unknown Track");
        assert_eq!(t2.bitrate, "Unknown");
        assert!(!t2.liked);
    }
}
