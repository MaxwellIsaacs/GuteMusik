#if canImport(GuteMusikEngine)
import Foundation
import GuteMusikEngine
import Observation
import OSLog

/// The desktop app's library, through the Rust engine (`LibraryClient`, from
/// src-tauri/crates/erggoed-library): cached Navidrome + Spotify snapshots,
/// merged and deduped exactly as on desktop, instant search over your own
/// library and a merged remote search.
@MainActor @Observable
final class SharedLibrary {
    static let shared = SharedLibrary()

    /// The merged library, from the cache at once and refreshed by `sync`.
    private(set) var library = LibLibrary()
    /// Ids of everything you've liked or saved, in either source.
    private(set) var savedIDs = Set<String>()
    private(set) var isSyncing = false

    @ObservationIgnored private let client: LibraryClient?
    @ObservationIgnored private var navidromeConnected = false
    @ObservationIgnored private var connectedServer: ServerConnection.Version?
    @ObservationIgnored private var lastSync: Date?

    // policy: shortest gap between automatic syncs when the app comes to the
    // foreground. Config policy: a full sync refetches both libraries (~3 s and
    // ~420 liked songs for Spotify on 2026-12-12), so not on every app switch.
    private static let autoSyncInterval: TimeInterval = 10 * 60

    nonisolated private final class Listener: LibraryListener, @unchecked Sendable {
        func onUpdated(source: String) {
            Task { @MainActor in SharedLibrary.shared.reload() }
        }
    }

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        if let spotify = SpotifyBridge.shared.client {
            do {
                client = try LibraryClient(dataDir: support.path, spotify: spotify, listener: Listener())
            } catch {
                Logger.library.error("shared library unavailable: \(SpotifyBridge.message(error), privacy: .public)")
                client = nil
            }
        } else {
            client = nil
        }
        reload()
    }

    private var useSpotify: Bool { SpotifyService.shared.isLoggedIn }

    /// Points the library at the active Navidrome server (once per connection),
    /// shows the cache, then refreshes both sources in the background.
    func start(serverService: any ServerServiceProtocol) async {
        guard let client else { return }
        var serverChanged = false
        if let connection = try? await serverService.activeConnection(), connection.version != connectedServer {
            serverChanged = true
            let url = connection.baseURL.absoluteString
            let user = connection.server.username
            let password = connection.credentials.password
            let ok = await Task.detached {
                do {
                    try client.subsonicConnect(url: url, username: user, password: password)
                    return true
                } catch {
                    Logger.library.error("navidrome connect failed: \(SpotifyBridge.message(error), privacy: .public)")
                    return false
                }
            }.value
            navidromeConnected = ok
            connectedServer = ok ? connection.version : nil
        }
        reload()
        if serverChanged || lastSync.map({ Date().timeIntervalSince($0) > Self.autoSyncInterval }) ?? true {
            await sync()
        }
    }

    /// Re-reads the merged library from the cache (no network).
    func reload() {
        guard let client else { return }
        let json = client.get(navidrome: navidromeConnected, spotify: useSpotify)
        guard let decoded = LibJSON.decode(LibLibrary.self, json) else { return }
        library = decoded
        savedIDs = decoded.savedIDs
    }

    /// Refreshes both sources from the network.
    func sync() async {
        guard let client, !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        lastSync = Date()
        let (nav, sp) = (navidromeConnected, useSpotify)
        let json = await Task.detached { client.sync(navidrome: nav, spotify: sp, scope: "all") }.value
        if let decoded = LibJSON.decode(LibLibrary.self, json) {
            library = decoded
            savedIDs = decoded.savedIDs
            for error in decoded.errors {
                Logger.library.error("library sync: \(error, privacy: .public)")
            }
        }
    }

    /// Spotify was connected or disconnected: drop its cache on logout, then
    /// re-read and refresh.
    func spotifyLoginChanged() {
        if !useSpotify { client?.spotifyForget() }
        reload()
        Task { await sync() }
    }

    /// Search over the cached library only: instant, no network.
    func searchLocal(_ query: String) -> LibSearchResults {
        guard let client else { return LibSearchResults() }
        let json = client.searchLocal(navidrome: navidromeConnected, spotify: useSpotify, query: query)
        return LibJSON.decode(LibSearchResults.self, json) ?? LibSearchResults()
    }

    /// Both sources' remote search, merged as on desktop, plus local hits.
    func search(_ query: String) async -> LibSearchResults {
        guard let client else { return LibSearchResults() }
        let (nav, sp) = (navidromeConnected, useSpotify)
        let json = await Task.detached { client.search(navidrome: nav, spotify: sp, query: query) }.value
        return LibJSON.decode(LibSearchResults.self, json) ?? LibSearchResults()
    }
}
#endif
