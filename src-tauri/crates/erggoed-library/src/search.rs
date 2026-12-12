//! Instant local search over the cached library. Case/accent-insensitive
//! substring and prefix matching with a small ranking; built once per snapshot
//! so a keystroke costs a linear scan over pre-folded strings (sub-millisecond
//! for a few thousand items).

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use super::model::{Album, Artist, SearchResults, Track};

// policy: result caps for the local search (more generous than the remote
// 20/10/10 because local hits are free and the user can scroll).
pub const MAX_SONGS: usize = 40;
pub const MAX_ALBUMS: usize = 20;
pub const MAX_ARTISTS: usize = 20;

/// Lowercase, accent-stripped, punctuation -> space, single-spaced.
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut last_space = true;
    for c in s.to_lowercase().nfkd() {
        if is_combining_mark(c) {
            continue;
        }
        if c.is_alphanumeric() {
            out.push(c);
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

struct Entry {
    /// Primary text (title / name).
    title: String,
    /// Everything searchable, space separated.
    hay: String,
}

impl Entry {
    fn new(title: &str, extra: &[&str]) -> Self {
        let title = fold(title);
        let mut hay = title.clone();
        for e in extra {
            let f = fold(e);
            if !f.is_empty() {
                hay.push(' ');
                hay.push_str(&f);
            }
        }
        Entry { title, hay }
    }

    /// 0 = no match. Higher is better.
    fn score(&self, q: &str, tokens: &[&str]) -> u32 {
        if !tokens.iter().all(|t| self.hay.contains(t)) {
            return 0;
        }
        if self.title == q {
            100
        } else if self.title.starts_with(q) {
            80
        } else if self.title.split(' ').any(|w| w.starts_with(q)) {
            60
        } else if self.title.contains(q) {
            40
        } else if self.hay.split(' ').any(|w| w.starts_with(q)) {
            30
        } else {
            20
        }
    }
}

#[derive(Default)]
pub struct SearchIndex {
    tracks: Vec<(Entry, Track)>,
    albums: Vec<(Entry, Album)>,
    artists: Vec<(Entry, Artist)>,
}

impl SearchIndex {
    pub fn build(tracks: &[Track], albums: &[Album], artists: &[Artist]) -> Self {
        SearchIndex {
            tracks: tracks
                .iter()
                .map(|t| (Entry::new(&t.title, &[&t.artist, &t.album]), t.clone()))
                .collect(),
            albums: albums.iter().map(|a| (Entry::new(&a.title, &[&a.artist]), a.clone())).collect(),
            artists: artists.iter().map(|a| (Entry::new(&a.name, &[]), a.clone())).collect(),
        }
    }

    pub fn search(&self, query: &str) -> SearchResults {
        let q = fold(query);
        if q.is_empty() {
            return SearchResults::default();
        }
        let tokens: Vec<&str> = q.split(' ').collect();
        fn rank<T: Clone>(items: &[(Entry, T)], q: &str, tokens: &[&str], cap: usize) -> Vec<T> {
            let mut hits: Vec<(u32, usize, &T)> = items
                .iter()
                .enumerate()
                .filter_map(|(i, (e, item))| {
                    let s = e.score(q, tokens);
                    (s > 0).then_some((s, i, item))
                })
                .collect();
            hits.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
            hits.into_iter().take(cap).map(|(_, _, item)| item.clone()).collect()
        }
        SearchResults {
            songs: rank(&self.tracks, &q, &tokens, MAX_SONGS),
            albums: rank(&self.albums, &q, &tokens, MAX_ALBUMS),
            artists: rank(&self.artists, &q, &tokens, MAX_ARTISTS),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(id: &str, title: &str, artist: &str, album: &str) -> Track {
        Track { id: id.into(), title: title.into(), artist: artist.into(), album: album.into(), ..Default::default() }
    }
    fn album(id: &str, title: &str, artist: &str) -> Album {
        Album { id: id.into(), title: title.into(), artist: artist.into(), ..Default::default() }
    }
    fn artist(id: &str, name: &str) -> Artist {
        Artist { id: id.into(), name: name.into(), ..Default::default() }
    }

    #[test]
    fn fold_normalizes() {
        assert_eq!(fold("  Sigur Rós - Ágætis!! "), "sigur ros agætis");
        assert_eq!(fold("Don't"), "don t");
        assert_eq!(fold(""), "");
    }

    #[test]
    fn ranks_title_prefix_over_artist_match() {
        let idx = SearchIndex::build(
            &[
                track("t1", "Something Else", "Radiohead", "X"),
                track("t2", "Radio Song", "Someone", "Y"),
                track("t3", "Hey Radio", "Z", "W"),
                track("t4", "Unrelated", "Q", "Q"),
            ],
            &[album("a1", "Kid A", "Radiohead"), album("a2", "Radio Days", "Nobody")],
            &[artist("ar1", "Radiohead"), artist("ar2", "Radio Dept.")],
        );
        let r = idx.search("radio");
        let ids: Vec<&str> = r.songs.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["t2", "t3", "t1"]);
        assert_eq!(r.albums.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["a2", "a1"]);
        assert_eq!(r.artists.len(), 2);
    }

    #[test]
    fn multi_token_requires_all_tokens_across_fields() {
        let idx = SearchIndex::build(
            &[track("t1", "Get Lucky", "Daft Punk", "RAM"), track("t2", "Lucky", "Radiohead", "OK")],
            &[],
            &[],
        );
        let r = idx.search("lucky daft");
        assert_eq!(r.songs.len(), 1);
        assert_eq!(r.songs[0].id, "t1");
        assert!(idx.search("   ").songs.is_empty());
        assert!(idx.search("zzz").songs.is_empty());
    }

    #[test]
    fn accent_insensitive_and_exact_first() {
        let idx = SearchIndex::build(&[], &[], &[artist("a", "Beyoncé"), artist("b", "Beyonce Live")]);
        let r = idx.search("beyonce");
        assert_eq!(r.artists[0].id, "a");
        assert_eq!(r.artists.len(), 2);
    }
}
