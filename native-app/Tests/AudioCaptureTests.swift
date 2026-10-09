import Foundation
import XCTest
import MetisKit

final class AudioCaptureTests: XCTestCase {
    @MainActor func testUnsupportedSpeechBackendCannotStartRecordingOrChangeMeeting() async throws {
        if #available(macOS 26.0, *) {
            throw XCTSkip("This regression covers the supported macOS 14–25 runtime without SpeechAnalyzer")
        }

        let transcript = TranscriptLine(speaker: .me, text: "Synthetic draft", at: Date(timeIntervalSince1970: 101))
        let original = Meeting(title: "Synthetic meeting", startedAt: Date(timeIntervalSince1970: 100), lines: [transcript])
        let controller = MeetingController(intelligence: HeuristicIntelligence(), meeting: original)
        AudioCapture.wire(into: controller)

        var startError: Error?
        do {
            try await controller.startRecording()
        } catch {
            startError = error
        }

        XCTAssertNotNil(startError, "Unsupported speech must fail instead of silently starting")
        XCTAssertFalse(controller.isRecording)
        XCTAssertFalse(controller.isTransitioning)
        XCTAssertNotNil(controller.operationError)
        XCTAssertEqual(controller.meeting.id, original.id)
        XCTAssertEqual(controller.meeting.title, original.title)
        XCTAssertEqual(controller.meeting.startedAt, original.startedAt)
        XCTAssertEqual(controller.meeting.endedAt, original.endedAt)
        XCTAssertEqual(controller.meeting.lines, original.lines)
    }
}
