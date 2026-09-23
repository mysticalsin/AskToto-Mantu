import AVFAudio
import Foundation

/// Routes microphone frames to one on-device recognition request at a time. While a request ends,
/// incoming frames are deep-copied into a bounded FIFO; the next request receives a short pre-roll
/// followed by every queued frame in order. The tap never calls the OS recognizer: one serial worker
/// does so, and a stuck OS append cannot hold the real-time callback. Overflow is terminal and visible.
final class LegacyAudioRouter: @unchecked Sendable {
    struct ReplayOutcome {
        let startFrame: UInt64
        let inputEnded: Bool
    }

    private typealias Append = @Sendable (AVAudioPCMBuffer) -> Bool
    private struct Frame {
        let buffer: AVAudioPCMBuffer
        let start: UInt64
        let bytes: UInt64
    }
    private enum Mode {
        case active(Append)
        case handoff
        case replaying
        case finished
        case failed
    }

    // Neither the realtime tap nor the MainActor may wait inside the OS Speech append.
    private let lock = NSCondition()
    private let appendQueue = DispatchQueue(label: "com.mantu.metis.native.speech-append")
    private let rolloverFrames: UInt64
    private let prerollFrames: UInt64
    private let maxQueuedFrames: UInt64
    private let maxBufferedBytes: UInt64
    private let onRollover: @Sendable () -> Void
    private let onFailure: @Sendable () -> Void
    private var mode: Mode
    private var inputEnded = false
    private var totalFrames: UInt64 = 0
    private var sessionFrames: UInt64 = 0
    private var preroll: [Frame] = []
    private var queued: [Frame] = []
    private var queuedFrames: UInt64 = 0
    private var queuedBytes: UInt64 = 0
    private var workerScheduled = false
    private var replayInProgress = false
    private var inFlightBytes: UInt64 = 0
    private var replayBytes: UInt64 = 0
    private var rolloverRequested = false

    init(sampleRate: Double, rolloverSeconds: Double = 45, prerollSeconds: Double = 2,
         maxBufferedSeconds: Double = 20, maxBufferedBytes: UInt64 = 16 * 1024 * 1024,
         append: @escaping @Sendable (AVAudioPCMBuffer) -> Bool,
         onRollover: @escaping @Sendable () -> Void,
         onFailure: @escaping @Sendable () -> Void) {
        rolloverFrames = UInt64(sampleRate * rolloverSeconds)
        prerollFrames = UInt64(sampleRate * prerollSeconds)
        maxQueuedFrames = UInt64(sampleRate * maxBufferedSeconds)
        self.maxBufferedBytes = maxBufferedBytes
        mode = .active(append)
        self.onRollover = onRollover
        self.onFailure = onFailure
    }

    var hasPendingHandoff: Bool {
        lock.lock()
        defer { lock.unlock() }
        switch mode {
        case .handoff, .replaying: return true
        default: return false
        }
    }

    var currentSessionFrames: UInt64 {
        lock.lock()
        defer { lock.unlock() }
        return sessionFrames
    }

    var hasInFlightAppend: Bool {
        lock.lock()
        defer { lock.unlock() }
        return workerScheduled || replayInProgress
    }

    var pendingReplayStartFrame: UInt64? {
        lock.lock()
        defer { lock.unlock() }
        guard case .handoff = mode else { return nil }
        return preroll.first?.start ?? queued.first?.start ?? totalFrames
    }

    /// A recognizer terminal event during replay makes further appends unsafe. The owner reports
    /// the error and stops the engine; the replay worker observes this state before its next frame.
    func abort() {
        lock.lock()
        mode = .failed
        lock.broadcast()
        lock.unlock()
    }

    func accept(_ buffer: AVAudioPCMBuffer) {
        guard buffer.frameLength > 0 else { return }
        var callback: (@Sendable () -> Void)?
        lock.lock()
        if !inputEnded {
            let start = totalFrames
            let frameCount = UInt64(buffer.frameLength)
            switch mode {
            case .active, .handoff, .replaying:
                totalFrames += frameCount
                if let copy = Self.copy(buffer, start: start), canQueue(copy) {
                    queued.append(copy)
                    queuedFrames += frameCount
                    queuedBytes += copy.bytes
                    if case .active = mode { scheduleActiveWorker() }
                } else {
                    mode = .failed
                    callback = onFailure
                }
            case .finished, .failed: break
            }
        }
        lock.unlock()
        callback?()
    }

    /// Called under the state lock. Exactly one worker drains accepted frames in capture order;
    /// the tap only allocates/copies/enqueues and never enters the Speech framework.
    private func scheduleActiveWorker() {
        guard !workerScheduled else { return }
        workerScheduled = true
        appendQueue.async { [self] in drainActive() }
    }

    private func drainActive() {
        while true {
            var callback: (@Sendable () -> Void)?
            lock.lock()
            guard case .active(let append) = mode, !queued.isEmpty else {
                if case .active = mode, rolloverRequested {
                    mode = .handoff
                    rolloverRequested = false
                    callback = onRollover
                } else if case .active = mode, inputEnded {
                    mode = .finished
                    preroll.removeAll()
                }
                workerScheduled = false
                lock.broadcast()
                lock.unlock()
                callback?()
                return
            }
            let frame = queued.removeFirst()
            queuedFrames -= UInt64(frame.buffer.frameLength)
            queuedBytes -= frame.bytes
            inFlightBytes = frame.bytes
            lock.unlock()

            let accepted = append(frame.buffer)

            lock.lock()
            inFlightBytes = 0
            if case .failed = mode {
                workerScheduled = false
                lock.broadcast()
                lock.unlock()
                return
            }
            if accepted {
                sessionFrames += UInt64(frame.buffer.frameLength)
                Self.retain(frame, in: &preroll, upTo: prerollFrames)
                if Self.bytes(in: preroll) + queuedBytes + replayBytes > maxBufferedBytes {
                    mode = .failed
                    callback = onFailure
                } else if sessionFrames >= rolloverFrames || rolloverRequested {
                    mode = .handoff
                    callback = onRollover
                }
            } else if canQueue(frame) {
                // A task can finalize before the MainActor sees its result. Replay this rejected
                // frame before all later queued callbacks, never into the closed recognizer.
                queued.insert(frame, at: 0)
                queuedFrames += UInt64(frame.buffer.frameLength)
                queuedBytes += frame.bytes
                mode = .handoff
                callback = onRollover
            } else {
                mode = .failed
                callback = onFailure
            }
            if case .active = mode {
                lock.unlock()
                continue
            }
            rolloverRequested = false
            workerScheduled = false
            lock.broadcast()
            lock.unlock()
            callback?()
            return
        }
    }

    /// An OS-final result can arrive before the scheduled 45-second handoff. Reuse the same serial
    /// transition rather than silently ending a meeting that is still recording.
    func forceRollover() {
        var shouldNotify = false
        lock.lock()
        if !inputEnded, case .active = mode {
            if workerScheduled {
                rolloverRequested = true
            } else {
                mode = .handoff
                shouldNotify = true
            }
        }
        lock.unlock()
        if shouldNotify { onRollover() }
    }

    /// Returns false if an active or replay append did not finish before the deadline. The owner
    /// must not close or reuse that request; a stopped recording remains quarantined until release.
    @discardableResult
    func finish(waitingForAppendUpTo seconds: TimeInterval = 0.25) -> Bool {
        lock.lock()
        inputEnded = true
        let deadline = Date(timeIntervalSinceNow: max(0, seconds))
        while (workerScheduled || replayInProgress), Date() < deadline { lock.wait(until: deadline) }
        guard !workerScheduled, !replayInProgress else {
            lock.unlock()
            return false
        }
        if case .active = mode {
            mode = .finished
            preroll.removeAll()
        }
        lock.unlock()
        return true
    }

    /// Replays outside the lock so the tap can keep buffering. The lock is held only while swapping
    /// FIFO batches. A concurrent Stop ends input but still lets the already-captured FIFO drain.
    func replay(to append: @escaping @Sendable (AVAudioPCMBuffer) -> Bool) -> ReplayOutcome? {
        lock.lock()
        guard case .handoff = mode else {
            lock.unlock()
            return nil
        }
        mode = .replaying
        replayInProgress = true
        var batch = preroll + queued
        let startFrame = batch.first?.start ?? totalFrames
        replayBytes = Self.bytes(in: batch)
        preroll.removeAll()
        queued.removeAll()
        queuedFrames = 0
        queuedBytes = 0
        lock.unlock()

        defer {
            lock.lock()
            replayInProgress = false
            replayBytes = 0
            lock.broadcast()
            lock.unlock()
        }

        var replayTail: [Frame] = []
        var replayedFrames: UInt64 = 0
        while true {
            for frame in batch {
                lock.lock()
                if case .failed = mode {
                    lock.unlock()
                    return nil
                }
                lock.unlock()
                guard append(frame.buffer) else {
                    lock.lock()
                    mode = .failed
                    lock.unlock()
                    onFailure()
                    return nil
                }
                replayedFrames += UInt64(frame.buffer.frameLength)
                Self.retain(frame, in: &replayTail, upTo: prerollFrames)
            }
            lock.lock()
            if case .failed = mode {
                lock.unlock()
                return nil
            }
            if queued.isEmpty {
                preroll = replayTail
                sessionFrames = replayedFrames
                mode = inputEnded ? .finished : .active(append)
                let outcome = ReplayOutcome(startFrame: startFrame, inputEnded: inputEnded)
                // Do not double-count the completed batch against new tap frames after this
                // router becomes active again. `defer` also handles every failure exit.
                replayBytes = 0
                replayInProgress = false
                lock.broadcast()
                lock.unlock()
                return outcome
            }
            batch = queued
            replayBytes = Self.bytes(in: batch)
            queued.removeAll()
            queuedFrames = 0
            queuedBytes = 0
            lock.unlock()
        }
    }

    private func canQueue(_ frame: Frame) -> Bool {
        queuedFrames + UInt64(frame.buffer.frameLength) <= maxQueuedFrames &&
        queuedBytes + frame.bytes + inFlightBytes + replayBytes + Self.bytes(in: preroll) <= maxBufferedBytes
    }

    private static func bytes(in frames: [Frame]) -> UInt64 {
        frames.reduce(0) { $0 + $1.bytes }
    }

    private static func retain(_ frame: Frame, in tail: inout [Frame], upTo frames: UInt64) {
        tail.append(frame)
        while tail.count > 1,
              let first = tail.first,
              frame.start + UInt64(frame.buffer.frameLength) - first.start > frames {
            tail.removeFirst()
        }
    }

    private static func copy(_ buffer: AVAudioPCMBuffer, start: UInt64) -> Frame? {
        guard let clone = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else {
            return nil
        }
        clone.frameLength = buffer.frameLength
        let source = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
        let destination = UnsafeMutableAudioBufferListPointer(clone.mutableAudioBufferList)
        guard source.count == destination.count else { return nil }
        for index in source.indices {
            let bytes = Int(source[index].mDataByteSize)
            guard bytes <= Int(destination[index].mDataByteSize),
                  let sourceData = source[index].mData,
                  let destinationData = destination[index].mData else { return nil }
            memcpy(destinationData, sourceData, bytes)
        }
        return Frame(buffer: clone, start: start,
                     bytes: source.reduce(0) { $0 + UInt64($1.mDataByteSize) })
    }
}
