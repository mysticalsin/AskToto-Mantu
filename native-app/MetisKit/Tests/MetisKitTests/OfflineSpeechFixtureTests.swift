#if canImport(Speech) && os(macOS)
import Foundation
import Speech
import XCTest

final class OfflineSpeechFixtureTests: XCTestCase {
    private enum Timeout: Error { case recognition }
    private final class RecognitionTaskBox: @unchecked Sendable {
        let task: SFSpeechRecognitionTask
        init(_ task: SFSpeechRecognitionTask) { self.task = task }
        func cancel() { task.cancel() }
    }

    /// The fixture is local TTS, not production audio. This test requires an already-granted Speech
    /// permission; CI without that grant skips. A separate sandbox run must prove network denial.
    func testLegacyRecognizerTranscribesBundledFixtureOnDevice() async throws {
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            throw XCTSkip("Speech Recognition is not authorized for this test runner")
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en_US")),
              recognizer.supportsOnDeviceRecognition else {
            throw XCTSkip("No on-device English recognizer is available")
        }
        let fixture = try XCTUnwrap(Bundle.module.url(forResource: "offline-speech", withExtension: "aiff"))
        let request = SFSpeechURLRecognitionRequest(url: fixture)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false

        let results = AsyncThrowingStream<String, Error> { continuation in
            let task = recognizer.recognitionTask(with: request) { result, error in
                if let error {
                    continuation.finish(throwing: error)
                } else if let result, result.isFinal {
                    continuation.yield(result.bestTranscription.formattedString)
                    continuation.finish()
                }
            }
            let taskBox = RecognitionTaskBox(task)
            continuation.onTermination = { _ in taskBox.cancel() }
        }
        let text = try await withThrowingTaskGroup(of: String.self) { group in
            group.addTask {
                for try await text in results { return text }
                throw Timeout.recognition
            }
            group.addTask {
                try await Task.sleep(for: .seconds(20))
                throw Timeout.recognition
            }
            let first = try await group.next()!
            group.cancelAll()
            return first
        }
        XCTAssertTrue(text.lowercased().contains("orange lantern"), "actual: \(text)")
    }
}
#endif
