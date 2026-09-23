import Foundation
import Observation

public enum RecordingTransitionError: LocalizedError {
    case inProgress
    case unsavedMeeting
    case noPendingSave
    case persistenceUnavailable

    public var errorDescription: String? {
        switch self {
        case .inProgress: "Recording is already starting or stopping."
        case .unsavedMeeting: "Save the previous meeting before starting another recording."
        case .noPendingSave: "There is no stopped meeting to save."
        case .persistenceUnavailable: "The local meeting store is unavailable; quitting would lose the transcript."
        }
    }
}

/// The platform-neutral heart of the native app: owns the live `Meeting`, drives the on-device
/// intelligence, and satisfies the App Intents seam (`MeetingActions`). The thin per-platform SwiftUI app
/// owns ONLY audio capture + windowing and injects a recording start/stop hook; everything else lives here
/// so it is shared across macOS / iPadOS / iOS AND unit-tested in the package (no SwiftUI, no audio, no
/// platform-conditional types). This is the "App/ Store + controller" box in native-app/README.md, pulled
/// into MetisKit so roadmap step 1's logic is verified by `swift test` rather than only at app-build time.
/// `@Observable` so the SwiftUI app can bind to `meeting`/`isRecording` directly without a wrapper.
@Observable
@MainActor
public final class MeetingController: MeetingActions {
    public private(set) var meeting: Meeting
    public private(set) var isRecording = false
    public private(set) var isChangingRecording = false
    public private(set) var captureError: String?
    public private(set) var latestSummary: MeetingSummaryText?
    private let intelligence: MeetingIntelligence

    /// Injected by the app target: begin/end real microphone capture. Left nil in tests and before the
    /// app wires them, so intents/UI logic stays testable without an audio backend.
    public var audioStart: (@Sendable () async throws -> Void)?
    public var audioStop: (@Sendable () async throws -> Void)?
    /// The app injects one durable store. Every Stop entry point (window, menu bar, Siri) uses this
    /// single hook after audio finalization; the package remains independent of SwiftData.
    public var persistFinishedMeeting: (@MainActor @Sendable (Meeting, MeetingSummaryText?) throws -> Void)?

    /// The task draining a live transcript stream into the meeting; cancelled on stop or replace.
    private var transcriptionTask: Task<Void, Never>?

    public init(
        intelligence: MeetingIntelligence = makeMeetingIntelligence(),
        meeting: Meeting = Meeting(title: "Meeting", startedAt: Date())
    ) {
        self.intelligence = intelligence
        self.meeting = meeting
    }

    /// True on an Apple-Intelligence device where the on-device Foundation Model is ready; false when the
    /// controller is running on the heuristic fallback. Lets the UI badge "on-device AI" vs "basic mode".
    public var intelligenceAvailable: Bool {
        if case .available = intelligence.availability { return true }
        return false
    }

    // MARK: Transcript
    public func append(_ line: TranscriptLine) { meeting.lines.append(line) }
    /// SpeechAnalyzer can deliver a result after Stop has reset the controller. Only the meeting that
    /// supplied this capture may receive the result.
    public func appendCaptureLine(_ line: TranscriptLine, meetingID: UUID) {
        guard meeting.id == meetingID else { return }
        append(line)
    }
    /// The legacy on-device recognizer revises its partial text. Keep one stable line until it is final,
    /// rather than appending the whole partial transcript on every callback. A callback from an old
    /// capture cannot change a meeting installed after Stop/reset.
    public func updateLiveTranscription(id: UUID, speaker: TranscriptLine.Speaker, text: String,
                                        meetingID: UUID) {
        guard meeting.id == meetingID else { return }
        if let index = meeting.lines.firstIndex(where: { $0.id == id }) {
            if meeting.lines[index].text != text { meeting.lines[index].text = text }
        } else {
            append(TranscriptLine(id: id, speaker: speaker, text: text, at: Date()))
        }
    }
    public func reset(title: String = "Meeting") {
        meeting = Meeting(title: title, startedAt: Date())
        captureError = nil
        latestSummary = nil
    }
    public func reportCaptureError(_ message: String) { captureError = message }

    /// Start draining a live transcript stream — each recognized line is appended on the main actor.
    /// Cancels any prior stream. This remains available for other transcript sources; microphone capture
    /// appends only after each finalized result. Platform-neutral: no audio or Speech types cross here.
    public func beginTranscription(_ stream: AsyncStream<TranscriptLine>) {
        transcriptionTask?.cancel()
        transcriptionTask = Task { [weak self] in
            for await line in stream {
                if Task.isCancelled { break }
                self?.append(line)
            }
        }
    }
    /// Stop draining the live transcript (idempotent).
    public func endTranscription() {
        transcriptionTask?.cancel()
        transcriptionTask = nil
    }

    // MARK: Intelligence (bounded transcript-tail window, same strategy as the Electron app)
    public func suggestion() async throws -> String {
        try await intelligence.suggest(transcriptTail: meeting.transcriptTail())
    }
    public func summaryText() async throws -> MeetingSummaryText {
        let meetingID = meeting.id
        let summary = try await intelligence.summarize(transcriptTail: meeting.transcriptTail())
        // Stop may have saved/reset this meeting while the model was working.
        if meeting.id == meetingID { latestSummary = summary }
        return summary
    }
    public func nextSteps() async throws -> [String] {
        try await intelligence.nextSteps(transcriptTail: meeting.transcriptTail())
    }

    // MARK: MeetingActions — the App Intents / Siri / Shortcuts seam (MeetingIntents.swift)
    public func startRecording() async throws {
        guard !isChangingRecording else { throw RecordingTransitionError.inProgress }
        if isRecording { return } // repeated Siri start is idempotent after transition completes
        if meeting.endedAt != nil, persistFinishedMeeting != nil {
            throw RecordingTransitionError.unsavedMeeting
        }
        isChangingRecording = true
        defer { isChangingRecording = false }
        captureError = nil
        try await audioStart?()
        isRecording = true
        meeting.startedAt = Date()
    }
    public func stopRecording() async throws {
        guard !isChangingRecording else { throw RecordingTransitionError.inProgress }
        if !isRecording {
            if meeting.endedAt != nil, persistFinishedMeeting != nil {
                try retrySavingStoppedRecording()
            }
            return
        }
        isChangingRecording = true
        defer { isChangingRecording = false }
        try await audioStop?()
        endTranscription()
        isRecording = false
        meeting.endedAt = Date()
        try saveFinishedMeetingIfConfigured(preserveCaptureError: true)
    }

    /// Menu-bar Quit calls this before terminating. It waits for final audio and a confirmed save, and
    /// also persists lines entered manually without ever starting the microphone.
    public func prepareToQuit() async throws {
        guard !isChangingRecording else { throw RecordingTransitionError.inProgress }
        if isRecording || !meeting.lines.isEmpty {
            guard persistFinishedMeeting != nil else { throw RecordingTransitionError.persistenceUnavailable }
        }
        if !isRecording, meeting.endedAt == nil, !meeting.lines.isEmpty {
            meeting.endedAt = Date()
            try saveFinishedMeetingIfConfigured(preserveCaptureError: true)
        } else {
            try await stopRecording()
        }
    }

    /// A failed SwiftData save leaves the ended transcript in memory. Retry never reopens the microphone
    /// and the meeting ID stays the same, allowing the store to deduplicate a partially completed write.
    public func retrySavingStoppedRecording() throws {
        guard !isChangingRecording else { throw RecordingTransitionError.inProgress }
        guard !isRecording, meeting.endedAt != nil, persistFinishedMeeting != nil else {
            throw RecordingTransitionError.noPendingSave
        }
        isChangingRecording = true
        defer { isChangingRecording = false }
        try saveFinishedMeetingIfConfigured(preserveCaptureError: false)
    }

    private func saveFinishedMeetingIfConfigured(preserveCaptureError: Bool) throws {
        guard let persistFinishedMeeting else { return }
        let previousError = preserveCaptureError ? captureError : nil
        do {
            try persistFinishedMeeting(meeting, latestSummary)
        } catch {
            reportCaptureError("Recording stopped, but the meeting was not saved: \(error.localizedDescription). Retry Save.")
            throw error
        }
        reset()
        captureError = previousError
    }
    public func currentSummary() async throws -> String {
        let s = try await summaryText()
        return s.headline.isEmpty ? "Nothing to summarize yet." : s.headline
    }
    public func lastThingSaid() async throws -> String {
        meeting.lines.last(where: { $0.speaker == .them })?.text ?? "I haven't heard the other person yet."
    }
}
