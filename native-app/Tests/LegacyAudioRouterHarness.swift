import AVFAudio
import Foundation

/// App-source audio handoff checks that do not request microphone or Speech permission.
@main
private struct LegacyAudioRouterHarness {
    private final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        private var values: [Int] = []

        func append(_ buffer: AVAudioPCMBuffer) {
            lock.lock()
            defer { lock.unlock() }
            guard let data = buffer.floatChannelData?[0] else { preconditionFailure("expected float PCM") }
            for index in 0..<Int(buffer.frameLength) { values.append(Int(data[index])) }
        }

        func accept(_ buffer: AVAudioPCMBuffer) -> Bool {
            append(buffer)
            return true
        }

        func snapshot() -> [Int] {
            lock.lock()
            defer { lock.unlock() }
            return values
        }
    }

    private final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var value = 0
        func increment() { lock.lock(); value += 1; lock.unlock() }
        func snapshot() -> Int { lock.lock(); defer { lock.unlock() }; return value }
    }

    private final class TerminalSink: @unchecked Sendable {
        private let lock = NSLock()
        private let recorder: Recorder
        private var terminal = false

        init(_ recorder: Recorder) { self.recorder = recorder }
        func end() { lock.lock(); terminal = true; lock.unlock() }
        func accept(_ buffer: AVAudioPCMBuffer) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            guard !terminal else { return false }
            recorder.append(buffer)
            return true
        }
    }

    private final class BlockingSink: @unchecked Sendable {
        let entered = DispatchSemaphore(value: 0)
        let resume = DispatchSemaphore(value: 0)
        private let recorder: Recorder
        private let accepts: Bool

        init(_ recorder: Recorder, accepts: Bool = true) {
            self.recorder = recorder
            self.accepts = accepts
        }

        func accept(_ buffer: AVAudioPCMBuffer) -> Bool {
            entered.signal()
            resume.wait()
            if accepts { recorder.append(buffer) }
            return accepts
        }
    }

    private static let format = AVAudioFormat(standardFormatWithSampleRate: 100, channels: 1)!

    private static func second(_ number: Int) -> AVAudioPCMBuffer {
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 100)!
        buffer.frameLength = 100
        let data = buffer.floatChannelData![0]
        for index in 0..<100 { data[index] = Float(number * 100 + index) }
        return buffer
    }

    private static func assertEveryFrame(_ recorders: [Recorder], count: Int) {
        let unique = Set(recorders.flatMap { $0.snapshot() })
        precondition(unique.count == count, "audio handoff lost a frame: \(unique.count) of \(count)")
        precondition(unique == Set(0..<count), "audio handoff changed frame order/identity")
        for recorder in recorders {
            let samples = recorder.snapshot()
            precondition(samples == samples.sorted(), "a recognition request received frames out of order")
            precondition(samples.count == Set(samples).count, "a request received a frame twice")
        }
    }

    private static func longMeeting(finalDelaySeconds delay: Int) {
        let rollovers = Counter()
        let failures = Counter()
        var recorders = [Recorder()]
        let router = LegacyAudioRouter(sampleRate: 100, append: recorders[0].accept,
                                       onRollover: rollovers.increment, onFailure: failures.increment)
        var secondIndex = 0
        while secondIndex < 130 {
            router.accept(second(secondIndex))
            secondIndex += 1
            if router.hasPendingHandoff {
                for _ in 0..<min(delay, 130 - secondIndex) {
                    router.accept(second(secondIndex))
                    secondIndex += 1
                }
                let next = Recorder()
                let outcome = router.replay(to: next.accept)
                precondition(outcome != nil, "bounded replay must succeed at \(delay)s final delay")
                recorders.append(next)
            }
        }
        router.finish()
        assertEveryFrame(recorders, count: 13_000)
        precondition(rollovers.snapshot() >= 2, "130s needs at least two serial handoffs")
        precondition(failures.snapshot() == 0)
        print("130s synthetic audio, \(delay)s final delay: \(recorders.count) serial requests, all frames retained")
    }

    private static func earlyFinalAndStopDuringHandoff() {
        let first = Recorder()
        let secondRecorder = Recorder()
        let router = LegacyAudioRouter(sampleRate: 100, append: first.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected overflow") })
        for index in 0..<15 { router.accept(second(index)) }
        router.forceRollover()
        precondition(router.hasPendingHandoff)
        for index in 15..<18 { router.accept(second(index)) }
        router.finish()
        let outcome = router.replay(to: secondRecorder.accept)
        precondition(outcome?.inputEnded == true)
        assertEveryFrame([first, secondRecorder], count: 1_800)
        print("early final + Stop during handoff: all frames retained")
    }

    private static func overflowFailsClosed() {
        let failures = Counter()
        let first = Recorder()
        let router = LegacyAudioRouter(sampleRate: 100, append: first.accept,
                                       onRollover: {}, onFailure: failures.increment)
        for index in 0..<45 { router.accept(second(index)) }
        precondition(router.hasPendingHandoff)
        for index in 45..<66 { router.accept(second(index)) }
        precondition(failures.snapshot() == 1, "buffer overflow must be reported exactly once")
        precondition(router.replay(to: Recorder().accept) == nil, "failed audio must not resume silently")
        print("handoff overflow: explicit failure, no silent resume")
    }

    private static func byteCapFailsClosed() {
        let failures = Counter()
        let first = Recorder()
        let router = LegacyAudioRouter(sampleRate: 100, maxBufferedBytes: 1_000,
                                       append: first.accept, onRollover: {},
                                       onFailure: failures.increment)
        for index in 0..<45 { router.accept(second(index)) }
        router.accept(second(45))
        precondition(failures.snapshot() == 1, "byte cap must reject excess buffered PCM")
        precondition(router.replay(to: Recorder().accept) == nil)
        print("handoff byte cap: explicit failure")
    }

    private static func liveFramesArrivingDuringReplayStayOrdered() {
        let first = Recorder()
        let secondRecorder = Recorder()
        let enteredReplay = DispatchSemaphore(value: 0)
        let allowReplay = DispatchSemaphore(value: 0)
        let replayDone = DispatchSemaphore(value: 0)
        let router = LegacyAudioRouter(sampleRate: 100, append: first.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected overflow") })
        for index in 0..<45 { router.accept(second(index)) }
        precondition(router.hasPendingHandoff)
        DispatchQueue.global().async {
            let outcome = router.replay { buffer in
                if Int(buffer.floatChannelData![0][0]) == 4_300 {
                    enteredReplay.signal()
                    allowReplay.wait()
                }
                secondRecorder.append(buffer)
                return true
            }
            precondition(outcome != nil)
            replayDone.signal()
        }
        enteredReplay.wait()
        for index in 45..<48 { router.accept(second(index)) }
        allowReplay.signal()
        replayDone.wait()
        router.finish()
        assertEveryFrame([first, secondRecorder], count: 4_800)
        print("concurrent tap frames during replay: FIFO order retained")
    }

    private static func terminalBeforeMainActorHandoffKeepsRejectedFrames() {
        let first = Recorder()
        let secondRecorder = Recorder()
        let oldSink = TerminalSink(first)
        let router = LegacyAudioRouter(sampleRate: 100, append: oldSink.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected failure") })
        for index in 0..<15 { router.accept(second(index)) }
        oldSink.end() // OS callback marks terminal before the MainActor receives its update.
        for index in 15..<18 { router.accept(second(index)) }
        precondition(router.hasPendingHandoff, "the first rejected buffer must trigger handoff")
        precondition(router.replay(to: secondRecorder.accept) != nil)
        router.finish()
        assertEveryFrame([first, secondRecorder], count: 1_800)
        print("delayed MainActor handling after early final: rejected frames retained")
    }

    private static func terminalDuringReplayFailsVisibly() {
        let first = Recorder()
        let secondRecorder = Recorder()
        let failures = Counter()
        let nextSink = TerminalSink(secondRecorder)
        let router = LegacyAudioRouter(sampleRate: 100, append: first.accept,
                                       onRollover: {}, onFailure: failures.increment)
        for index in 0..<45 { router.accept(second(index)) }
        let replayed = Counter()
        let outcome = router.replay { buffer in
            replayed.increment()
            if replayed.snapshot() == 2 { nextSink.end() }
            return nextSink.accept(buffer)
        }
        precondition(outcome == nil, "early final during replay must not claim continuity")
        precondition(failures.snapshot() == 1, "terminal replay must produce one visible failure")
        print("early final during replay: explicit failure, no silent continuation")
    }

    private static func forcedRolloverDoesNotBlockOnRecognizerAppend() {
        let first = Recorder()
        let next = Recorder()
        let sink = BlockingSink(first)
        let router = LegacyAudioRouter(sampleRate: 100, append: sink.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected failure") })
        let appendDone = DispatchSemaphore(value: 0)
        let rolloverDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            router.accept(second(0))
            appendDone.signal()
        }
        precondition(sink.entered.wait(timeout: .now() + 2) == .success)
        DispatchQueue.global().async {
            router.forceRollover()
            rolloverDone.signal()
        }
        let rolloverReturnedWhileAppendIsBlocked = rolloverDone.wait(timeout: .now() + 1) == .success
        sink.resume.signal()
        precondition(appendDone.wait(timeout: .now() + 2) == .success)
        if !rolloverReturnedWhileAppendIsBlocked {
            precondition(rolloverDone.wait(timeout: .now() + 2) == .success)
        }
        precondition(rolloverReturnedWhileAppendIsBlocked,
                     "a slow recognizer append must not stall the main actor's rollover request")
        precondition(router.hasPendingHandoff)
        precondition(router.replay(to: next.accept) != nil)
        router.finish()
        assertEveryFrame([first, next], count: 100)
        print("forced rollover while recognizer append blocks: main actor remains responsive")
    }

    private static func overlappingCallbacksPreserveOrder() {
        let first = Recorder()
        let next = Recorder()
        let sink = BlockingSink(first)
        let router = LegacyAudioRouter(sampleRate: 100, append: sink.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected failure") })
        let appendDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            router.accept(second(0))
            appendDone.signal()
        }
        precondition(sink.entered.wait(timeout: .now() + 2) == .success)
        router.accept(second(1))
        sink.resume.signal()
        precondition(appendDone.wait(timeout: .now() + 2) == .success)
        precondition(router.hasPendingHandoff)
        precondition(router.replay(to: next.accept) != nil)
        router.finish()
        assertEveryFrame([first, next], count: 200)
        print("overlapping tap callbacks: bounded FIFO retained frame order")
    }

    private static func rejectedInFlightFrameReplaysBeforeQueuedCallbacks() {
        let first = Recorder()
        let next = Recorder()
        let sink = BlockingSink(first, accepts: false)
        let router = LegacyAudioRouter(sampleRate: 100, append: sink.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected failure") })
        let appendDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            router.accept(second(0))
            appendDone.signal()
        }
        precondition(sink.entered.wait(timeout: .now() + 2) == .success)
        router.accept(second(1))
        sink.resume.signal()
        precondition(appendDone.wait(timeout: .now() + 2) == .success)
        precondition(router.hasPendingHandoff)
        precondition(router.replay(to: next.accept) != nil)
        router.finish()
        assertEveryFrame([first, next], count: 200)
        print("rejected in-flight frame precedes queued callback in the next recognizer")
    }

    private static func stopWaitsForInFlightAppend() {
        let first = Recorder()
        let sink = BlockingSink(first)
        let router = LegacyAudioRouter(sampleRate: 100, append: sink.accept,
                                       onRollover: {}, onFailure: { preconditionFailure("unexpected failure") })
        let appendDone = DispatchSemaphore(value: 0)
        let stopDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            router.accept(second(0))
            appendDone.signal()
        }
        precondition(sink.entered.wait(timeout: .now() + 2) == .success)
        DispatchQueue.global().async {
            router.finish()
            stopDone.signal()
        }
        let stoppedBeforeAppendCompleted = stopDone.wait(timeout: .now() + .milliseconds(30)) == .success
        sink.resume.signal()
        precondition(appendDone.wait(timeout: .now() + 2) == .success)
        if !stoppedBeforeAppendCompleted {
            precondition(stopDone.wait(timeout: .now() + 2) == .success)
        }
        precondition(!stoppedBeforeAppendCompleted, "Stop must not close input before the active append returns")
        assertEveryFrame([first], count: 100)
        print("Stop while append blocks: input closes only after in-flight frame")
    }

    private static func inFlightBytesCountAgainstQueueCap() {
        let failures = Counter()
        let sink = BlockingSink(Recorder())
        let router = LegacyAudioRouter(sampleRate: 100, maxBufferedBytes: 600,
                                       append: sink.accept, onRollover: {}, onFailure: failures.increment)
        let appendDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            router.accept(second(0))
            appendDone.signal()
        }
        precondition(sink.entered.wait(timeout: .now() + 2) == .success)
        router.accept(second(1))
        sink.resume.signal()
        precondition(appendDone.wait(timeout: .now() + 2) == .success)
        precondition(failures.snapshot() == 1, "in-flight plus queued PCM must respect the byte cap")
        precondition(router.replay(to: Recorder().accept) == nil)
        print("overlapping tap callbacks: byte cap fails closed")
    }

    static func main() {
        longMeeting(finalDelaySeconds: 0)
        longMeeting(finalDelaySeconds: 3)
        longMeeting(finalDelaySeconds: 8)
        longMeeting(finalDelaySeconds: 11)
        longMeeting(finalDelaySeconds: 13)
        earlyFinalAndStopDuringHandoff()
        overflowFailsClosed()
        byteCapFailsClosed()
        liveFramesArrivingDuringReplayStayOrdered()
        terminalBeforeMainActorHandoffKeepsRejectedFrames()
        terminalDuringReplayFailsVisibly()
        forcedRolloverDoesNotBlockOnRecognizerAppend()
        overlappingCallbacksPreserveOrder()
        rejectedInFlightFrameReplaysBeforeQueuedCallbacks()
        stopWaitsForInFlightAppend()
        inFlightBytesCountAgainstQueueCap()
    }
}
