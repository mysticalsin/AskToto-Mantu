import XCTest
@testable import MetisKit

@MainActor
private final class RecordingSaveSpy {
    enum Failure: Error { case diskFull }
    var attempts = 0
    var saved: [Meeting] = []
    var summaries: [MeetingSummaryText?] = []
    var failuresRemaining = 0

    func save(_ meeting: Meeting, summary: MeetingSummaryText?) throws {
        attempts += 1
        if failuresRemaining > 0 {
            failuresRemaining -= 1
            throw Failure.diskFull
        }
        saved.append(meeting)
        summaries.append(summary)
    }
}

private actor DelayedSummaryIntelligence: MeetingIntelligence {
    nonisolated var availability: IntelligenceAvailability { .available }
    private var pendingSummary: CheckedContinuation<MeetingSummaryText, Never>?
    private var startObserver: CheckedContinuation<Void, Never>?
    private var hasStarted = false

    nonisolated func suggestStream(transcriptTail: String) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { $0.finish() }
    }
    func suggest(transcriptTail: String) async throws -> String { "" }
    func nextSteps(transcriptTail: String) async throws -> [String] { [] }

    func summarize(transcriptTail: String) async throws -> MeetingSummaryText {
        await withCheckedContinuation { continuation in
            pendingSummary = continuation
            hasStarted = true
            startObserver?.resume()
            startObserver = nil
        }
    }

    func waitUntilStarted() async {
        if hasStarted { return }
        await withCheckedContinuation { startObserver = $0 }
    }

    func finish(with summary: MeetingSummaryText) {
        pendingSummary?.resume(returning: summary)
        pendingSummary = nil
    }
}

final class MetisKitTests: XCTestCase {
    func testTranscriptTailBoundsAndLabels() {
        var m = Meeting(title: "Q3 review", startedAt: Date())
        m.lines = [
            TranscriptLine(speaker: .them, name: "Jane", text: "Can you send the DPO note?", at: Date()),
            TranscriptLine(speaker: .me, text: "Yes, by Friday.", at: Date()),
            TranscriptLine(speaker: .them, text: "And the Mac rollout timeline?", at: Date())
        ]
        let tail = m.transcriptTail(maxChars: 6000)
        XCTAssertTrue(tail.contains("Jane: Can you send"))
        XCTAssertTrue(tail.contains("You: Yes, by Friday"))
        XCTAssertTrue(tail.contains("Them: And the Mac rollout"))
    }

    func testTranscriptTailTruncatesToLastChars() {
        var m = Meeting(title: "long", startedAt: Date())
        m.lines = (0..<500).map { TranscriptLine(speaker: .them, text: "line number \($0) with some content", at: Date()) }
        XCTAssertLessThanOrEqual(m.transcriptTail(maxChars: 1000).count, 1000)
    }

    func testHeuristicIntelligenceNeverThrowsAndIsUnavailable() async throws {
        let intel = HeuristicIntelligence()
        if case .available = intel.availability { XCTFail("heuristic must report unavailable") }
        let s = try await intel.suggest(transcriptTail: "Them: what's the status?")
        XCTAssertFalse(s.isEmpty)
        let empty = try await intel.suggest(transcriptTail: "")
        XCTAssertFalse(empty.isEmpty)
        let sum = try await intel.summarize(transcriptTail: "Them: hi")
        XCTAssertFalse(sum.headline.isEmpty)
    }

    func testHeuristicStreamYieldsOneshot() async throws {
        var out = ""
        for try await chunk in HeuristicIntelligence().suggestStream(transcriptTail: "Them: hello") { out += chunk }
        XCTAssertFalse(out.isEmpty)
    }

    func testMakeMeetingIntelligenceResolves() {
        // On CI/simulator without the model this returns the heuristic; on an Apple-Intelligence device
        // it returns the Foundation Model impl. Either way it must resolve to a working instance.
        let intel = makeMeetingIntelligence()
        _ = intel.availability // must not crash
    }

    func testHeuristicNextSteps() async throws {
        let intel = HeuristicIntelligence()
        let empty = try await intel.nextSteps(transcriptTail: "")
        XCTAssertTrue(empty.isEmpty, "no transcript → no invented next steps")
        let steps = try await intel.nextSteps(transcriptTail: "Them: can you send the deck by Friday?")
        XCTAssertFalse(steps.isEmpty)
    }

    func testBasicModeExtractsTheRequestedChecklistAndDeadline() async throws {
        let intel = HeuristicIntelligence()
        let transcript = "Them: Please send the review checklist by Friday."
        let summary = try await intel.summarize(transcriptTail: transcript)
        let steps = try await intel.nextSteps(transcriptTail: transcript)

        XCTAssertTrue(summary.headline.localizedCaseInsensitiveContains("review checklist"))
        XCTAssertTrue(summary.headline.localizedCaseInsensitiveContains("Friday"))
        XCTAssertFalse(summary.headline.localizedCaseInsensitiveContains("unavailable"))
        XCTAssertTrue(steps.contains { $0.localizedCaseInsensitiveContains("review checklist") &&
            $0.localizedCaseInsensitiveContains("Friday") })
        XCTAssertFalse(steps.joined().localizedCaseInsensitiveContains("owner:"),
                       "a request is not an assigned owner or a commitment")
    }

    func testBasicModeDoesNotInventActionsOrDecisions() async throws {
        let intel = HeuristicIntelligence()
        let transcript = "Them: We discussed the design.\nYou: The prototype looked clear."
        let summary = try await intel.summarize(transcriptTail: transcript)
        let steps = try await intel.nextSteps(transcriptTail: transcript)

        XCTAssertTrue(summary.headline.localizedCaseInsensitiveContains("design") ||
            summary.headline.localizedCaseInsensitiveContains("prototype"))
        XCTAssertTrue(summary.decisions.isEmpty)
        XCTAssertTrue(summary.actionItems.isEmpty)
        XCTAssertTrue(steps.isEmpty)
    }

    func testBasicModePreservesExplicitCommitmentWithoutInventingAName() async throws {
        let intel = HeuristicIntelligence()
        let transcript = "You: I'll send the review checklist by Friday."
        let summary = try await intel.summarize(transcriptTail: transcript)
        let steps = try await intel.nextSteps(transcriptTail: transcript)

        XCTAssertEqual(summary.actionItems.count, 1)
        XCTAssertTrue(summary.actionItems[0].contains("I'll send the review checklist by Friday."))
        XCTAssertTrue((steps.first ?? "").contains("I'll send the review checklist by Friday."))
        XCTAssertFalse(steps.joined().contains("Jane"))
    }

    func testBasicModeDoesNotTurnAConditionalOrNegationIntoACommitment() async throws {
        let intel = HeuristicIntelligence()
        let transcript = "You: I will not send the draft.\nThem: We will review it if legal approves."
        let steps = try await intel.nextSteps(transcriptTail: transcript)
        XCTAssertTrue(steps.isEmpty)
    }

    @MainActor
    func testMeetingControllerRecordingTogglesIdempotently() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        XCTAssertFalse(c.isRecording)
        try await c.startRecording()
        XCTAssertTrue(c.isRecording)
        try await c.startRecording() // a second Siri "start" must not restart
        XCTAssertTrue(c.isRecording)
        try await c.stopRecording()
        XCTAssertFalse(c.isRecording)
        XCTAssertNotNil(c.meeting.endedAt)
    }

    @MainActor
    func testMeetingControllerLastSaidAndNextSteps() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.append(TranscriptLine(speaker: .me, text: "Hi", at: Date()))
        c.append(TranscriptLine(speaker: .them, name: "Jane", text: "Send the deck by Friday.", at: Date()))
        c.append(TranscriptLine(speaker: .me, text: "Will do", at: Date()))
        let last = try await c.lastThingSaid()
        XCTAssertEqual(last, "Send the deck by Friday.") // the last THEM line, not the last line overall
        let steps = try await c.nextSteps()
        XCTAssertFalse(steps.isEmpty)
        XCTAssertFalse(c.intelligenceAvailable) // heuristic → not the on-device model
    }

    @MainActor
    func testBeginTranscriptionAppendsStreamedLines() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let stream = AsyncStream<TranscriptLine> { cont in
            cont.yield(TranscriptLine(speaker: .them, text: "Hello", at: Date()))
            cont.yield(TranscriptLine(speaker: .me, text: "Hi there", at: Date()))
            cont.finish()
        }
        c.beginTranscription(stream)
        // Let the draining task run (the stream is already fully buffered + finished).
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(c.meeting.lines.count, 2)
        XCTAssertEqual(c.meeting.lines.first?.text, "Hello")
        c.endTranscription() // idempotent, must not crash
    }

    @MainActor
    func testRecordingStartFailureDoesNotClaimRecording() async {
        enum Denied: Error { case microphone }
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.audioStart = { @MainActor in throw Denied.microphone }

        do {
            try await c.startRecording()
            XCTFail("start should surface the microphone failure")
        } catch Denied.microphone {
            XCTAssertFalse(c.isRecording)
            XCTAssertFalse(c.isChangingRecording)
        } catch {
            XCTFail("unexpected error: \(error)")
        }
    }

    @MainActor
    func testStopWaitsForFinalTranscriptBeforeReturning() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let (drain, finishDrain) = AsyncStream<Void>.makeStream()
        c.audioStop = { @MainActor in
            for await _ in drain { }
            c.append(TranscriptLine(speaker: .me, text: "Last words", at: Date()))
        }
        try await c.startRecording()
        let stopping = Task { try await c.stopRecording() }
        await Task.yield()
        XCTAssertTrue(c.isRecording)
        XCTAssertTrue(c.isChangingRecording)

        finishDrain.finish()
        try await stopping.value
        XCTAssertFalse(c.isRecording)
        XCTAssertFalse(c.isChangingRecording)
        XCTAssertEqual(c.meeting.lines.last?.text, "Last words")
        XCTAssertNotNil(c.meeting.endedAt)
    }

    @MainActor
    func testLiveRecognizerPartialsReplaceOneStableLine() {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let id = UUID()
        let meetingID = c.meeting.id
        c.updateLiveTranscription(id: id, speaker: .me, text: "The orange", meetingID: meetingID)
        c.updateLiveTranscription(id: id, speaker: .me, text: "The orange lantern", meetingID: meetingID)
        XCTAssertEqual(c.meeting.lines.count, 1)
        XCTAssertEqual(c.meeting.lines[0].id, id)
        XCTAssertEqual(c.meeting.lines[0].text, "The orange lantern")
    }

    @MainActor
    func testLateRecognizerPartialCannotEnterNextMeeting() {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let oldMeetingID = c.meeting.id
        let oldLineID = UUID()
        c.updateLiveTranscription(id: oldLineID, speaker: .me, text: "First meeting", meetingID: oldMeetingID)
        c.reset()
        XCTAssertNotEqual(c.meeting.id, oldMeetingID)

        c.updateLiveTranscription(id: oldLineID, speaker: .me, text: "Late first-meeting callback", meetingID: oldMeetingID)
        XCTAssertTrue(c.meeting.lines.isEmpty, "an old recognition callback must not alter the next meeting")
    }

    @MainActor
    func testLateAnalyzerLineCannotEnterNextMeeting() {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let oldMeetingID = c.meeting.id
        c.appendCaptureLine(TranscriptLine(speaker: .me, text: "First meeting", at: Date()),
                            meetingID: oldMeetingID)
        XCTAssertEqual(c.meeting.lines.first?.text, "First meeting")
        c.reset()

        c.appendCaptureLine(TranscriptLine(speaker: .me, text: "Late first-meeting line", at: Date()),
                            meetingID: oldMeetingID)
        XCTAssertTrue(c.meeting.lines.isEmpty, "a late analyzer result must not alter the next meeting")
    }

    @MainActor
    func testEveryStopEntryPointPersistsFinalMeetingOnlyOnce() async throws {
        let spy = RecordingSaveSpy()
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.persistFinishedMeeting = { @MainActor meeting, summary in try spy.save(meeting, summary: summary) }
        try await c.startRecording()
        c.append(TranscriptLine(speaker: .me, text: "Final words", at: Date()))
        let summary = try await c.summaryText()

        try await c.stopRecording() // main window
        try await c.stopRecording() // menu bar or Siri duplicate
        XCTAssertEqual(spy.attempts, 1)
        XCTAssertEqual(spy.saved.count, 1)
        XCTAssertEqual(spy.saved[0].lines.last?.text, "Final words")
        XCTAssertNotNil(spy.saved[0].endedAt)
        XCTAssertEqual(spy.summaries[0]?.headline, summary.headline)
        XCTAssertTrue(c.meeting.lines.isEmpty)
        XCTAssertNil(c.meeting.endedAt)
    }

    @MainActor
    func testFailedSaveKeepsEndedTranscriptAndSiriStopCanRetry() async throws {
        let spy = RecordingSaveSpy()
        spy.failuresRemaining = 1
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.persistFinishedMeeting = { @MainActor meeting, summary in try spy.save(meeting, summary: summary) }
        try await c.startRecording()
        c.append(TranscriptLine(speaker: .me, text: "Keep this line", at: Date()))

        do {
            try await c.stopRecording()
            XCTFail("save failure should surface")
        } catch RecordingSaveSpy.Failure.diskFull {
            XCTAssertFalse(c.isRecording)
            XCTAssertEqual(c.meeting.lines.last?.text, "Keep this line")
            XCTAssertNotNil(c.meeting.endedAt)
            XCTAssertNotNil(c.captureError)
            XCTAssertEqual(spy.saved.count, 0)
        }
        do {
            try await c.startRecording()
            XCTFail("new recording must not overwrite an unsaved transcript")
        } catch RecordingTransitionError.unsavedMeeting { }

        try await c.stopRecording() // repeat Siri Stop retries the same meeting ID
        XCTAssertEqual(spy.attempts, 2)
        XCTAssertEqual(spy.saved.count, 1)
        XCTAssertEqual(spy.saved[0].lines.last?.text, "Keep this line")
        XCTAssertTrue(c.meeting.lines.isEmpty)
        XCTAssertNil(c.captureError)
    }

    @MainActor
    func testDelayedSummaryFromPriorMeetingCannotPersistWithNextMeeting() async throws {
        let intelligence = DelayedSummaryIntelligence()
        let spy = RecordingSaveSpy()
        let c = MeetingController(intelligence: intelligence)
        c.persistFinishedMeeting = { @MainActor meeting, summary in try spy.save(meeting, summary: summary) }
        try await c.startRecording()
        c.append(TranscriptLine(speaker: .me, text: "Meeting A words", at: Date()))
        let meetingA = c.meeting.id
        let pending = Task { try await c.summaryText() }
        await intelligence.waitUntilStarted()

        try await c.stopRecording()
        try await c.startRecording()
        c.append(TranscriptLine(speaker: .me, text: "Meeting B words", at: Date()))
        let meetingB = c.meeting.id
        XCTAssertNotEqual(meetingA, meetingB)
        let oldSummary = MeetingSummaryText(headline: "Only A", decisions: [], actionItems: [], openQuestions: [])
        await intelligence.finish(with: oldSummary)
        _ = try await pending.value

        XCTAssertNil(c.latestSummary, "an old async result must not become B's summary")
        try await c.stopRecording()
        XCTAssertEqual(spy.saved.map(\.id), [meetingA, meetingB])
        XCTAssertNil(spy.summaries[1], "B must not persist A's late summary")
    }

    @MainActor
    func testStopDuringSuspendedStartReportsTransitionInProgress() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let (entered, signalEntered) = AsyncStream<Void>.makeStream()
        let (permitStart, releaseStart) = AsyncStream<Void>.makeStream()
        c.audioStart = { @MainActor in
            signalEntered.yield(())
            signalEntered.finish()
            for await _ in permitStart { break }
        }
        let starting = Task { try await c.startRecording() }
        for await _ in entered { break }
        XCTAssertTrue(c.isChangingRecording)
        XCTAssertFalse(c.isRecording)

        var rejected = false
        do { try await c.stopRecording() }
        catch RecordingTransitionError.inProgress { rejected = true }
        releaseStart.yield(())
        releaseStart.finish()
        try await starting.value
        XCTAssertTrue(rejected, "Stop must not report success before Start completes")
        XCTAssertTrue(c.isRecording)
    }

    @MainActor
    func testStartDuringSuspendedStopReportsTransitionInProgress() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        let (entered, signalEntered) = AsyncStream<Void>.makeStream()
        let (permitStop, releaseStop) = AsyncStream<Void>.makeStream()
        c.audioStop = { @MainActor in
            signalEntered.yield(())
            signalEntered.finish()
            for await _ in permitStop { break }
        }
        try await c.startRecording()
        let stopping = Task { try await c.stopRecording() }
        for await _ in entered { break }
        XCTAssertTrue(c.isChangingRecording)
        XCTAssertTrue(c.isRecording)

        var rejected = false
        do { try await c.startRecording() }
        catch RecordingTransitionError.inProgress { rejected = true }
        releaseStop.yield(())
        releaseStop.finish()
        try await stopping.value
        XCTAssertTrue(rejected, "Start must not report success before Stop completes")
        XCTAssertFalse(c.isRecording)
    }

    @MainActor
    func testPrepareToQuitWaitsForFinalLineAndSave() async throws {
        let spy = RecordingSaveSpy()
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.persistFinishedMeeting = { @MainActor meeting, summary in try spy.save(meeting, summary: summary) }
        let stopEntered = expectation(description: "audio finalization started")
        let (permitFinalization, finishFinalization) = AsyncStream<Void>.makeStream()
        c.audioStop = { @MainActor in
            stopEntered.fulfill()
            for await _ in permitFinalization { break }
            c.append(TranscriptLine(speaker: .me, text: "Final words before exit", at: Date()))
        }
        try await c.startRecording()
        var quitWasAllowed = false
        let quitting = Task {
            try await c.prepareToQuit()
            quitWasAllowed = true
        }
        await fulfillment(of: [stopEntered], timeout: 2)
        XCTAssertFalse(quitWasAllowed)
        XCTAssertTrue(spy.saved.isEmpty)

        finishFinalization.yield(())
        finishFinalization.finish()
        try await quitting.value
        XCTAssertTrue(quitWasAllowed)
        XCTAssertEqual(spy.saved.count, 1)
        XCTAssertEqual(spy.saved[0].lines.last?.text, "Final words before exit")
    }

    @MainActor
    func testPrepareToQuitSaveFailureKeepsMeetingInMemory() async throws {
        let spy = RecordingSaveSpy()
        spy.failuresRemaining = 1
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.persistFinishedMeeting = { @MainActor meeting, summary in try spy.save(meeting, summary: summary) }
        try await c.startRecording()
        c.append(TranscriptLine(speaker: .me, text: "Do not lose this", at: Date()))
        let id = c.meeting.id

        do {
            try await c.prepareToQuit()
            XCTFail("Quit preparation must not succeed when saving fails")
        } catch RecordingSaveSpy.Failure.diskFull {
            XCTAssertFalse(c.isRecording)
            XCTAssertEqual(c.meeting.id, id)
            XCTAssertEqual(c.meeting.lines.last?.text, "Do not lose this")
            XCTAssertNotNil(c.meeting.endedAt)
            XCTAssertNotNil(c.captureError)
        }

        try await c.prepareToQuit() // a second Quit retries the same ended meeting
        XCTAssertEqual(spy.attempts, 2)
        XCTAssertEqual(spy.saved.count, 1)
        XCTAssertTrue(c.meeting.lines.isEmpty)
    }

    @MainActor
    func testPrepareToQuitSavesManualTranscriptWithoutActiveRecording() async throws {
        let spy = RecordingSaveSpy()
        let c = MeetingController(intelligence: HeuristicIntelligence())
        c.persistFinishedMeeting = { @MainActor meeting, summary in try spy.save(meeting, summary: summary) }
        c.append(TranscriptLine(speaker: .me, text: "Manually added note", at: Date()))

        try await c.prepareToQuit()
        XCTAssertEqual(spy.saved.count, 1)
        XCTAssertEqual(spy.saved[0].lines.first?.text, "Manually added note")
        XCTAssertNotNil(spy.saved[0].endedAt)
        XCTAssertTrue(c.meeting.lines.isEmpty)
    }

    @MainActor
    func testPrepareToQuitRejectsActiveMeetingWithoutStorage() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        try await c.startRecording()
        c.append(TranscriptLine(speaker: .me, text: "Unsaved", at: Date()))

        do {
            try await c.prepareToQuit()
            XCTFail("Quit must not discard a transcript without a persistence hook")
        } catch {
            XCTAssertTrue(c.isRecording)
            XCTAssertEqual(c.meeting.lines.last?.text, "Unsaved")
        }
    }

    @MainActor
    func testPrepareToQuitAllowsEmptyStoppedMeetingWithoutStorage() async throws {
        let c = MeetingController(intelligence: HeuristicIntelligence())
        try await c.startRecording()
        try await c.stopRecording()
        XCTAssertTrue(c.meeting.lines.isEmpty)

        try await c.prepareToQuit()
    }
}
