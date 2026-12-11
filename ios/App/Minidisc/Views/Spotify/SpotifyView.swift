#if canImport(GuteMusikEngine)
import GuteMusikEngine
import SwiftUI

/// Spotify tab: connect, search, your saved tracks, and a small player.
struct SpotifyView: View {
    @Environment(\.appContainer) private var container
    @State private var spotify = SpotifyService.shared
    @State private var clientID = ""
    @State private var query = ""
    @State private var results: [SpotifyTrack] = []
    @State private var saved: [SpotifyTrack] = []
    @State private var signIn: SignInPage?
    @State private var loaded = false

    struct SignInPage: Identifiable {
        let step: SpotifyService.SignInStep
        let url: URL
        var id: String { url.absoluteString }
    }

    var body: some View {
        List {
            if !loaded {
                ProgressView().frame(maxWidth: .infinity)
            } else if !spotify.hasClientID {
                setupSection
            } else if !spotify.isSignedIn {
                connectSection
            } else {
                trackSection(title: query.isEmpty ? "Liked Songs" : "Results",
                             tracks: query.isEmpty ? saved : results)
                Section {
                    Button("Sign out of Spotify", role: .destructive) {
                        Task { await spotify.logout() }
                    }
                }
            }
            if let error = spotify.errorMessage {
                Section { Text(error).font(.footnote).foregroundStyle(.secondary) }
            }
        }
        .navigationTitle("Spotify")
        .searchable(text: $query, prompt: "Search Spotify")
        .task(id: query) {
            guard spotify.isSignedIn, !query.isEmpty else { results = []; return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            results = await spotify.search(query)
        }
        .task {
            await spotify.refresh()
            loaded = true
            if spotify.isSignedIn { saved = await spotify.savedTracks() }
        }
        .safeAreaInset(edge: .bottom) {
            if spotify.current != nil { SpotifyMiniPlayer(spotify: spotify).padding() }
        }
        .sheet(item: $signIn) { page in
            NavigationStack {
                SpotifySignInWebView(url: page.url, redirectURI: spotify.redirectURI) { redirect in
                    Task {
                        signIn = nil
                        await spotify.finishLogin(redirect: redirect)
                        if page.step == .api, spotify.nextSignIn == .stream {
                            await startSignIn()
                        } else if spotify.isSignedIn {
                            saved = await spotify.savedTracks()
                        }
                    }
                }
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle(page.step == .api ? "Spotify (1 of 2)" : "Spotify (2 of 2)")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { signIn = nil } }
                }
            }
        }
    }

    private var setupSection: some View {
        Section {
            TextField("Client ID", text: $clientID)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.body.monospaced())
            Button("Save") { Task { await spotify.setClientID(clientID) } }
                .disabled(clientID.trimmingCharacters(in: .whitespaces).count != 32)
        } header: {
            Text("Your Spotify app")
        } footer: {
            Text("Use the client ID from your GuteMusik desktop settings. Your Spotify app needs \(spotify.redirectURI) as a redirect URI.")
        }
    }

    private var connectSection: some View {
        Section {
            Button("Connect Spotify") { Task { await startSignIn() } }
        } footer: {
            Text("You sign in twice: once for your library and search, once for playback. Playback needs Spotify Premium.")
        }
    }

    private func trackSection(title: String, tracks: [SpotifyTrack]) -> some View {
        Section(title) {
            ForEach(tracks, id: \.uri) { track in
                Button {
                    Task { await spotify.play(track, in: tracks, pausing: container?.playerService) }
                } label: {
                    SpotifyTrackRow(track: track, isCurrent: spotify.current?.uri == track.uri)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func startSignIn() async {
        guard let step = spotify.nextSignIn, let url = await spotify.loginURL(for: step) else { return }
        signIn = SignInPage(step: step, url: url)
    }
}

private struct SpotifyTrackRow: View {
    let track: SpotifyTrack
    let isCurrent: Bool

    var body: some View {
        HStack(spacing: 12) {
            AsyncImage(url: track.artworkUrl.flatMap(URL.init(string:))) { image in
                image.resizable().scaledToFill()
            } placeholder: {
                Color.secondary.opacity(0.15)
            }
            .frame(width: 44, height: 44)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 2) {
                Text(track.title).lineLimit(1).foregroundStyle(isCurrent ? Color.minidiscAccent : .primary)
                Text("\(track.artist) · \(track.album)").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}

private struct SpotifyMiniPlayer: View {
    let spotify: SpotifyService

    var body: some View {
        if let track = spotify.current {
            VStack(spacing: 8) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(track.title).font(.headline).lineLimit(1)
                        Text(track.artist).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer()
                    if spotify.isLoading && !spotify.isPlaying {
                        ProgressView()
                    } else {
                        Button { spotify.togglePlay() } label: {
                            Image(systemName: spotify.isPlaying ? "pause.fill" : "play.fill").font(.title2)
                        }
                    }
                }
                ProgressView(value: min(spotify.position, max(spotify.duration, 1)), total: max(spotify.duration, 1))
            }
            .padding()
            .glassEffect(in: RoundedRectangle(cornerRadius: 20))
        }
    }
}
#endif
