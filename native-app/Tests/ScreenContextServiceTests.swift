#if os(macOS)
import CoreGraphics
import Foundation
import XCTest

@MainActor
final class ScreenContextServiceTests: XCTestCase {
    private final class Permission: ScreenContextPermissionChecking {
        var granted: Bool
        var checks = 0

        init(granted: Bool) { self.granted = granted }

        func isGranted() -> Bool {
            checks += 1
            return granted
        }
    }

    private final class Capturer: ScreenContextFrameCapturing {
        var captures = 0
        var capturedDisplayIDs: [CGDirectDisplayID] = []
        var started: AsyncStream<Void>.Continuation?
        var pending: CheckedContinuation<CGImage, Error>?
        var suspend = false
        var failure: Error?

        func captureSingleFrame(displayID: CGDirectDisplayID) async throws -> CGImage {
            captures += 1
            capturedDisplayIDs.append(displayID)
            started?.yield(())
            if suspend {
                return try await withCheckedThrowingContinuation { pending = $0 }
            }
            if let failure { throw failure }
            return Self.image()
        }

        func resume() {
            pending?.resume(returning: Self.image())
            pending = nil
        }

        private static func image() -> CGImage {
            let context = CGContext(
                data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            return context.makeImage()!
        }
    }

    private func expect(
        _ expected: ScreenContextCaptureError,
        from operation: () async throws -> CGImage
    ) async {
        do {
            _ = try await operation()
            XCTFail("Expected \(expected)")
        } catch let error as ScreenContextCaptureError {
            XCTAssertEqual(error, expected)
        } catch {
            XCTFail("Unexpected error: \(type(of: error))")
        }
    }

    func testBackgroundRequestNeverChecksPermissionOrCaptures() async {
        let privacy = ScreenContextPrivacyState(isPrivateViewEnabled: false)
        let permission = Permission(granted: true)
        let capturer = Capturer()
        let service = ScreenContextService(privacy: privacy, permission: permission, capturer: capturer)

        await expect(.userActionRequired) { try await service.captureOnce(trigger: .background, displayID: 7) }
        XCTAssertEqual(permission.checks, 0)
        XCTAssertEqual(capturer.captures, 0)
    }

    func testPrivateViewBlocksBeforePermissionOrCapture() async {
        let privacy = ScreenContextPrivacyState(isPrivateViewEnabled: true)
        let permission = Permission(granted: false)
        let capturer = Capturer()
        let service = ScreenContextService(privacy: privacy, permission: permission, capturer: capturer)

        await expect(.privateViewEnabled) { try await service.captureOnce(trigger: .userAction, displayID: 7) }
        XCTAssertEqual(permission.checks, 0)
        XCTAssertEqual(capturer.captures, 0)
    }

    func testMissingScreenRecordingPermissionNeverCaptures() async {
        let permission = Permission(granted: false)
        let capturer = Capturer()
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: permission, capturer: capturer
        )

        await expect(.permissionRequired) { try await service.captureOnce(trigger: .userAction, displayID: 7) }
        XCTAssertEqual(permission.checks, 1)
        XCTAssertEqual(capturer.captures, 0)
    }

    func testUserActionReturnsOneInMemoryFrame() async throws {
        let permission = Permission(granted: true)
        let capturer = Capturer()
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: permission, capturer: capturer
        )

        let image = try await service.captureOnce(trigger: .userAction, displayID: 7)
        XCTAssertEqual(image.width, 1)
        XCTAssertEqual(image.height, 1)
        XCTAssertEqual(capturer.captures, 1)
        XCTAssertEqual(capturer.capturedDisplayIDs, [7])
        XCTAssertEqual(permission.checks, 2)
    }

    func testMissingDisplaySelectionNeverChecksPermissionOrCaptures() async {
        let permission = Permission(granted: true)
        let capturer = Capturer()
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: permission, capturer: capturer
        )

        await expect(.displaySelectionRequired) {
            try await service.captureOnce(trigger: .userAction, displayID: nil)
        }
        XCTAssertEqual(permission.checks, 0)
        XCTAssertEqual(capturer.captures, 0)
    }

    func testPrivateViewToggleDuringCaptureDiscardsFrameEvenIfToggledBack() async {
        let privacy = ScreenContextPrivacyState(isPrivateViewEnabled: false)
        let permission = Permission(granted: true)
        let capturer = Capturer()
        capturer.suspend = true
        let (started, signal) = AsyncStream<Void>.makeStream()
        capturer.started = signal
        let service = ScreenContextService(privacy: privacy, permission: permission, capturer: capturer)
        let capture = Task { try await service.captureOnce(trigger: .userAction, displayID: 7) }
        for await _ in started { break }

        privacy.setPrivateViewEnabled(true)
        privacy.setPrivateViewEnabled(false)
        capturer.resume()
        await expect(.privateViewEnabled) { try await capture.value }
        XCTAssertEqual(capturer.captures, 1)
    }

    func testPermissionRevokedDuringCaptureDiscardsFrame() async {
        let permission = Permission(granted: true)
        let capturer = Capturer()
        capturer.suspend = true
        let (started, signal) = AsyncStream<Void>.makeStream()
        capturer.started = signal
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: permission, capturer: capturer
        )
        let capture = Task { try await service.captureOnce(trigger: .userAction, displayID: 7) }
        for await _ in started { break }

        permission.granted = false
        capturer.resume()
        await expect(.permissionRequired) { try await capture.value }
        XCTAssertEqual(capturer.captures, 1)
    }

    func testConcurrentUserActionDoesNotStartSecondCapture() async throws {
        let capturer = Capturer()
        capturer.suspend = true
        let (started, signal) = AsyncStream<Void>.makeStream()
        capturer.started = signal
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: Permission(granted: true), capturer: capturer
        )
        let first = Task { try await service.captureOnce(trigger: .userAction, displayID: 7) }
        for await _ in started { break }

        await expect(.captureInProgress) { try await service.captureOnce(trigger: .userAction, displayID: 7) }
        XCTAssertEqual(capturer.captures, 1)
        capturer.resume()
        _ = try await first.value
        capturer.suspend = false
        let later = try await service.captureOnce(trigger: .userAction, displayID: 9)
        XCTAssertEqual(later.width, 1)
        XCTAssertEqual(capturer.captures, 2)
        XCTAssertEqual(capturer.capturedDisplayIDs, [7, 9])
    }

    func testCaptureErrorDoesNotExposeOSDetails() async {
        let capturer = Capturer()
        capturer.failure = NSError(domain: "sensitive-window-title", code: 42)
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: Permission(granted: true), capturer: capturer
        )

        await expect(.captureFailed) { try await service.captureOnce(trigger: .userAction, displayID: 7) }
    }

    func testPrivateViewPreferenceRestoresAndPersists() {
        let suiteName = "metis.screen-context-test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let first = ScreenContextPrivacyState(restoringFrom: defaults)
        XCTAssertFalse(first.isPrivateViewEnabled)
        first.setPrivateViewEnabled(true)
        XCTAssertTrue(ScreenContextPrivacyState(restoringFrom: defaults).isPrivateViewEnabled)
        first.setPrivateViewEnabled(false)
        XCTAssertFalse(ScreenContextPrivacyState(restoringFrom: defaults).isPrivateViewEnabled)
    }
}
#endif
