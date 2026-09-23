import Foundation

/// Permission-free Stop deadline checks for a SpeechAnalyzer that never finalizes.
@main
private enum AnalyzerStopGateHarness {
    @MainActor
    static func main() async {
        // MQA-367: a permanently stalled analyzer must not freeze Stop or permit another meeting.
        let stalled = AnalyzerStopGate()
        let stalledID = UUID()
        precondition(stalled.begin(stalledID))
        let started = ProcessInfo.processInfo.systemUptime
        let completed = await stalled.waitForCompletion(stalledID, upTo: .milliseconds(50))
        precondition(!completed)
        precondition(ProcessInfo.processInfo.systemUptime - started < 0.5)
        precondition(stalled.requiresRestart, "a stalled OS analyzer must quarantine this process")
        stalled.complete(stalledID)
        precondition(stalled.requiresRestart, "late completion must not silently clear quarantine")
        precondition(!stalled.begin(UUID()), "another meeting must stay blocked until restart")

        let interrupted = AnalyzerStopGate()
        let interruptedID = UUID()
        precondition(interrupted.begin(interruptedID))
        let waiter = Task { @MainActor in
            await interrupted.waitForCompletion(interruptedID, upTo: .seconds(1))
        }
        try? await Task.sleep(for: .milliseconds(20))
        waiter.cancel()
        let interruptionCompleted = await waiter.value
        precondition(!interruptionCompleted && interrupted.requiresRestart,
                     "canceled Stop must fail closed without busy-spinning")

        let normal = AnalyzerStopGate()
        let normalID = UUID()
        precondition(normal.begin(normalID))
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(20))
            normal.complete(normalID)
        }
        let normalCompleted = await normal.waitForCompletion(normalID, upTo: .seconds(1))
        precondition(normalCompleted)
        precondition(!normal.requiresRestart)
        precondition(normal.begin(UUID()), "a clean stop must permit the next meeting")
        print("SpeechAnalyzer Stop: bounded permanent stall, latched quarantine, normal finalization")
    }
}
