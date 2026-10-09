import CryptoKit
import Darwin
import Foundation
import MetisKit

enum DraftJournalError: Error {
    case invalidEntry
    case backupExclusionUnavailable
    case unsupportedVersion
    case oversizedRecord
    case missingHeader
    case noncontiguousLines
    case conflictingLine
    case meetingChanged
    case invalidCiphertext
    case cleanupFailed
    case unreadableDrafts
}

struct DraftRestoreInventory: Sendable {
    let meetings: [Meeting]
    let unreadableIDs: [UUID]
    let unrecognizedEntryCount: Int

    /// A successful authenticated header proves that the loaded key opens this installation's
    /// drafts. If none opens, a wrong or lost key cannot be distinguished from corruption.
    var keyVerified: Bool { !meetings.isEmpty }
    var hasUnresolvedEntries: Bool {
        !meetings.isEmpty || !unreadableIDs.isEmpty || unrecognizedEntryCount > 0
    }
}

/// The backup flag is guidance to Apple's backup services, not protection against third-party
/// backup tools. Check the file itself as well as its parent: an atomic replacement has a new inode.
enum DraftBackupExclusionPolicy {
    static func excludeAndVerify(_ url: URL) throws {
        let kind = try url.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard kind.isSymbolicLink != true,
              kind.isDirectory == true || kind.isRegularFile == true
        else { throw DraftJournalError.invalidEntry }

        var resourceValues = URLResourceValues()
        resourceValues.isExcludedFromBackup = true
        var writableURL = url
        try writableURL.setResourceValues(resourceValues)

        // Read through a fresh URL so a cached resource value cannot masquerade as disk metadata.
        let readback = try URL(fileURLWithPath: url.path)
            .resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        guard readback == true else { throw DraftJournalError.backupExclusionUnavailable }
    }
}

/// Flush the directory entry after a rename or delete. Flushing the file alone does not make
/// its name durable. A failure prevents the caller from reporting a committed append/delete.
enum DraftDirectorySynchronizer {
    static func synchronize(_ directory: URL) throws {
        var descriptor: Int32
        repeat {
            descriptor = directory.path.withCString {
                Darwin.open($0, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            }
        } while descriptor == -1 && errno == EINTR
        guard descriptor >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }

        var result: Int32
        repeat {
            result = Darwin.fsync(descriptor)
        } while result == -1 && errno == EINTR
        let syncError = errno
        let closeResult = Darwin.close(descriptor)
        let closeError = errno
        guard result == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(syncError)) }
        guard closeResult == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(closeError))
        }
    }
}

/// An app-owned, local-only encrypted draft seam. A caller supplies a Keychain-backed key; this
/// adapter never creates or replaces one. The controller still needs to await `append` *before*
/// publishing a line, and to reconcile the final saved meeting before explicitly deleting a draft.
actor EncryptedDraftJournal {
    static func applicationSupportDraftsDirectory() throws -> URL {
        guard let support = FileManager.default.urls(
            for: .applicationSupportDirectory, in: .userDomainMask
        ).first else { throw DraftJournalError.invalidEntry }
        return support.appendingPathComponent("Metis", isDirectory: true)
            .appendingPathComponent("Drafts", isDirectory: true)
    }

    private struct Header: Codable {
        let version: Int
        let meetingID: UUID
        let title: String
        let startedAt: Date
    }

    private struct LineRecord: Codable {
        let version: Int
        let meetingID: UUID
        let sequence: Int
        let line: TranscriptLine
    }

    private static let version = 1
    private static let maxPlaintextBytes = 1_048_576
    private static let maxCiphertextBytes = maxPlaintextBytes + 64
    private let draftsDirectory: URL
    private let key: SymmetricKey
    private let backupExclusion: @Sendable (URL) throws -> Void
    private let directorySynchronize: @Sendable (URL) throws -> Void
    private var loaded: [UUID: Meeting] = [:]

    init(
        draftsDirectory: URL,
        key: SymmetricKey,
        backupExclusion: @escaping @Sendable (URL) throws -> Void = {
            try DraftBackupExclusionPolicy.excludeAndVerify($0)
        },
        directorySynchronize: @escaping @Sendable (URL) throws -> Void = {
            try DraftDirectorySynchronizer.synchronize($0)
        }
    ) {
        self.draftsDirectory = draftsDirectory
        self.key = key
        self.backupExclusion = backupExclusion
        self.directorySynchronize = directorySynchronize
    }

    func append(_ line: TranscriptLine, to meeting: Meeting) throws {
        try ensureDirectory(draftsDirectory)
        let meetingDirectory = directory(for: meeting.id)
        var current: Meeting
        if let prior = loaded[meeting.id] {
            current = prior
        } else if FileManager.default.fileExists(atPath: meetingDirectory.path) {
            let headerURL = meetingDirectory.appendingPathComponent("header.mtd")
            if FileManager.default.fileExists(atPath: headerURL.path) {
                current = try readMeeting(at: meetingDirectory, id: meeting.id)
            } else {
                guard try containsOnlyUncommittedTemporaries(meetingDirectory)
                else { throw DraftJournalError.missingHeader }
                try writeHeader(for: meeting, at: meetingDirectory)
                current = Meeting(id: meeting.id, title: meeting.title, startedAt: meeting.startedAt)
            }
        } else {
            try ensureDirectory(meetingDirectory)
            try writeHeader(for: meeting, at: meetingDirectory)
            current = Meeting(id: meeting.id, title: meeting.title, startedAt: meeting.startedAt)
        }

        try verifyDirectory(meetingDirectory)
        guard current.title == meeting.title, current.startedAt == meeting.startedAt
        else { throw DraftJournalError.meetingChanged }
        if let existing = current.lines.first(where: { $0.id == line.id }) {
            guard existing == line else { throw DraftJournalError.conflictingLine }
            loaded[meeting.id] = current
            return
        }

        let sequence = current.lines.count + 1
        let record = LineRecord(version: Self.version, meetingID: meeting.id,
                                sequence: sequence, line: line)
        try writeEncrypted(try JSONEncoder().encode(record),
                           to: meetingDirectory.appendingPathComponent(lineFilename(sequence)),
                           authenticating: associatedData(meeting.id, role: "line", sequence: sequence))
        current.lines.append(line)
        loaded[meeting.id] = current
    }

    /// Authenticated files detect corruption, swaps and interior gaps, but not removal of an
    /// entire valid suffix. Rollback detection needs a separately protected high-water mark.
    func restoreUnfinished() throws -> [Meeting] {
        let inventory = try restoreInventory()
        guard inventory.unreadableIDs.isEmpty, inventory.unrecognizedEntryCount == 0
        else { throw DraftJournalError.unreadableDrafts }
        return inventory.meetings
    }

    /// Isolate a damaged draft rather than hiding healthy meetings. Never erase unreadable
    /// ciphertext. If no header authenticates, the caller must keep capture paused until the
    /// user explicitly resolves the entries, because key loss and corruption look identical.
    func restoreInventory() throws -> DraftRestoreInventory {
        try ensureDirectory(draftsDirectory)
        let entries = try FileManager.default.contentsOfDirectory(
            at: draftsDirectory, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey]
        )
        var restored: [Meeting] = []
        var unreadable: [UUID] = []
        var unrecognized = 0
        for entry in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            if entry.lastPathComponent == ".DS_Store" { continue }
            guard let id = UUID(uuidString: entry.lastPathComponent) else {
                unrecognized += 1
                continue
            }
            do {
                guard FileManager.default.fileExists(atPath: entry.appendingPathComponent("header.mtd").path)
                else {
                    // Even an uncommitted ciphertext temp belongs to an unresolved draft. It
                    // must not silently disappear from recovery or prove the current key.
                    _ = try containsOnlyUncommittedTemporaries(entry)
                    loaded.removeValue(forKey: id)
                    unreadable.append(id)
                    continue
                }
                let meeting = try readMeeting(at: entry, id: id)
                loaded[id] = meeting
                restored.append(meeting)
            } catch {
                loaded.removeValue(forKey: id)
                unreadable.append(id)
            }
        }
        return DraftRestoreInventory(meetings: restored, unreadableIDs: unreadable,
                                     unrecognizedEntryCount: unrecognized)
    }

    /// Must be called only after explicit user deletion or verified final-save reconciliation.
    func deleteDraft(meetingID: UUID) throws {
        try ensureDirectory(draftsDirectory)
        let meetingDirectory = directory(for: meetingID)
        if FileManager.default.fileExists(atPath: meetingDirectory.path) {
            try verifyDirectory(meetingDirectory)
            try FileManager.default.removeItem(at: meetingDirectory)
        }
        // A prior attempt may have unlinked the draft but failed to flush its parent entry.
        // Re-sync even when the path is absent before acknowledging a retry.
        try directorySynchronize(draftsDirectory)
        loaded.removeValue(forKey: meetingID)
    }

    private func directory(for id: UUID) -> URL {
        draftsDirectory.appendingPathComponent(id.uuidString, isDirectory: true)
    }

    private func lineFilename(_ sequence: Int) -> String {
        String(format: "%012d.mtd", sequence)
    }

    private func associatedData(_ id: UUID, role: String, sequence: Int) -> Data {
        Data("com.mantu.metis.draft/v1|\(id.uuidString)|\(role)|\(sequence)".utf8)
    }

    private func writeHeader(for meeting: Meeting, at directory: URL) throws {
        let header = Header(version: Self.version, meetingID: meeting.id,
                            title: meeting.title, startedAt: meeting.startedAt)
        try writeEncrypted(try JSONEncoder().encode(header),
                           to: directory.appendingPathComponent("header.mtd"),
                           authenticating: associatedData(meeting.id, role: "header", sequence: 0))
    }

    private func containsOnlyUncommittedTemporaries(_ directory: URL) throws -> Bool {
        try verifyDirectory(directory)
        let entries = try FileManager.default.contentsOfDirectory(at: directory,
            includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        for entry in entries {
            if entry.lastPathComponent == ".DS_Store" { continue }
            guard entry.lastPathComponent.hasPrefix("."), entry.pathExtension == "tmp"
            else { return false }
            try protectCiphertextFile(entry)
        }
        return true
    }

    private func ensureDirectory(_ url: URL) throws {
        let alreadyPresent = FileManager.default.fileExists(atPath: url.path)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        try verifyDirectory(url)
        if !alreadyPresent { try directorySynchronize(url.deletingLastPathComponent()) }
    }

    private func verifyDirectory(_ url: URL) throws {
        let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard values.isDirectory == true, values.isSymbolicLink != true
        else { throw DraftJournalError.invalidEntry }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
        try backupExclusion(url)
    }

    private func writeEncrypted(_ plaintext: Data, to url: URL, authenticating aad: Data) throws {
        guard plaintext.count <= Self.maxPlaintextBytes else { throw DraftJournalError.oversizedRecord }
        guard !FileManager.default.fileExists(atPath: url.path) else { throw DraftJournalError.conflictingLine }
        let sealed = try AES.GCM.seal(plaintext, using: key, authenticating: aad)
        guard let ciphertext = sealed.combined,
              ciphertext.count <= Self.maxCiphertextBytes
        else { throw DraftJournalError.invalidCiphertext }

        // An exclusively created temporary file is sealed before it is renamed into the journal.
        // Both names contain ciphertext only; the dedicated parent was excluded first.
        let temporaryURL = url.deletingLastPathComponent()
            .appendingPathComponent(".\(UUID().uuidString).tmp")
        var moved = false
        do {
            try ciphertext.write(to: temporaryURL, options: .withoutOverwriting)
            try FileManager.default.setAttributes([.posixPermissions: 0o600],
                ofItemAtPath: temporaryURL.path)
            try backupExclusion(temporaryURL)
            try synchronize(temporaryURL)
            guard !FileManager.default.fileExists(atPath: url.path) else {
                throw DraftJournalError.conflictingLine
            }
            try FileManager.default.moveItem(at: temporaryURL, to: url)
            moved = true
            try backupExclusion(url)
            try synchronize(url)
            try directorySynchronize(url.deletingLastPathComponent())
        } catch {
            // Do not acknowledge an unexcluded or unsynchronized file. Preserve older records.
            let uncommitted = moved ? url : temporaryURL
            if FileManager.default.fileExists(atPath: uncommitted.path) {
                do {
                    try FileManager.default.removeItem(at: uncommitted)
                    try directorySynchronize(url.deletingLastPathComponent())
                } catch { throw DraftJournalError.cleanupFailed }
            }
            throw error
        }
    }

    private func synchronize(_ url: URL) throws {
        let handle = try FileHandle(forWritingTo: url)
        do {
            try handle.synchronize()
            try handle.close()
        } catch {
            try? handle.close()
            throw error
        }
    }

    private func readMeeting(at directory: URL, id: UUID) throws -> Meeting {
        try verifyDirectory(directory)
        let headerURL = directory.appendingPathComponent("header.mtd")
        guard FileManager.default.fileExists(atPath: headerURL.path)
        else { throw DraftJournalError.missingHeader }
        let header: Header = try readEncrypted(headerURL,
            authenticating: associatedData(id, role: "header", sequence: 0))
        guard header.version == Self.version else { throw DraftJournalError.unsupportedVersion }
        guard header.meetingID == id else { throw DraftJournalError.invalidCiphertext }

        let entries = try FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey]
        )
        var sequences: [Int: URL] = [:]
        for entry in entries where entry.lastPathComponent != "header.mtd" {
            if entry.lastPathComponent == ".DS_Store" { continue }
            if entry.lastPathComponent.hasPrefix("."), entry.pathExtension == "tmp" {
                // A killed writer can leave a ciphertext-only, uncommitted temp file. Keep it
                // excluded and preserve it for diagnosis; it is never a displayed draft line.
                try protectCiphertextFile(entry)
                continue
            }
            let stem = entry.deletingPathExtension().lastPathComponent
            guard entry.pathExtension == "mtd", let sequence = Int(stem),
                  sequence > 0, lineFilename(sequence) == entry.lastPathComponent,
                  sequences[sequence] == nil
            else { throw DraftJournalError.invalidEntry }
            sequences[sequence] = entry
        }

        var meeting = Meeting(id: id, title: header.title, startedAt: header.startedAt)
        var lineIDs = Set<UUID>()
        if !sequences.isEmpty {
            for sequence in 1...sequences.count {
                guard let file = sequences[sequence] else { throw DraftJournalError.noncontiguousLines }
                let record: LineRecord = try readEncrypted(file,
                    authenticating: associatedData(id, role: "line", sequence: sequence))
                guard record.version == Self.version else { throw DraftJournalError.unsupportedVersion }
                guard record.meetingID == id, record.sequence == sequence,
                      lineIDs.insert(record.line.id).inserted
                else { throw DraftJournalError.invalidCiphertext }
                meeting.lines.append(record.line)
            }
        }
        return meeting
    }

    private func readEncrypted<T: Decodable>(_ url: URL, authenticating aad: Data) throws -> T {
        try protectCiphertextFile(url)
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let ciphertext = try handle.read(upToCount: Self.maxCiphertextBytes + 1) ?? Data()
        guard ciphertext.count <= Self.maxCiphertextBytes else { throw DraftJournalError.oversizedRecord }
        let box = try AES.GCM.SealedBox(combined: ciphertext)
        let plaintext = try AES.GCM.open(box, using: key, authenticating: aad)
        guard plaintext.count <= Self.maxPlaintextBytes else { throw DraftJournalError.oversizedRecord }
        return try JSONDecoder().decode(T.self, from: plaintext)
    }

    private func protectCiphertextFile(_ url: URL) throws {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let size = values.fileSize, size <= Self.maxCiphertextBytes
        else { throw DraftJournalError.invalidEntry }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        try backupExclusion(url)
    }
}
