#if canImport(GuteMusikEngine)
import Foundation
import GuteMusikEngine

/// Plays through GuteMusik's Rust engine (rodio + symphonia, with its own EBU R128
/// loudness normalisation), the same engine the desktop app uses.
///
/// The engine plays one stream and keeps one preloaded URL in memory. It has no
/// crossfade decks, so transitions are sequential and `promotedPlayback` is always nil.
/// Custom request headers are not sent yet; Subsonic auth already travels in the URL.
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
    }

    // MARK: AudioEngine

    var delegate: (any AudioEngineDelegate)? {
        get { lock.withLock { storedDelegate } }
        set { lock.withLock { storedDelegate = newValue } }
    }

    @discardableResult
    func play(trackID: String, url: URL, headers: [String: String]) -> AudioEnginePlaybackToken {
        let (token, duration, delegate) = lock.withLock { () -> (AudioEnginePlaybackToken, Double, (any AudioEngineDelegate)?) in
            lastTokenValue += 1
            let token = AudioEnginePlaybackToken(rawValue: lastTokenValue)
            current = Current(token: token, trackID: trackID)
            reported = .buffering
            position = 0
            engineDuration = 0
            return (token, fallbackDuration, storedDelegate)
        }
        delegate?.audioEngineDidChangeState(.buffering, playbackToken: token)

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

    func pause() { engine?.pause() }
    func resume() { engine?.resume() }

    func stop() {
        lock.withLock { current = nil; reported = .stopped; position = 0 }
        engine?.stop()
    }

    func resetAfterMediaServicesReset() {
        // The engine reopens its output stream on the next play.
        stop()
    }

    func seek(to seconds: Double) async -> Bool {
        guard let engine, lock.withLock({ current != nil }) else { return false }
        engine.seek(positionSecs: seconds)
        lock.withLock { position = seconds }
        return true
    }

    var volume: Float {
        get { lock.withLock { storedVolume } }
        set {
            lock.withLock { storedVolume = newValue }
            engine?.setVolume(volume: newValue)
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
        engine?.preload(url: url.isFileURL ? url.path : url.absoluteString)
    }

    /// The engine keeps at most one upcoming download and drops it on the next play.
    func cancelPreload() {}

    func setAirPlayActive(_ active: Bool) {}

    func setTrackDuration(_ seconds: Double) {
        lock.withLock { fallbackDuration = seconds }
    }

    // MARK: Engine callbacks (audio thread)

    private func handle(_ state: EngineState) {
        let change: (AudioEngineState, AudioEnginePlaybackToken, (any AudioEngineDelegate)?)? = lock.withLock {
            guard let current, state.trackId == nil || state.trackId == current.trackID else { return nil }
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

    private func handleEnd(trackID: String) {
        let end: (AudioEngineTrackEnd, (any AudioEngineDelegate)?)? = lock.withLock {
            guard let current, current.trackID == trackID else { return nil }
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
