import Foundation
import SwiftData
import MetisKit

/// SwiftData persistence for saved meetings — roadmap step 4 (the on-device history the app keeps between
/// launches). The queryable columns (title, dates, line count, summary headline) drive the History list;
/// the full transcript is stored as an encoded blob of MetisKit's `TranscriptLine` values so the domain
/// model stays the single source of truth and ports 1:1 with the shared core. CloudKit sync is a later
/// roadmap step; this is the local store it will build on.
@Model
final class StoredMeeting {
    // Named `meetingID`, not `id`: SwiftData's `PersistentModel` already supplies `Identifiable`'s `id`
    // (the persistent model id), so a second stored `id` would shadow it and confuse `ForEach`/`.sheet(item:)`.
    @Attribute(.unique) var meetingID: UUID
    var title: String
    var startedAt: Date
    var endedAt: Date?
    var lineCount: Int
    var summaryHeadline: String?
    /// JSON-encoded `[TranscriptLine]` — kept as a blob so the shared MetisKit model isn't duplicated as
    /// a second SwiftData schema that could drift from it.
    var linesData: Data

    init(meetingID: UUID, title: String, startedAt: Date, endedAt: Date?, lineCount: Int, summaryHeadline: String?, linesData: Data) {
        self.meetingID = meetingID
        self.title = title
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.lineCount = lineCount
        self.summaryHeadline = summaryHeadline
        self.linesData = linesData
    }

    /// Decoded transcript lines (empty if the blob is somehow unreadable — never throws into the UI).
    var lines: [TranscriptLine] {
        (try? JSONDecoder().decode([TranscriptLine].self, from: linesData)) ?? []
    }
}

@MainActor
enum MeetingStore {
    /// Persist a finished meeting. Returns nil (no-op) for an empty meeting so a Record tapped by mistake
    /// never litters the history with blank rows.
    @discardableResult
    static func save(_ meeting: Meeting, summary: MeetingSummaryText?, into context: ModelContext) throws -> StoredMeeting? {
        guard !meeting.lines.isEmpty else { return nil }
        let id = meeting.id
        let existing = try context.fetch(FetchDescriptor<StoredMeeting>(
            predicate: #Predicate { $0.meetingID == id }
        )).first
        if let existing { return existing }
        let data = try JSONEncoder().encode(meeting.lines)
        let headline = summary?.headline.isEmpty == false ? summary?.headline : nil
        let stored = StoredMeeting(
            meetingID: meeting.id,
            title: meeting.title,
            startedAt: meeting.startedAt,
            endedAt: meeting.endedAt ?? Date(),
            lineCount: meeting.lines.count,
            summaryHeadline: headline,
            linesData: data
        )
        context.insert(stored)
        do {
            try context.save()
        } catch {
            context.rollback()
            throw error
        }
        return stored
    }
}

/// One durable container is shared by the UI and every recording entry point. Constructing it at app
/// launch makes Siri/menu-bar stops independent of a particular window's SwiftData environment.
@MainActor
final class RecordingStore {
    let container: ModelContainer

    init(container: ModelContainer) { self.container = container }
    /// QA builds use an in-memory store so a physical test cannot open the unsandboxed app's existing
    /// default.store. A normal Métis bundle keeps its current persistent location unchanged.
    static func configuration(for bundleIdentifier: String?) -> ModelConfiguration {
        ModelConfiguration(isStoredInMemoryOnly:
            bundleIdentifier?.hasPrefix("com.mantu.metis.native.qa.") == true)
    }

    convenience init() throws {
        let configuration = RecordingStore.configuration(for: Bundle.main.bundleIdentifier)
        try self.init(container: ModelContainer(for: StoredMeeting.self, configurations: configuration))
    }

    @discardableResult
    func save(_ meeting: Meeting, summary: MeetingSummaryText?) throws -> StoredMeeting? {
        try MeetingStore.save(meeting, summary: summary, into: container.mainContext)
    }
}
