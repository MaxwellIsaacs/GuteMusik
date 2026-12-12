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

    /// Spotify's answer to the same query (empty when Spotify isn't connected).
    private(set) var spotifyResults = SpotifySearchSummary()

    var matches: [LibrarySearchMatch] {
        let query = resultsQuery.isEmpty ? requestedQuery : resultsQuery
        let library = LibrarySearchRanking.matches(query: query, results: searchResults, playlists: playlists)
        return LibrarySearchRanking.mergingSpotify(songs: spotifyResults.songs, albums: spotifyResults.albums,
                                                   into: library, query: query)
    }

    private let libraryService: any LibrarySearching
    private let playlistBrowser: (any PlaylistBrowsing)?
    private let serverState: ServerState
    private let debounce: Duration
    private let spotifySearch: SpotifySearching?

    init(libraryService: any LibrarySearching, serverState: ServerState,
         playlistBrowser: (any PlaylistBrowsing)? = nil, debounce: Duration = SearchViewModel.searchDebounce,
         spotifySearch: SpotifySearching? = nil) {
        self.libraryService = libraryService
        self.serverState = serverState
        self.playlistBrowser = playlistBrowser
        self.debounce = debounce
        self.spotifySearch = spotifySearch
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
            spotifyResults = SpotifySearchSummary()
            searchError = nil
            isSearching = false
            isOffline = false
            resultsQuery = ""
            return
        }
        isOffline = false
        do {
            try await Task.sleep(for: debounce)
            guard generation == requestGeneration else { return }
            // Spinner reflects the actual in-flight request, not the debounce wait.
            isSearching = true
            searchError = nil
            // Both sources at once; Spotify failing only leaves its results out.
            let spotifySearch = self.spotifySearch
            async let spotify = Self.spotifyResults(spotifySearch, trimmed)
            let results = try await libraryService.search(trimmed)
            let spotifyFound = await spotify
            // Superseded between response and assignment — let the newer query win.
            try Task.checkCancellation()
            guard generation == requestGeneration else { return }
            searchResults = results
            spotifyResults = spotifyFound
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

    private nonisolated static func spotifyResults(_ search: SpotifySearching?, _ query: String) async -> SpotifySearchSummary {
        guard let search else { return SpotifySearchSummary() }
        return (try? await search(query)) ?? SpotifySearchSummary()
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

/// Spotify search results in the shapes the search list shows.
nonisolated struct SpotifySearchSummary: Sendable {
    var songs: [DisplayableSong] = []
    var albums: [SpotifyAlbumSummary] = []
}

typealias SpotifySearching = @Sendable (String) async throws -> SpotifySearchSummary
