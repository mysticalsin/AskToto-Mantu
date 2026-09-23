import Foundation

/// Speech segment times are relative to one recognition request's audio. The router's first replayed
/// frame supplies the absolute offset; the last recognized word from the previous request is the
/// boundary used to remove pre-roll words from the next request's live partials.
public struct TimedSpeechSegment: Sendable {
    public let start: Double
    public let end: Double
    public let utf16Location: Int

    public init(start: Double, end: Double, utf16Location: Int) {
        self.start = start
        self.end = end
        self.utf16Location = utf16Location
    }
}

public struct LegacyTranscriptStitcher: Sendable {
    private var requestStartSeconds = 0.0
    private var previousCutoffSeconds: Double?
    private var latestEndSeconds: Double?
    private var previousText: String?
    private var lastAcceptedText: String?

    public init() { }

    public var hasTimedWords: Bool { latestEndSeconds != nil }

    public mutating func beginSession(audioStartSeconds: Double) {
        previousCutoffSeconds = latestEndSeconds ?? previousCutoffSeconds
        previousText = lastAcceptedText ?? previousText
        lastAcceptedText = nil
        latestEndSeconds = nil
        requestStartSeconds = audioStartSeconds
    }

    /// Return nil until timed segments exist; guessing from a formatted string would duplicate or
    /// discard words at a handoff. Preserve the recognizer's punctuation by slicing its UTF-16 text.
    public mutating func text(_ formatted: String, segments: [TimedSpeechSegment]) -> String? {
        guard !segments.isEmpty else { return nil }
        latestEndSeconds = max(segments.map { requestStartSeconds + $0.end }.max() ?? 0,
                               previousCutoffSeconds ?? 0)
        let location: Int
        var firstNew: TimedSpeechSegment?
        if let previousCutoffSeconds {
            guard let segment = segments.first(where: {
                requestStartSeconds + $0.end > previousCutoffSeconds + 0.05
            }) else { return nil }
            firstNew = segment
            location = segment.utf16Location
        } else {
            location = 0
        }
        let text = formatted as NSString
        guard location >= 0, location <= text.length else { return nil }
        var remaining = text.substring(from: location).trimmingCharacters(in: .whitespacesAndNewlines)
        // Two recognition tasks can assign slightly different end times to the same pre-roll word.
        // Only near the previous boundary, remove an exact normalized suffix/prefix word overlap.
        // A deliberately repeated word starting after the cutoff is kept.
        if let firstNew, let previousCutoffSeconds, let previousText,
           requestStartSeconds + firstNew.start < previousCutoffSeconds {
            remaining = Self.removeRepeatedPrefix(remaining, after: previousText)
        }
        guard !remaining.isEmpty else { return nil }
        lastAcceptedText = remaining
        return remaining
    }

    private struct Word {
        let normalized: String
        let utf16End: Int
    }

    private static func words(in text: String) -> [Word] {
        guard let expression = try? NSRegularExpression(pattern: "\\S+") else { return [] }
        let string = text as NSString
        return expression.matches(in: text, range: NSRange(location: 0, length: string.length))
            .compactMap { match in
                let token = string.substring(with: match.range)
                let normalized = String(token.unicodeScalars.filter {
                    CharacterSet.alphanumerics.contains($0)
                }).lowercased()
                return normalized.isEmpty ? nil : Word(normalized: normalized,
                                                       utf16End: NSMaxRange(match.range))
            }
    }

    private static func removeRepeatedPrefix(_ candidate: String, after previous: String) -> String {
        let older = words(in: previous)
        let newer = words(in: candidate)
        let limit = min(5, older.count, newer.count)
        guard limit > 0 else { return candidate }
        for length in stride(from: limit, through: 1, by: -1) {
            if Array(older.suffix(length).map(\.normalized)) ==
                Array(newer.prefix(length).map(\.normalized)) {
                return (candidate as NSString).substring(from: newer[length - 1].utf16End)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return candidate
    }
}
