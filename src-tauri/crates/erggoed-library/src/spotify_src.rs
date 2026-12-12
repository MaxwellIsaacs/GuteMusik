//! Spotify Web API -> library model, run in Rust. Offset-paged lists
//! (/me/albums, /me/tracks, /me/playlists) are fetched in parallel after the
//! first page reveals `total`; cursor-paged /me/following follows `next`.
//! Mapping mirrors services/library/spotifySource.ts.

use std::future::Future;

use futures_util::stream::{self, StreamExt};
use serde_json::Value;

use super::model::{Album, Artist, Playlist, SearchResults, SourceId, Track};

// policy: 40 pages x 50 = 2000 items per list; a bound so a huge library cannot stall startup
pub const MAX_PAGES: usize = 40;
pub const PAGE: usize = 50;
// policy: pages in flight per list. Spotify's limit is a rolling 30 s window; a
// full load here is ~15 calls, so 4 wide keeps bursts short of it while cutting
// the 9-page liked-songs walk from 9 round trips to 3.
pub const PARALLEL_PAGES: usize = 4;
/// Spotify's documented maximum `limit` for /search since Feb 2026.
pub const SEARCH_LIMIT: u32 = 10;

/// Same data URL as utils/placeholders.ts PLACEHOLDER_COVER.
pub const PLACEHOLDER_COVER: &str = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22400%22%20height%3D%22400%22%20viewBox%3D%220%200%20400%20400%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22g%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%231a1a2e%22%2F%3E%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%2316213e%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Crect%20fill%3D%22url(%23g)%22%20width%3D%22400%22%20height%3D%22400%22%2F%3E%3Cpath%20d%3D%22M230%20140v100c0%2022-18%2040-40%2040s-40-18-40-40%2018-40%2040-40c8%200%2015%202%2022%206V140h60v30h-42z%22%20fill%3D%22rgba(255%2C255%2C255%2C0.08)%22%2F%3E%3C%2Fsvg%3E";

fn images(x: &Value) -> Vec<&str> {
    x.get("images")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|i| i.get("url").and_then(Value::as_str))
        .filter(|u| !u.is_empty())
        .collect()
}

/// Largest image (Spotify orders largest first).
fn largest_image(x: &Value) -> Option<String> {
    images(x).first().map(|s| s.to_string())
}

/// Second image (the ~300px one) else the first.
fn medium_image(x: &Value) -> Option<String> {
    let imgs = images(x);
    imgs.get(1).or(imgs.first()).map(|s| s.to_string())
}

fn uri_of(x: &Value, kind: &str) -> String {
    match x.get("uri").and_then(Value::as_str) {
        Some(u) if !u.is_empty() => u.to_string(),
        _ => format!("spotify:{kind}:{}", x.get("id").and_then(Value::as_str).unwrap_or("")),
    }
}

fn str_of(x: &Value, key: &str) -> String {
    x.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

fn format_duration_ms(ms: Option<u64>) -> String {
    let total = ms.unwrap_or(0) / 1000;
    format!("{}:{:02}", total / 60, total % 60)
}

#[derive(Default, Clone)]
pub struct TrackContext {
    pub album: Option<String>,
    pub album_id: Option<String>,
    pub cover: Option<String>,
}

pub fn to_track(t: &Value, ctx: &TrackContext) -> Track {
    let artists: Vec<&Value> = t
        .get("artists")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|a| !a.is_null())
        .collect();
    let album = t.get("album").filter(|a| !a.is_null());
    Track {
        id: uri_of(t, "track"),
        title: str_of(t, "name"),
        artist: artists
            .iter()
            .map(|a| str_of(a, "name"))
            .filter(|n| !n.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        artist_id: artists.first().map(|a| uri_of(a, "artist")),
        album: album.map(|a| str_of(a, "name")).or_else(|| ctx.album.clone()).unwrap_or_default(),
        album_id: album.map(|a| uri_of(a, "album")).or_else(|| ctx.album_id.clone()),
        duration: format_duration_ms(t.get("duration_ms").and_then(Value::as_u64)),
        bitrate: "320".into(),
        format: "Spotify".into(),
        liked: false,
        cover: album.and_then(medium_image).or_else(|| ctx.cover.clone()),
        source: Some(SourceId::Spotify),
    }
}

pub fn to_album(a: &Value) -> Album {
    let artist = a.get("artists").and_then(Value::as_array).and_then(|v| v.iter().find(|x| !x.is_null()));
    Album {
        id: uri_of(a, "album"),
        title: str_of(a, "name"),
        artist: artist.map(|x| str_of(x, "name")).unwrap_or_default(),
        artist_id: artist.map(|x| uri_of(x, "artist")),
        year: a
            .get("release_date")
            .and_then(Value::as_str)
            .filter(|d| !d.is_empty())
            .map(|d| d.chars().take(4).collect()),
        track_count: a.get("total_tracks").and_then(Value::as_u64).unwrap_or(0) as u32,
        format: None,
        size: "medium".into(),
        cover: largest_image(a).unwrap_or_else(|| PLACEHOLDER_COVER.into()),
        liked: None,
        source: Some(SourceId::Spotify),
        alternates: None,
    }
}

pub fn to_artist(a: &Value) -> Artist {
    Artist {
        id: uri_of(a, "artist"),
        name: str_of(a, "name"),
        genre: a
            .get("genres")
            .and_then(Value::as_array)
            .and_then(|g| g.first())
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        album_count: 0,
        cover: largest_image(a).unwrap_or_else(|| PLACEHOLDER_COVER.into()),
        desc: String::new(),
        source: Some(SourceId::Spotify),
        alternates: None,
    }
}

pub fn to_playlist(p: &Value) -> Playlist {
    Playlist {
        id: uri_of(p, "playlist"),
        title: str_of(p, "name"),
        cover: largest_image(p).unwrap_or_else(|| PLACEHOLDER_COVER.into()),
        desc: str_of(p, "description"),
        count: p
            .pointer("/items/total")
            .or_else(|| p.pointer("/tracks/total"))
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        source: Some(SourceId::Spotify),
        read_only: Some(true),
        items_hidden: None,
    }
}

fn items_of(page: &Value) -> Vec<Value> {
    page.get("items")
        .and_then(Value::as_array)
        .map(|v| v.iter().filter(|i| !i.is_null()).cloned().collect())
        .unwrap_or_default()
}

fn with_offset(path: &str, offset: usize) -> String {
    let sep = if path.contains('?') { '&' } else { '?' };
    format!("{path}{sep}offset={offset}")
}

/// Offset-paged list: page 0, then the remaining `total / PAGE` pages
/// `PARALLEL_PAGES` at a time, in order. `path` must carry `limit=PAGE`.
pub async fn paginate_offsets<F, Fut>(get: &F, path: &str) -> Result<Vec<Value>, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let first = get(path.to_string()).await?;
    let mut out = items_of(&first);
    let total = first.get("total").and_then(Value::as_u64).unwrap_or(0) as usize;
    let pages = total.div_ceil(PAGE).clamp(1, MAX_PAGES);
    if pages <= 1 {
        return Ok(out);
    }
    let rest: Vec<Result<Value, String>> = stream::iter((1..pages).map(|i| get(with_offset(path, i * PAGE))))
        .buffered(PARALLEL_PAGES)
        .collect()
        .await;
    for page in rest {
        out.extend(items_of(&page?));
    }
    Ok(out)
}

/// Cursor-paged list: follows `next` from `first_path` until null or MAX_PAGES.
/// `pick` extracts the page object (e.g. `r.artists` for /me/following).
pub async fn paginate_next<F, Fut>(
    get: &F,
    first_path: &str,
    pick: impl Fn(&Value) -> Option<Value>,
) -> Result<Vec<Value>, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let mut out = Vec::new();
    let mut path = Some(first_path.to_string());
    let mut i = 0;
    while let Some(p) = path.take() {
        if i >= MAX_PAGES {
            break;
        }
        i += 1;
        let Some(page) = pick(&get(p).await?) else { break };
        out.extend(items_of(&page));
        path = page.get("next").and_then(Value::as_str).map(str::to_string);
    }
    Ok(out)
}

pub async fn saved_albums<F, Fut>(get: &F) -> Result<Vec<Album>, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let items = paginate_offsets(get, &format!("/me/albums?limit={PAGE}")).await?;
    Ok(items
        .iter()
        .filter_map(|i| i.get("album").filter(|a| !a.is_null()))
        .map(|a| Album { liked: Some(true), ..to_album(a) })
        .collect())
}

pub async fn liked_songs<F, Fut>(get: &F) -> Result<Vec<Track>, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let items = paginate_offsets(get, &format!("/me/tracks?limit={PAGE}")).await?;
    let ctx = TrackContext::default();
    Ok(items
        .iter()
        .filter_map(|i| i.get("track").filter(|t| !t.is_null()))
        .map(|t| Track { liked: true, ..to_track(t, &ctx) })
        .collect())
}

pub async fn followed_artists<F, Fut>(get: &F) -> Result<Vec<Artist>, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let items = paginate_next(get, &format!("/me/following?type=artist&limit={PAGE}"), |r| {
        r.get("artists").cloned()
    })
    .await?;
    Ok(items.iter().map(to_artist).collect())
}

pub async fn playlists<F, Fut>(get: &F) -> Result<Vec<Playlist>, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let items = paginate_offsets(get, &format!("/me/playlists?limit={PAGE}")).await?;
    Ok(items.iter().map(to_playlist).collect())
}

pub async fn search<F, Fut>(get: &F, query: &str) -> Result<SearchResults, String>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let q = query.trim();
    if q.is_empty() {
        return Ok(SearchResults::default());
    }
    let encoded: String = url::form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let r = get(format!("/search?q={encoded}&type=track,album,artist&limit={SEARCH_LIMIT}")).await?;
    let items = |k: &str| r.get(k).map(items_of).unwrap_or_default();
    let ctx = TrackContext::default();
    Ok(SearchResults {
        songs: items("tracks")
            .iter()
            .filter(|t| t.get("is_local").and_then(Value::as_bool) != Some(true))
            .map(|t| to_track(t, &ctx))
            .collect(),
        albums: items("albums").iter().map(to_album).collect(),
        artists: items("artists").iter().map(to_artist).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn page(items: Vec<Value>, total: usize) -> Value {
        serde_json::json!({ "items": items, "total": total, "next": null })
    }

    fn fake(pages: HashMap<String, Value>, calls: Arc<AtomicUsize>) -> impl Fn(String) -> std::future::Ready<Result<Value, String>> {
        move |p: String| {
            calls.fetch_add(1, Ordering::SeqCst);
            std::future::ready(pages.get(&p).cloned().ok_or_else(|| format!("no page {p}")))
        }
    }

    #[tokio::test]
    async fn offsets_fan_out_and_keep_order() {
        let calls = Arc::new(AtomicUsize::new(0));
        let mut pages = HashMap::new();
        for i in 0..3 {
            let items: Vec<Value> = (0..PAGE).map(|j| serde_json::json!({ "n": i * PAGE + j })).collect();
            let items = if i == 2 { items[..10].to_vec() } else { items };
            let key = if i == 0 { "/x?limit=50".to_string() } else { format!("/x?limit=50&offset={}", i * PAGE) };
            pages.insert(key, page(items, 110));
        }
        let get = fake(pages, calls.clone());
        let out = paginate_offsets(&get, "/x?limit=50").await.unwrap();
        assert_eq!(out.len(), 110);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        let ns: Vec<u64> = out.iter().map(|v| v["n"].as_u64().unwrap()).collect();
        assert_eq!(ns, (0..110).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn offsets_single_page_and_null_items() {
        let calls = Arc::new(AtomicUsize::new(0));
        let mut pages = HashMap::new();
        pages.insert("/x?limit=50".to_string(), page(vec![serde_json::json!({"a":1}), Value::Null], 2));
        let out = paginate_offsets(&fake(pages, calls.clone()), "/x?limit=50").await.unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn offsets_propagate_page_errors() {
        let mut pages = HashMap::new();
        pages.insert("/x?limit=50".to_string(), page(vec![], 120));
        let r = paginate_offsets(&fake(pages, Arc::new(AtomicUsize::new(0))), "/x?limit=50").await;
        assert!(r.is_err());
    }

    #[tokio::test]
    async fn next_follows_cursor_with_pick() {
        let mut pages = HashMap::new();
        pages.insert(
            "/me/following?type=artist&limit=50".to_string(),
            serde_json::json!({ "artists": { "items": [{"id":"a"}], "next": "https://api.spotify.com/v1/me/following?after=a" } }),
        );
        pages.insert(
            "https://api.spotify.com/v1/me/following?after=a".to_string(),
            serde_json::json!({ "artists": { "items": [{"id":"b"}], "next": null } }),
        );
        let out = paginate_next(&fake(pages, Arc::new(AtomicUsize::new(0))), "/me/following?type=artist&limit=50", |r| r.get("artists").cloned())
            .await
            .unwrap();
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn maps_track_album_artist_playlist() {
        let t = serde_json::json!({
            "uri": "spotify:track:t1", "name": "Get Lucky", "duration_ms": 248000,
            "artists": [{ "id": "a1", "name": "Daft Punk" }, null, { "id": "a2", "name": "Pharrell" }],
            "album": { "id": "al1", "name": "RAM", "images": [{ "url": "big" }, { "url": "mid" }, { "url": "small" }] }
        });
        let tr = to_track(&t, &TrackContext::default());
        assert_eq!(tr.id, "spotify:track:t1");
        assert_eq!(tr.artist, "Daft Punk, Pharrell");
        assert_eq!(tr.artist_id.as_deref(), Some("spotify:artist:a1"));
        assert_eq!(tr.album_id.as_deref(), Some("spotify:album:al1"));
        assert_eq!(tr.duration, "4:08");
        assert_eq!(tr.cover.as_deref(), Some("mid"));
        assert_eq!(tr.format, "Spotify");

        let bare = to_track(&serde_json::json!({ "id": "t2", "name": "X" }), &TrackContext { album: Some("Ctx".into()), album_id: Some("spotify:album:c".into()), cover: Some("cc".into()) });
        assert_eq!(bare.id, "spotify:track:t2");
        assert_eq!(bare.album, "Ctx");
        assert_eq!(bare.cover.as_deref(), Some("cc"));
        assert_eq!(bare.duration, "0:00");

        let a = to_album(&serde_json::json!({ "id": "al1", "name": "RAM", "release_date": "2013-05-17", "total_tracks": 13, "artists": [{ "id": "a1", "name": "Daft Punk" }], "images": [{ "url": "big" }] }));
        assert_eq!(a.year.as_deref(), Some("2013"));
        assert_eq!(a.track_count, 13);
        assert_eq!(a.cover, "big");
        assert_eq!(a.size, "medium");
        let noimg = to_album(&serde_json::json!({ "id": "x" }));
        assert_eq!(noimg.cover, PLACEHOLDER_COVER);

        let ar = to_artist(&serde_json::json!({ "id": "a1", "name": "N", "genres": ["rap", "x"] }));
        assert_eq!(ar.genre, "rap");
        assert_eq!(ar.id, "spotify:artist:a1");

        let p = to_playlist(&serde_json::json!({ "id": "p1", "name": "P", "description": "d", "tracks": { "total": 7 } }));
        assert_eq!(p.count, 7);
        assert_eq!(p.read_only, Some(true));
        let p2 = to_playlist(&serde_json::json!({ "id": "p1", "items": { "total": 3 } }));
        assert_eq!(p2.count, 3);
    }

    #[test]
    fn offset_url_building() {
        assert_eq!(with_offset("/me/tracks?limit=50", 100), "/me/tracks?limit=50&offset=100");
        assert_eq!(with_offset("/x", 50), "/x?offset=50");
    }
}
