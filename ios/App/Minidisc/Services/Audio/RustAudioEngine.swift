#if canImport(GuteMusikEngine)
import Foundation
import GuteMusikEngine

/// Plays through GuteMusik's Rust engine (rodio + symphonia, with its own EBU R128
/// loudness normalisation), the same engine the desktop app uses.
///
/// The engine plays one stream and keeps one preloaded URL in memory. It has no
/// crossfade decks, so transitions are sequential and `promotedPlayback` is always nil.
/// Custom request headers are not sent yet; Subsonic auth already travels in the URL.
///
/// `spotify:track:…` URLs (MediaSource.spotify) go to librespot through `SpotifyBridge`
/// instead; callbacks from whichever side is not playing the current track are ignored.
nonisolated final class RustAudioEngine: AudioEngine, @unchecked Sendable {
    nonisolated private final class Listener: EngineListener, @unchecked Sendable {
        weak var owner: RustAudioEngine?
        func onState(state: EngineState) { owner?.handle(state) }
        func onTrackChanged(trackId: String) {}
        func onTrackEnded(trackId: String) { owner?.handleEnd(trackID: trackId) }
    }

    nonisolated private struct Current {
        let token: AudioEnginePlaybackToken
        let trackID: String
        let isSpotify: Bool
    }

    private let lock = NSLock()
    private let listener = Listener()
    private var engine: GuteMusikEngine?
    private var startupError: (any Error)?
    private weak var storedDelegate: (any AudioEngineDelegate)?
    private var lastTokenValue: UInt64 = 0
    private var current: Current?
    private var reported: AudioEngineState = .stopped
    private var position: Double = 0
    private var engineDuration: Double = 0
    private var fallbackDuration: Double = 0
    private var storedVolume: Float = 1

    init() {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.path
        do {
            engine = try GuteMusikEngine(listener: listener, cacheDir: caches)
        } catch {
            startupError = error
        }
        listener.owner = self
        SpotifyBridge.shared.setHandlers(
            state: { [weak self] state in self?.handle(state, fromSpotify: true) },
            end: { [weak self] trackID in self?.handleEnd(trackID: trackID, fromSpotify: true) }
        )
    }

    private var spotify: SpotifyClient? { SpotifyBridge.shared.client }

    private static func isSpotify(_ url: URL) -> Bool { url.scheme == "spotify" }

    private var currentIsSpotify: Bool { lock.withLock { current?.isSpotify == true } }

    // MARK: AudioEngine

    var delegate: (any AudioEngineDelegate)? {
        get { lock.withLock { storedDelegate } }
        set { lock.withLock { storedDelegate = newValue } }
    }

    @discardableResult
    func play(trackID: String, url: URL, headers: [String: String]) -> AudioEnginePlaybackToken {
        let toSpotify = Self.isSpotify(url)
        let (token, duration, delegate, wasSpotify) = lock.withLock { () -> (AudioEnginePlaybackToken, Double, (any AudioEngineDelegate)?, Bool) in
            lastTokenValue += 1
            let token = AudioEnginePlaybackToken(rawValue: lastTokenValue)
            let wasSpotify = current?.isSpotify == true
            current = Current(token: token, trackID: trackID, isSpotify: toSpotify)
            reported = .buffering
            position = 0
            engineDuration = 0
            return (token, fallbackDuration, storedDelegate, wasSpotify)
        }
        delegate?.audioEngineDidChangeState(.buffering, playbackToken: token)

        if toSpotify {
            engine?.stop()
            guard let spotify else {
                fail(EngineError.Failed(message: SpotifyBridge.shared.startupError ?? "Spotify isn't available"), token: token)
                return token
            }
            spotify.setVolume(volume: volume)
            do {
                try spotify.play(trackId: trackID, uri: url.absoluteString, durationSecs: duration)
            } catch {
                fail(error, token: token)
            }
            return token
        }
        if wasSpotify { spotify?.stop() }

        guard let engine else {
            fail(startupError, token: token)
            return token
        }
        do {
            try engine.play(trackId: trackID, url: url.isFileURL ? url.path : url.absoluteString,
                            durationSecs: duration)
        } catch {
            fail(error, token: token)
        }
        return token
    }

    func pause() {
        if currentIsSpotify { spotify?.pause() } else { engine?.pause() }
    }

    func resume() {
        if currentIsSpotify { spotify?.resume() } else { engine?.resume() }
    }

    func stop() {
        let wasSpotify = lock.withLock { () -> Bool in
            let was = current?.isSpotify == true
            current = nil; reported = .stopped; position = 0
            return was
        }
        if wasSpotify { spotify?.stop() } else { engine?.stop() }
    }

    func resetAfterMediaServicesReset() {
        // The engine reopens its output stream on the next play.
        stop()
    }

    func seek(to seconds: Double) async -> Bool {
        guard let playing = lock.withLock({ self.current }) else { return false }
        if playing.isSpotify {
            guard let spotify else { return false }
            spotify.seek(positionSecs: seconds)
        } else {
            guard let engine else { return false }
            engine.seek(positionSecs: seconds)
        }
        lock.withLock { position = seconds }
        return true
    }

    var volume: Float {
        get { lock.withLock { storedVolume } }
        set {
            lock.withLock { storedVolume = newValue }
            engine?.setVolume(volume: newValue)
            spotify?.setVolume(volume: newValue)
        }
    }

    var progress: Double { lock.withLock { position } }

    var duration: Double {
        lock.withLock { engineDuration > 0 ? engineDuration : fallbackDuration }
    }

    var isSeekable: Bool { lock.withLock { current != nil } }
    var isReady: Bool { lock.withLock { current == nil } }

    /// The engine measures loudness itself (EBU R128), so server ReplayGain is not applied twice.
    func applyReplayGain(dB: Float) {}

    func preloadNext(trackID: String, url: URL, headers: [String: String],
                     crossfadeDuration: Double, replayGainDB: Float) {
        if Self.isSpotify(url) {
            spotify?.preload(uri: url.absoluteString)
            return
        }
        engine?.preload(url: url.isFileURL ? url.path : url.absoluteString)
    }

    /// The engine keeps at most one upcoming download and drops it on the next play.
    func cancelPreload() {}

    func setAirPlayActive(_ active: Bool) {}

    func setTrackDuration(_ seconds: Double) {
        lock.withLock { fallbackDuration = seconds }
    }

    // MARK: Engine callbacks (audio thread)

    private func handle(_ state: EngineState, fromSpotify: Bool = false) {
        let change: (AudioEngineState, AudioEnginePlaybackToken, (any AudioEngineDelegate)?)? = lock.withLock {
            guard let current, current.isSpotify == fromSpotify,
                  state.trackId == nil || state.trackId == current.trackID else { return nil }
            position = state.positionSecs
            if state.durationSecs > 0 { engineDuration = state.durationSecs }
            let next: AudioEngineState =
                state.error != nil ? .error
                : state.isLoading ? .buffering
                : state.isPlaying ? .playing
                : state.trackId == nil ? .stopped
                : .paused
            guard next != reported else { return nil }
            reported = next
            return (next, current.token, storedDelegate)
        }
        guard case let (next, token, delegate)? = change else { return }
        if next == .error {
            delegate?.audioEngineDidError(AudioEngineFailure(error: EngineError.Failed(message: state.error ?? "")),
                                          playbackToken: token)
        } else {
            delegate?.audioEngineDidChangeState(next, playbackToken: token)
        }
    }

    private func handleEnd(trackID: String, fromSpotify: Bool = false) {
        let end: (AudioEngineTrackEnd, (any AudioEngineDelegate)?)? = lock.withLock {
            guard let current, current.isSpotify == fromSpotify, current.trackID == trackID else { return nil }
            let end = AudioEngineTrackEnd(endedPlaybackToken: current.token,
                                          endedPosition: position,
                                          promotedPlayback: nil)
            self.current = nil
            reported = .stopped
            return (end, storedDelegate)
        }
        guard case let (transition, delegate)? = end else { return }
        delegate?.audioEngineDidReachEndOfTrack(transition)
    }

    private func fail(_ error: (any Error)?, token: AudioEnginePlaybackToken) {
        let delegate = lock.withLock { () -> (any AudioEngineDelegate)? in
            reported = .error
            return storedDelegate
        }
        delegate?.audioEngineDidError(AudioEngineFailure(error: error), playbackToken: token)
    }
}
#endif
