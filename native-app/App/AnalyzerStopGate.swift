import Foundation

/// SpeechAnalyzer finalization is an OS await. A deadline keeps Stop responsive if it never
/// returns; the process then refuses another recording because the old analyzer may still own
/// framework resources. Restart is the only safe way to clear that uncertain state.
@MainActor
final class AnalyzerStopGate {
    private(set) var requiresRestart = false
    private var activeID: UUID?
    private var completed = false

    func begin(_ id: UUID) -> Bool {
        guard !requiresRestart, activeID == nil else { return false }
        activeID = id
        completed = false
        return true
    }

    func complete(_ id: UUID) {
        if activeID == id { completed = true }
    }

    func waitForCompletion(_ id: UUID, upTo duration: Duration) async -> Bool {
        guard activeID == id else {
            requiresRestart = true
            return false
        }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: duration)
        while !completed, clock.now < deadline {
            guard !Task.isCancelled else {
                requiresRestart = true
                return false
            }
            try? await Task.sleep(for: .milliseconds(25))
        }
        guard completed else {
            requiresRestart = true
            return false
        }
        activeID = nil
        return true
    }
}
