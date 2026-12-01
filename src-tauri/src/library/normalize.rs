//! Text normalization used to match the same album / artist / track across
//! Navidrome and Spotify. Port of services/library/normalize.ts; the TS tests
//! are mirrored below so both stay in step.

use std::sync::LazyLock;

use regex::Regex;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use super::model::{Album, Artist, Track};

/// Words that mark a re-release of the same recording; segments holding them are dropped.
const EDITION_WORDS: &str =
    "remaster|remastered|deluxe|edition|expanded|anniversary|bonus|version|mono|stereo|explicit";
/// Words that mark a different recording; a segment holding one is never dropped.
const DISTINCT_WORDS: &str = "live|remix|acoustic|demo|instrumental";

static EDITION_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"\b(?:{EDITION_WORDS})\b")).unwrap());
static DISTINCT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"\b(?:{DISTINCT_WORDS})\b")).unwrap());
/// `feat.` / `ft.` / `featuring` and everything after it up to a closing bracket or the end.
static FEAT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:\bfeat\.|\bft\.|\bfeaturing\b)[^)\]]*").unwrap());
static BRACKET_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[(\[][^()\[\]]*[)\]]").unwrap());
static DASH_SPLIT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+[-–—]\s+").unwrap());
static NON_WORD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}\s]+").unwrap());
static SPACES_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
// " feat" must be followed by "." / "uring" / a space so "Little Feat" stays whole.
// " and " splits like " & " so "Simon & Garfunkel" and "Simon and Garfunkel" agree.
static ARTIST_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i),|;| & | and | x | feat(?:\.|uring\b|\s)| ft\.").unwrap());

fn is_edition_segment(segment: &str) -> bool {
    EDITION_RE.is_match(segment) && !DISTINCT_RE.is_match(segment)
}

pub fn normalize_text(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    let mut t: String = s.to_lowercase().nfkd().filter(|c| !is_combining_mark(*c)).collect();
    t = t.replace('&', " and ");
    t = FEAT_RE.replace_all(&t, " ").into_owned();
    t = BRACKET_RE
        .replace_all(&t, |caps: &regex::Captures| {
            if is_edition_segment(&caps[0]) {
                " ".to_string()
            } else {
                caps[0].to_string()
            }
        })
        .into_owned();
    // Trailing " - 2003 Remaster" style suffixes (possibly several).
    let mut parts: Vec<&str> = DASH_SPLIT_RE.split(&t).collect();
    while parts.len() > 1 && is_edition_segment(parts[parts.len() - 1]) {
        parts.pop();
    }
    let joined = parts.join(" ");
    let t = NON_WORD_RE.replace_all(&joined, " ");
    let t = SPACES_RE.replace_all(&t, " ");
    let t = t.trim();
    t.strip_prefix("the ").unwrap_or(t).to_string()
}

/// The first credited artist, normalized: "Daft Punk, Pharrell Williams" -> "daft punk".
pub fn primary_artist(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    match ARTIST_SPLIT_RE.find(s) {
        Some(m) => normalize_text(&s[..m.start()]),
        None => normalize_text(s),
    }
}

pub fn album_key(a: &Album) -> String {
    format!("{}|{}", primary_artist(&a.artist), normalize_text(&a.title))
}

pub fn artist_key(a: &Artist) -> String {
    normalize_text(&a.name)
}

pub fn track_key(t: &Track) -> String {
    format!("{}|{}", primary_artist(&t.artist), normalize_text(&t.title))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn album(title: &str, artist: &str) -> Album {
        Album { title: title.into(), artist: artist.into(), ..Default::default() }
    }
    fn artist(name: &str) -> Artist {
        Artist { name: name.into(), ..Default::default() }
    }
    fn track(title: &str, artist: &str) -> Track {
        Track { title: title.into(), artist: artist.into(), ..Default::default() }
    }

    #[test]
    fn lowercases_strips_accents_collapses_whitespace() {
        assert_eq!(normalize_text("  Beyoncé   "), "beyonce");
        assert_eq!(normalize_text("Beyoncé"), normalize_text("Beyonce"));
        assert_eq!(normalize_text("Sigur Rós"), "sigur ros");
    }

    #[test]
    fn maps_ampersand_to_and() {
        assert_eq!(normalize_text("Simon & Garfunkel"), "simon and garfunkel");
        assert_eq!(normalize_text("Simon & Garfunkel"), normalize_text("Simon and Garfunkel"));
    }

    #[test]
    fn drops_leading_the() {
        assert_eq!(normalize_text("The Beatles"), normalize_text("Beatles"));
        assert_eq!(normalize_text("Into the Wild"), "into the wild");
    }

    #[test]
    fn removes_edition_markers() {
        assert_eq!(normalize_text("Abbey Road (Remastered 2009)"), normalize_text("Abbey Road"));
        assert_eq!(normalize_text("Rumours (Super Deluxe)"), normalize_text("Rumours"));
        assert_eq!(normalize_text("Back In Black - 2003 Remaster"), normalize_text("Back in Black"));
        assert_eq!(normalize_text("Nevermind [30th Anniversary Edition]"), "nevermind");
        assert_eq!(normalize_text("Pet Sounds (Mono) [Bonus Tracks]"), "pet sounds");
        assert_eq!(normalize_text("Song - Single Version - 2011 Remaster"), "song");
        assert_eq!(normalize_text("Hey Jude - Remastered 2015"), "hey jude");
    }

    #[test]
    fn removes_featured_artists() {
        assert_eq!(normalize_text("Get Lucky (feat. Pharrell Williams)"), "get lucky");
        assert_eq!(normalize_text("Get Lucky [ft. Pharrell]"), "get lucky");
        assert_eq!(normalize_text("Get Lucky featuring Pharrell Williams"), "get lucky");
        assert_eq!(normalize_text("Track (Remix feat. Someone)"), "track remix");
    }

    #[test]
    fn keeps_distinct_recordings_distinct() {
        assert_ne!(normalize_text("Unplugged (Live)"), normalize_text("Unplugged"));
        assert_ne!(normalize_text("Song (Remix)"), normalize_text("Song"));
        assert_ne!(normalize_text("Song - Acoustic"), normalize_text("Song"));
        assert_ne!(normalize_text("Song (Demo)"), normalize_text("Song"));
        assert_ne!(normalize_text("Song - Instrumental"), normalize_text("Song"));
        assert_ne!(normalize_text("Song (Live Version)"), normalize_text("Song"));
    }

    #[test]
    fn keeps_non_edition_brackets_and_punctuation_to_spaces() {
        assert_eq!(normalize_text("Help! (Film Soundtrack)"), "help film soundtrack");
        assert_eq!(normalize_text("Don't Stop"), "don t stop");
    }

    #[test]
    fn empty_inputs() {
        assert_eq!(normalize_text(""), "");
        assert_eq!(normalize_text("(Remastered)"), "");
        assert_eq!(normalize_text("!!!"), "");
    }

    #[test]
    fn primary_artist_first_credit() {
        assert_eq!(primary_artist("Daft Punk, Pharrell Williams"), "daft punk");
        assert_eq!(primary_artist("Daft Punk; Pharrell Williams"), "daft punk");
        assert_eq!(primary_artist("Daft Punk & Pharrell Williams"), "daft punk");
        assert_eq!(primary_artist("Skrillex x Diplo"), "skrillex");
        assert_eq!(primary_artist("Daft Punk feat. Pharrell"), "daft punk");
        assert_eq!(primary_artist("Daft Punk ft. Pharrell"), "daft punk");
        assert_eq!(primary_artist("The Beatles"), "beatles");
    }

    #[test]
    fn primary_artist_does_not_split_contained_words() {
        assert_eq!(primary_artist("Little Feat"), "little feat");
        assert_eq!(primary_artist("Malcolm X"), "malcolm x");
    }

    #[test]
    fn keys() {
        assert_eq!(
            album_key(&album("Abbey Road (Remastered 2009)", "The Beatles")),
            album_key(&album("Abbey Road", "Beatles"))
        );
        assert_eq!(album_key(&album("Abbey Road", "The Beatles")), "beatles|abbey road");
        assert_eq!(artist_key(&artist("Beyoncé")), artist_key(&artist("Beyonce")));
        assert_eq!(artist_key(&artist("Simon & Garfunkel")), artist_key(&artist("Simon and Garfunkel")));
        assert_eq!(
            track_key(&track("Get Lucky", "Daft Punk, Pharrell Williams")),
            track_key(&track("Get Lucky", "Daft Punk"))
        );
        assert_ne!(track_key(&track("Song (Remix)", "A")), track_key(&track("Song", "A")));
    }
}
