import Foundation
import AVFAudio
import MetisKit
import Speech

/// Owns the microphone's complete start/stop lifetime. The app does not claim remote-party capture:
/// macOS still needs a separate ScreenCaptureKit system-audio source for `.them` lines.
enum AudioCapture {
    @MainActor static func wire(into controller: MeetingController) {
        if #available(macOS 26.0, iOS 26.0, *) {
            let capture = MicrophoneCapture()
            controller.audioStart = { @MainActor in try await capture.start(into: controller) }
            controller.audioStop = { @MainActor in await capture.stop() }
        } else {
            controller.audioStart = { throw AudioCaptureError.requiresOS26 }
        }
    }
}

private enum AudioCaptureError: LocalizedError {
    case consentRequired
    case microphonePermission
    case speechPermission
    case requiresOS26
    case noMicrophone
    case conversionUnavailable
    case recognizerBusy

    var errorDescription: String? {
        switch self {
        case .consentRequired: "Confirm recording consent in Settings before recording."
        case .microphonePermission: "Microphone access is needed to record. Allow it in System Settings."
        case .speechPermission: "Speech recognition access is needed for a live transcript."
        case .requiresOS26: "Live transcription requires macOS or iOS 26 or later."
        case .noMicrophone: "No usable microphone input is available."
        case .conversionUnavailable: "The microphone format cannot be converted for transcription."
        case .recognizerBusy: "The previous on-device speech session has not stopped; wait or restart Métis before recording again."
        }
    }
}

@available(macOS 26.0, iOS 26.0, *)
@MainActor
private final class MicrophoneCapture {
    private var engine: AVAudioEngine?
    private var inputBridge: PCMInputBridge?
    private var inputContinuation: AsyncStream<AnalyzerInput>.Continuation?
    private var processingTask: Task<Void, Never>?
    private let analyzerStopGate = AnalyzerStopGate()
    private var legacy: LegacySpeechSession?
    private var legacyRouter: LegacyAudioRouter?
    private var legacyHandoffTask: Task<Void, Never>?
    private var legacySessionID: UUID?
    private var legacyMeetingID: UUID?
    private var legacyLocale: Locale?
    private var legacySampleRate = 0.0
    private var legacyStitcher = LegacyTranscriptStitcher()
    private var legacyDidFinalize = false
    private var legacyFatalError = false
    private var legacyImmediateFinalCount = 0
    private var legacyReplaying = false
    private var isStopping = false
    private weak var controller: MeetingController?
    private var captureID: UUID?

    func start(into controller: MeetingController) async throws {
        guard !analyzerStopGate.requiresRestart else { throw AudioCaptureError.recognizerBusy }
        // A canceled Speech task is not proof its synchronous append has returned. Keep the old
        // router alive and reject a new meeting until that OS call releases its request.
        if legacyRouter?.hasInFlightAppend == true || legacyHandoffTask != nil {
            throw AudioCaptureError.recognizerBusy
        }
        if let legacy {
            guard await legacy.cancelAndWaitUntilCompleted() else { throw AudioCaptureError.recognizerBusy }
            self.legacy = nil
        }
        legacyRouter = nil
        guard UserDefaults.standard.bool(forKey: "metis.consent") else {
            throw AudioCaptureError.consentRequired
        }
        let permissions = PermissionsService()
        let mic = await permissions.status(.microphone)
        let micGranted = mic == .notDetermined ? await permissions.request(.microphone) : mic
        guard micGranted == .granted else { throw AudioCaptureError.microphonePermission }
        let speech = await permissions.status(.speech)
        let speechGranted = speech == .notDetermined ? await permissions.request(.speech) : speech
        guard speechGranted == .granted else { throw AudioCaptureError.speechPermission }

        let newEngine = AVAudioEngine()
        let inputNode = newEngine.inputNode
        let naturalFormat = inputNode.outputFormat(forBus: 0)
        guard naturalFormat.sampleRate > 0, naturalFormat.channelCount > 0 else {
            throw AudioCaptureError.noMicrophone
        }
        let language = UserDefaults.standard.string(forKey: "metis.language") ?? "system"
        let locale = language == "system" ? Locale.current : Locale(identifier: language)
        let id = UUID()
        do {
            let session = try await SpeechTranscription().prepare(
                locale: locale, naturalFormat: naturalFormat
            )
            try startAnalyzer(session, engine: newEngine, format: naturalFormat, id: id,
                              controller: controller)
        } catch SpeechTranscriptionError.assetNotInstalled {
            try await startLegacy(engine: newEngine, format: naturalFormat, locale: locale, id: id,
                                  controller: controller)
        } catch SpeechTranscriptionError.unsupportedLocale {
            try await startLegacy(engine: newEngine, format: naturalFormat, locale: locale, id: id,
                                  controller: controller)
        }
    }

    private func startAnalyzer(_ session: PreparedSpeechTranscription, engine newEngine: AVAudioEngine,
                               format naturalFormat: AVAudioFormat, id: UUID,
                               controller: MeetingController) throws {
        guard let converter = AVAudioConverter(from: naturalFormat, to: session.inputFormat) else {
            throw AudioCaptureError.conversionUnavailable
        }
        let (inputs, continuation) = AsyncStream<AnalyzerInput>.makeStream(
            bufferingPolicy: .bufferingNewest(32)
        )
        let bridge = PCMInputBridge(converter: converter, format: session.inputFormat,
                                    continuation: continuation) { [weak self, weak controller] message in
            Task { @MainActor in
                guard self?.captureID == id else { return }
                self?.finishInput()
                controller?.reportCaptureError("\(message) Press Stop to keep captured lines.")
            }
        }
        let inputNode = newEngine.inputNode
        inputNode.installTap(onBus: 0, bufferSize: 4096, format: naturalFormat,
                             block: AudioTapForwarder.makeBlock(accept: bridge.accept))
        do {
            newEngine.prepare()
            try newEngine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            newEngine.stop()
            continuation.finish()
            throw error
        }
        guard analyzerStopGate.begin(id) else {
            inputNode.removeTap(onBus: 0)
            newEngine.stop()
            continuation.finish()
            throw AudioCaptureError.recognizerBusy
        }
        engine = newEngine
        inputBridge = bridge
        inputContinuation = continuation
        captureID = id
        self.controller = controller
        isStopping = false
        let meetingID = controller.meeting.id
        // Establish ownership before consuming buffered analyzer results from the started microphone.
        processingTask = Task { [weak self, weak controller] in
            defer { self?.analyzerStopGate.complete(id) }
            do {
                for try await line in session.transcribe(input: inputs, speaker: .me) {
                    guard self?.captureID == id else { return }
                    controller?.appendCaptureLine(line, meetingID: meetingID)
                }
            } catch {
                guard !Task.isCancelled, self?.captureID == id else { return }
                self?.finishInput()
                controller?.reportCaptureError(
                    "Transcription stopped: \(error.localizedDescription). Press Stop to keep captured lines."
                )
            }
        }
    }

    private func startLegacy(engine newEngine: AVAudioEngine, format naturalFormat: AVAudioFormat,
                             locale: Locale, id: UUID, controller: MeetingController) async throws {
        let legacy = try LegacySpeechSession(locale: locale)
        let meetingID = controller.meeting.id
        let sessionID = UUID()
        let router = LegacyAudioRouter(
            sampleRate: naturalFormat.sampleRate,
            append: legacy.sink.append,
            onRollover: { [weak self] in
                Task { @MainActor [weak self] in self?.beginLegacyHandoff(captureID: id) }
            },
            onFailure: { [weak self] in
                Task { @MainActor [weak self] in
                    guard self?.captureID == id else { return }
                    self?.failLegacy("Microphone audio could not be buffered; recording stopped before more audio was lost.")
                }
            }
        )
        let inputNode = newEngine.inputNode
        inputNode.installTap(onBus: 0, bufferSize: 4096, format: naturalFormat,
                             block: AudioTapForwarder.makeBlock(accept: router.accept))
        do {
            newEngine.prepare()
            try newEngine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            newEngine.stop()
            if !(await legacy.cancelAndWaitUntilCompleted()) {
                self.legacy = legacy
                throw AudioCaptureError.recognizerBusy
            }
            throw error
        }
        engine = newEngine
        self.legacy = legacy
        legacyRouter = router
        legacySessionID = sessionID
        legacyMeetingID = meetingID
        legacyLocale = locale
        legacySampleRate = naturalFormat.sampleRate
        legacyStitcher = LegacyTranscriptStitcher()
        legacyDidFinalize = false
        legacyFatalError = false
        legacyImmediateFinalCount = 0
        legacyReplaying = false
        captureID = id
        self.controller = controller
        isStopping = false
        // A recognizer may already have buffered updates; establish ownership before draining them.
        processingTask = consumeLegacyUpdates(legacy.updates, captureID: id, sessionID: sessionID,
                                              meetingID: meetingID, lineID: UUID(), controller: controller)
    }

    private func consumeLegacyUpdates(_ updates: AsyncStream<LegacySpeechUpdate>, captureID id: UUID,
                                      sessionID: UUID, meetingID: UUID, lineID: UUID,
                                      controller: MeetingController) -> Task<Void, Never> {
        return Task { [weak self, weak controller] in
            for await update in updates {
                guard let self, self.captureID == id, self.legacySessionID == sessionID else { return }
                if let formatted = update.text,
                   let text = self.legacyStitcher.text(formatted, segments: update.segments) {
                    controller?.updateLiveTranscription(id: lineID, speaker: .me,
                                                        text: text, meetingID: meetingID)
                }
                if let error = update.error {
                    self.failLegacy("On-device transcription stopped: \(error). Press Stop to keep captured lines.")
                    return
                }
                if update.isFinal {
                    self.legacyDidFinalize = true
                    if let text = update.text, !text.isEmpty, !self.legacyStitcher.hasTimedWords {
                        self.failLegacy("On-device speech returned words without timing; recording stopped to avoid duplicating them.")
                    } else if self.legacyReplaying {
                        self.failLegacy("On-device recognition ended while buffered audio was replaying; recording stopped to avoid losing words.")
                    } else if !self.isStopping, self.legacyRouter?.hasPendingHandoff == false {
                        // An early OS final is a serial handoff, not an apparent ongoing recording.
                        guard let router = self.legacyRouter else { return }
                        if router.currentSessionFrames < UInt64(self.legacySampleRate * 5) {
                            self.legacyImmediateFinalCount += 1
                        } else {
                            self.legacyImmediateFinalCount = 0
                        }
                        if self.legacyImmediateFinalCount >= 3 {
                            self.failLegacy("On-device recognition ended repeatedly before it could capture a full sentence.")
                        } else {
                            router.forceRollover()
                        }
                    }
                    return
                }
            }
        }
    }

    private func beginLegacyHandoff(captureID id: UUID) {
        guard captureID == id, !legacyFatalError, legacyRouter?.hasPendingHandoff == true,
              legacyHandoffTask == nil else { return }
        legacyHandoffTask = Task { [weak self] in await self?.performLegacyHandoff(captureID: id) }
    }

    private func performLegacyHandoff(captureID id: UUID) async {
        defer {
            legacyHandoffTask = nil
            // A new recognizer can finalize while replaying buffered audio. Its rollover callback
            // may have run while this handoff task still existed; start the pending one now.
            if captureID == id, !isStopping, !legacyFatalError,
               legacyRouter?.hasPendingHandoff == true { beginLegacyHandoff(captureID: id) }
        }
        guard captureID == id, let old = legacy, let router = legacyRouter,
              let locale = legacyLocale, let meetingID = legacyMeetingID,
              let controller else { return }
        old.finishInput()
        let timeout = old.finalizationTimeout()
        await processingTask?.value
        timeout.cancel()
        guard captureID == id else { return }
        if !legacyDidFinalize, !legacyFatalError {
            controller.reportCaptureError("On-device speech did not finalize at a handoff; some words may be incomplete.")
        }
        guard await old.cancelAndWaitUntilCompleted() else {
            failLegacy("The previous on-device recognizer did not stop; recording stopped to avoid losing audio.")
            return
        }
        guard !legacyFatalError, captureID == id else { return }
        let next: LegacySpeechSession
        do {
            next = try LegacySpeechSession(locale: locale)
        } catch {
            failLegacy("On-device recognition could not restart: \(error.localizedDescription).")
            return
        }
        guard let expectedStartFrame = router.pendingReplayStartFrame else {
            _ = await next.cancelAndWaitUntilCompleted()
            failLegacy("Buffered microphone audio was unavailable for replay; recording stopped.")
            return
        }
        legacyStitcher.beginSession(audioStartSeconds: Double(expectedStartFrame) / legacySampleRate)
        legacy = next
        legacyDidFinalize = false
        legacyReplaying = true
        let nextSessionID = UUID()
        legacySessionID = nextSessionID
        processingTask = consumeLegacyUpdates(next.updates, captureID: id, sessionID: nextSessionID,
                                              meetingID: meetingID, lineID: UUID(), controller: controller)
        let sink = next.sink
        let replay = await Task.detached { router.replay(to: sink.append) }.value
        legacyReplaying = false
        guard captureID == id, let replay, replay.startFrame == expectedStartFrame,
              !legacyFatalError else {
            _ = await next.cancelAndWaitUntilCompleted()
            if captureID == id { failLegacy("Buffered microphone audio could not be replayed; recording stopped.") }
            return
        }
        if isStopping || replay.inputEnded { next.finishInput() }
    }

    private func failLegacy(_ message: String) {
        guard !legacyFatalError else { return }
        legacyFatalError = true
        legacyRouter?.abort()
        finishInput()
        controller?.reportCaptureError(message)
    }

    /// Stop supplying audio and wait boundedly for final words. If the OS never finalizes, return
    /// captured lines with a visible warning and quarantine the uncertain speech session.
    func stop() async {
        isStopping = true
        let inputClosed = finishInput()
        var timedOut = false
        if !inputClosed, let router = legacyRouter {
            // Wait off the MainActor so a stuck system append does not freeze the window. This
            // preserves the queued PCM if Speech recovers within the bounded grace period.
            let drained = await Task.detached { router.finish(waitingForAppendUpTo: 2) }.value
            if drained {
                if !legacyReplaying, !router.hasPendingHandoff, legacyHandoffTask == nil {
                    legacy?.finishInput()
                }
            } else {
                timedOut = true
                legacyFatalError = true
                router.abort()
                controller?.reportCaptureError(
                    "On-device speech stopped responding while receiving audio. The transcript may be incomplete; restart Métis if recording remains unavailable."
                )
            }
        }
        if !timedOut, let captureID, legacyRouter?.hasPendingHandoff == true,
           legacyHandoffTask == nil { beginLegacyHandoff(captureID: captureID) }
        if !timedOut, legacyHandoffTask != nil,
           !(await waitForLegacyHandoff(seconds: 12)) {
            timedOut = true
            legacyFatalError = true
            legacyRouter?.abort()
            controller?.reportCaptureError(
                "On-device speech did not complete its handoff. The transcript may be incomplete; restart Métis if recording remains unavailable."
            )
        }
        if timedOut {
            // Do not call Speech cancellation while its synchronous append is still inside the OS.
            // The old request remains owned by this capture and Start rejects another meeting.
            processingTask?.cancel()
        } else if legacy != nil {
            let timeout = legacy?.finalizationTimeout()
            await processingTask?.value
            timeout?.cancel()
            if legacy != nil, !legacyDidFinalize, controller?.captureError == nil {
                controller?.reportCaptureError("On-device speech did not finalize; the transcript may be incomplete.")
            }
            let released = await legacy?.cancelAndWaitUntilCompleted() ?? true
            if !released {
                controller?.reportCaptureError("The on-device recognizer has not stopped; another recording cannot begin yet.")
            } else {
                legacy = nil
            }
        } else if let captureID {
            // SpeechAnalyzer can fail to finish even after its input stream closes. Keep the UI
            // responsive, save captured lines with a warning, and never reuse uncertain OS state.
            if !(await analyzerStopGate.waitForCompletion(captureID, upTo: .seconds(8))) {
                processingTask?.cancel()
                controller?.reportCaptureError(
                    "On-device transcription did not finish. The transcript may be incomplete; restart Métis before recording again."
                )
            }
        }
        // A still-blocked OS append owns the old request. Retain its router so Start cannot
        // create another recognizer against the same system resource until it unwinds.
        if !timedOut, legacyRouter?.hasInFlightAppend != true, legacyHandoffTask == nil {
            legacyRouter = nil
        }
        legacySessionID = nil
        legacyMeetingID = nil
        legacyLocale = nil
        legacyReplaying = false
        processingTask = nil
        captureID = nil
        controller = nil
    }

    /// Polling the MainActor-owned task handle is intentional: racing `Task.value` against a
    /// timeout in a task group would still wait for an uncooperative OS append on group exit.
    private func waitForLegacyHandoff(seconds: Double) async -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while legacyHandoffTask != nil, Date() < deadline {
            try? await Task.sleep(for: .milliseconds(25))
        }
        return legacyHandoffTask == nil
    }

    @discardableResult
    private func finishInput() -> Bool {
        // Mark input ended before stopping the engine: any late callback returns without writing.
        let appendDrained = legacyRouter?.finish(waitingForAppendUpTo: 0) ?? true
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            self.engine = nil
        }
        inputBridge?.finish()
        inputBridge = nil
        inputContinuation?.finish()
        inputContinuation = nil
        if appendDrained, !legacyReplaying { legacy?.finishInput() }
        return appendDrained
    }
}

/// AVAudioConverter runs on the engine's tap callback. Stop closes the stream on the main actor; a lock
/// ensures an in-flight converted frame is yielded before that close, not silently lost.
@available(macOS 26.0, iOS 26.0, *)
private final class PCMInputBridge: @unchecked Sendable {
    private let lock = NSLock()
    private let converter: AVAudioConverter
    private let format: AVAudioFormat
    private let continuation: AsyncStream<AnalyzerInput>.Continuation
    private let onFailure: @Sendable (String) -> Void
    private var failed = false
    private var finished = false

    init(converter: AVAudioConverter, format: AVAudioFormat,
         continuation: AsyncStream<AnalyzerInput>.Continuation,
         onFailure: @escaping @Sendable (String) -> Void) {
        self.converter = converter
        self.format = format
        self.continuation = continuation
        self.onFailure = onFailure
    }

    func accept(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard !failed, !finished else { return }
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 256
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
            fail("Audio conversion could not allocate a buffer.")
            return
        }
        let source = ConverterInput(buffer)
        var conversionError: NSError?
        let status = converter.convert(to: converted, error: &conversionError) { _, inputStatus in
            source.take(status: inputStatus)
        }
        if let conversionError {
            fail("Audio conversion failed: \(conversionError.localizedDescription)")
            return
        }
        guard status != .error else {
            fail("Audio conversion failed.")
            return
        }
        // `.inputRanDry` can still carry partial output. Dropping it loses words between tap buffers.
        guard converted.frameLength > 0 else { return }
        if case .dropped = continuation.yield(AnalyzerInput(buffer: converted)) {
            fail("Audio processing fell behind and recording stopped.")
        }
    }

    func finish() {
        lock.lock()
        finished = true
        lock.unlock()
    }

    private func fail(_ message: String) {
        guard !failed else { return }
        failed = true
        onFailure(message)
    }
}

/// The AVAudioConverter callback is synchronous. This wrapper keeps its borrowed tap buffer and mutable
/// one-shot flag inside that call rather than capturing non-Sendable audio state in a @Sendable closure.
private final class ConverterInput: @unchecked Sendable {
    private let buffer: AVAudioPCMBuffer
    private var supplied = false

    init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }

    func take(status: UnsafeMutablePointer<AVAudioConverterInputStatus>) -> AVAudioBuffer? {
        guard !supplied else {
            status.pointee = .noDataNow
            return nil
        }
        supplied = true
        status.pointee = .haveData
        return buffer
    }
}
