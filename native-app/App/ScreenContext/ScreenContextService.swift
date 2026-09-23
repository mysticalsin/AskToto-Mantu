#if os(macOS)
import AppKit
import CoreGraphics
import Foundation
import Observation
import ScreenCaptureKit

/// A screen frame is sensitive meeting context. Callers must opt in for each capture; this service
/// never starts a stream, writes a file, or sends the frame over a network.
enum ScreenContextCaptureTrigger: Sendable {
    case userAction
    case background
}

enum ScreenContextCaptureError: Error, LocalizedError, Equatable {
    case userActionRequired
    case privateViewEnabled
    case displaySelectionRequired
    case permissionRequired
    case captureInProgress
    case noDisplay
    case captureFailed

    var errorDescription: String? {
        switch self {
        case .userActionRequired:
            "Choose Capture Screen before Métis reads the screen."
        case .privateViewEnabled:
            "Screen capture is off in Private View."
        case .displaySelectionRequired:
            "Choose the display you want Métis to capture."
        case .permissionRequired:
            "Allow Screen Recording in System Settings, then relaunch Métis."
        case .captureInProgress:
            "A screen capture is already in progress."
        case .noDisplay:
            "No display is available for screen capture."
        case .captureFailed:
            "Métis could not capture the screen. Try again."
        }
    }
}

/// The owner of the Private View control updates this state, including when restoring its saved value.
/// A revision catches an on-then-off toggle while an asynchronous screenshot is in flight.
@Observable
@MainActor
final class ScreenContextPrivacyState {
    static let storageKey = "metis.privateView"
    private(set) var isPrivateViewEnabled: Bool
    private(set) var revision: UInt64 = 0
    @ObservationIgnored private let defaults: UserDefaults?

    init(isPrivateViewEnabled: Bool) {
        self.isPrivateViewEnabled = isPrivateViewEnabled
        self.defaults = nil
    }

    init(restoringFrom defaults: UserDefaults) {
        self.isPrivateViewEnabled = defaults.bool(forKey: Self.storageKey)
        self.defaults = defaults
    }

    func setPrivateViewEnabled(_ enabled: Bool) {
        guard enabled != isPrivateViewEnabled else { return }
        isPrivateViewEnabled = enabled
        revision &+= 1
        defaults?.set(enabled, forKey: Self.storageKey)
    }
}

struct ScreenContextDisplayOption: Identifiable, Equatable {
    let id: CGDirectDisplayID
    let name: String
}

@MainActor
enum ScreenContextDisplayCatalog {
    static func available() -> [ScreenContextDisplayOption] {
        NSScreen.screens.enumerated().compactMap { index, screen in
            guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")]
                as? NSNumber else { return nil }
            return ScreenContextDisplayOption(
                id: number.uint32Value, name: "Display \(index + 1) · \(screen.localizedName)"
            )
        }
    }
}

@MainActor
protocol ScreenContextPermissionChecking {
    func isGranted() -> Bool
}

@MainActor
protocol ScreenContextFrameCapturing {
    func captureSingleFrame(displayID: CGDirectDisplayID) async throws -> CGImage
}

@MainActor
private struct SystemScreenContextPermission: ScreenContextPermissionChecking {
    func isGranted() -> Bool { CGPreflightScreenCaptureAccess() }
}

@MainActor
private struct ScreenCaptureKitFrameProvider: ScreenContextFrameCapturing {
    func captureSingleFrame(displayID: CGDirectDisplayID) async throws -> CGImage {
        let content = try await SCShareableContent.excludingDesktopWindows(
            false, onScreenWindowsOnly: true
        )
        guard let display = content.displays.first(where: {
            $0.displayID == displayID
        }) else {
            throw ScreenContextCaptureError.noDisplay
        }

        // Exclude Métis itself so the sidecar never appears recursively in screen context.
        let ownApps: [SCRunningApplication]
        if let bundleID = Bundle.main.bundleIdentifier {
            ownApps = content.applications.filter { $0.bundleIdentifier == bundleID }
        } else {
            ownApps = []
        }
        let filter = SCContentFilter(
            display: display, excludingApplications: ownApps, exceptingWindows: []
        )
        let pixelScale = max(1, Double(filter.pointPixelScale))
        let fullWidth = Double(display.width) * pixelScale
        let fullHeight = Double(display.height) * pixelScale
        let downscale = min(1, 2880 / max(fullWidth, fullHeight))
        let configuration = SCStreamConfiguration()
        configuration.width = max(1, Int(fullWidth * downscale))
        configuration.height = max(1, Int(fullHeight * downscale))
        configuration.capturesAudio = false
        configuration.showsCursor = false
        return try await SCScreenshotManager.captureImage(
            contentFilter: filter, configuration: configuration
        )
    }
}

/// Screen Recording permission is checked without prompting. The onboarding permission action owns
/// the system prompt and relaunch UX. Every frame stays in memory and is returned only to its caller.
@MainActor
final class ScreenContextService {
    private let privacy: ScreenContextPrivacyState
    private let permission: any ScreenContextPermissionChecking
    private let capturer: any ScreenContextFrameCapturing
    private var isCapturing = false

    init(
        privacy: ScreenContextPrivacyState,
        permission: any ScreenContextPermissionChecking = SystemScreenContextPermission(),
        capturer: any ScreenContextFrameCapturing = ScreenCaptureKitFrameProvider()
    ) {
        self.privacy = privacy
        self.permission = permission
        self.capturer = capturer
    }

    func captureOnce(
        trigger: ScreenContextCaptureTrigger,
        displayID: CGDirectDisplayID?
    ) async throws -> CGImage {
        guard trigger == .userAction else {
            throw ScreenContextCaptureError.userActionRequired
        }
        guard !privacy.isPrivateViewEnabled else {
            throw ScreenContextCaptureError.privateViewEnabled
        }
        guard let displayID else {
            throw ScreenContextCaptureError.displaySelectionRequired
        }
        guard permission.isGranted() else {
            throw ScreenContextCaptureError.permissionRequired
        }
        guard !isCapturing else {
            throw ScreenContextCaptureError.captureInProgress
        }
        isCapturing = true
        defer { isCapturing = false }
        let privacyRevision = privacy.revision
        let image: CGImage
        do {
            image = try await capturer.captureSingleFrame(displayID: displayID)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as ScreenContextCaptureError {
            throw error
        } catch {
            // OS errors can contain display/window details; return a stable, non-sensitive message.
            throw ScreenContextCaptureError.captureFailed
        }
        try Task.checkCancellation()
        guard privacy.revision == privacyRevision, !privacy.isPrivateViewEnabled else {
            throw ScreenContextCaptureError.privateViewEnabled
        }
        guard permission.isGranted() else {
            throw ScreenContextCaptureError.permissionRequired
        }
        return image
    }
}
#endif
