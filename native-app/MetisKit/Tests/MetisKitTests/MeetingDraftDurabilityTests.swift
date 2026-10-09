import Dispatch
import Foundation
import XCTest
@testable import MetisKit

private enum DraftFailure: Error { case unavailable, observationDeadline }

private actor DraftWriteGate {
    private var entered: CheckedContinuation<Void, any Error>?
    private var releaseWriter: CheckedContinuation<Void, Never>?
    private var didEnter = false
    private var released = false
    private var watchdog: DispatchWorkItem?

    func write() async {
        didEnter = true
        watchdog?.cancel()
        watchdog = nil
        entered?.resume()
        entered = nil
        if released { return }
        await withCheckedContinuation { releaseWriter = $0 }
    }

    func waitUntilEntered() async throws {
        if didEnter { return }
        try await withCheckedThrowingContinuation { continuation in
            entered = continuation
            let deadline = DispatchWorkItem { Task { await self.observationExpired() } }
            watchdog = deadline
            DispatchQueue.global().asyncAfter(deadline: .now() + 5, execute: deadline)
        }
    }

    private func observationExpired() {
        watchdog?.cancel()
        watchdog = nil
        entered?.resume(throwing: DraftFailure.observationDeadline)
        entered = nil
    }

    func release() {
        released = true
        releaseWriter?.resume()
        releaseWriter = nil
    }
}

private actor DraftStopProbe {
    private(set) var calls = 0
    func stop() { calls += 1 }
}

private actor DraftStartProbe {
    private(set) var calls = 0
    func start() { calls += 1 }
}

final class MeetingDraftDurabilityTests: XCTestCase {
    private func line(_ text: String = "Synthetic line") -> TranscriptLine {
        TranscriptLine(speaker: .me, text: text, at: Date(timeIntervalSince1970: 110))
    }

    @MainActor private func controller() -> MeetingController {
        MeetingController(intelligence: HeuristicIntelligence(),
                          meeting: Meeting(title: "Synthetic meeting", startedAt: Date(timeIntervalSince1970: 100)),
                          requiresDurableDrafts: true)
    }

    @MainActor func testManualLineAppearsOnlyAfterDurableAcknowledgement() async throws {
        let c = controller()
        let gate = DraftWriteGate()
        c.bindDraftJournal(append: { _, _ in await gate.write() }, delete: { _ in })
        let newLine = line()
        let appending = Task { await c.appendDurably(newLine) }
        do { try await gate.waitUntilEntered() }
        catch { await gate.release(); _ = await appending.value; throw error }
        XCTAssertTrue(c.meeting.lines.isEmpty)
        await gate.release()
        let appended = await appending.value
        XCTAssertTrue(appended)
        XCTAssertEqual(c.meeting.lines, [newLine])
    }

    @MainActor func testRetriedLineIDCannotAppearTwiceWhenJournalDeduplicatesIt() async throws {
        let c = controller()
        c.bindDraftJournal(append: { _, _ in }, delete: { _ in })
        let repeated = line()
        let first = await c.appendDurably(repeated)
        let second = await c.appendDurably(repeated)
        XCTAssertTrue(first)
        XCTAssertFalse(second)
        XCTAssertEqual(c.meeting.lines, [repeated])
    }

    @MainActor func testStreamedLineAppearsOnlyAfterDurableAcknowledgement() async throws {
        let c = controller()
        let gate = DraftWriteGate()
        c.bindDraftJournal(append: { _, _ in await gate.write() }, delete: { _ in })
        let (stream, continuation) = AsyncStream<TranscriptLine>.makeStream()
        c.beginTranscription(stream)
        let draining = try XCTUnwrap(c.transcriptionTask)
        let spoken = line("Streamed speech")
        continuation.yield(spoken)
        do { try await gate.waitUntilEntered() }
        catch { await gate.release(); continuation.finish(); await draining.value; throw error }
        XCTAssertTrue(c.meeting.lines.isEmpty)
        await gate.release()
        continuation.finish()
        await draining.value
        XCTAssertEqual(c.meeting.lines, [spoken])
    }

    @MainActor func testFailedDraftWriteNeverDisplaysLineAndStopsCapture() async throws {
        let c = controller()
        c.bindDraftJournal(append: { _, _ in throw DraftFailure.unavailable }, delete: { _ in })
        let stopProbe = DraftStopProbe()
        c.audioStop = { await stopProbe.stop() }
        try await c.startRecording()
        let appended = await c.appendDurably(line())
        XCTAssertFalse(appended)
        XCTAssertTrue(c.meeting.lines.isEmpty)
        XCTAssertFalse(c.isRecording)
        XCTAssertFalse(c.isDraftReady)
        XCTAssertEqual(c.operationError, .draftWriteFailed)
        let stopCalls = await stopProbe.calls
        XCTAssertEqual(stopCalls, 1)
    }

    @MainActor func testRequiredJournalBlocksRecordingUntilBound() async throws {
        let c = controller()
        do {
            try await c.startRecording()
            XCTFail("Recording without durable storage must fail closed")
        } catch MeetingOperationError.draftUnavailable {
            XCTAssertFalse(c.isRecording)
            XCTAssertEqual(c.operationError, .draftUnavailable)
        }
        let appended = await c.appendDurably(line())
        XCTAssertFalse(appended)
        XCTAssertTrue(c.meeting.lines.isEmpty)
    }

    @MainActor func testStopWaitsForInFlightJournalWriteBeforeSaving() async throws {
        let c = controller()
        let gate = DraftWriteGate()
        c.bindDraftJournal(append: { _, _ in await gate.write() }, delete: { _ in })
        var saved: [Meeting] = []
        c.bindPersistence { meeting, _ in saved.append(meeting) }
        try await c.startRecording()
        let accepted = line()
        let appending = Task { await c.appendDurably(accepted) }
        do { try await gate.waitUntilEntered() }
        catch { await gate.release(); _ = await appending.value; throw error }
        let stopping = Task { try await c.stopRecording() }
        XCTAssertTrue(saved.isEmpty)
        await gate.release()
        let appended = await appending.value
        XCTAssertTrue(appended)
        try await stopping.value
        XCTAssertEqual(saved.map(\.lines), [[accepted]])
    }

    @MainActor func testStartWaitsForPendingManualLineAndPreservesItsMeetingClock() async throws {
        let c = controller()
        let gate = DraftWriteGate()
        c.bindDraftJournal(append: { _, _ in await gate.write() }, delete: { _ in })
        let originalStart = c.meeting.startedAt
        let appending = Task { await c.appendDurably(line()) }
        do { try await gate.waitUntilEntered() }
        catch { await gate.release(); _ = await appending.value; throw error }
        let starting = Task { try await c.startRecording() }
        await gate.release()
        let appended = await appending.value
        XCTAssertTrue(appended)
        try await starting.value
        XCTAssertEqual(c.meeting.startedAt, originalStart)
    }

    @MainActor func testSaveDoesNotDiscardDraftUntilCleanupSucceeds() async throws {
        let c = controller()
        var deleteAttempts = 0
        c.bindDraftJournal(append: { _, _ in }, delete: { _ in
            deleteAttempts += 1
            if deleteAttempts == 1 { throw DraftFailure.unavailable }
        })
        var saves = 0
        c.bindPersistence { _, _ in saves += 1 }
        let appended = await c.appendDurably(line())
        XCTAssertTrue(appended)
        let originalID = c.meeting.id
        do {
            try await c.stopRecording()
            XCTFail("A failed draft deletion must remain visible and retryable")
        } catch MeetingOperationError.draftCleanupFailed {
            XCTAssertTrue(c.needsSaveRetry)
            XCTAssertEqual(c.meeting.id, originalID)
            XCTAssertEqual(c.operationError, .draftCleanupFailed)
        }
        try await c.stopRecording()
        XCTAssertEqual(deleteAttempts, 2)
        XCTAssertEqual(saves, 1)
        XCTAssertFalse(c.needsSaveRetry)
        XCTAssertNotEqual(c.meeting.id, originalID)
    }

    @MainActor func testRecoveredDraftPreservesMeetingClockWhenRecordingStarts() async throws {
        let c = controller()
        c.bindDraftJournal(append: { _, _ in }, delete: { _ in })
        let recovered = Meeting(title: "Recovered", startedAt: Date(timeIntervalSince1970: 42),
                                lines: [line("Recovered speech")])
        XCTAssertTrue(c.resumeDraft(recovered))
        try await c.startRecording()
        XCTAssertEqual(c.meeting.startedAt, Date(timeIntervalSince1970: 42))
        XCTAssertEqual(c.meeting.lines, recovered.lines)
    }

    @MainActor func testRecoveredDraftCanBeSavedWithoutStartingMicrophone() async throws {
        let c = controller()
        c.bindDraftJournal(append: { _, _ in }, delete: { _ in })
        let recovered = Meeting(title: "Recovered", startedAt: Date(timeIntervalSince1970: 42),
                                lines: [line("Recovered speech")])
        XCTAssertTrue(c.resumeDraft(recovered))
        let microphone = DraftStartProbe()
        c.audioStart = { await microphone.start() }
        var saved: [Meeting] = []
        c.bindPersistence { meeting, _ in saved.append(meeting) }

        try await c.stopRecording()

        let startCalls = await microphone.calls
        XCTAssertEqual(startCalls, 0)
        XCTAssertEqual(saved.first?.lines, recovered.lines)
        XCTAssertEqual(saved.first?.startedAt, recovered.startedAt)
    }

    @MainActor func testManualOnlyTranscriptCanBeSavedWithoutStartingMicrophone() async throws {
        let c = controller()
        c.bindDraftJournal(append: { _, _ in }, delete: { _ in })
        let microphone = DraftStartProbe()
        c.audioStart = { await microphone.start() }
        var saved: [Meeting] = []
        c.bindPersistence { meeting, _ in saved.append(meeting) }
        let accepted = line("Typed while microphone was unavailable")
        let appended = await c.appendDurably(accepted)
        XCTAssertTrue(appended)

        try await c.stopRecording()

        let startCalls = await microphone.calls
        XCTAssertEqual(startCalls, 0)
        XCTAssertEqual(saved.first?.lines, [accepted])
    }

    @MainActor func testUnresolvedRecoveredDraftBlocksNewRecordingUntilUserChooses() async throws {
        let c = controller()
        c.bindDraftJournal(append: { _, _ in }, delete: { _ in }, hasPendingRecovery: true)
        XCTAssertFalse(c.isDraftReady)
        do {
            try await c.startRecording()
            XCTFail("A fresh session must not hide an unresolved recovered draft")
        } catch MeetingOperationError.draftUnavailable {
            XCTAssertTrue(c.meeting.lines.isEmpty)
        }
        c.completeRecoveryWithoutResume()
        XCTAssertTrue(c.isDraftReady)
    }
}
