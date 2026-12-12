#if canImport(GuteMusikEngine)
import AuthenticationServices
import Foundation
import GuteMusikEngine
import Observation
import OSLog
import UIKit

/// Spotify as a second source next to the Subsonic server: login, library and search
/// through the Web API, playback through librespot (see `SpotifyBridge`).
/// Tracks become `DisplayableSong`s with `spotifyURI` set, so the normal player,
/// queue, mini-player and lock screen drive them.
@MainActor @Observable
final class SpotifyService {
    static let shared = SpotifyService()

    private(set) var isLoggedIn = false
    private(set) var isLoggingIn = false
    var lastError: String?

    var isAvailable: Bool { SpotifyBridge.shared.client != nil }
    var unavailableReason: String? { SpotifyBridge.shared.startupError }

    @ObservationIgnored private let anchor = AuthAnchor()

    // policy: largest list loaded in one go (liked songs, playlists). Config policy for
    // a phone list, not a Spotify limit.
    nonisolated static let maxItems = 2000
    // policy: Web API pages fetched at once for one list. Config policy: enough to
    // hide cellular round trips, few enough to stay clear of Spotify's rate limit
    // (429s are retried in the engine).
    nonisolated static let pageConcurrency = 6
    // Same as the desktop app's search (services/library/spotifySource.ts).
    nonisolated static let searchLimit = 10

    private init() {
        isLoggedIn = SpotifyBridge.shared.client?.isLoggedIn() ?? false
        if isLoggedIn { SpotifyBridge.shared.client?.warmUp() }
    }

    /// The app came back to the foreground: reopen the playback session that iOS
    /// dropped while the app was suspended (no-op while something is playing).
    func refreshPlaybackSession() {
        if isLoggedIn { SpotifyBridge.shared.client?.refreshSession() }
    }

    // MARK: Login

    /// Two consents, as on desktop: the library app, then librespot's playback id.
    func login() async {
        guard let client = SpotifyBridge.shared.client, !isLoggingIn else { return }
        isLoggingIn = true
        lastError = nil
        defer {
            isLoggingIn = false
            isLoggedIn = client.isLoggedIn()
            if isLoggedIn { client.warmUp() }
        }
        do {
            for step in [SpotifyLogin.library, .playback] where !client.hasLogin(which: step) || step == .library {
                try await runLogin(step, client: client)
            }
        } catch {
            let message = SpotifyBridge.message(error)
            if message != "Spotify login cancelled" { lastError = message }
            Logger.spotify.error("login failed: \(message, privacy: .public)")
        }
    }

    private func runLogin(_ step: SpotifyLogin, client: SpotifyClient) async throws {
        let urlString = try client.beginLogin(which: step)
        guard let url = URL(string: urlString) else { throw EngineError.Failed(message: "Bad Spotify login URL") }
        let done = LoginFlag()
        // Spotify redirects to http://127.0.0.1:8898/login, which the Rust side listens on
        // while this sheet is up. Nothing matches a callback scheme, so the sheet is closed
        // from here once the code has arrived; closing it any other way cancels the login.
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: nil) { _, _ in
            Task { @MainActor in
                if !done.value { client.cancelLogin() }
            }
        }
        session.presentationContextProvider = anchor
        session.prefersEphemeralWebBrowserSession = false
        guard session.start() else {
            client.cancelLogin()
            throw EngineError.Failed(message: "Couldn't open the Spotify login")
        }
        defer {
            done.value = true
            session.cancel()
        }
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, any Error>) in
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    try client.finishLogin()
                    cont.resume()
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    func logout() {
        SpotifyBridge.shared.client?.logout()
        SpotifyListCache.shared.removeAll()
        isLoggedIn = false
    }

    // MARK: Web API

    private nonisolated func call(_ path: String) async throws -> Data {
        guard let client = SpotifyBridge.shared.client else {
            throw EngineError.Failed(message: SpotifyBridge.shared.startupError ?? "Spotify isn't available")
        }
        return try await withCheckedThrowingContinuation { cont in
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    cont.resume(returning: Data(try client.api(path: path, method: nil, body: nil).utf8))
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    private nonisolated func get<T: Decodable & Sendable>(_ path: String, as type: T.Type = T.self) async throws -> T {
        let data = try await call(path)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }

    /// Every page of a paged list, up to `maxItems`. The first page gives `total`;
    /// the rest are fetched by offset, `pageConcurrency` at a time, and stitched
    /// back in order. Following `next` one page at a time cost a round trip per
    /// 50 items, many seconds for a big library on cellular.
    private nonisolated func all<T: Decodable & Sendable>(_ path: String, as type: T.Type = T.self) async throws -> [T] {
        let first: SpotifyPage<T> = try await get(path)
        var items = first.items.compactMap { $0 }
        let pageSize = max(first.limit ?? first.items.count, 1)
        guard first.next != nil, let total = first.total else { return items }
        let offsets = Array(stride(from: pageSize, to: min(total, Self.maxItems), by: pageSize))
        guard !offsets.isEmpty else { return items }
        let base = first.next ?? path
        var pages = [Int: [T]]()
        try await withThrowingTaskGroup(of: (Int, [T]).self) { group in
            var nextIndex = 0
            while nextIndex < offsets.count || !group.isEmpty {
                while nextIndex < offsets.count, nextIndex - pages.count < Self.pageConcurrency {
                    let offset = offsets[nextIndex]
                    let url = Self.url(base, offset: offset, limit: pageSize)
                    nextIndex += 1
                    group.addTask {
                        let page: SpotifyPage<T> = try await self.get(url)
                        return (offset, page.items.compactMap { $0 })
                    }
                }
                guard let (offset, pageItems) = try await group.next() else { break }
                pages[offset] = pageItems
            }
        }
        for offset in offsets { items += pages[offset] ?? [] }
        return Array(items.prefix(Self.maxItems))
    }

    /// `url` (a path or a full `next` link) with its offset and limit replaced.
    nonisolated static func url(_ url: String, offset: Int, limit: Int) -> String {
        let full = url.hasPrefix("http") ? url : "https://api.spotify.com/v1\(url)"
        guard var parts = URLComponents(string: full) else { return url }
        var query = (parts.queryItems ?? []).filter { $0.name != "offset" && $0.name != "limit" }
        query += [URLQueryItem(name: "offset", value: String(offset)), URLQueryItem(name: "limit", value: String(limit))]
        parts.queryItems = query
        return parts.string ?? url
    }

    nonisolated func likedSongs() async throws -> [DisplayableSong] {
        try await all("/me/tracks?limit=50", as: SpotifySavedTrack.self).compactMap { $0.track?.displayable() }
    }

    nonisolated func playlists() async throws -> [SpotifyPlaylist] {
        try await all("/me/playlists?limit=50")
    }

    nonisolated func playlistSongs(id: String) async throws -> [DisplayableSong] {
        let entries: [SpotifyPlaylistEntry] = try await all("/playlists/\(id)/items?limit=50")
        return entries.filter { $0.isLocal != true }.compactMap { ($0.item ?? $0.track)?.displayable() }
    }

    nonisolated func savedAlbums() async throws -> [SpotifyAlbum] {
        try await all("/me/albums?limit=50", as: SpotifySavedAlbum.self).compactMap(\.album)
    }

    nonisolated func albumSongs(id: String) async throws -> [DisplayableSong] {
        let album: SpotifyAlbum = try await get("/albums/\(id)")
        var tracks = album.tracks?.items.compactMap { $0 } ?? []
        if let next = album.tracks?.next {
            tracks += try await all(next, as: SpotifyTrack.self)
        }
        return tracks.compactMap { $0.displayable(album: album) }
    }

    /// `search` for the library search screen; empty when Spotify isn't connected.
    nonisolated func searchSummary(_ query: String) async throws -> SpotifySearchSummary {
        guard SpotifyBridge.shared.client?.isLoggedIn() == true else { return SpotifySearchSummary() }
        let found = try await search(query)
        return SpotifySearchSummary(
            songs: found.songs,
            albums: found.albums.compactMap { album in
                guard let name = album.name else { return nil }
                return SpotifyAlbumSummary(id: album.id, name: name, artist: album.artistLine, coverArtId: album.coverArtId)
            }
        )
    }

    nonisolated func search(_ query: String) async throws -> SpotifySearchResults {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return SpotifySearchResults() }
        let encoded = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=#"))) ?? q
        let raw: SpotifySearchResponse = try await get("/search?q=\(encoded)&type=track,album&limit=\(Self.searchLimit)")
        return SpotifySearchResults(
            songs: raw.tracks?.items.compactMap { $0?.displayable() } ?? [],
            albums: raw.albums?.items.compactMap { $0 } ?? []
        )
    }
}

/// Last loaded Spotify lists, kept for the app's lifetime so reopening a page
/// shows it at once while a fresh copy loads behind it.
nonisolated final class SpotifyListCache: @unchecked Sendable {
    static let shared = SpotifyListCache()
    private let lock = NSLock()
    private var values: [String: any Sendable] = [:]

    func value<T: Sendable>(_ key: String, as type: T.Type = T.self) -> T? {
        lock.withLock { values[key] as? T }
    }

    func store<T: Sendable>(_ value: T, for key: String) {
        lock.withLock { values[key] = value }
    }

    func removeAll() {
        lock.withLock { values.removeAll() }
    }
}

/// Set once the login code arrived, so closing the sheet afterwards doesn't cancel.
@MainActor private final class LoginFlag {
    var value = false
}

private final class AuthAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first?.windows.first {
                return window
            }
            // Sign-in only starts from a visible screen, so a scene always exists here.
            guard let scene = scenes.first else { fatalError("Spotify sign-in needs a window scene") }
            return ASPresentationAnchor(windowScene: scene)
        }
    }
}

extension Logger {
    nonisolated static let spotify = Logger(subsystem: "app.minidisc.spotify", category: "Spotify")
}

// MARK: - Web API models

nonisolated struct SpotifyPage<T: Decodable & Sendable>: Decodable, Sendable {
    let items: [T?]
    let next: String?
    let total: Int?
    let limit: Int?
}

nonisolated struct SpotifyImage: Decodable, Sendable, Hashable {
    let url: String
    let width: Int?
}

nonisolated struct SpotifyNamed: Decodable, Sendable, Hashable {
    let id: String?
    let name: String?
}

/// Album as embedded in a track (no track list).
nonisolated struct SpotifyAlbumRef: Decodable, Sendable, Hashable {
    let id: String?
    let name: String?
    let images: [SpotifyImage]?
}

nonisolated struct SpotifyTrack: Decodable, Sendable {
    let id: String?
    let uri: String?
    let name: String?
    let type: String?
    let durationMs: Int?
    let artists: [SpotifyNamed]?
    let album: SpotifyAlbumRef?
    let trackNumber: Int?
    let discNumber: Int?
    let isLocal: Bool?

    func displayable(album fallback: SpotifyAlbum? = nil) -> DisplayableSong? {
        guard type == nil || type == "track", isLocal != true,
              let uri, uri.hasPrefix("spotify:track:"), let name else { return nil }
        let albumName = album?.name ?? fallback?.name
        let images = album?.images ?? fallback?.images
        return DisplayableSong(
            id: uri,
            title: name,
            artist: artists?.compactMap(\.name).joined(separator: ", "),
            albumId: nil,
            albumName: albumName,
            artistId: nil,
            genre: nil,
            duration: Double(durationMs ?? 0) / 1000,
            discNumber: discNumber,
            trackNumber: trackNumber,
            isDownloaded: false,
            coverArtId: SpotifyImage.best(images).map(SpotifyArtwork.coverArtId),
            audioFormat: "Spotify",
            replayGainTrackGain: nil,
            replayGainTrackPeak: nil,
            replayGainAlbumGain: nil,
            replayGainAlbumPeak: nil,
            replayGainBaseGain: nil,
            replayGainFallbackGain: nil,
            spotifyURI: uri
        )
    }
}

extension SpotifyImage {
    /// The 640 px cover when there is one (Spotify lists them largest first).
    nonisolated static func best(_ images: [SpotifyImage]?) -> String? {
        guard let images, !images.isEmpty else { return nil }
        return (images.first { ($0.width ?? 0) <= 640 } ?? images[0]).url
    }
}

nonisolated struct SpotifySavedTrack: Decodable, Sendable {
    let track: SpotifyTrack?
}

nonisolated struct SpotifyPlaylistEntry: Decodable, Sendable {
    let isLocal: Bool?
    /// Newer API field; `track` is the older one.
    let item: SpotifyTrack?
    let track: SpotifyTrack?
}

nonisolated struct SpotifyOwner: Decodable, Sendable, Hashable {
    let displayName: String?
}

nonisolated struct SpotifyPlaylist: Decodable, Sendable, Hashable, Identifiable {
    let id: String
    let name: String?
    let images: [SpotifyImage]?
    let owner: SpotifyOwner?

    var coverArtId: String? { SpotifyImage.best(images).map(SpotifyArtwork.coverArtId) }
}

nonisolated struct SpotifyAlbum: Decodable, Sendable, Hashable, Identifiable {
    let id: String
    let name: String?
    let images: [SpotifyImage]?
    let artists: [SpotifyNamed]?
    let tracks: SpotifyTrackPage?

    var coverArtId: String? { SpotifyImage.best(images).map(SpotifyArtwork.coverArtId) }
    var artistLine: String { artists?.compactMap(\.name).joined(separator: ", ") ?? "" }

    static func == (lhs: SpotifyAlbum, rhs: SpotifyAlbum) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// An album's own track page (kept separate so `SpotifyAlbum` isn't recursive).
nonisolated struct SpotifyTrackPage: Decodable, Sendable {
    let items: [SpotifyTrack?]
    let next: String?
}

nonisolated struct SpotifySavedAlbum: Decodable, Sendable {
    let album: SpotifyAlbum?
}

nonisolated struct SpotifySearchResponse: Decodable, Sendable {
    let tracks: SpotifyPage<SpotifyTrack>?
    let albums: SpotifyPage<SpotifyAlbum>?
}

nonisolated struct SpotifySearchResults: Sendable {
    var songs: [DisplayableSong] = []
    var albums: [SpotifyAlbum] = []
}
#endif
