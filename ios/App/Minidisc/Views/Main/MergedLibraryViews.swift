#if canImport(GuteMusikEngine)
import SwiftUI
import SwiftSonic

/// The Library tab's lists when Spotify is connected: your Navidrome server
/// and Spotify library merged and deduped by the shared Rust library, as on
/// desktop. Registered in `LibraryView`.
nonisolated enum MergedLibraryDestination: Hashable {
    case albums
    case artists
    case playlists
    case liked
    /// A Spotify-only artist: their albums and liked songs in your library.
    case artist(name: String, coverArtId: String?)
}

struct MergedLibraryDestinationView: View {
    let destination: MergedLibraryDestination

    var body: some View {
        switch destination {
        case .albums: MergedAlbumsView()
        case .artists: MergedArtistsView()
        case .playlists: MergedPlaylistsView()
        case .liked: MergedLikedView()
        case .artist(let name, let coverArtId): MergedArtistView(name: name, coverArtId: coverArtId)
        }
    }
}

// MARK: - Shared bits

nonisolated enum MergedSourceFilter: String, CaseIterable, Identifiable {
    case all, navidrome, spotify
    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: "All Sources"
        case .navidrome: "Server"
        case .spotify: "Spotify"
        }
    }

    func keeps(isSpotify: Bool, alternates: [LibSourceRef]?) -> Bool {
        let other = alternates?.map(\.source) ?? []
        switch self {
        case .all: return true
        case .navidrome: return !isSpotify || other.contains(.navidrome)
        case .spotify: return isSpotify || other.contains(.spotify)
        }
    }
}

nonisolated enum MergedText {
    static func matches(_ query: String, _ fields: String?...) -> Bool {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return true }
        return fields.contains { $0?.localizedStandardContains(q) == true }
    }

    static func bareSpotifyID(_ id: String) -> String {
        id.split(separator: ":").last.map(String.init) ?? id
    }
}

/// Which sources hold an item: one glyph each, monochrome like desktop.
struct MergedSourceBadge: View {
    let isSpotify: Bool
    let alternates: [LibSourceRef]?

    private var sources: [LibSource] {
        var out: [LibSource] = [isSpotify ? .spotify : .navidrome]
        for ref in alternates ?? [] where !out.contains(ref.source) { out.append(ref.source) }
        return out
    }

    var body: some View {
        HStack(spacing: 3) {
            ForEach(sources, id: \.self) { source in
                Image(systemName: source == .spotify ? "dot.radiowaves.left.and.right" : "server.rack")
            }
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .accessibilityLabel(sources.map { $0 == .spotify ? "Spotify" : "Server" }.joined(separator: ", "))
    }
}

private struct SourceFilterMenu: View {
    @Binding var filter: MergedSourceFilter

    var body: some View {
        Menu {
            Picker("Source", selection: $filter) {
                ForEach(MergedSourceFilter.allCases) { Text($0.label).tag($0) }
            }
        } label: {
            Image(systemName: filter == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
        }
    }
}

private struct SyncingOverlay: View {
    let isEmpty: Bool
    @State private var library = SharedLibrary.shared

    var body: some View {
        if isEmpty {
            if library.isSyncing {
                LoadingStateView()
            } else {
                EmptyStateView(systemImage: "music.note.house", title: "Nothing here yet")
            }
        }
    }
}

// MARK: - Albums

nonisolated enum MergedAlbumSort: String, CaseIterable, Identifiable {
    case library, title, artist, year
    var id: String { rawValue }

    var label: String {
        switch self {
        case .library: "Library Order"
        case .title: "Title"
        case .artist: "Artist"
        case .year: "Year"
        }
    }

    func sorted(_ albums: [LibAlbum]) -> [LibAlbum] {
        switch self {
        case .library: albums
        case .title: albums.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case .artist: albums.sorted {
            let c = $0.artist.localizedStandardCompare($1.artist)
            return c == .orderedSame ? ($0.year ?? "") < ($1.year ?? "") : c == .orderedAscending
        }
        case .year: albums.sorted { ($0.year ?? "") > ($1.year ?? "") }
        }
    }
}

struct MergedAlbumsView: View {
    @State private var library = SharedLibrary.shared
    @AppStorage("mergedLibrary.albums.source") private var filter = MergedSourceFilter.all
    @AppStorage("mergedLibrary.albums.sort") private var sort = MergedAlbumSort.library
    @State private var query = ""

    private var albums: [LibAlbum] {
        sort.sorted(library.library.albums.filter {
            filter.keeps(isSpotify: $0.isSpotify, alternates: $0.alternates)
                && MergedText.matches(query, $0.title, $0.artist)
        })
    }

    var body: some View {
        let albums = albums
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 180), spacing: MinidiscSpacing.m)],
                      spacing: MinidiscSpacing.l) {
                ForEach(albums, id: \.id) { MergedAlbumCell(album: $0) }
            }
            .padding(.horizontal, MinidiscSpacing.l)
            .padding(.vertical, MinidiscSpacing.m)
        }
        .overlay { SyncingOverlay(isEmpty: albums.isEmpty && query.isEmpty) }
        .navigationTitle("Albums")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Filter albums")
        .refreshable { await library.sync() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Picker("Sort", selection: $sort) {
                        ForEach(MergedAlbumSort.allCases) { Text($0.label).tag($0) }
                    }
                } label: {
                    Image(systemName: "arrow.up.arrow.down")
                }
            }
            ToolbarItem(placement: .topBarTrailing) { SourceFilterMenu(filter: $filter) }
        }
    }
}

struct MergedAlbumCell: View {
    let album: LibAlbum

    var body: some View {
        if let spotify = album.spotifySummary {
            NavigationLink(value: SpotifyDestination.album(id: spotify.id, name: spotify.name, coverArtId: spotify.coverArtId)) {
                card(coverArtId: spotify.coverArtId)
            }
            .buttonStyle(.plain)
        } else if let navidrome = album.navidromeAlbum {
            NavigationLink(value: HomeDestination.album(navidrome)) {
                card(coverArtId: navidrome.coverArt)
            }
            .buttonStyle(.plain)
        }
    }

    private func card(coverArtId: String?) -> some View {
        VStack(alignment: .leading, spacing: MinidiscSpacing.s) {
            GeometryReader { geo in
                CoverArtView(id: coverArtId ?? album.id, size: Int(geo.size.width * 2))
                    .frame(width: geo.size.width, height: geo.size.width)
                    .minidiscCoverStyle(cornerRadius: MinidiscCornerRadius.standard)
            }
            .aspectRatio(1, contentMode: .fit)
            HStack(alignment: .top, spacing: MinidiscSpacing.xs) {
                CoverCardMetadata(title: album.title, subtitle: album.artist)
                Spacer(minLength: 0)
                MergedSourceBadge(isSpotify: album.isSpotify, alternates: album.alternates)
                    .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Artists

struct MergedArtistsView: View {
    @State private var library = SharedLibrary.shared
    @AppStorage("mergedLibrary.artists.source") private var filter = MergedSourceFilter.all
    @State private var query = ""

    private var artists: [LibArtist] {
        library.library.artists
            .filter { filter.keeps(isSpotify: $0.isSpotify, alternates: $0.alternates) && MergedText.matches(query, $0.name) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        let artists = artists
        List(artists, id: \.id) { artist in
            MergedArtistLink(artist: artist) {
                HStack(spacing: MinidiscSpacing.m) {
                    CoverArtView(id: LibCover.artworkID(artist.cover, spotify: artist.isSpotify) ?? artist.id, size: 120)
                        .frame(width: 48, height: 48)
                        .clipShape(Circle())
                    VStack(alignment: .leading, spacing: 2) {
                        Text(artist.name).font(.minidiscCellTitle).lineLimit(1)
                        if artist.albumCount > 0 {
                            Text("\(artist.albumCount) albums").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                    MergedSourceBadge(isSpotify: artist.isSpotify, alternates: artist.alternates)
                }
            }
        }
        .listStyle(.plain)
        .overlay { SyncingOverlay(isEmpty: artists.isEmpty && query.isEmpty) }
        .navigationTitle("Artists")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Filter artists")
        .refreshable { await library.sync() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { SourceFilterMenu(filter: $filter) }
        }
    }
}

/// Your server's artist page when the server has them, else the merged one.
struct MergedArtistLink<Label: View>: View {
    let artist: LibArtist
    @ViewBuilder let label: () -> Label

    var body: some View {
        if let navidrome = artist.navidromeArtist {
            NavigationLink(value: HomeDestination.artist(navidrome), label: label)
        } else if let alt = artist.alternates?.first(where: { $0.source == .navidrome }) {
            NavigationLink(value: HomeDestination.artistById(id: alt.id, name: artist.name, coverArtId: nil), label: label)
        } else {
            NavigationLink(value: MergedLibraryDestination.artist(
                name: artist.name, coverArtId: LibCover.artworkID(artist.cover, spotify: true)), label: label)
        }
    }
}

/// A Spotify-only artist: what you have of theirs, from both sources.
struct MergedArtistView: View {
    let name: String
    let coverArtId: String?
    @Environment(\.appContainer) private var container
    @State private var library = SharedLibrary.shared

    private func isTheirs(_ artist: String) -> Bool {
        artist.split(separator: ",").contains {
            $0.trimmingCharacters(in: .whitespaces).localizedCaseInsensitiveCompare(name) == .orderedSame
        }
    }

    var body: some View {
        let albums = library.library.albums.filter { isTheirs($0.artist) }
        let songs = library.library.starredTracks.filter { isTheirs($0.artist) }.map(\.displayable)
        List {
            Section {
                VStack(spacing: MinidiscSpacing.m) {
                    if let coverArtId {
                        CoverArtView(id: coverArtId, size: 400, cornerRadius: 0)
                            .frame(width: 160, height: 160)
                            .clipShape(Circle())
                    }
                    Text(name).font(.title2.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            if !songs.isEmpty {
                Section("Liked Songs") {
                    ForEach(Array(songs.enumerated()), id: \.element.id) { index, song in
                        SongRow(song: song, index: index + 1, showCoverArt: true)
                            .contentShape(Rectangle())
                            .onTapGesture { play(songs, at: index) }
                    }
                }
            }
            if !albums.isEmpty {
                Section("Albums") {
                    ForEach(albums, id: \.id) { album in
                        MergedAlbumRow(album: album)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(name)
        .toolbarTitleDisplayMode(.inline)
    }

    private func play(_ songs: [DisplayableSong], at index: Int) {
        Task {
            await container?.toastService.perform {
                try await container?.playerService.play(tracks: songs, startIndex: index)
            }
        }
    }
}

struct MergedAlbumRow: View {
    let album: LibAlbum

    var body: some View {
        let row = HStack {
            SpotifyCollectionRow(title: album.title, subtitle: [album.artist, album.year].compactMap { $0 }.joined(separator: " · "),
                                 coverArtId: LibCover.artworkID(album.cover, spotify: album.isSpotify), systemImage: "square.stack")
            Spacer(minLength: 0)
            MergedSourceBadge(isSpotify: album.isSpotify, alternates: album.alternates)
        }
        if let spotify = album.spotifySummary {
            NavigationLink(value: SpotifyDestination.album(id: spotify.id, name: spotify.name, coverArtId: spotify.coverArtId)) { row }
        } else if let navidrome = album.navidromeAlbum {
            NavigationLink(value: HomeDestination.album(navidrome)) { row }
        }
    }
}

// MARK: - Playlists

struct MergedPlaylistsView: View {
    @State private var library = SharedLibrary.shared
    @AppStorage("mergedLibrary.playlists.source") private var filter = MergedSourceFilter.all
    @State private var query = ""
    @State private var showCreate = false

    private var playlists: [LibPlaylist] {
        library.library.playlists.filter {
            let spotify = (($0.source ?? ($0.id.hasPrefix("spotify:") ? .spotify : .navidrome)) == .spotify)
            return filter.keeps(isSpotify: spotify, alternates: nil) && MergedText.matches(query, $0.title)
        }
    }

    var body: some View {
        let playlists = playlists
        List {
            ForEach(playlists, id: \.id) { playlist in
                let spotify = (playlist.source ?? (playlist.id.hasPrefix("spotify:") ? .spotify : .navidrome)) == .spotify
                let cover = LibCover.artworkID(playlist.cover, spotify: spotify)
                let row = HStack {
                    SpotifyCollectionRow(title: playlist.title, subtitle: "\(playlist.count) songs",
                                         coverArtId: cover, systemImage: "music.note.list")
                    Spacer(minLength: 0)
                    MergedSourceBadge(isSpotify: spotify, alternates: nil)
                }
                if spotify {
                    NavigationLink(value: SpotifyDestination.playlist(
                        id: MergedText.bareSpotifyID(playlist.id), name: playlist.title, coverArtId: cover)) { row }
                } else {
                    NavigationLink(value: HomeDestination.playlistById(id: playlist.id, name: playlist.title, coverArtId: cover)) { row }
                }
            }
        }
        .listStyle(.plain)
        .overlay { SyncingOverlay(isEmpty: playlists.isEmpty && query.isEmpty) }
        .navigationTitle("Playlists")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Filter playlists")
        .refreshable { await library.sync() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("New Playlist", systemImage: "text.badge.plus") { showCreate = true }
            }
            ToolbarItem(placement: .topBarTrailing) { SourceFilterMenu(filter: $filter) }
        }
        .fullScreenCover(isPresented: $showCreate) { CreatePlaylistSheet() }
    }
}

// MARK: - Liked songs

struct MergedLikedView: View {
    @Environment(\.appContainer) private var container
    @State private var library = SharedLibrary.shared
    @AppStorage("mergedLibrary.liked.source") private var filter = MergedSourceFilter.all
    @State private var query = ""

    private var songs: [DisplayableSong] {
        library.library.starredTracks
            .filter { filter.keeps(isSpotify: $0.isSpotify, alternates: nil) && MergedText.matches(query, $0.title, $0.artist, $0.album) }
            .map(\.displayable)
    }

    var body: some View {
        let songs = songs
        List {
            if !songs.isEmpty {
                Section {
                    HStack(spacing: MinidiscSpacing.m) {
                        Button {
                            play(songs, at: 0, shuffled: false)
                        } label: {
                            Label("Play", systemImage: "play.fill").frame(maxWidth: .infinity).padding(.vertical, MinidiscSpacing.s)
                        }
                        Button {
                            play(songs, at: Int.random(in: 0..<songs.count), shuffled: true)
                        } label: {
                            Label("Shuffle", systemImage: "shuffle").frame(maxWidth: .infinity).padding(.vertical, MinidiscSpacing.s)
                        }
                    }
                    .buttonStyle(.bordered)
                    .tint(.minidiscAccent)
                    .listRowSeparator(.hidden)
                }
            }
            Section {
                ForEach(Array(songs.enumerated()), id: \.element.id) { index, song in
                    SongRow(song: song, index: index + 1, showCoverArt: true)
                        .contentShape(Rectangle())
                        .onTapGesture { play(songs, at: index, shuffled: false) }
                }
            }
        }
        .listStyle(.plain)
        .overlay { SyncingOverlay(isEmpty: songs.isEmpty && query.isEmpty) }
        .navigationTitle("Liked Songs")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Filter songs")
        .refreshable { await library.sync() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { SourceFilterMenu(filter: $filter) }
        }
    }

    private func play(_ songs: [DisplayableSong], at index: Int, shuffled: Bool) {
        guard songs.indices.contains(index) else { return }
        HapticFeedback.medium.trigger()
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
#endif
