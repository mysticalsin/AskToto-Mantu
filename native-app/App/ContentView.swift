import SwiftUI
import SwiftData
import MetisKit
#if os(macOS)
import CoreGraphics
#endif

/// The main meeting experience — the same layout on macOS, iPad, and iOS (the platform difference is
/// audio, not UI). Refined from the early prototype into a cohesive shell: branded header, live transcript
/// with an empty state, a manual composer, the three on-device actions
/// with working/error states, and save-to-history on stop. History and Settings open as sheets.
struct ContentView: View {
    @Bindable var controller: MeetingController

    @State private var draft = ""
    @State private var draftIsMe = true
    @State private var suggestion = ""
    @State private var summary: MeetingSummaryText?
    @State private var steps: [String] = []
    @State private var working = false
    @State private var activeRunID: UUID?
    @State private var errorText: String?
    @State private var micStatus: PermissionStatus = .unknown
    @State private var showHistory = false
    @State private var showSettings = false
    #if os(macOS)
    @State private var screenPrivacy = ScreenContextPrivacyState(restoringFrom: .standard)
    @State private var screenService: ScreenContextService?
    @State private var displays: [ScreenContextDisplayOption] = []
    @State private var selectedDisplayID: CGDirectDisplayID?
    @State private var capturedScreen: CGImage?
    @State private var isCapturingScreen = false
    @State private var screenMessage: String?
    @State private var screenNeedsPermission = false
    #endif

    private let permissions = PermissionsService()

    var body: some View {
        ZStack {
            MetisBackground()
            VStack(alignment: .leading, spacing: 12) {
                header
                if micStatus == .denied || micStatus == .restricted { micBanner }
                transcript
                composer
                actions
                #if os(macOS)
                screenContext
                #endif
                results
                Spacer(minLength: 0)
            }
            .padding(18)
        }
        .frame(minWidth: 460, minHeight: 560)
        .preferredColorScheme(.dark)
        .task { micStatus = await permissions.status(.microphone) }
        .onChange(of: controller.meeting.id) { _, _ in
            suggestion = ""; summary = nil; steps = []
            activeRunID = nil; working = false; errorText = nil
            #if os(macOS)
            capturedScreen = nil; screenMessage = nil; screenNeedsPermission = false
            #endif
        }
        .sheet(isPresented: $showHistory) { HistoryView() }
        .sheet(isPresented: $showSettings) {
            #if os(macOS)
            SettingsView(screenPrivacy: screenPrivacy)
            #else
            SettingsView()
            #endif
        }
        #if os(macOS)
        .task { refreshDisplays() }
        .onChange(of: screenPrivacy.isPrivateViewEnabled) { _, enabled in
            if enabled { capturedScreen = nil; screenMessage = nil; screenNeedsPermission = false }
        }
        #endif
    }

    private var header: some View {
        HStack(spacing: 12) {
            MetisMark(size: 30, animated: false)
            VStack(alignment: .leading, spacing: 1) {
                Text(controller.meeting.title).font(.headline).foregroundStyle(.white)
                Label(controller.intelligenceAvailable ? "On-device AI" : "Basic mode",
                      systemImage: controller.intelligenceAvailable ? "sparkles" : "cpu")
                    .font(.caption).foregroundStyle(.white.opacity(0.6)).labelStyle(.titleAndIcon)
            }
            Spacer()
            Button { showHistory = true } label: { Image(systemName: "clock.arrow.circlepath") }
                .buttonStyle(.plain).help("Meeting history")
            Button { showSettings = true } label: { Image(systemName: "gearshape") }
                .buttonStyle(.plain).help("Settings")
            Button(action: toggleRecording) {
                Label(controller.isRecording ? "Stop" : "Record",
                      systemImage: controller.isRecording ? "stop.fill" : "record.circle")
            }
            .buttonStyle(.borderedProminent)
            .tint(controller.isRecording ? .red : MetisTheme.accent)
            .disabled(controller.isChangingRecording)
        }
        .foregroundStyle(.white.opacity(0.85))
    }

    private var micBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: "mic.slash")
            Text("Microphone is off. Métis can't hear your side of the call.")
                .font(.caption)
            Spacer()
            Button("Open Settings") { permissions.openSystemSettings(.microphone) }
                .font(.caption.bold()).buttonStyle(.plain).foregroundStyle(MetisTheme.accent2)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 10).fill(.orange.opacity(0.15)))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.orange.opacity(0.4)))
        .foregroundStyle(.white)
    }

    private var transcript: some View {
        GlassCard {
            Group {
                if controller.meeting.lines.isEmpty {
                    VStack(spacing: 6) {
                        Image(systemName: "waveform").font(.title2).foregroundStyle(.white.opacity(0.35))
                        Text(controller.isRecording ? "Listening…" : "No transcript yet")
                            .font(.subheadline).foregroundStyle(.white.opacity(0.6))
                        Text(controller.isRecording ? "Speak, or add a line below." : "Press Record, or add a line below.")
                            .font(.caption).foregroundStyle(.white.opacity(0.4))
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 30)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(controller.meeting.lines) { line in
                                HStack(alignment: .top, spacing: 8) {
                                    Text(line.name ?? (line.speaker == .me ? "You" : line.speaker == .them ? "Them" : "Speaker"))
                                        .font(.caption.bold())
                                        .foregroundStyle(line.speaker == .me ? MetisTheme.accent2 : .white.opacity(0.55))
                                        .frame(width: 56, alignment: .leading)
                                    Text(line.text).foregroundStyle(.white.opacity(0.9))
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(4)
                    }
                    .frame(maxHeight: 200)
                }
            }
            .padding(10)
        }
    }

    private var composer: some View {
        HStack {
            Picker("", selection: $draftIsMe) {
                Text("You").tag(true)
                Text("Them").tag(false)
            }
            .pickerStyle(.segmented).frame(width: 140).labelsHidden()
            TextField("Add a line…", text: $draft)
                .textFieldStyle(.roundedBorder).onSubmit(addLine)
            Button("Add", action: addLine).disabled(draft.isEmpty)
        }
    }

    private var actions: some View {
        HStack {
            Button("What to say next") { run({ try await controller.suggestion() }) { suggestion = $0 } }
            Button("Summarize") { run({ try await controller.summaryText() }) { summary = $0 } }
            Button("Next steps") { run({ try await controller.nextSteps() }) { steps = $0 } }
            if working { ProgressView().controlSize(.small).padding(.leading, 4) }
        }
        .disabled(working || controller.meeting.lines.isEmpty)
    }

    #if os(macOS)
    private var screenContext: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    Picker("Display", selection: $selectedDisplayID) {
                        Text("Choose a display").tag(Optional<CGDirectDisplayID>.none)
                        ForEach(displays) { display in
                            Text(display.name).tag(Optional(display.id))
                        }
                    }
                    .frame(maxWidth: .infinity)
                    Button { refreshDisplays() } label: { Image(systemName: "arrow.clockwise") }
                        .help("Refresh displays")
                }
                HStack(spacing: 10) {
                    Button("Capture Screen") { captureScreen() }
                        .disabled(selectedDisplayID == nil || screenPrivacy.isPrivateViewEnabled || isCapturingScreen)
                    if isCapturingScreen { ProgressView().controlSize(.small) }
                }
                Text(screenPrivacy.isPrivateViewEnabled
                     ? "Private View is on. Screen capture is disabled."
                     : "Preview only, on request. Not saved or uploaded; screenshots do not capture meeting audio.")
                    .font(.caption).foregroundStyle(.white.opacity(0.55))
                if let screenMessage {
                    Text(screenMessage).font(.caption).foregroundStyle(.orange)
                }
                if screenNeedsPermission {
                    Button("Open Screen Settings") { permissions.openSystemSettings(.screenRecording) }
                        .font(.caption)
                }
                if let capturedScreen, !screenPrivacy.isPrivateViewEnabled {
                    Image(decorative: capturedScreen, scale: 1)
                        .resizable().scaledToFit().frame(maxHeight: 160)
                        .accessibilityLabel("Captured display preview")
                    Button("Clear preview") { self.capturedScreen = nil }
                        .font(.caption).buttonStyle(.plain)
                }
            }
            .padding(10)
        }
    }

    private func refreshDisplays() {
        displays = ScreenContextDisplayCatalog.available()
        if let selectedDisplayID, !displays.contains(where: { $0.id == selectedDisplayID }) {
            self.selectedDisplayID = nil
            capturedScreen = nil
        }
    }

    private func captureScreen() {
        guard let selectedDisplayID, !screenPrivacy.isPrivateViewEnabled, !isCapturingScreen else { return }
        let service = screenService ?? ScreenContextService(privacy: screenPrivacy)
        screenService = service
        let meetingID = controller.meeting.id
        isCapturingScreen = true
        screenMessage = nil
        screenNeedsPermission = false
        capturedScreen = nil
        Task {
            defer { isCapturingScreen = false }
            do {
                let frame = try await service.captureOnce(trigger: .userAction, displayID: selectedDisplayID)
                guard controller.meeting.id == meetingID,
                      self.selectedDisplayID == selectedDisplayID,
                      !screenPrivacy.isPrivateViewEnabled else { return }
                capturedScreen = frame
            } catch {
                guard controller.meeting.id == meetingID else { return }
                screenNeedsPermission = (error as? ScreenContextCaptureError) == .permissionRequired
                screenMessage = (error as? LocalizedError)?.errorDescription ??
                    "Métis could not capture the screen. Try again."
            }
        }
    }
    #endif

    @ViewBuilder private var results: some View {
        if let captureError = controller.captureError {
            Text(captureError).font(.caption).foregroundStyle(.orange)
        }
        if !controller.isRecording, controller.meeting.endedAt != nil, controller.captureError != nil {
            Button("Retry Save") {
                do {
                    try controller.retrySavingStoppedRecording()
                    errorText = nil
                } catch {
                    errorText = "Meeting still couldn't be saved: \(error.localizedDescription)"
                }
            }
            .buttonStyle(.bordered)
            .disabled(controller.isChangingRecording)
        }
        if let errorText {
            Text(errorText).font(.caption).foregroundStyle(.orange)
        }
        if !suggestion.isEmpty {
            GlassCard { labeledBlock("Say next") { Text(suggestion).foregroundStyle(.white) } }
        }
        if let s = summary {
            GlassCard {
                labeledBlock("Summary") {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(s.headline).bold().foregroundStyle(.white)
                        ForEach(s.actionItems, id: \.self) { Text("• \($0)").foregroundStyle(.white.opacity(0.85)) }
                    }
                }
            }
        }
        if !steps.isEmpty {
            GlassCard {
                labeledBlock("Next steps") {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(steps, id: \.self) { Text("→ \($0)").foregroundStyle(.white.opacity(0.85)) }
                    }
                }
            }
        }
    }

    private func labeledBlock<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title.uppercased()).font(.caption2.bold()).foregroundStyle(.white.opacity(0.5)).tracking(1)
            content().frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
    }

    // MARK: Actions

    private func toggleRecording() {
        Task {
            do {
                if controller.isRecording {
                    try await controller.stopRecording()
                    let captureFailure = controller.captureError
                    suggestion = ""; summary = nil; steps = []; errorText = captureFailure
                } else {
                    try await controller.startRecording()
                    errorText = nil
                }
            } catch {
                if controller.captureError == nil {
                    errorText = "Recording couldn't \(controller.isRecording ? "stop" : "start"): \(error.localizedDescription)"
                }
            }
            micStatus = await permissions.status(.microphone)
        }
    }

    private func addLine() {
        guard !draft.isEmpty else { return }
        controller.append(TranscriptLine(speaker: draftIsMe ? .me : .them, text: draft, at: Date()))
        draft = ""
    }

    private func run<Result>(_ op: @escaping @MainActor () async throws -> Result,
                             apply: @escaping @MainActor (Result) -> Void) {
        let meetingID = controller.meeting.id
        let runID = UUID()
        activeRunID = runID
        working = true
        errorText = nil
        Task {
            defer {
                if activeRunID == runID { activeRunID = nil; working = false }
            }
            guard controller.meeting.id == meetingID else { return }
            do {
                let result = try await op()
                guard controller.meeting.id == meetingID else { return }
                apply(result)
            } catch {
                guard controller.meeting.id == meetingID else { return }
                errorText = "That didn't work: \(error.localizedDescription)"
            }
        }
    }
}
