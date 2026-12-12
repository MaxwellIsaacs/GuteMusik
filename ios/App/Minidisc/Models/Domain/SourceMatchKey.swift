import Foundation

/// Text keys that match the same album / artist / track across Navidrome and
/// Spotify. A port of the desktop app's `services/library/normalize.ts`; keep
/// the two in step.
nonisolated enum SourceMatchKey {
    /// Words that mark a re-release of the same recording; segments holding them are dropped.
    private static let editionWords = ["remaster", "remastered", "deluxe", "edition", "expanded", "anniversary",
                                       "bonus", "version", "mono", "stereo", "explicit"]
    /// Words that mark a different recording; a segment holding one is never dropped.
    private static let distinctWords = ["live", "remix", "acoustic", "demo", "instrumental"]

    private static func regex(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        // Static patterns; a failure here is a programming error caught on first use.
        try! NSRegularExpression(pattern: pattern, options: options)
    }

    private static let editionRE = regex("\\b(?:\(editionWords.joined(separator: "|")))\\b")
    private static let distinctRE = regex("\\b(?:\(distinctWords.joined(separator: "|")))\\b")
    /// `feat.` / `ft.` / `featuring` and everything after it up to a closing bracket or the end.
    private static let featRE = regex("(?:\\bfeat\\.|\\bft\\.|\\bfeaturing\\b)[^)\\]]*")
    private static let bracketRE = regex("[(\\[][^()\\[\\]]*[)\\]]")
    private static let dashSplitRE = regex("\\s+[-–—]\\s+")
    private static let nonWordRE = regex("[^\\p{L}\\p{N}\\s]+")
    private static let spaceRE = regex("\\s+")
    // " feat" must be followed by "." / "uring" / a space so "Little Feat" stays whole.
    // " and " splits like " & " so "Simon & Garfunkel" and "Simon and Garfunkel" agree.
    private static let artistSplitRE = regex(",|;| & | and | x | feat(?:\\.|uring\\b|\\s)| ft\\.", .caseInsensitive)

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    private static func replace(_ re: NSRegularExpression, in s: String, with template: String) -> String {
        re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: template)
    }

    private static func isEditionSegment(_ segment: String) -> Bool {
        matches(editionRE, segment) && !matches(distinctRE, segment)
    }

    static func normalizeText(_ s: String?) -> String {
        guard let s, !s.isEmpty else { return "" }
        var t = s.lowercased().folding(options: .diacriticInsensitive, locale: Locale(identifier: "en_US_POSIX"))
        t = t.replacingOccurrences(of: "&", with: " and ")
        t = replace(featRE, in: t, with: " ")
        // Edition brackets go; brackets naming a distinct recording stay.
        let ns = t as NSString
        var out = ""
        var last = 0
        for m in bracketRE.matches(in: t, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let segment = ns.substring(with: m.range)
            out += isEditionSegment(segment) ? " " : segment
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        t = out
        // Trailing " - 2003 Remaster" style suffixes (possibly several).
        var parts = split(t, by: dashSplitRE)
        while parts.count > 1, let tail = parts.last, isEditionSegment(tail) { parts.removeLast() }
        t = parts.joined(separator: " ")
        t = replace(nonWordRE, in: t, with: " ")
        t = replace(spaceRE, in: t, with: " ").trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("the ") { t.removeFirst(4) }
        return t
    }

    private static func split(_ s: String, by re: NSRegularExpression) -> [String] {
        let ns = s as NSString
        var parts: [String] = []
        var last = 0
        for m in re.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            parts.append(ns.substring(with: NSRange(location: last, length: m.range.location - last)))
            last = m.range.location + m.range.length
        }
        parts.append(ns.substring(from: last))
        return parts
    }

    /// The first credited artist, normalized: "Daft Punk, Pharrell Williams" -> "daft punk".
    static func primaryArtist(_ s: String?) -> String {
        guard let s, !s.isEmpty else { return "" }
        if let m = artistSplitRE.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)),
           let r = Range(m.range, in: s) {
            return normalizeText(String(s[..<r.lowerBound]))
        }
        return normalizeText(s)
    }

    static func album(artist: String?, title: String?) -> String {
        primaryArtist(artist) + "|" + normalizeText(title)
    }

    static func artist(_ name: String?) -> String {
        normalizeText(name)
    }

    static func track(artist: String?, title: String?) -> String {
        primaryArtist(artist) + "|" + normalizeText(title)
    }

    /// A key with any empty component (normalization left nothing) never matches.
    static func isMatchable(_ key: String) -> Bool {
        key.split(separator: "|", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty }
    }
}
