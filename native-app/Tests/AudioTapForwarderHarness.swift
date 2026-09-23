import AVFAudio
import Foundation

private final class InvocationCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func increment() {
        lock.lock()
        count += 1
        lock.unlock()
    }

    var value: Int {
        lock.lock()
        defer { lock.unlock() }
        return count
    }
}

@main
enum AudioTapForwarderHarness {
    static func main() async {
        runOnMain()
    }

    @MainActor private static func runOnMain() {
        let counter = InvocationCounter()
        // MQA-390: The production tap is installed from a MainActor-owned capture object, while
        // AVAudioEngine invokes its block on a realtime queue. This must never assert MainActor.
        let callback = AudioTapForwarder.makeBlock { buffer in
            precondition(buffer.frameLength == 32)
            counter.increment()
        }
        DispatchQueue(label: "metis.native.tap-executor-test").sync {
            let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 32)!
            buffer.frameLength = 32
            callback(buffer, AVAudioTime(hostTime: 0))
        }
        precondition(counter.value == 1)
        print("AVAudioEngine tap callback ran off MainActor without an isolation trap")
    }
}
