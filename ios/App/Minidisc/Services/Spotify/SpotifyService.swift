#if canImport(GuteMusikEngine)
import AVFoundation
import Foundation
import GuteMusikEngine
import Observation

/// GuteMusik's Spotify side: sign-in, search and playback through librespot in the
/// Rust bridge. It plays beside the Navidrome player, so starting one pauses the other.
@Observable
@MainActor
final class SpotifyService {
    static let shared = SpotifyService()

    nonisolated private final class Listener: EngineListener, @unchecked Sendable {
        weak var owner: SpotifyService?
        func onState(state: EngineState) {
            Task { @MainActor [weak owner] in owner?.apply(state) }
        }
        func onTrackChanged(trackId: String) {}
        func onTrackEnded(trackId: String) {
            Task { @MainActor [weak owner] in owner?.trackEnded() }
        }
    }

    enum SignInStep: Equatable { case api, stream }

    private(set) var status: SpotifyStatus?
    private(set) var current: SpotifyTrack?
    private(set) var isPlaying = false
    private(set) var isLoading = false
    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    var errorMessage: String?
    /// Tracks in the order they were shown, so the next one plays when one ends.
    private var upNext: [SpotifyTrack] = []

    @ObservationIgnored private let listener = Listener()
    @ObservationIgnored private let client: SpotifyClient?

    var isSignedIn: Bool { status?.apiSignedIn == true && status?.streamSignedIn == true }
    var hasClientID: Bool { status?.clientId != nil }
    var redirectURI: String { client?.redirectUri() ?? "http://127.0.0.1:8898/login" }

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        client = try? SpotifyClient(listener: listener, dataDir: support.path)
        listener.owner = self
    }

    func refresh() async {
        guard let client else { return }
        do { status = try await client.status() } catch { errorMessage = error.localizedDescription }
    }

    func setClientID(_ id: String) async {
        guard let client else { return }
        do {
            try await client.setClientId(id: id)
            await refresh()
        } catch { errorMessage = error.localizedDescription }
    }

    /// The next sign-in still missing: the Web API first, then streaming.
    var nextSignIn: SignInStep? {
        guard let status else { return .api }
        if !status.apiSignedIn { return .api }
        if !status.streamSignedIn { return .stream }
        return nil
    }

    func loginURL(for step: SignInStep) async -> URL? {
        guard let client else { return nil }
        do {
            let s = try await client.loginUrl(kind: step == .api ? .api : .stream)
            return URL(string: s)
        } catch {
            errorMessage = error.localizedDescription
            return nil
        }
    }

    func finishLogin(redirect: URL) async {
        guard let client else { return }
        do {
            try await client.finishLogin(redirectUrl: redirect.absoluteString)
        } catch { errorMessage = error.localizedDescription }
        await refresh()
        if isSignedIn { Task { try? await client.warmUp() } }
    }

    func logout() async {
        stop()
        try? await client?.logout()
        await refresh()
    }

    func search(_ query: String) async -> [SpotifyTrack] {
        guard let client, !query.trimmingCharacters(in: .whitespaces).isEmpty else { return [] }
        do { return try await client.searchTracks(query: query, limit: 30) } catch {
            errorMessage = error.localizedDescription
            return []
        }
    }

    func savedTracks() async -> [SpotifyTrack] {
        guard let client else { return [] }
        do { return try await client.savedTracks(offset: 0, limit: 50) } catch {
            errorMessage = error.localizedDescription
            return []
        }
    }

    /// Plays `track`, then the ones after it in `list`.
    func play(_ track: SpotifyTrack, in list: [SpotifyTrack], pausing player: (any PlayerServiceProtocol)?) async {
        guard let client else { return }
        if let player { await player.pause() }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        try? AVAudioSession.sharedInstance().setActive(true)
        if let i = list.firstIndex(where: { $0.uri == track.uri }) {
            upNext = Array(list[(i + 1)...])
        } else {
            upNext = []
        }
        current = track
        duration = track.durationSecs
        position = 0
        isLoading = true
        errorMessage = nil
        do {
            try await client.play(trackId: track.uri, uri: track.uri, durationSecs: track.durationSecs)
            if let next = upNext.first { client.preload(uri: next.uri) }
        } catch {
            isLoading = false
            errorMessage = error.localizedDescription
        }
    }

    func togglePlay() {
        guard current != nil else { return }
        if isPlaying { client?.pause() } else { client?.resume() }
    }

    func pause() {
        if isPlaying { client?.pause() }
    }

    func stop() {
        client?.stop()
        current = nil
        upNext = []
        isPlaying = false
    }

    func seek(to seconds: Double) { client?.seek(positionSecs: seconds) }

    private func apply(_ state: EngineState) {
        guard state.trackId == current?.uri else { return }
        isPlaying = state.isPlaying
        isLoading = state.isLoading
        position = state.positionSecs
        if state.durationSecs > 0 { duration = state.durationSecs }
        if let error = state.error { errorMessage = error }
    }

    private func trackEnded() {
        guard !upNext.isEmpty else {
            isPlaying = false
            return
        }
        let next = upNext.removeFirst()
        Task { await play(next, in: [next] + upNext, pausing: nil) }
    }
}
#endif
