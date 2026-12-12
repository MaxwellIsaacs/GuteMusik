import Foundation
import SwiftSonic

// The shared Rust library's payloads (src-tauri/crates/erggoed-library,
// `model.rs`), decoded as-is. They are the desktop app's `types.ts` shapes.

nonisolated enum LibSource: String, Codable, Sendable, Hashable {
    case navidrome, spotify
}

nonisolated struct LibSourceRef: Codable, Sendable, Hashable {
    let source: LibSource
    let id: String
}

nonisolated struct LibTrack: Codable, Sendable, Hashable {
    let id: String
    let title: String
    let artist: String
    let artistId: String?
    let album: String
    let albumId: String?
    let duration: String
    let format: String
    let liked: Bool
    let cover: String?
    let source: LibSource?
}

nonisolated struct LibAlbum: Codable, Sendable, Hashable {
    let id: String
    let title: String
    let artist: String
    let artistId: String?
    let year: String?
    let trackCount: Int
    let cover: String
    let liked: Bool?
    let source: LibSource?
    let alternates: [LibSourceRef]?
}

nonisolated struct LibArtist: Codable, Sendable, Hashable {
    let id: String
    let name: String
    let albumCount: Int
    let cover: String
    let source: LibSource?
    let alternates: [LibSourceRef]?
}

nonisolated struct LibPlaylist: Codable, Sendable, Hashable {
    let id: String
    let title: String
    let cover: String
    let count: Int
    let source: LibSource?
}

/// The merged library (`RustLibrary` in types.ts).
nonisolated struct LibLibrary: Codable, Sendable {
    var albums: [LibAlbum] = []
    var artists: [LibArtist] = []
    var playlists: [LibPlaylist] = []
    var starredTracks: [LibTrack] = []
    var starredAlbums: [LibAlbum] = []
    var sources: [LibSource] = []
    var errors: [String] = []

    /// Ids of everything you've liked or saved, in either source.
    var savedIDs: Set<String> {
        Set(starredTracks.map(\.id)).union(starredAlbums.map(\.id))
    }
}

nonisolated struct LibSearchResults: Codable, Sendable {
    var songs: [LibTrack] = []
    var albums: [LibAlbum] = []
    var artists: [LibArtist] = []
}

nonisolated enum LibJSON {
    static func decode<T: Decodable>(_ type: T.Type, _ json: String) -> T? {
        try? JSONDecoder().decode(T.self, from: Data(json.utf8))
    }
}

private nonisolated func libIsSpotify(_ source: LibSource?, _ id: String) -> Bool {
    (source ?? (id.hasPrefix("spotify:") ? .spotify : .navidrome)) == .spotify
}

// MARK: - Into the app's own types

nonisolated extension LibTrack {
    var isSpotify: Bool { libIsSpotify(source, id) }

    /// "m:ss" or "h:mm:ss" back to seconds.
    var seconds: Double {
        duration.split(separator: ":").reduce(0) { $0 * 60 + (Double($1) ?? 0) }
    }

    var displayable: DisplayableSong {
        DisplayableSong(
            id: id,
            title: title,
            artist: artist,
            albumId: isSpotify ? nil : albumId,
            albumName: album.isEmpty ? nil : album,
            artistId: isSpotify ? nil : artistId,
            genre: nil,
            duration: seconds,
            discNumber: nil,
            trackNumber: nil,
            isDownloaded: false,
            coverArtId: LibCover.artworkID(cover, spotify: isSpotify),
            audioFormat: isSpotify ? "Spotify" : (format.isEmpty ? nil : format),
            replayGainTrackGain: nil,
            replayGainTrackPeak: nil,
            replayGainAlbumGain: nil,
            replayGainAlbumPeak: nil,
            replayGainBaseGain: nil,
            replayGainFallbackGain: nil,
            spotifyURI: isSpotify ? id : nil
        )
    }
}

nonisolated extension LibAlbum {
    var isSpotify: Bool { libIsSpotify(source, id) }

    /// A Spotify album for the search list; nil for a Navidrome one.
    var spotifySummary: SpotifyAlbumSummary? {
        guard isSpotify else { return nil }
        // The Spotify album page takes the bare id, not the "spotify:album:" uri.
        let bare = id.split(separator: ":").last.map(String.init) ?? id
        return SpotifyAlbumSummary(id: bare, name: title, artist: artist,
                                   coverArtId: LibCover.artworkID(cover, spotify: true))
    }

    /// A Navidrome album as the app's Subsonic type; nil for a Spotify one.
    var navidromeAlbum: AlbumID3? {
        guard !isSpotify else { return nil }
        return AlbumID3(id: id, name: title, songCount: trackCount, duration: 0, artist: artist,
                        artistId: artistId, coverArt: LibCover.artworkID(cover, spotify: false),
                        created: Date(), year: year.flatMap { Int($0) })
    }
}

nonisolated extension LibArtist {
    var isSpotify: Bool { libIsSpotify(source, id) }

    /// A Navidrome artist as the app's Subsonic type; nil for a Spotify one.
    var navidromeArtist: ArtistID3? {
        guard !isSpotify else { return nil }
        return ArtistID3(id: id, name: name, albumCount: albumCount,
                         coverArt: LibCover.artworkID(cover, spotify: false))
    }
}

nonisolated enum LibCover {
    /// The app's artwork id for a cover the library gives as a URL: the `id`
    /// of a Navidrome `getCoverArt` URL, or a Spotify image URL in the form
    /// `SpotifyArtwork` resolves.
    static func artworkID(_ cover: String?, spotify: Bool) -> String? {
        guard let cover, cover.hasPrefix("http") else { return nil }
        if spotify {
            return SpotifyArtwork.coverArtId(cover)
        }
        return URLComponents(string: cover)?.queryItems?.first { $0.name == "id" }?.value
    }
}
