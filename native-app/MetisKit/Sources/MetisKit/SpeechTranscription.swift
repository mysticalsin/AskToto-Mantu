#if canImport(Speech)
import AVFAudio
import Foundation
import Speech

@available(macOS 26.0, iOS 26.0, *)
public enum SpeechTranscriptionError: LocalizedError {
    case unsupportedLocale
    case assetNotInstalled
    case unsupportedAudioFormat

    public var errorDescription: String? {
        switch self {
        case .unsupportedLocale:
            return "On-device transcription does not support the selected language."
        case .assetNotInstalled:
            return "On-device transcription is not installed for the selected language."
        case .unsupportedAudioFormat:
            return "The microphone format cannot be used for on-device transcription."
        }
    }
}

/// The analyzer is prepared before capture starts, so an unavailable model or audio format is a start
/// error rather than a silent recording. No model is downloaded at recording time.
@available(macOS 26.0, iOS 26.0, *)
public struct SpeechTranscription: Sendable {
    public init() {}

    public func prepare(
        locale: Locale,
        naturalFormat: AVAudioFormat
    ) async throws -> PreparedSpeechTranscription {
        guard let supportedLocale = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
            throw SpeechTranscriptionError.unsupportedLocale
        }
        let transcriber = SpeechTranscriber(locale: supportedLocale, preset: .transcription)
        guard await AssetInventory.status(forModules: [transcriber]) == .installed else {
            throw SpeechTranscriptionError.assetNotInstalled
        }
        guard let inputFormat = await SpeechAnalyzer.bestAvailableAudioFormat(
            compatibleWith: [transcriber], considering: naturalFormat
        ) else {
            throw SpeechTranscriptionError.unsupportedAudioFormat
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: inputFormat)
        return PreparedSpeechTranscription(
            transcriber: transcriber, analyzer: analyzer, inputFormat: inputFormat
        )
    }
}

/// One recording session. AVAudioFormat is immutable after construction; analyzer/transcriber are
/// Sendable framework objects. The session is used once, by the capture owner's processing task.
@available(macOS 26.0, iOS 26.0, *)
public final class PreparedSpeechTranscription: @unchecked Sendable {
    public let inputFormat: AVAudioFormat
    private let transcriber: SpeechTranscriber
    private let analyzer: SpeechAnalyzer

    init(transcriber: SpeechTranscriber, analyzer: SpeechAnalyzer, inputFormat: AVAudioFormat) {
        self.transcriber = transcriber
        self.analyzer = analyzer
        self.inputFormat = inputFormat
    }

    /// Emits finalized lines while input arrives. Closing `input` drains and finalizes the analyzer,
    /// then closes this stream. The caller must await completion before persisting a meeting.
    public func transcribe(
        input: AsyncStream<AnalyzerInput>,
        speaker: TranscriptLine.Speaker
    ) -> AsyncThrowingStream<TranscriptLine, Error> {
        let (lines, continuation) = AsyncThrowingStream<TranscriptLine, Error>.makeStream()
        let analysis = Task {
            do {
                try await analyzer.start(inputSequence: input)
                try await analyzer.finalizeAndFinishThroughEndOfInput()
            } catch {
                await analyzer.cancelAndFinishNow()
                continuation.finish(throwing: error)
                throw error
            }
        }
        let results = Task {
            do {
                for try await result in transcriber.results where result.isFinal {
                    if Task.isCancelled { break }
                    let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty {
                        continuation.yield(TranscriptLine(speaker: speaker, text: text, at: Date()))
                    }
                }
                try await analysis.value
                continuation.finish()
            } catch {
                analysis.cancel()
                await analyzer.cancelAndFinishNow()
                continuation.finish(throwing: error)
            }
        }
        continuation.onTermination = { termination in
            guard case .cancelled = termination else { return }
            analysis.cancel()
            results.cancel()
            Task { await self.analyzer.cancelAndFinishNow() }
        }
        return lines
    }
}
#endif
