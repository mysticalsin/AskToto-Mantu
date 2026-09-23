import AVFAudio
import Foundation
import Speech

/// Deterministic PCM load shape through the production router. This reports timing rather than
/// asserting a machine-specific number; the blocked-sink case gives a reproducible contention floor.
@main
private enum LegacyAudioRouterBenchmark {
    private final class SpeechSink: @unchecked Sendable {
        private let request = SFSpeechAudioBufferRecognitionRequest()
        func append(_ buffer: AVAudioPCMBuffer) -> Bool {
            request.append(buffer)
            return true
        }
    }

    private final class BlockingSink: @unchecked Sendable {
        let entered = DispatchSemaphore(value: 0)
        let resume = DispatchSemaphore(value: 0)
        func append(_ buffer: AVAudioPCMBuffer) -> Bool {
            entered.signal()
            resume.wait()
            return true
        }
    }

    private static let rate = 48_000.0
    private static let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!

    private static func buffer(_ frames: AVAudioFrameCount) -> AVAudioPCMBuffer {
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        buffer.frameLength = frames
        let samples = buffer.floatChannelData![0]
        for index in 0..<Int(frames) { samples[index] = Float(index & 255) / 256 }
        return buffer
    }

    private static func micros(_ body: () -> Void) -> Double {
        let start = DispatchTime.now().uptimeNanoseconds
        body()
        return Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000
    }

    private static func report(_ name: String, _ measurements: [Double]) {
        let ordered = measurements.sorted()
        func percentile(_ fraction: Double) -> String {
            let index = min(ordered.count - 1, Int(Double(ordered.count) * fraction))
            return String(format: "%.1f", ordered[index])
        }
        print("\(name): n=\(ordered.count) p50=\(percentile(0.50))us p95=\(percentile(0.95))us p99=\(percentile(0.99))us max=\(percentile(1.0))us")
    }

    private static func waitFor(_ condition: () -> Bool) {
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        while !condition(), ProcessInfo.processInfo.systemUptime < deadline {
            Thread.sleep(forTimeInterval: 0.0005)
        }
        precondition(condition(), "Speech worker did not drain the benchmark fixture")
    }

    private static func active(_ frames: AVAudioFrameCount, sink: @escaping @Sendable (AVAudioPCMBuffer) -> Bool,
                               label: String, count: Int) {
        let sample = buffer(frames)
        let router = LegacyAudioRouter(sampleRate: rate, rolloverSeconds: 1_000,
                                       append: sink, onRollover: {}, onFailure: {})
        for _ in 0..<30 {
            let target = router.currentSessionFrames + UInt64(frames)
            router.accept(sample)
            waitFor { router.currentSessionFrames >= target }
        }
        let values = (0..<count).map { _ -> Double in
            let target = router.currentSessionFrames + UInt64(frames)
            let duration = micros { router.accept(sample) }
            waitFor { router.currentSessionFrames >= target }
            return duration
        }
        report("active \(label) \(frames)f", values)
    }

    private static func handoff(_ frames: AVAudioFrameCount, count: Int) {
        let sample = buffer(frames)
        let router = LegacyAudioRouter(sampleRate: rate, rolloverSeconds: 0.001,
                                       maxBufferedSeconds: 120, maxBufferedBytes: 256 * 1024 * 1024,
                                       append: { _ in true }, onRollover: {}, onFailure: {})
        router.accept(sample)
        waitFor { router.hasPendingHandoff }
        let values = (0..<count).map { _ in micros { router.accept(sample) } }
        report("handoff buffer \(frames)f", values)
    }

    private static func contention(_ frames: AVAudioFrameCount, count: Int) {
        var values: [Double] = []
        for _ in 0..<count {
            let sink = BlockingSink()
            let router = LegacyAudioRouter(sampleRate: rate, append: sink.append,
                                           onRollover: {}, onFailure: {})
            let callbackDone = DispatchSemaphore(value: 0)
            DispatchQueue.global().async {
                router.accept(buffer(frames))
                callbackDone.signal()
            }
            precondition(sink.entered.wait(timeout: .now() + 5) == .success)
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(25)) {
                sink.resume.signal()
            }
            values.append(micros { router.forceRollover() })
            precondition(callbackDone.wait(timeout: .now() + 5) == .success)
            precondition(router.finish(waitingForAppendUpTo: 1))
        }
        report("contended handoff \(frames)f, 25ms blocked append", values)
    }

    static func main() {
        print("production router; 48kHz float32 mono; durations in microseconds")
        for frames: AVAudioFrameCount in [256, 1_024, 4_096, 8_192, 16_384] {
            active(frames, sink: { _ in true }, label: "no-op sink", count: 1_000)
            active(frames, sink: SpeechSink().append, label: "Speech request (no task)", count: 300)
            handoff(frames, count: 300)
        }
        contention(4_096, count: 50)
    }
}
