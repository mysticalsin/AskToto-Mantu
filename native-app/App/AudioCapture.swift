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

    var errorDescription: String? {
        switch self {
        case .consentRequired: "Confirm recording consent in Settings before recording."
        case .microphonePermission: "Microphone access is needed to record. Allow it in System Settings."
        case .speechPermission: "Speech recognition access is needed for a live transcript."
        case .requiresOS26: "Live transcription requires macOS or iOS 26 or later."
        case .noMicrophone: "No usable microphone input is available."
        case .conversionUnavailable: "The microphone format cannot be converted for transcription."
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
    private var legacy: LegacySpeechSession?
    private var legacyDidFinalize = false
    private var isStopping = false
    private weak var controller: MeetingController?
    private var captureID: UUID?

    func start(into controller: MeetingController) async throws {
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
            try startLegacy(engine: newEngine, format: naturalFormat, locale: locale, id: id,
                            controller: controller)
        } catch SpeechTranscriptionError.unsupportedLocale {
            try startLegacy(engine: newEngine, format: naturalFormat, locale: locale, id: id,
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
        inputNode.installTap(onBus: 0, bufferSize: 4096, format: naturalFormat) { buffer, _ in
            bridge.accept(buffer)
        }
        do {
            newEngine.prepare()
            try newEngine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            newEngine.stop()
            continuation.finish()
            throw error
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
                             locale: Locale, id: UUID, controller: MeetingController) throws {
        let legacy = try LegacySpeechSession(locale: locale)
        let lineID = UUID()
        let meetingID = controller.meeting.id
        let updates = legacy.updates
        let inputNode = newEngine.inputNode
        let sink = legacy.sink
        inputNode.installTap(onBus: 0, bufferSize: 4096, format: naturalFormat) { buffer, _ in
            sink.append(buffer)
        }
        do {
            newEngine.prepare()
            try newEngine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            newEngine.stop()
            legacy.cancel()
            throw error
        }
        engine = newEngine
        self.legacy = legacy
        legacyDidFinalize = false
        captureID = id
        self.controller = controller
        isStopping = false
        // A recognizer may already have buffered updates; establish ownership before draining them.
        processingTask = Task { [weak self, weak controller] in
            for await update in updates {
                guard self?.captureID == id else { return }
                if let text = update.text?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !text.isEmpty {
                    controller?.updateLiveTranscription(id: lineID, speaker: .me, text: text,
                                                        meetingID: meetingID)
                }
                if let error = update.error {
                    self?.finishInput()
                    controller?.reportCaptureError(
                        "On-device transcription stopped: \(error). Press Stop to keep captured lines."
                    )
                    return
                }
                if update.isFinal {
                    self?.legacyDidFinalize = true
                    if self?.isStopping == false {
                        self?.finishInput()
                        controller?.reportCaptureError(
                            "On-device transcription ended early. Press Stop to keep captured lines."
                        )
                    }
                    return
                }
            }
        }
    }

    /// Stop supplying audio, then wait for SpeechAnalyzer to finalize its last result. Only then may
    /// MeetingController return to the UI, which saves the transcript to history.
    func stop() async {
        isStopping = true
        finishInput()
        let timeout = legacy?.finalizationTimeout()
        await processingTask?.value
        timeout?.cancel()
        if legacy != nil, !legacyDidFinalize, controller?.captureError == nil {
            controller?.reportCaptureError("On-device speech did not finalize; the transcript may be incomplete.")
        }
        legacy?.cancel()
        legacy = nil
        processingTask = nil
        captureID = nil
        controller = nil
    }

    private func finishInput() {
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            self.engine = nil
        }
        inputBridge?.finish()
        inputBridge = nil
        inputContinuation?.finish()
        inputContinuation = nil
        legacy?.finishInput()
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
