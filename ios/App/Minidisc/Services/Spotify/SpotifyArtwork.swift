import Foundation

// MARK: - Artwork

/// Spotify covers ride the artwork cache's "local:" path: the provider set in
/// `AppContainer` fetches these ids from Spotify's CDN instead of the local library.
nonisolated enum SpotifyArtwork {
    static let prefix = "local:spotify:"

    static func coverArtId(_ url: String) -> String { prefix + url }

    static func url(fromCoverArtId id: String) -> URL? {
        guard id.hasPrefix(prefix) else { return nil }
        return URL(string: String(id.dropFirst(prefix.count)))
    }

    static func data(_ url: URL) async -> Data? {
        guard let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return data
    }
}
