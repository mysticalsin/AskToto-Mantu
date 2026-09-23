import AVFAudio
import Foundation
import MetisKit
import Speech

struct LegacySpeechUpdate: Sendable {
    var text: String?
    var segments: [TimedSpeechSegment] = []
    var isFinal = false
    var error: String?
}

private enum LegacySpeechError: LocalizedError {
    case onDeviceRecognitionUnavailable

    var errorDescription: String? {
        "No on-device speech recognizer is available for the selected language."
    }
}

/// Uses the OS's already-available on-device recognizer when the macOS 26 SpeechAnalyzer asset is not
/// installed. `supportsOnDeviceRecognition` is required before setting `requiresOnDeviceRecognition`;
/// neither this session nor the app requests a network recognition fallback or a model download.
@MainActor
final class LegacySpeechSession {
    let sink: LegacyAudioSink
    let updates: AsyncStream<LegacySpeechUpdate>
    private let continuation: AsyncStream<LegacySpeechUpdate>.Continuation
    private let recognizer: SFSpeechRecognizer
    private let task: SFSpeechRecognitionTask

    init(locale: Locale) throws {
        guard let recognizer = SFSpeechRecognizer(locale: locale),
              recognizer.supportsOnDeviceRecognition,
              recognizer.isAvailable else {
            throw LegacySpeechError.onDeviceRecognitionUnavailable
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        let audioSink = LegacyAudioSink(request: request)
        sink = audioSink

        let (updates, continuation) = AsyncStream<LegacySpeechUpdate>.makeStream(
            bufferingPolicy: .bufferingNewest(8)
        )
        self.updates = updates
        self.continuation = continuation
        self.recognizer = recognizer
        task = recognizer.recognitionTask(with: request) { result, error in
            if let result {
                if result.isFinal { audioSink.markTerminal() }
                continuation.yield(LegacySpeechUpdate(
                    text: result.bestTranscription.formattedString,
                    segments: result.bestTranscription.segments.map {
                        TimedSpeechSegment(start: $0.timestamp,
                                           end: $0.timestamp + $0.duration,
                                           utf16Location: $0.substringRange.location)
                    },
                    isFinal: result.isFinal
                ))
                if result.isFinal {
                    continuation.finish()
                    return
                }
            }
            if let error {
                audioSink.markTerminal()
                continuation.yield(LegacySpeechUpdate(error: error.localizedDescription))
                continuation.finish()
            }
        }
    }

    func finishInput() { sink.finish() }

    func finalizationTimeout() -> Task<Void, Never> {
        let continuation = continuation
        return Task {
            do {
                try await Task.sleep(for: .seconds(8))
                continuation.finish()
            } catch { /* final result arrived before the deadline */ }
        }
    }

    func cancel() {
        task.cancel()
        continuation.finish()
    }

    /// Apple rejects a new task while the prior recognition instance remains active (error 1100).
    /// Cancellation is not the same as observing completion, so a rollover waits for terminal state.
    func cancelAndWaitUntilCompleted() async -> Bool {
        cancel()
        for _ in 0..<30 {
            if task.state == .completed { return true }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return task.state == .completed
    }
}

/// AVAudioEngine invokes the tap on its own callback queue while Stop runs on the main actor. The lock
/// prevents `endAudio()` from racing an in-flight append; no microphone buffer is stored after append.
final class LegacyAudioSink: @unchecked Sendable {
    private let lock = NSRecursiveLock()
    private let request: SFSpeechAudioBufferRecognitionRequest
    private var finished = false
    private var terminal = false

    init(request: SFSpeechAudioBufferRecognitionRequest) { self.request = request }

    @discardableResult
    func append(_ buffer: AVAudioPCMBuffer) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !finished, !terminal else { return false }
        request.append(buffer)
        return true
    }

    func markTerminal() {
        lock.lock()
        terminal = true
        lock.unlock()
    }

    func finish() {
        lock.lock()
        defer { lock.unlock() }
        guard !finished else { return }
        finished = true
        request.endAudio()
    }
}
