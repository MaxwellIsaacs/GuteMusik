import Foundation
import SwiftSonic

@Observable
@MainActor
final class SearchViewModel {
    /// Quiet period between the last keystroke and the actual server request.
    /// SearchView's `.task(id: query)` cancels the previous call on every change,
    /// so only the final query survives this delay.
    static let searchDebounce: Duration = .milliseconds(300)

    var searchResults: SearchResult3?
    var isSearching = false
    var searchError: UserFacingError?
    /// True only when neither the persistent catalogue index nor the server could answer,
    /// so the view falls back to downloaded tracks.
    var isOffline = false

    private(set) var playlists: [Playlist] = []
    private(set) var isLoadingPlaylists = false
    private(set) var playlistError: UserFacingError?
    private(set) var resultsQuery = ""
    private var requestedQuery = ""
    private var requestGeneration = 0
    private var playlistGeneration = 0

    /// The shared library's answer (Navidrome + Spotify, merged as on desktop):
    /// first from the cache as you type, then from both sources' remote search.
    private(set) var sharedResults = SharedSearchSummary()

    var matches: [LibrarySearchMatch] {
        let query = resultsQuery.isEmpty ? requestedQuery : resultsQuery
        let library = LibrarySearchRanking.matches(query: query, results: searchResults, playlists: playlists)
        return LibrarySearchRanking.mergingShared(sharedResults, into: library, query: query)
    }

    private let libraryService: any LibrarySearching
    private let playlistBrowser: (any PlaylistBrowsing)?
    private let serverState: ServerState
    private let debounce: Duration
    private let sharedSearch: SharedSearching?

    init(libraryService: any LibrarySearching, serverState: ServerState,
         playlistBrowser: (any PlaylistBrowsing)? = nil, debounce: Duration = SearchViewModel.searchDebounce,
         sharedSearch: SharedSearching? = nil) {
        self.libraryService = libraryService
        self.serverState = serverState
        self.playlistBrowser = playlistBrowser
        self.debounce = debounce
        self.sharedSearch = sharedSearch
    }

    func loadPlaylists() async {
        guard let playlistBrowser else { return }
        playlistGeneration += 1
        let generation = playlistGeneration
        isLoadingPlaylists = true
        defer { if generation == playlistGeneration { isLoadingPlaylists = false } }
        do {
            let values = try await playlistBrowser.playlists()
            try Task.checkCancellation()
            guard generation == playlistGeneration else { return }
            playlists = values
            playlistError = nil
        } catch {
            guard generation == playlistGeneration, !Self.isCancellation(error) else { return }
            playlistError = UserFacingError.from(error)
        }
    }

    func search(query: String) async {
        requestGeneration += 1
        let generation = requestGeneration
        defer { if generation == requestGeneration { isSearching = false } }
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        requestedQuery = trimmed
        guard !trimmed.isEmpty else {
            searchResults = nil
            sharedResults = SharedSearchSummary()
            searchError = nil
            isSearching = false
            isOffline = false
            resultsQuery = ""
            return
        }
        isOffline = false
        // Your own library answers at once, before the debounce and the network.
        if let sharedSearch { sharedResults = sharedSearch.local(trimmed) }
        do {
            try await Task.sleep(for: debounce)
            guard generation == requestGeneration else { return }
            // Spinner reflects the actual in-flight request, not the debounce wait.
            isSearching = true
            searchError = nil
            // The shared library's remote search alongside the server's; a source
            // failing there only leaves its results out.
            let remote = sharedSearch?.remote
            async let shared = Self.sharedRemote(remote, trimmed)
            let results = try await libraryService.search(trimmed)
            let sharedFound = await shared
            // Superseded between response and assignment — let the newer query win.
            try Task.checkCancellation()
            guard generation == requestGeneration else { return }
            searchResults = results
            if let sharedFound { sharedResults = sharedFound }
            resultsQuery = trimmed
        } catch where Self.isCancellation(error) {
        } catch {
            guard generation == requestGeneration else { return }
            if serverState.isOnline {
                searchError = UserFacingError.from(error)
            } else {
                searchResults = nil
                searchError = nil
                isOffline = true
                resultsQuery = trimmed
            }
        }
    }

    private nonisolated static func sharedRemote(_ search: (@Sendable (String) async -> SharedSearchSummary)?,
                                                 _ query: String) async -> SharedSearchSummary? {
        guard let search else { return nil }
        return await search(query)
    }

    /// True for task cancellation or a cancelled in-flight request — whether the
    /// URLError -999 surfaces raw or wrapped in `SwiftSonicError.network`.
    private static func isCancellation(_ error: any Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        if let sse = error as? SwiftSonicError, case .network(let urlError) = sse, urlError.code == .cancelled { return true }
        return false
    }
}

/// The shared library's search results in the shapes the search list shows.
nonisolated struct SharedSearchSummary: Sendable {
    var songs: [DisplayableSong] = []
    var navidromeAlbums: [AlbumID3] = []
    var spotifyAlbums: [SpotifyAlbumSummary] = []
    var navidromeArtists: [ArtistID3] = []
    /// Ids of everything you've liked or saved, in either source.
    var savedIDs: Set<String> = []

    init(songs: [DisplayableSong] = [], navidromeAlbums: [AlbumID3] = [], spotifyAlbums: [SpotifyAlbumSummary] = [],
         navidromeArtists: [ArtistID3] = [], savedIDs: Set<String> = []) {
        self.songs = songs
        self.navidromeAlbums = navidromeAlbums
        self.spotifyAlbums = spotifyAlbums
        self.navidromeArtists = navidromeArtists
        self.savedIDs = savedIDs
    }

    init(_ results: LibSearchResults, savedIDs: Set<String>) {
        self.init(songs: results.songs.map(\.displayable),
                  navidromeAlbums: results.albums.compactMap(\.navidromeAlbum),
                  spotifyAlbums: results.albums.compactMap(\.spotifySummary),
                  navidromeArtists: results.artists.compactMap(\.navidromeArtist),
                  savedIDs: savedIDs)
    }
}

/// Search over the shared library: `local` reads the cache (instant), `remote`
/// asks both sources.
nonisolated struct SharedSearching: Sendable {
    let local: @MainActor @Sendable (String) -> SharedSearchSummary
    let remote: @Sendable (String) async -> SharedSearchSummary
}
