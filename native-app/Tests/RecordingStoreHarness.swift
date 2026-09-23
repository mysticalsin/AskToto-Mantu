import Foundation
import MetisKit
import SwiftData

/// App-source integration check without microphone/Speech permissions or a user history database.
/// Compile with App/Store/PersistedModels.swift as documented in README.md.
@main
private struct RecordingStoreHarness {
    @MainActor static func main() throws {
        let configuration = ModelConfiguration(isStoredInMemoryOnly: true)
        let container = try ModelContainer(for: StoredMeeting.self, configurations: configuration)
        let store = RecordingStore(container: container)
        var meeting = Meeting(title: "Persistence probe", startedAt: Date())
        meeting.lines = [TranscriptLine(speaker: .me, text: "Final words", at: Date())]
        meeting.endedAt = Date()

        try store.save(meeting, summary: nil)
        try store.save(meeting, summary: nil)
        let rows = try container.mainContext.fetch(FetchDescriptor<StoredMeeting>())
        precondition(rows.count == 1, "A repeated Stop must not duplicate the meeting")
        precondition(rows[0].meetingID == meeting.id)
        precondition(rows[0].lines.first?.text == "Final words")
        print("SwiftData in-memory save/replay: one row, final line retained")
    }
}
