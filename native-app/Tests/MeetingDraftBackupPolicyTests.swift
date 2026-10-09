import CryptoKit
import Foundation
import MetisKit
import Security
import XCTest

// Hosted adapter contract. These assertions cover Apple's backup-exclusion resource value,
// not every OS or third-party backup service.
private enum DraftBackupTestError: Error {
    case unsafeHome, injectedMetadataFailure, injectedDirectoryFailure
}

private final class BackupFailureProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var rejectedCiphertextFile = false

    func applyOrRejectFile(_ url: URL) throws {
        let isFile = try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
        if isFile, url.pathExtension == "tmp" {
            lock.lock()
            rejectedCiphertextFile = true
            lock.unlock()
            throw DraftBackupTestError.injectedMetadataFailure
        }
        try DraftBackupExclusionPolicy.excludeAndVerify(url)
    }

    var sawCiphertextFile: Bool {
        lock.lock()
        defer { lock.unlock() }
        return rejectedCiphertextFile
    }
}

private final class DirectorySyncFailureProbe: @unchecked Sendable {
    private let lock = NSLock()
    private let rejectedDirectoryName: String
    private var rejectedOnce = false
    private var attempts = 0

    init(rejectingDirectoryNamed name: String) { rejectedDirectoryName = name }

    func synchronizeOrReject(_ url: URL) throws {
        lock.lock()
        if url.lastPathComponent == rejectedDirectoryName { attempts += 1 }
        let shouldReject = url.lastPathComponent == rejectedDirectoryName && !rejectedOnce
        if shouldReject { rejectedOnce = true }
        lock.unlock()
        if shouldReject { throw DraftBackupTestError.injectedDirectoryFailure }
        try DraftDirectorySynchronizer.synchronize(url)
    }

    var sawDirectorySync: Bool {
        lock.lock()
        defer { lock.unlock() }
        return rejectedOnce
    }

    var synchronizationAttempts: Int {
        lock.lock()
        defer { lock.unlock() }
        return attempts
    }
}

final class MeetingDraftBackupPolicyTests: XCTestCase {
    @MainActor func testUnavailableKeychainNeverFallsThroughToKeyGeneration() throws {
        let directory = try ownedDraftsDirectory()
        var generated = false
        var added = false
        do {
            _ = try DraftKeychainProvider.resolve(draftsDirectory: directory,
                read: { throw DraftKeyError.keychain(errSecInteractionNotAllowed) },
                add: { _ in added = true; return Data(repeating: 0xA7, count: 32) },
                random: { generated = true; return Data(repeating: 0xB8, count: 32) })
            XCTFail("An unavailable Keychain must not generate or install a replacement key")
        } catch DraftKeyError.keychain(let status) where status == errSecInteractionNotAllowed {
            XCTAssertFalse(generated)
            XCTAssertFalse(added)
        }
    }

    @MainActor func testMissingKeyCannotBeReplacedWhenDraftFilesAlreadyExist() throws {
        let directory = try ownedDraftsDirectory()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let ciphertext = directory.appendingPathComponent("synthetic-ciphertext.mtd")
        try Data([0x01, 0x02]).write(to: ciphertext, options: .withoutOverwriting)
        do {
            try DraftKeychainProvider.assertNoExistingDrafts(at: directory)
            XCTFail("A missing key must not be regenerated while ciphertext remains")
        } catch DraftKeyError.existingDraftsWithoutKey {
            XCTAssertEqual(try Data(contentsOf: ciphertext), Data([0x01, 0x02]))
        }
    }

    private func ownedDraftsDirectory() throws -> URL {
        let env = ProcessInfo.processInfo.environment
        guard env["CI"] == "true", env["GITHUB_ACTIONS"] == "true",
              let home = env["METIS_TEST_HOME"], let runner = env["RUNNER_TEMP"],
              home == env["HOME"], home == env["CFFIXED_USER_HOME"],
              home == NSHomeDirectory(), home == FileManager.default.homeDirectoryForCurrentUser.path
        else { throw DraftBackupTestError.unsafeHome }
        let root = URL(fileURLWithPath: home, isDirectory: true).standardizedFileURL.resolvingSymlinksInPath()
        let runnerRoot = URL(fileURLWithPath: runner, isDirectory: true).standardizedFileURL.resolvingSymlinksInPath()
        guard root.path.hasPrefix(runnerRoot.path + "/"),
              root.lastPathComponent.hasPrefix("metis-persistence-home-"),
              root.path == URL(fileURLWithPath: home, isDirectory: true).standardizedFileURL.path
        else { throw DraftBackupTestError.unsafeHome }
        return root.appendingPathComponent(UUID().uuidString, isDirectory: true)
            .appendingPathComponent("Library/Application Support/Metis/Drafts", isDirectory: true)
    }

    private func key() -> SymmetricKey {
        SymmetricKey(data: Data(repeating: 0xA7, count: 32)) // synthetic test key only
    }

    private func meeting() -> Meeting {
        Meeting(title: "Synthetic unfinished meeting", startedAt: Date(timeIntervalSince1970: 100))
    }

    private func line(_ ordinal: Int) -> TranscriptLine {
        TranscriptLine(speaker: .them, name: "Synthetic speaker", text: "Synthetic line \(ordinal)",
                       at: Date(timeIntervalSince1970: TimeInterval(100 + ordinal)))
    }

    private func regularFiles(in directory: URL) throws -> [URL] {
        guard let paths = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: [.isRegularFileKey])
        else { throw DraftBackupTestError.unsafeHome }
        var files: [URL] = []
        for case let url as URL in paths {
            if try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true {
                files.append(url)
            }
        }
        return files
    }

    private func assertBackupExcluded(_ url: URL, file: StaticString = #filePath, line: UInt = #line) throws {
        let value = try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        XCTAssertEqual(value, true, "Draft backup exclusion must be read back before commit acknowledgement", file: file, line: line)
    }

    private func assertOwnerOnly(_ url: URL, file: StaticString = #filePath, line: UInt = #line) throws {
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        let permissions = try XCTUnwrap(attributes[.posixPermissions] as? NSNumber, file: file, line: line)
        XCTAssertEqual(permissions.intValue & 0o077, 0, "Drafts must not be readable by group or others", file: file, line: line)
    }

    @MainActor func testAcknowledgedLineLeavesDedicatedDirectoryAndEveryEncryptedFileExcludedFromBackup() async throws {
        let directory = try ownedDraftsDirectory()
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let current = meeting()
        try await journal.append(line(1), to: current)

        try assertBackupExcluded(directory)
        try assertOwnerOnly(directory)
        let files = try regularFiles(in: directory)
        XCTAssertFalse(files.isEmpty, "An acknowledged line must have a durable encrypted file")
        for fileURL in files {
            try assertBackupExcluded(fileURL)
            try assertOwnerOnly(fileURL)
            let bytes = try Data(contentsOf: fileURL)
            XCTAssertNil(bytes.range(of: Data("Synthetic line 1".utf8)), "Draft files must not contain transcript plaintext")
        }
    }

    @MainActor func testControllerDisplayedLineIsRestorableBeforeFinalSaveAndDeletedOnlyAfterSave() async throws {
        let directory = try ownedDraftsDirectory()
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: meeting(), requiresDurableDrafts: true)
        controller.bindDraftJournal(append: { line, meeting in
            try await journal.append(line, to: meeting)
        }, delete: { id in
            try await journal.deleteDraft(meetingID: id)
        })
        let accepted = line(1)
        let appended = await controller.appendDurably(accepted)
        XCTAssertTrue(appended)
        XCTAssertEqual(controller.meeting.lines, [accepted])
        let recovered = try await EncryptedDraftJournal(draftsDirectory: directory, key: key())
            .restoreUnfinished()
        XCTAssertEqual(recovered.first?.lines, [accepted])
        for fileURL in try regularFiles(in: directory) { try assertBackupExcluded(fileURL) }

        var saved: [Meeting] = []
        controller.bindPersistence { meeting, _ in saved.append(meeting) }
        try await controller.stopRecording()
        XCTAssertEqual(saved.first?.lines, [accepted])
        let afterSave = try await EncryptedDraftJournal(draftsDirectory: directory, key: key())
            .restoreUnfinished()
        XCTAssertTrue(afterSave.isEmpty)
    }

    @MainActor func testLaterJournalWriteDoesNotLoseExclusionOnAnyCiphertextFile() async throws {
        let directory = try ownedDraftsDirectory()
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let current = meeting()
        try await journal.append(line(1), to: current)
        try await journal.append(line(2), to: current)

        try assertBackupExcluded(directory)
        let files = try regularFiles(in: directory)
        XCTAssertFalse(files.isEmpty)
        for fileURL in files { try assertBackupExcluded(fileURL) }
        // If the journal uses an atomic replacement on a later write, its new inode is inspected here.
        // An append-only journal cannot claim a replacement path was exercised by this test alone.
    }

    @MainActor func testMetadataFailureDoesNotAcknowledgeAnAppend() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        let firstLine = line(1)
        try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).append(firstLine, to: current)

        let probe = BackupFailureProbe()
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key(),
                                            backupExclusion: { try probe.applyOrRejectFile($0) })

        do {
            try await journal.append(line(2), to: current)
            XCTFail("An append must not acknowledge a line when the ciphertext backup flag fails")
        } catch DraftBackupTestError.injectedMetadataFailure {
            // The fault must reach the second line's new ciphertext, not the header.
        } catch {
            XCTFail("Expected the injected ciphertext metadata failure, got \(type(of: error))")
        }
        XCTAssertTrue(probe.sawCiphertextFile, "The injected failure must reach a created ciphertext file")
        let recovered = try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).restoreUnfinished()
        XCTAssertEqual(recovered.first?.lines, [firstLine], "The unacknowledged line must not enter recovery")
        // The next integration test checks this same failure through the controller/UI seam.
    }

    @MainActor func testBackupExclusionFailurePausesControllerBeforeLineCanAppear() async throws {
        let directory = try ownedDraftsDirectory()
        let probe = BackupFailureProbe()
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key(),
                                            backupExclusion: { try probe.applyOrRejectFile($0) })
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: meeting(), requiresDurableDrafts: true)
        controller.bindDraftJournal(append: { line, meeting in
            try await journal.append(line, to: meeting)
        }, delete: { id in try await journal.deleteDraft(meetingID: id) })
        try await controller.startRecording()
        let appended = await controller.appendDurably(line(1))
        XCTAssertFalse(appended)
        XCTAssertTrue(controller.meeting.lines.isEmpty)
        XCTAssertFalse(controller.isRecording)
        XCTAssertEqual(controller.operationError, .draftWriteFailed)
        XCTAssertTrue(probe.sawCiphertextFile)
    }

    @MainActor func testDirectorySyncFailureDoesNotAcknowledgeOrRecoverNewLine() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        let firstLine = line(1)
        try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).append(firstLine, to: current)

        let probe = DirectorySyncFailureProbe(rejectingDirectoryNamed: current.id.uuidString)
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key(),
            directorySynchronize: { try probe.synchronizeOrReject($0) })
        do {
            try await journal.append(line(2), to: current)
            XCTFail("A line cannot be acknowledged before the renamed directory entry is synchronized")
        } catch DraftBackupTestError.injectedDirectoryFailure {
            // The one-shot fault is followed by a successful cleanup directory sync.
        } catch {
            XCTFail("Expected the injected directory sync failure, got \(type(of: error))")
        }
        XCTAssertTrue(probe.sawDirectorySync)
        let recovered = try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).restoreUnfinished()
        XCTAssertEqual(recovered.first?.lines, [firstLine])
    }

    @MainActor func testExplicitDeleteDoesNotReportSuccessUntilParentDirectorySync() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).append(line(1), to: current)

        let probe = DirectorySyncFailureProbe(rejectingDirectoryNamed: directory.lastPathComponent)
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key(),
            directorySynchronize: { try probe.synchronizeOrReject($0) })
        do {
            try await journal.deleteDraft(meetingID: current.id)
            XCTFail("Deletion must not report success before the parent directory entry is synchronized")
        } catch DraftBackupTestError.injectedDirectoryFailure {
            // The unlink may have happened; the unsynchronized result remains an error to the caller.
        } catch {
            XCTFail("Expected the injected delete sync failure, got \(type(of: error))")
        }
        XCTAssertTrue(probe.sawDirectorySync)
    }

    @MainActor func testRetriedDeleteSynchronizesParentEvenWhenDraftPathIsAlreadyAbsent() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).append(line(1), to: current)

        let probe = DirectorySyncFailureProbe(rejectingDirectoryNamed: directory.lastPathComponent)
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key(),
            directorySynchronize: { try probe.synchronizeOrReject($0) })
        do {
            try await journal.deleteDraft(meetingID: current.id)
            XCTFail("The first delete must fail when the parent directory sync fails")
        } catch DraftBackupTestError.injectedDirectoryFailure {
            // The unlink succeeded, but the parent directory entry was not yet acknowledged.
        }

        XCTAssertEqual(probe.synchronizationAttempts, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath:
            directory.appendingPathComponent(current.id.uuidString).path))

        try await journal.deleteDraft(meetingID: current.id)
        XCTAssertEqual(probe.synchronizationAttempts, 2,
            "A retry must flush the parent even when the draft path is already absent")
        let restored = try await journal.restoreUnfinished()
        XCTAssertTrue(restored.isEmpty)
    }

    @MainActor func testUncommittedCiphertextTempIsExcludedButNeverRestoredAsSpeech() async throws {
        let directory = try ownedDraftsDirectory()
        let id = UUID()
        let meetingDirectory = directory.appendingPathComponent(id.uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: meetingDirectory, withIntermediateDirectories: true)
        let temporary = meetingDirectory.appendingPathComponent(".\(UUID().uuidString).tmp")
        let ciphertext = try XCTUnwrap(AES.GCM.seal(Data("synthetic".utf8), using: key()).combined)
        try ciphertext.write(to: temporary, options: .withoutOverwriting)

        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let inventory = try await journal.restoreInventory()
        XCTAssertTrue(inventory.meetings.isEmpty)
        XCTAssertEqual(inventory.unreadableIDs, [id])
        XCTAssertFalse(inventory.keyVerified)
        try assertBackupExcluded(directory)
        try assertBackupExcluded(meetingDirectory)
        try assertBackupExcluded(temporary)
        XCTAssertTrue(FileManager.default.fileExists(atPath: temporary.path),
                      "An uncommitted temporary must be retained for explicit resolution")
    }

    @MainActor func testTemporarySymlinkIsRejectedBeforeItsTargetCanBeChmodded() async throws {
        let directory = try ownedDraftsDirectory()
        let id = UUID()
        let meetingDirectory = directory.appendingPathComponent(id.uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: meetingDirectory, withIntermediateDirectories: true)
        let sentinel = directory.deletingLastPathComponent().appendingPathComponent("synthetic-sentinel.bin")
        let original = Data("synthetic sentinel".utf8)
        try original.write(to: sentinel, options: .withoutOverwriting)
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: sentinel.path)
        let symlink = meetingDirectory.appendingPathComponent(".\(UUID().uuidString).tmp")
        try FileManager.default.createSymbolicLink(at: symlink, withDestinationURL: sentinel)

        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let inventory = try await journal.restoreInventory()
        XCTAssertEqual(inventory.unreadableIDs, [id])
        XCTAssertFalse(inventory.keyVerified)
        // The protected directory remains, but the symlink target is not touched.
        let attributes = try FileManager.default.attributesOfItem(atPath: sentinel.path)
        let permissions = try XCTUnwrap(attributes[.posixPermissions] as? NSNumber)
        XCTAssertEqual(permissions.intValue & 0o777, 0o644)
        XCTAssertEqual(try Data(contentsOf: sentinel), original)
    }

    @MainActor func testBitFlippedLineIsRejectedWithoutErasingCiphertext() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        try await EncryptedDraftJournal(draftsDirectory: directory, key: key()).append(line(1), to: current)
        let lineFile = try XCTUnwrap(regularFiles(in: directory).first {
            $0.pathExtension == "mtd" && $0.lastPathComponent != "header.mtd"
        })
        var tampered = try Data(contentsOf: lineFile)
        let lastByte = tampered.index(before: tampered.endIndex)
        tampered[lastByte] ^= 0x01
        try tampered.write(to: lineFile, options: .atomic)

        let reopened = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        do {
            _ = try await reopened.restoreUnfinished()
            XCTFail("An unauthenticated line must never be shown as recovered speech")
        } catch {
            // Preserve the tampered file for explicit diagnosis; no silent reset or key rotation.
        }
        XCTAssertEqual(try Data(contentsOf: lineFile), tampered)
        try assertBackupExcluded(lineFile)
        try assertBackupExcluded(directory)
    }

    func testBackupPolicyCanBeReappliedAfterAtomicFileReplacement() throws {
        let directory = try ownedDraftsDirectory()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let fileURL = directory.appendingPathComponent("synthetic-ciphertext.bin")
        try Data([0xA7, 0x01]).write(to: fileURL, options: .atomic)
        try DraftBackupExclusionPolicy.excludeAndVerify(directory)
        try DraftBackupExclusionPolicy.excludeAndVerify(fileURL)
        try assertBackupExcluded(fileURL)

        try Data([0xA7, 0x02]).write(to: fileURL, options: .atomic)
        try DraftBackupExclusionPolicy.excludeAndVerify(fileURL)
        try assertBackupExcluded(fileURL)
        // This verifies the low-level reapplication contract; the journal still needs an integration
        // test for any future replacement path before that path is allowed to acknowledge a line.
    }

    @MainActor func testUnfinishedExcludedDraftRestoresOnSameDeviceUntilExplicitDelete() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        let firstLine = line(1)
        let original = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        try await original.append(firstLine, to: current)

        let reopened = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let recovered = try await reopened.restoreUnfinished()
        XCTAssertEqual(recovered.count, 1)
        XCTAssertEqual(recovered.first?.id, current.id)
        XCTAssertEqual(recovered.first?.lines, [firstLine])
        try assertBackupExcluded(directory)
        for fileURL in try regularFiles(in: directory) { try assertBackupExcluded(fileURL) }

        // A second launch must not silently expire or delete an unresolved draft.
        let openedAgain = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let retained = try await openedAgain.restoreUnfinished()
        XCTAssertEqual(retained.first?.lines, [firstLine])
        try await openedAgain.deleteDraft(meetingID: current.id)
        let afterExplicitDelete = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let deleted = try await afterExplicitDelete.restoreUnfinished()
        XCTAssertTrue(deleted.isEmpty)
    }

    @MainActor func testWrongKeyCannotSilentlyReplaceOrEraseExistingCiphertext() async throws {
        let directory = try ownedDraftsDirectory()
        let current = meeting()
        let original = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        try await original.append(line(1), to: current)
        let files = try regularFiles(in: directory)
        XCTAssertFalse(files.isEmpty)
        var before: [URL: Data] = [:]
        for fileURL in files { before[fileURL] = try Data(contentsOf: fileURL) }

        let unrelatedKey = SymmetricKey(data: Data(repeating: 0xB8, count: 32))
        let cannotDecrypt = EncryptedDraftJournal(draftsDirectory: directory, key: unrelatedKey)
        do {
            _ = try await cannotDecrypt.restoreUnfinished()
            XCTFail("An existing encrypted draft must not be silently replaced when its key is wrong")
        } catch {
            // Key mismatch is a recoverable error state; exact presentation belongs to the UI layer.
        }

        XCTAssertEqual(try regularFiles(in: directory).count, files.count)
        for (fileURL, ciphertext) in before {
            XCTAssertEqual(try Data(contentsOf: fileURL), ciphertext)
            try assertBackupExcluded(fileURL)
        }
        try assertBackupExcluded(directory)
    }

    @MainActor func testDamagedDraftDoesNotHideHealthyDraftOrEraseCiphertext() async throws {
        let directory = try ownedDraftsDirectory()
        let writer = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let healthy = meeting()
        let damaged = meeting()
        let healthyLine = line(1)
        try await writer.append(healthyLine, to: healthy)
        try await writer.append(line(2), to: damaged)
        let damagedFile = try XCTUnwrap(regularFiles(in: directory).first {
            $0.deletingLastPathComponent().lastPathComponent == damaged.id.uuidString &&
                $0.lastPathComponent != "header.mtd"
        })
        var ciphertext = try Data(contentsOf: damagedFile)
        ciphertext[ciphertext.index(before: ciphertext.endIndex)] ^= 0x01
        try ciphertext.write(to: damagedFile, options: .atomic)

        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let inventory = try await journal.restoreInventory()
        XCTAssertEqual(inventory.meetings.map(\.id), [healthy.id])
        XCTAssertEqual(inventory.unreadableIDs, [damaged.id])
        XCTAssertTrue(inventory.keyVerified)
        XCTAssertEqual(try Data(contentsOf: damagedFile), ciphertext)

        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: Meeting(title: "Fresh", startedAt: Date()), requiresDurableDrafts: true)
        let state = DraftRecoveryState()
        state.install(inventory: inventory, controller: controller,
            append: { line, meeting in try await journal.append(line, to: meeting) },
            delete: { id in try await journal.deleteDraft(meetingID: id) })
        XCTAssertFalse(controller.isDraftReady)
        XCTAssertTrue(state.resume(healthy.id, controller: controller))
        XCTAssertTrue(controller.isDraftReady)
        XCTAssertEqual(controller.meeting.lines, [healthyLine])
        XCTAssertEqual(state.unreadableDraftIDs, [damaged.id])
        XCTAssertEqual(try Data(contentsOf: damagedFile), ciphertext)
    }

    @MainActor func testOnlyUnreadableDraftBlocksCaptureUntilExplicitDelete() async throws {
        let directory = try ownedDraftsDirectory()
        let damaged = meeting()
        try await EncryptedDraftJournal(draftsDirectory: directory, key: key())
            .append(line(1), to: damaged)
        let lineFile = try XCTUnwrap(regularFiles(in: directory).first {
            $0.lastPathComponent != "header.mtd"
        })
        var ciphertext = try Data(contentsOf: lineFile)
        ciphertext[ciphertext.index(before: ciphertext.endIndex)] ^= 0x01
        try ciphertext.write(to: lineFile, options: .atomic)

        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let inventory = try await journal.restoreInventory()
        XCTAssertTrue(inventory.meetings.isEmpty)
        XCTAssertEqual(inventory.unreadableIDs, [damaged.id])
        XCTAssertFalse(inventory.keyVerified)
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: Meeting(title: "Fresh", startedAt: Date()), requiresDurableDrafts: true)
        let state = DraftRecoveryState()
        state.install(inventory: inventory, controller: controller,
            append: { line, meeting in try await journal.append(line, to: meeting) },
            delete: { id in try await journal.deleteDraft(meetingID: id) })
        XCTAssertFalse(controller.isDraftReady)
        XCTAssertEqual(try Data(contentsOf: lineFile), ciphertext)

        try await state.delete(damaged.id, controller: controller)

        XCTAssertTrue(controller.isDraftReady)
        XCTAssertTrue(state.unreadableDraftIDs.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: lineFile.path))
    }

    @MainActor func testStaleDeleteFromSecondWindowCannotEraseResumedDraft() async throws {
        let directory = try ownedDraftsDirectory()
        let recovered = meeting()
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let recoveredLine = line(1)
        try await journal.append(recoveredLine, to: recovered)
        let inventory = try await journal.restoreInventory()
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: Meeting(title: "Fresh", startedAt: Date()), requiresDurableDrafts: true)
        let state = DraftRecoveryState()
        var deleteCalls = 0
        state.install(inventory: inventory, controller: controller,
            append: { line, meeting in try await journal.append(line, to: meeting) },
            delete: { id in
                deleteCalls += 1
                try await journal.deleteDraft(meetingID: id)
            })

        let staleConfirmationID = recovered.id // window A opened confirmation
        XCTAssertTrue(state.resume(recovered.id, controller: controller)) // window B resumed
        do {
            try await state.delete(staleConfirmationID, controller: controller)
            XCTFail("A stale confirmation must not delete the active draft")
        } catch DraftRecoverySelectionError.staleSelection {
            XCTAssertEqual(deleteCalls, 0)
        }
        let stillPresent = try await EncryptedDraftJournal(draftsDirectory: directory, key: key())
            .restoreUnfinished()
        XCTAssertEqual(stillPresent.first?.id, recovered.id)
        XCTAssertEqual(controller.meeting.lines, [recoveredLine])
    }

    @MainActor func testResumeCannotRaceAnInFlightDeleteFromAnotherWindow() async throws {
        let recovered = meeting()
        let inventory = DraftRestoreInventory(meetings: [recovered], unreadableIDs: [],
                                              unrecognizedEntryCount: 0)
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: Meeting(title: "Fresh", startedAt: Date()), requiresDurableDrafts: true)
        let state = DraftRecoveryState()
        let entered = expectation(description: "Delete reached its async file operation")
        var release: CheckedContinuation<Void, Never>?
        state.install(inventory: inventory, controller: controller,
            append: { _, _ in }, delete: { _ in
                await withCheckedContinuation { continuation in
                    release = continuation
                    entered.fulfill()
                }
            })

        let deletion = Task { try await state.delete(recovered.id, controller: controller) }
        await fulfillment(of: [entered], timeout: 5)
        XCTAssertFalse(state.resume(recovered.id, controller: controller))
        XCTAssertTrue(controller.meeting.lines.isEmpty)
        let unblock = try XCTUnwrap(release)
        unblock.resume()
        try await deletion.value
        XCTAssertTrue(state.recoveredDrafts.isEmpty)
    }

    @MainActor func testFailedDeleteLeavesUnreadableDraftAvailableForExplicitRetry() async throws {
        let id = UUID()
        let inventory = DraftRestoreInventory(meetings: [], unreadableIDs: [id],
                                              unrecognizedEntryCount: 0)
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: Meeting(title: "Fresh", startedAt: Date()), requiresDurableDrafts: true)
        let state = DraftRecoveryState()
        var attempts = 0
        state.install(inventory: inventory, controller: controller,
            append: { _, _ in }, delete: { _ in
                attempts += 1
                if attempts == 1 { throw DraftBackupTestError.injectedDirectoryFailure }
            })
        do {
            try await state.delete(id, controller: controller)
            XCTFail("A failed deletion must remain unresolved")
        } catch DraftBackupTestError.injectedDirectoryFailure {
            XCTAssertEqual(state.unreadableDraftIDs, [id])
            XCTAssertFalse(controller.isDraftReady)
        }

        try await state.delete(id, controller: controller)
        XCTAssertEqual(attempts, 2)
        XCTAssertTrue(state.unreadableDraftIDs.isEmpty)
        XCTAssertTrue(controller.isDraftReady)
    }

    @MainActor func testUnknownEntryRemainsUnresolvedAndBlocksUnverifiedCapture() async throws {
        let directory = try ownedDraftsDirectory()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let unknown = directory.appendingPathComponent("unrecognized-entry.bin")
        try Data([0xA7]).write(to: unknown, options: .withoutOverwriting)
        let journal = EncryptedDraftJournal(draftsDirectory: directory, key: key())
        let inventory = try await journal.restoreInventory()
        XCTAssertEqual(inventory.unrecognizedEntryCount, 1)
        XCTAssertFalse(inventory.keyVerified)
        let controller = MeetingController(intelligence: HeuristicIntelligence(),
            meeting: Meeting(title: "Fresh", startedAt: Date()), requiresDurableDrafts: true)
        let state = DraftRecoveryState()
        state.install(inventory: inventory, controller: controller,
            append: { line, meeting in try await journal.append(line, to: meeting) },
            delete: { id in try await journal.deleteDraft(meetingID: id) })
        XCTAssertFalse(controller.isDraftReady)
        XCTAssertEqual(state.unresolvedCount, 1)
        XCTAssertEqual(try Data(contentsOf: unknown), Data([0xA7]))
    }
}
