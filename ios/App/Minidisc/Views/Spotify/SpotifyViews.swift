#if canImport(GuteMusikEngine)
import OSLog
import SwiftUI

/// Navigation inside the Spotify section of Library (registered in `LibraryView`).
nonisolated enum SpotifyDestination: Hashable {
    case home
    case liked
    case playlist(id: String, name: String, coverArtId: String?)
    case album(id: String, name: String, coverArtId: String?)
}

struct SpotifyDestinationView: View {
    let destination: SpotifyDestination

    var body: some View {
        switch destination {
        case .home:
            SpotifyHomeView()
        case .liked:
            SpotifyTracksView(title: "Liked Songs", coverArtId: nil, systemImage: "heart.fill", cacheKey: "liked") {
                try await SpotifyService.shared.likedSongs()
            }
        case .playlist(let id, let name, let coverArtId):
            SpotifyTracksView(title: name, coverArtId: coverArtId, systemImage: "music.note.list", cacheKey: "playlist.\(id)") {
                try await SpotifyService.shared.playlistSongs(id: id)
            }
        case .album(let id, let name, let coverArtId):
            SpotifyTracksView(title: name, coverArtId: coverArtId, systemImage: "square.stack", cacheKey: "album.\(id)") {
                try await SpotifyService.shared.albumSongs(id: id)
            }
        }
    }
}

// MARK: - Home

struct SpotifyHomeView: View {
    @Environment(\.appContainer) private var container
    @State private var spotify = SpotifyService.shared
    @State private var playlists: [SpotifyPlaylist] = []
    @State private var albums: [SpotifyAlbum] = []
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var query = ""
    @State private var results = SpotifySearchResults()
    @State private var isSearching = false

    var body: some View {
        Group {
            if !spotify.isAvailable {
                EmptyStateView(
                    systemImage: "exclamationmark.triangle",
                    title: "Spotify isn't available",
                    subtitle: LocalizedStringKey(spotify.unavailableReason ?? "")
                )
            } else if !spotify.isLoggedIn {
                connect
            } else {
                library
            }
        }
        .minidiscContentWidth()
        .navigationTitle("Spotify")
        .toolbarTitleDisplayMode(.inline)
    }

    private var connect: some View {
        VStack(spacing: MinidiscSpacing.l) {
            Image(systemName: "dot.radiowaves.left.and.right")
                .font(.system(size: 44, weight: .semibold))
                .foregroundStyle(Color.minidiscAccent)
            Text("Connect Spotify")
                .font(.title2.weight(.semibold))
            Text("Play your Spotify library next to your own server. Needs Spotify Premium. You'll approve two screens: your library, then playback.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, MinidiscSpacing.xl)
            Button {
                Task { await spotify.login() }
            } label: {
                if spotify.isLoggingIn {
                    ProgressView().frame(maxWidth: 220)
                } else {
                    Text("Connect").frame(maxWidth: 220)
                }
            }
            .buttonStyle(.borderedProminent)
            .tint(.minidiscAccent)
            .disabled(spotify.isLoggingIn)
            if let error = spotify.lastError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, MinidiscSpacing.xl)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var library: some View {
        List {
            if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                searchResults
            } else {
                Section {
                    NavigationLink(value: SpotifyDestination.liked) {
                        SpotifyCollectionRow(title: "Liked Songs", subtitle: nil, coverArtId: nil, systemImage: "heart.fill")
                    }
                }
                if let loadError, playlists.isEmpty, albums.isEmpty {
                    Section {
                        Text(loadError).font(.footnote).foregroundStyle(.secondary)
                        Button("Retry") { Task { await load() } }
                    }
                }
                if !playlists.isEmpty {
                    Section("Playlists") {
                        ForEach(playlists) { p in
                            NavigationLink(value: SpotifyDestination.playlist(id: p.id, name: p.name ?? "Playlist", coverArtId: p.coverArtId)) {
                                SpotifyCollectionRow(title: p.name ?? "Playlist", subtitle: p.owner?.displayName,
                                                     coverArtId: p.coverArtId, systemImage: "music.note.list")
                            }
                        }
                    }
                }
                if !albums.isEmpty {
                    Section("Albums") {
                        albumRows(albums)
                    }
                }
                if isLoading && playlists.isEmpty && albums.isEmpty {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .listStyle(.insetGrouped)
        .searchable(text: $query, prompt: "Search Spotify")
        .task { await load() }
        .refreshable { await load() }
        .task(id: query) { await search() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Disconnect Spotify", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        spotify.logout()
                        playlists = []
                        albums = []
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
            }
        }
    }

    @ViewBuilder
    private var searchResults: some View {
        if !results.songs.isEmpty {
            Section("Songs") {
                ForEach(Array(results.songs.enumerated()), id: \.element.id) { index, song in
                    SongRow(song: song, index: index + 1, showCoverArt: true)
                        .contentShape(Rectangle())
                        .onTapGesture { play(results.songs, at: index) }
                }
            }
        }
        if !results.albums.isEmpty {
            Section("Albums") {
                albumRows(results.albums)
            }
        }
        if isSearching && results.songs.isEmpty && results.albums.isEmpty {
            ProgressView().frame(maxWidth: .infinity)
        }
    }

    private func albumRows(_ albums: [SpotifyAlbum]) -> some View {
        ForEach(albums) { a in
            NavigationLink(value: SpotifyDestination.album(id: a.id, name: a.name ?? "Album", coverArtId: a.coverArtId)) {
                SpotifyCollectionRow(title: a.name ?? "Album", subtitle: a.artistLine,
                                     coverArtId: a.coverArtId, systemImage: "square.stack")
            }
        }
    }

    private func load() async {
        let cache = SpotifyListCache.shared
        if playlists.isEmpty, albums.isEmpty,
           let p = cache.value("home.playlists", as: [SpotifyPlaylist].self),
           let a = cache.value("home.albums", as: [SpotifyAlbum].self) {
            (playlists, albums) = (p, a)
        }
        isLoading = true
        defer { isLoading = false }
        do {
            async let p = spotify.playlists()
            async let a = spotify.savedAlbums()
            (playlists, albums) = try await (p, a)
            cache.store(playlists, for: "home.playlists")
            cache.store(albums, for: "home.albums")
            loadError = nil
        } catch {
            loadError = SpotifyBridge.message(error)
            Logger.spotify.error("library load failed: \(SpotifyBridge.message(error), privacy: .public)")
        }
    }

    private func search() async {
        let q = query
        guard !q.trimmingCharacters(in: .whitespaces).isEmpty else {
            results = SpotifySearchResults()
            return
        }
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        isSearching = true
        defer { isSearching = false }
        do {
            let found = try await spotify.search(q)
            guard !Task.isCancelled, q == query else { return }
            results = found
        } catch {
            Logger.spotify.error("search failed: \(SpotifyBridge.message(error), privacy: .public)")
        }
    }

    private func play(_ songs: [DisplayableSong], at index: Int) {
        Task {
            await container?.toastService.perform {
                try await container?.playerService.play(tracks: songs, startIndex: index)
            }
        }
    }
}

// MARK: - Track lists

struct SpotifyTracksView: View {
    let title: String
    let coverArtId: String?
    let systemImage: String
    /// Key for `SpotifyListCache`, so a reopened list shows at once.
    let cacheKey: String
    let load: @Sendable () async throws -> [DisplayableSong]

    @Environment(\.appContainer) private var container
    @State private var songs: [DisplayableSong] = []
    @State private var isLoading = true
    @State private var error: String?

    var body: some View {
        Group {
            if isLoading && songs.isEmpty {
                LoadingStateView()
            } else if let error, songs.isEmpty {
                EmptyStateView(
                    systemImage: "exclamationmark.triangle",
                    title: "Couldn't load from Spotify",
                    subtitle: LocalizedStringKey(error),
                    action: .init(label: "Retry") { Task { await reload() } }
                )
            } else if songs.isEmpty {
                EmptyStateView(systemImage: systemImage, title: "Nothing here yet")
            } else {
                list
            }
        }
        .minidiscContentWidth()
        .navigationTitle(title)
        .toolbarTitleDisplayMode(.inline)
        .task {
            if songs.isEmpty, let cached = SpotifyListCache.shared.value(cacheKey, as: [DisplayableSong].self) {
                songs = cached
            }
            await reload()
        }
    }

    private var list: some View {
        List {
            Section {
                VStack(spacing: MinidiscSpacing.m) {
                    if let coverArtId {
                        CoverArtView(id: coverArtId, size: 600, tier: .hero, cornerRadius: MinidiscCornerRadius.standard)
                            .frame(width: 220, height: 220)
                            .clipShape(RoundedRectangle(cornerRadius: MinidiscCornerRadius.standard, style: .continuous))
                    }
                    Text(title).font(.title3.weight(.semibold)).multilineTextAlignment(.center)
                    Text("\(songs.count) songs").font(.subheadline).foregroundStyle(.secondary)
                    HStack(spacing: MinidiscSpacing.m) {
                        Button {
                            play(at: 0, shuffled: false)
                        } label: {
                            Label("Play", systemImage: "play.fill").frame(maxWidth: .infinity).padding(.vertical, MinidiscSpacing.s)
                        }
                        Button {
                            play(at: Int.random(in: 0..<songs.count), shuffled: true)
                        } label: {
                            Label("Shuffle", systemImage: "shuffle").frame(maxWidth: .infinity).padding(.vertical, MinidiscSpacing.s)
                        }
                    }
                    .buttonStyle(.bordered)
                    .tint(.minidiscAccent)
                }
                .frame(maxWidth: .infinity)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            Section {
                ForEach(Array(songs.enumerated()), id: \.offset) { index, song in
                    SongRow(song: song, index: index + 1, showCoverArt: true)
                        .contentShape(Rectangle())
                        .onTapGesture { play(at: index, shuffled: false) }
                }
            }
        }
        .listStyle(.plain)
        .refreshable { await reload() }
    }

    private func reload() async {
        isLoading = true
        defer { isLoading = false }
        do {
            songs = try await load()
            SpotifyListCache.shared.store(songs, for: cacheKey)
            error = nil
        } catch {
            self.error = SpotifyBridge.message(error)
        }
    }

    private func play(at index: Int, shuffled: Bool) {
        guard songs.indices.contains(index) else { return }
        HapticFeedback.medium.trigger()
        let songs = songs
        Task {
            await container?.toastService.perform {
                try await container?.playerService.play(tracks: songs, startIndex: index)
            }
            if shuffled, container?.playerState.isShuffled != true {
                await container?.playerService.toggleShuffle()
            }
        }
    }
}

struct SpotifyCollectionRow: View {
    let title: String
    let subtitle: String?
    let coverArtId: String?
    let systemImage: String

    var body: some View {
        HStack(spacing: MinidiscSpacing.m) {
            Group {
                if let coverArtId {
                    CoverArtView(id: coverArtId, size: 160, cornerRadius: 6)
                } else {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(Color.minidiscAccent)
                        .overlay(Image(systemName: systemImage).foregroundStyle(.white).font(.title3))
                }
            }
            .frame(width: 52, height: 52)
            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.minidiscCellTitle).lineLimit(1)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
    }
}
#endif
