import Foundation
import SwiftSonic

enum LibrarySearchScope: String, CaseIterable, Identifiable, Hashable {
    case all, songs, albums, artists, playlists
    var id: String { rawValue }
    var title: LocalizedStringResource {
        switch self {
        case .all: "All"
        case .songs: "Songs"
        case .albums: "Albums"
        case .artists: "Artists"
        case .playlists: "Playlists"
        }
    }
}

/// A Spotify album in search results (kept free of the engine module's types).
nonisolated struct SpotifyAlbumSummary: Hashable, Sendable {
    let id: String
    let name: String
    let artist: String
    let coverArtId: String?
}

enum LibrarySearchMatch: Identifiable {
    case song(DisplayableSong)
    case album(AlbumID3)
    case spotifyAlbum(SpotifyAlbumSummary)
    case artist(ArtistID3)
    case playlist(Playlist)

    var id: String {
        switch self {
        case .song(let value): "song:\(value.id)"
        case .album(let value): "album:\(value.id)"
        case .spotifyAlbum(let value): "spotify-album:\(value.id)"
        case .artist(let value): "artist:\(value.id)"
        case .playlist(let value): "playlist:\(value.id)"
        }
    }

    var scope: LibrarySearchScope {
        switch self {
        case .song: .songs
        case .album, .spotifyAlbum: .albums
        case .artist: .artists
        case .playlist: .playlists
        }
    }

    var title: String {
        switch self {
        case .song(let value): value.title
        case .album(let value): value.name
        case .spotifyAlbum(let value): value.name
        case .artist(let value): value.name
        case .playlist(let value): value.name
        }
    }

    /// From Spotify rather than the library or this device.
    var isSpotify: Bool {
        switch self {
        case .song(let song): song.spotifyURI != nil
        case .spotifyAlbum: true
        case .album, .artist, .playlist: false
        }
    }

    var detail: String {
        switch self {
        case .song(let value): [value.artist, value.albumName].compactMap { $0 }.joined(separator: " ")
        case .album(let value): value.artist ?? ""
        case .spotifyAlbum(let value): value.artist
        case .artist: ""
        case .playlist(let value): value.comment ?? ""
        }
    }
}

/// Ranks existing catalogue matches without a second request. Stable ties keep the list from
/// moving as partial results arrive. Playlist matching uses the cached server-scoped list.
enum LibrarySearchRanking {
    static func matches(query: String, results: SearchResult3?, playlists: [Playlist]) -> [LibrarySearchMatch] {
        guard !normalized(query).isEmpty else { return [] }
        var values: [LibrarySearchMatch] = (results?.artist ?? [])
            .filter { ($0.albumCount ?? 0) > 0 }.map(LibrarySearchMatch.artist)
        values += (results?.album ?? []).map(LibrarySearchMatch.album)
        values += (results?.song ?? []).map { .song(DisplayableSong(from: $0)) }
        values += playlists.map(LibrarySearchMatch.playlist).filter { score($0, query: query) > 0 }
        var seen = Set<String>()
        return values.filter { seen.insert($0.id).inserted }.sorted { lhs, rhs in
            let a = score(lhs, query: query), b = score(rhs, query: query)
            if a != b { return a > b }
            let order = lhs.title.localizedStandardCompare(rhs.title)
            return order == .orderedSame ? lhs.id < rhs.id : order == .orderedAscending
        }
    }

    static func mergingLocal(_ catalog: LocalMusicCatalog, into matches: [LibrarySearchMatch], query: String) -> [LibrarySearchMatch] {
        let local = catalog.songs.map(LibrarySearchMatch.song)
            + catalog.albums.map(LibrarySearchMatch.album) + catalog.artists.map(LibrarySearchMatch.artist)
        let combined = matches + local.filter { score($0, query: query) > 0 }
        var seen = Set<String>()
        return combined.filter { seen.insert($0.id).inserted }.sorted {
            let lhs = score($0, query: query), rhs = score($1, query: query)
            if lhs != rhs { return lhs > rhs }
            let order = $0.title.localizedStandardCompare($1.title)
            return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
        }
    }

    /// Adds Spotify results to the library's, as the desktop app does
    /// (`services/library/merge.ts`): a Spotify song or album that matches one
    /// already in the library (same primary artist and normalized title) is
    /// dropped, the rest join the list. Ranked like the rest; on a tie the
    /// library's own item comes first.
    static func mergingSpotify(songs: [DisplayableSong], albums: [SpotifyAlbumSummary],
                               into matches: [LibrarySearchMatch], query: String) -> [LibrarySearchMatch] {
        guard !songs.isEmpty || !albums.isEmpty else { return matches }
        var trackKeys = Set<String>()
        var albumKeys = Set<String>()
        for match in matches {
            switch match {
            case .song(let song) where song.spotifyURI == nil:
                trackKeys.insert(SourceMatchKey.track(artist: song.artist, title: song.title))
            case .album(let album):
                albumKeys.insert(SourceMatchKey.album(artist: album.artist, title: album.name))
            default:
                break
            }
        }
        func isNew(_ key: String, in keys: Set<String>) -> Bool {
            !SourceMatchKey.isMatchable(key) || !keys.contains(key)
        }
        let spotify = songs.filter { isNew(SourceMatchKey.track(artist: $0.artist, title: $0.title), in: trackKeys) }
            .map(LibrarySearchMatch.song)
            + albums.filter { isNew(SourceMatchKey.album(artist: $0.artist, title: $0.name), in: albumKeys) }
            .map(LibrarySearchMatch.spotifyAlbum)
        var seen = Set<String>()
        let combined = (matches + spotify).filter { seen.insert($0.id).inserted }
        return combined.enumerated().sorted { l, r in
            let a = score(l.element, query: query), b = score(r.element, query: query)
            if a != b { return a > b }
            if l.element.isSpotify != r.element.isSpotify { return !l.element.isSpotify }
            return l.offset < r.offset
        }.map(\.element)
    }

    static func score(_ match: LibrarySearchMatch, query: String) -> Int {
        let query = normalized(query)
        guard !query.isEmpty else { return 0 }
        let title = normalized(match.title)
        if title == query { return 1_000 }
        if title.hasPrefix(query) { return 800 }
        let tokens = query.split(separator: " ")
        if title.contains(query) { return 600 }
        if tokens.allSatisfy({ token in title.split(separator: " ").contains { $0.hasPrefix(token) } }) { return 500 }
        let combined = title + " " + normalized(match.detail)
        return tokens.allSatisfy { combined.contains($0) } ? 200 : 0
    }

    static func normalized(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }.joined(separator: " ")
    }
}
