import Foundation
import MetisKit
import Observation

enum DraftRecoverySelectionError: Error {
    case staleSelection
}

/// One recovery inventory for all windows sharing the meeting controller. The main-actor
/// reservation prevents a stale confirmation in one window from deleting a draft another
/// window just resumed, even while an asynchronous file deletion is in flight.
@Observable
@MainActor
final class DraftRecoveryState {
    @ObservationIgnored private var deleteDraft: (@MainActor (UUID) async throws -> Void)?
    @ObservationIgnored private var deletingIDs = Set<UUID>()
    @ObservationIgnored private var preparationInProgress = false
    private(set) var recoveredDrafts: [Meeting] = []
    private(set) var unreadableDraftIDs: [UUID] = []
    private(set) var unrecognizedEntryCount = 0
    private(set) var keyVerified = false
    private(set) var setupFailed = false

    var unresolvedCount: Int {
        recoveredDrafts.count + unreadableDraftIDs.count + unrecognizedEntryCount
    }

    func prepare(controller: MeetingController) async {
        guard deleteDraft == nil, !preparationInProgress else { return }
        preparationInProgress = true
        defer { preparationInProgress = false }
        do {
            let directory = try EncryptedDraftJournal.applicationSupportDraftsDirectory()
            let key = try DraftKeychainProvider.loadOrCreate(draftsDirectory: directory)
            let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key)
            let inventory = try await journal.restoreInventory()
            install(inventory: inventory, controller: controller,
                append: { line, meeting in try await journal.append(line, to: meeting) },
                delete: { id in try await journal.deleteDraft(meetingID: id) })
        } catch {
            // Keychain or root-directory failures remain global and fail closed. Never expose
            // raw filesystem paths, Keychain status, or transcript material in the UI.
            setupFailed = true
            controller.reportDraftUnavailable()
        }
    }

    /// The injectable seam is used only by synthetic hosted tests; production closures bind the
    /// one journal actor after its inventory has been restored.
    func install(
        inventory: DraftRestoreInventory,
        controller: MeetingController,
        append: @escaping @MainActor (TranscriptLine, Meeting) async throws -> Void,
        delete: @escaping @MainActor (UUID) async throws -> Void
    ) {
        guard deleteDraft == nil else { return }
        controller.bindDraftJournal(append: append, delete: delete,
                                    hasPendingRecovery: inventory.hasUnresolvedEntries)
        deleteDraft = delete
        recoveredDrafts = inventory.meetings
        unreadableDraftIDs = inventory.unreadableIDs
        unrecognizedEntryCount = inventory.unrecognizedEntryCount
        keyVerified = inventory.keyVerified
        setupFailed = false
        if !inventory.hasUnresolvedEntries { controller.completeRecoveryWithoutResume() }
    }

    @discardableResult
    func resume(_ id: UUID, controller: MeetingController) -> Bool {
        guard !deletingIDs.contains(id),
              let draft = recoveredDrafts.first(where: { $0.id == id }),
              controller.resumeDraft(draft)
        else { return false }
        recoveredDrafts.removeAll { $0.id == id }
        return true
    }

    func delete(_ id: UUID, controller: MeetingController) async throws {
        guard let deleteDraft,
              !deletingIDs.contains(id),
              recoveredDrafts.contains(where: { $0.id == id }) || unreadableDraftIDs.contains(id),
              controller.meeting.id != id
        else { throw DraftRecoverySelectionError.staleSelection }

        deletingIDs.insert(id) // reserve before the first await
        defer { deletingIDs.remove(id) }
        try await deleteDraft(id)
        recoveredDrafts.removeAll { $0.id == id }
        unreadableDraftIDs.removeAll { $0 == id }
        if recoveredDrafts.isEmpty && unrecognizedEntryCount == 0 &&
            (keyVerified || unreadableDraftIDs.isEmpty) {
            controller.completeRecoveryWithoutResume()
        }
    }
}
