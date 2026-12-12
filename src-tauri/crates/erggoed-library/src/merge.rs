//! Cross-source merge. `primary` is always Navidrome. Primary items keep their
//! order; secondary (Spotify) items that match a primary item by key are folded
//! into that item's `alternates` (Album/Artist) or dropped (Track); the rest are
//! appended in order. Port of services/library/merge.ts.

use std::collections::HashMap;

use super::model::{Album, Artist, SearchResults, SourceId, SourceRef, Track};
use super::normalize::{album_key, artist_key, track_key};

/// A key with any empty component (normalization left nothing) never matches.
fn matchable(key: &str) -> bool {
    key.split('|').all(|part| !part.is_empty())
}

fn merge_by<T: Clone>(
    primary: &[T],
    secondary: &[T],
    key: impl Fn(&T) -> String,
    id_source: impl Fn(&T) -> (String, Option<SourceId>),
    add_alternate: Option<fn(&mut T, SourceRef)>,
) -> Vec<T> {
    let mut out: Vec<T> = primary.to_vec();
    let mut index: HashMap<String, usize> = HashMap::with_capacity(primary.len());
    for (i, item) in primary.iter().enumerate() {
        let k = key(item);
        if matchable(&k) {
            index.entry(k).or_insert(i);
        }
    }
    for item in secondary {
        let k = key(item);
        let hit = if matchable(&k) { index.get(&k).copied() } else { None };
        match (hit, add_alternate) {
            (None, _) => out.push(item.clone()),
            (Some(i), Some(add)) => {
                let (id, source) = id_source(item);
                add(&mut out[i], SourceRef { source: source.unwrap_or(SourceId::Spotify), id });
            }
            (Some(_), None) => {}
        }
    }
    out
}

fn push_alt(alts: &mut Option<Vec<SourceRef>>, r: SourceRef) {
    alts.get_or_insert_with(Vec::new).push(r);
}

pub fn merge_albums(primary: &[Album], secondary: &[Album]) -> Vec<Album> {
    merge_by(
        primary,
        secondary,
        album_key,
        |a| (a.id.clone(), a.source),
        Some(|a: &mut Album, r| push_alt(&mut a.alternates, r)),
    )
}

pub fn merge_artists(primary: &[Artist], secondary: &[Artist]) -> Vec<Artist> {
    merge_by(
        primary,
        secondary,
        artist_key,
        |a| (a.id.clone(), a.source),
        Some(|a: &mut Artist, r| push_alt(&mut a.alternates, r)),
    )
}

pub fn merge_tracks(primary: &[Track], secondary: &[Track]) -> Vec<Track> {
    merge_by(primary, secondary, track_key, |t| (t.id.clone(), t.source), None)
}

pub fn merge_search(primary: &SearchResults, secondary: &SearchResults) -> SearchResults {
    SearchResults {
        songs: merge_tracks(&primary.songs, &secondary.songs),
        albums: merge_albums(&primary.albums, &secondary.albums),
        artists: merge_artists(&primary.artists, &secondary.artists),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn src(id: &str) -> Option<SourceId> {
        Some(if id.starts_with("spotify:") { SourceId::Spotify } else { SourceId::Navidrome })
    }
    fn album(id: &str, title: &str, artist: &str) -> Album {
        Album {
            id: id.into(),
            title: title.into(),
            artist: artist.into(),
            track_count: 1,
            size: "medium".into(),
            source: src(id),
            ..Default::default()
        }
    }
    fn artist(id: &str, name: &str) -> Artist {
        Artist { id: id.into(), name: name.into(), source: src(id), ..Default::default() }
    }
    fn track(id: &str, title: &str, artist: &str) -> Track {
        Track { id: id.into(), title: title.into(), artist: artist.into(), source: src(id), ..Default::default() }
    }
    fn ids<T>(v: &[T], f: impl Fn(&T) -> &str) -> Vec<&str> {
        v.iter().map(f).collect()
    }
    fn alt(id: &str) -> Vec<SourceRef> {
        vec![SourceRef { source: SourceId::Spotify, id: id.into() }]
    }

    #[test]
    fn folds_matching_albums_and_appends_rest_in_order() {
        let nav = vec![
            album("n1", "Abbey Road", "Beatles"),
            album("n2", "Rumours", "Fleetwood Mac"),
            album("n3", "Back in Black", "AC/DC"),
            album("n4", "Unplugged", "Nirvana"),
        ];
        let spot = vec![
            album("spotify:album:s0", "Discovery", "Daft Punk"),
            album("spotify:album:s1", "Abbey Road (Remastered 2009)", "The Beatles"),
            album("spotify:album:s2", "Rumours (Super Deluxe)", "Fleetwood Mac"),
            album("spotify:album:s3", "Back In Black - 2003 Remaster", "AC/DC"),
            album("spotify:album:s4", "Unplugged (Live)", "Nirvana"),
        ];
        let out = merge_albums(&nav, &spot);
        assert_eq!(
            ids(&out, |a| &a.id),
            ["n1", "n2", "n3", "n4", "spotify:album:s0", "spotify:album:s4"]
        );
        assert_eq!(out[0].alternates, Some(alt("spotify:album:s1")));
        assert_eq!(out[1].alternates, Some(alt("spotify:album:s2")));
        assert_eq!(out[2].alternates, Some(alt("spotify:album:s3")));
        assert_eq!(out[3].alternates, None);
        assert_eq!(out[0].source, Some(SourceId::Navidrome));
        // inputs untouched
        assert_eq!(nav[0].alternates, None);
    }

    #[test]
    fn matches_multi_artist_credits_on_primary_artist() {
        let out = merge_albums(
            &[album("n1", "Random Access Memories", "Daft Punk")],
            &[album("spotify:album:s1", "Random Access Memories", "Daft Punk, Pharrell Williams")],
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].alternates, Some(alt("spotify:album:s1")));
    }

    #[test]
    fn unmatchable_keys_never_merge() {
        let out = merge_albums(&[album("n1", "(Remastered)", "A")], &[album("spotify:album:s1", "!!!", "A")]);
        assert_eq!(out.len(), 2);
        let out = merge_albums(&[album("n1", "X", "")], &[album("spotify:album:s1", "X", "")]);
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn first_primary_wins_duplicate_keys() {
        let out = merge_albums(
            &[album("n1", "X", "A"), album("n2", "X", "A")],
            &[album("spotify:album:s1", "X", "A")],
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].alternates, Some(alt("spotify:album:s1")));
        assert_eq!(out[1].alternates, None);
    }

    #[test]
    fn artists_fold_and_tracks_drop() {
        let a = merge_artists(
            &[artist("n1", "Beyoncé")],
            &[artist("spotify:artist:s1", "Beyonce"), artist("spotify:artist:s2", "Jay-Z")],
        );
        assert_eq!(ids(&a, |x| &x.id), ["n1", "spotify:artist:s2"]);
        assert_eq!(a[0].alternates, Some(alt("spotify:artist:s1")));

        let t = merge_tracks(
            &[track("n1", "Get Lucky", "Daft Punk")],
            &[track("spotify:track:s1", "Get Lucky (feat. Pharrell)", "Daft Punk, Pharrell"), track("spotify:track:s2", "Other", "X")],
        );
        assert_eq!(ids(&t, |x| &x.id), ["n1", "spotify:track:s2"]);
    }

    #[test]
    fn merge_search_merges_each_list() {
        let p = SearchResults {
            songs: vec![track("n1", "A", "B")],
            albums: vec![album("n2", "C", "D")],
            artists: vec![artist("n3", "E")],
        };
        let s = SearchResults {
            songs: vec![track("spotify:track:1", "A", "B")],
            albums: vec![album("spotify:album:1", "Z", "D")],
            artists: vec![artist("spotify:artist:1", "E")],
        };
        let out = merge_search(&p, &s);
        assert_eq!(out.songs.len(), 1);
        assert_eq!(out.albums.len(), 2);
        assert_eq!(out.artists.len(), 1);
        assert!(out.artists[0].alternates.is_some());
    }
}
