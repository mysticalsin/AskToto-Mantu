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
        var started: AsyncStream<Void>.Continuation?
        var pending: CheckedContinuation<CGImage, Error>?
        var suspend = false
        var failure: Error?

        func captureSingleFrame() async throws -> CGImage {
            captures += 1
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

        await expect(.userActionRequired) { try await service.captureOnce(trigger: .background) }
        XCTAssertEqual(permission.checks, 0)
        XCTAssertEqual(capturer.captures, 0)
    }

    func testPrivateViewBlocksBeforePermissionOrCapture() async {
        let privacy = ScreenContextPrivacyState(isPrivateViewEnabled: true)
        let permission = Permission(granted: false)
        let capturer = Capturer()
        let service = ScreenContextService(privacy: privacy, permission: permission, capturer: capturer)

        await expect(.privateViewEnabled) { try await service.captureOnce(trigger: .userAction) }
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

        await expect(.permissionRequired) { try await service.captureOnce(trigger: .userAction) }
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

        let image = try await service.captureOnce(trigger: .userAction)
        XCTAssertEqual(image.width, 1)
        XCTAssertEqual(image.height, 1)
        XCTAssertEqual(capturer.captures, 1)
        XCTAssertEqual(permission.checks, 2)
    }

    func testPrivateViewToggleDuringCaptureDiscardsFrameEvenIfToggledBack() async {
        let privacy = ScreenContextPrivacyState(isPrivateViewEnabled: false)
        let permission = Permission(granted: true)
        let capturer = Capturer()
        capturer.suspend = true
        let (started, signal) = AsyncStream<Void>.makeStream()
        capturer.started = signal
        let service = ScreenContextService(privacy: privacy, permission: permission, capturer: capturer)
        let capture = Task { try await service.captureOnce(trigger: .userAction) }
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
        let capture = Task { try await service.captureOnce(trigger: .userAction) }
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
        let first = Task { try await service.captureOnce(trigger: .userAction) }
        for await _ in started { break }

        await expect(.captureInProgress) { try await service.captureOnce(trigger: .userAction) }
        XCTAssertEqual(capturer.captures, 1)
        capturer.resume()
        _ = try await first.value
        capturer.suspend = false
        let later = try await service.captureOnce(trigger: .userAction)
        XCTAssertEqual(later.width, 1)
        XCTAssertEqual(capturer.captures, 2)
    }

    func testCaptureErrorDoesNotExposeOSDetails() async {
        let capturer = Capturer()
        capturer.failure = NSError(domain: "sensitive-window-title", code: 42)
        let service = ScreenContextService(
            privacy: ScreenContextPrivacyState(isPrivateViewEnabled: false),
            permission: Permission(granted: true), capturer: capturer
        )

        await expect(.captureFailed) { try await service.captureOnce(trigger: .userAction) }
    }
}
#endif
