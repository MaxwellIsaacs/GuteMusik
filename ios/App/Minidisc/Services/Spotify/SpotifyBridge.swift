#if canImport(GuteMusikEngine)
import Foundation
import GuteMusikEngine
import OSLog

/// The one Rust Spotify client (`ios/GuteMusikEngine/src/spotify.rs`), shared by
/// `RustAudioEngine` for playback and `SpotifyService` for login and the Web API.
nonisolated final class SpotifyBridge: @unchecked Sendable {
    static let shared = SpotifyBridge()

    nonisolated private final class Listener: SpotifyListener, @unchecked Sendable {
        weak var owner: SpotifyBridge?
        func onState(state: EngineState) { owner?.forward(state: state) }
        func onTrackEnded(trackId: String) { owner?.forward(endOf: trackId) }
    }

    private let listener = Listener()
    private let lock = NSLock()
    private(set) var client: SpotifyClient?
    private(set) var startupError: String?
    private var stateHandler: (@Sendable (EngineState) -> Void)?
    private var storedLastPlaybackError: String?

    /// The last playback error librespot reported, for the player's error toast.
    var lastPlaybackError: String? { lock.withLock { storedLastPlaybackError } }
    private var endHandler: (@Sendable (String) -> Void)?

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        do {
            client = try SpotifyClient(listener: listener, dataDir: support.path)
        } catch {
            startupError = Self.message(error)
        }
        listener.owner = self
    }

    /// Playback callbacks; they arrive on a Rust thread.
    func setHandlers(state: @escaping @Sendable (EngineState) -> Void,
                     end: @escaping @Sendable (String) -> Void) {
        lock.withLock {
            stateHandler = state
            endHandler = end
        }
    }

    private func forward(state: EngineState) {
        if let error = state.error {
            Logger.spotify.error("playback error: \(error, privacy: .public)")
            lock.withLock { storedLastPlaybackError = error }
        }
        lock.withLock { stateHandler }?(state)
    }

    private func forward(endOf trackID: String) {
        lock.withLock { endHandler }?(trackID)
    }

    static func message(_ error: any Error) -> String {
        if case let .Failed(message)? = error as? EngineError { return message }
        return error.localizedDescription
    }
}
#endif
