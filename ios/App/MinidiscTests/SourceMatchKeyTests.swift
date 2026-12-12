import Testing
@testable import Minidisc

/// The desktop app's `services/library/normalize.test.ts` cases, so the two ports agree.
@Suite("Cross-source match keys")
struct SourceMatchKeyTests {
    private let n = SourceMatchKey.normalizeText
    private let p = SourceMatchKey.primaryArtist

    @Test func lowercasesStripsAccentsCollapsesWhitespace() {
        #expect(n("  Beyoncé   ") == "beyonce")
        #expect(n("Beyoncé") == n("Beyonce"))
        #expect(n("Sigur Rós") == "sigur ros")
    }

    @Test func ampersandIsAnd() {
        #expect(n("Simon & Garfunkel") == "simon and garfunkel")
        #expect(n("Simon & Garfunkel") == n("Simon and Garfunkel"))
    }

    @Test func leadingTheDropped() {
        #expect(n("The Beatles") == n("Beatles"))
        #expect(n("Into the Wild") == "into the wild")
    }

    @Test func editionMarkersRemoved() {
        #expect(n("Abbey Road (Remastered 2009)") == n("Abbey Road"))
        #expect(n("Rumours (Super Deluxe)") == n("Rumours"))
        #expect(n("Back In Black - 2003 Remaster") == n("Back in Black"))
        #expect(n("Nevermind [30th Anniversary Edition]") == "nevermind")
        #expect(n("Pet Sounds (Mono) [Bonus Tracks]") == "pet sounds")
        #expect(n("Song - Single Version - 2011 Remaster") == "song")
        #expect(n("Hey Jude - Remastered 2015") == "hey jude")
    }

    @Test func featuredArtistsRemoved() {
        #expect(n("Get Lucky (feat. Pharrell Williams)") == "get lucky")
        #expect(n("Get Lucky [ft. Pharrell]") == "get lucky")
        #expect(n("Get Lucky featuring Pharrell Williams") == "get lucky")
        #expect(n("Track (Remix feat. Someone)") == "track remix")
    }

    @Test func distinctRecordingsKept() {
        #expect(n("Unplugged (Live)") != n("Unplugged"))
        #expect(n("Song (Remix)") != n("Song"))
        #expect(n("Song - Acoustic") != n("Song"))
        #expect(n("Song (Demo)") != n("Song"))
        #expect(n("Song - Instrumental") != n("Song"))
        #expect(n("Song (Live Version)") != n("Song"))
    }

    @Test func otherBracketsKeptPunctuationSpaced() {
        #expect(n("Help! (Film Soundtrack)") == "help film soundtrack")
        #expect(n("Don't Stop") == "don t stop")
    }

    @Test func emptyInputs() {
        #expect(n("") == "")
        #expect(n(nil) == "")
        #expect(n("(Remastered)") == "")
        #expect(n("!!!") == "")
    }

    @Test func firstCreditedArtist() {
        #expect(p("Daft Punk, Pharrell Williams") == "daft punk")
        #expect(p("Daft Punk; Pharrell Williams") == "daft punk")
        #expect(p("Daft Punk & Pharrell Williams") == "daft punk")
        #expect(p("Skrillex x Diplo") == "skrillex")
        #expect(p("Daft Punk feat. Pharrell") == "daft punk")
        #expect(p("Daft Punk ft. Pharrell") == "daft punk")
        #expect(p("The Beatles") == "beatles")
        #expect(p("Little Feat") == "little feat")
        #expect(p("Malcolm X") == "malcolm x")
    }

    @Test func keys() {
        #expect(SourceMatchKey.album(artist: "The Beatles", title: "Abbey Road (Remastered 2009)")
            == SourceMatchKey.album(artist: "Beatles", title: "Abbey Road"))
        #expect(SourceMatchKey.album(artist: "The Beatles", title: "Abbey Road") == "beatles|abbey road")
        #expect(SourceMatchKey.artist("Beyoncé") == SourceMatchKey.artist("Beyonce"))
        #expect(SourceMatchKey.track(artist: "Daft Punk, Pharrell Williams", title: "Get Lucky")
            == SourceMatchKey.track(artist: "Daft Punk", title: "Get Lucky"))
        #expect(SourceMatchKey.track(artist: "A", title: "Song (Remix)") != SourceMatchKey.track(artist: "A", title: "Song"))
        #expect(!SourceMatchKey.isMatchable("|abbey road"))
        #expect(SourceMatchKey.isMatchable("beatles|abbey road"))
    }
}
