import SwiftUI
import SwiftData
import MetisKit
import Observation

/// The single multiplatform SwiftUI app target (macOS · iPadOS · iOS) wrapping MetisKit. One
/// `MeetingController` is created at launch, installed into the App Intents registry so "Hey Siri,
/// summarize my meeting" drives the real meeting, and handed to the UI. Audio capture — the one
/// platform-conditional piece — is wired via the controller's injectable hooks (AudioCapture.swift).
///
/// First launch shows the five-act onboarding (OnboardingView); once finished, the app routes to the main
/// meeting experience. The SwiftData container backs on-device meeting history.
@main
struct MetisApp: App {
    @State private var controller: MeetingController
    @State private var draftState = DraftRecoveryState()
    @State private var modelPolicyRuntime = ModelPolicyRuntime(client: MetisApp.makeModelPolicyClient())

    init() {
        let c = MeetingController(requiresDurableDrafts: true)
        AudioCapture.wire(into: c)         // inject platform audio start/stop (mic; + loopback on macOS)
        _controller = State(initialValue: c)
    }

    var body: some Scene {
        WindowGroup("Métis", id: "main") {
            RootView(controller: controller, draftState: draftState,
                     modelPolicyRuntime: modelPolicyRuntime)
        }
        .modelContainer(for: StoredMeeting.self)
        #if os(macOS)
        .windowResizability(.contentSize)
        #endif

        #if os(macOS)
        MenuBarExtra("Métis", systemImage: "sparkles") {
            MenuBarControls(controller: controller)
        }
        #endif
    }

    // MARK: Fleet model policy (M2-0412)

    /// Existing Operator URL/secret provisioning keys. The poller below is real and tested; it starts
    /// fetching and enforcing the fleet policy the moment these values exist.
    static let operatorURLDefaultsKey = "metis.operatorURL"
    nonisolated static let operatorIngestSecretDefaultsKey = "metis.operatorIngestSecret"
    private static let operatorDeviceInstallIDDefaultsKey = "metis.operatorDeviceInstallID"

    /// A stable per-installation id (not a real hardware machine id — this app has no such reader yet):
    /// generated once and persisted, then hashed before use as the HMAC device id (`OperatorDeviceAuth.
    /// hashDeviceId`) so it never leaves this device except as an opaque digest.
    private static func operatorDeviceInstallID() -> String {
        if let existing = UserDefaults.standard.string(forKey: operatorDeviceInstallIDDefaultsKey) { return existing }
        let fresh = UUID().uuidString
        UserDefaults.standard.set(fresh, forKey: operatorDeviceInstallIDDefaultsKey)
        return fresh
    }

    private static func makeModelPolicyClient() -> ModelPolicyClient {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Metis", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let cacheURL = dir.appendingPathComponent("model-policy-cache.json")
        return ModelPolicyClient(cacheURL: cacheURL) { url in
            guard let secret = UserDefaults.standard.string(forKey: operatorIngestSecretDefaultsKey), !secret.isEmpty else {
                throw URLError(.userAuthenticationRequired)
            }
            let installID = await operatorDeviceInstallID()
            let deviceId = OperatorDeviceAuth.hashDeviceId(installID)
            var request = URLRequest(url: url)
            for (field, value) in OperatorDeviceAuth.headers(secret: secret, deviceId: deviceId, body: "") {
                request.setValue(value, forHTTPHeaderField: field)
            }
            return try await URLSession.shared.data(for: request)
        }
    }
}

/// A single journal and recovery inventory for all windows that share the meeting controller.
/// Separate WindowGroup roots must not race independent actor caches against the same draft files.
@Observable
@MainActor
final class DraftRecoveryState {
    private var journal: EncryptedDraftJournal?
    private var preparationInProgress = false
    private(set) var recoveredDrafts: [Meeting] = []
    private(set) var setupFailed = false

    func prepare(controller: MeetingController) async {
        guard journal == nil, !preparationInProgress else { return }
        preparationInProgress = true
        defer { preparationInProgress = false }
        do {
            let directory = try EncryptedDraftJournal.applicationSupportDraftsDirectory()
            let key = try DraftKeychainProvider.loadOrCreate(draftsDirectory: directory)
            let opened = EncryptedDraftJournal(draftsDirectory: directory, key: key)
            let recovered = try await opened.restoreUnfinished()
            controller.bindDraftJournal(
                append: { line, meeting in try await opened.append(line, to: meeting) },
                delete: { id in try await opened.deleteDraft(meetingID: id) },
                hasPendingRecovery: !recovered.isEmpty
            )
            journal = opened
            recoveredDrafts = recovered
            setupFailed = false
            if recovered.isEmpty { controller.completeRecoveryWithoutResume() }
        } catch {
            // Never expose Keychain status, filesystem paths, or transcript material in the UI.
            setupFailed = true
            controller.reportDraftUnavailable()
        }
    }

    func markResumed(_ id: UUID) {
        recoveredDrafts.removeAll { $0.id == id }
    }

    func delete(_ draft: Meeting) async throws {
        guard let journal else { throw DraftJournalError.invalidEntry }
        try await journal.deleteDraft(meetingID: draft.id)
        recoveredDrafts.removeAll { $0.id == draft.id }
    }
}

/// Gates first-run onboarding vs. the main app on a persisted flag. Onboarding writes its result straight
/// to `UserDefaults` (rather than through captured view state) so the finish closure stays side-effect
/// clean under strict concurrency, and the `@AppStorage` here observes that write to flip the view.
struct RootView: View {
    let controller: MeetingController
    let draftState: DraftRecoveryState
    let modelPolicyRuntime: ModelPolicyRuntime
    @Environment(\.modelContext) private var modelContext
    @AppStorage("metis.onboardingDoneAt") private var onboardingDoneAt: Double = 0
    @State private var showDraftRecovery = false
    @State private var recoveryError: String?
    @State private var draftToDelete: Meeting?
    @State private var showDeleteConfirmation = false

    var body: some View {
        Group {
            if onboardingDoneAt == 0 {
                OnboardingView { mode, didConsent in
                    UserDefaults.standard.set(mode.rawValue, forKey: "metis.mode")
                    UserDefaults.standard.set(didConsent, forKey: "metis.consent")
                    UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "metis.onboardingDoneAt")
                }
                .transition(.opacity)
            } else {
                ContentView(controller: controller,
                            recoverableDraftCount: draftState.recoveredDrafts.count,
                            onShowDraftRecovery: { showDraftRecovery = true },
                            draftSetupFailed: draftState.setupFailed,
                            onRetryDraftSetup: { Task { await prepareDrafts() } })
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.5), value: onboardingDoneAt == 0)
        .onChange(of: onboardingDoneAt) { _, value in
            if value != 0 && !draftState.recoveredDrafts.isEmpty { showDraftRecovery = true }
        }
        .onChange(of: draftState.recoveredDrafts.count) { previous, count in
            if onboardingDoneAt != 0 && previous == 0 && count > 0 {
                showDraftRecovery = true
            }
        }
        .sheet(isPresented: $showDraftRecovery) { draftRecoverySheet }
        .confirmationDialog("Delete this local recovery draft?",
                            isPresented: $showDeleteConfirmation,
                            presenting: draftToDelete) { draft in
            Button("Delete draft", role: .destructive) {
                Task { await deleteRecoveredDraft(draft) }
            }
        } message: { _ in
            Text("This permanently removes the unfinished transcript from this device.")
        }
        .task {
            let container = modelContext.container
            controller.bindPersistence { meeting, summary in
                try MeetingStore.save(meeting, summary: summary, into: container)
            }
            MeetingActionsRegistry.shared = controller
            await prepareDrafts()
            // M2-0412: start the fleet model policy poller for the app's lifetime. It fetches at launch
            // and re-polls every <=60s once the existing Operator URL/secret values are provisioned.
            guard let urlString = UserDefaults.standard.string(forKey: MetisApp.operatorURLDefaultsKey),
                  let operatorURL = URL(string: urlString)
            else { return }
            let url = ModelPolicy.endpointURL(operatorBaseURL: operatorURL)
            await modelPolicyRuntime.start(url: url) {
                UserDefaults.standard.string(forKey: MetisApp.operatorIngestSecretDefaultsKey)
            }
        }
    }

    private var draftRecoverySheet: some View {
        NavigationStack {
            List {
                if let recoveryError {
                    Text(recoveryError).foregroundStyle(.orange)
                }
                ForEach(draftState.recoveredDrafts) { draft in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(draft.title).font(.headline)
                        Text("\(draft.lines.count) saved lines · \(draft.startedAt.formatted())")
                            .font(.caption).foregroundStyle(.secondary)
                        HStack {
                            Button("Resume") { resumeRecoveredDraft(draft) }
                                .disabled(!controller.canResumeDraft)
                            Button("Delete", role: .destructive) {
                                draftToDelete = draft
                                showDeleteConfirmation = true
                            }
                        }
                        .buttonStyle(.borderless)
                    }
                    .padding(.vertical, 4)
                }
            }
            .navigationTitle("Unfinished meetings")
            .toolbar { Button("Close") { showDraftRecovery = false } }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 320)
        #endif
    }

    @MainActor private func prepareDrafts() async {
        await draftState.prepare(controller: controller)
        if !draftState.setupFailed { recoveryError = nil }
        if onboardingDoneAt != 0 && !draftState.recoveredDrafts.isEmpty {
            showDraftRecovery = true
        }
    }

    private func resumeRecoveredDraft(_ draft: Meeting) {
        guard controller.resumeDraft(draft) else {
            recoveryError = "Finish or save the current meeting before resuming this draft."
            return
        }
        draftState.markResumed(draft.id)
        recoveryError = nil
        showDraftRecovery = false
    }

    @MainActor private func deleteRecoveredDraft(_ draft: Meeting) async {
        do {
            try await draftState.delete(draft)
            recoveryError = nil
            if draftState.recoveredDrafts.isEmpty {
                controller.completeRecoveryWithoutResume()
                showDraftRecovery = false
            }
        } catch {
            recoveryError = "That draft could not be deleted. It remains on this device."
        }
    }
}

#if os(macOS)
/// Minimal menu-bar controls for a meeting copilot: toggle recording and jump to the window.
private struct MenuBarControls: View {
    @Environment(\.openWindow) private var openWindow
    @Bindable var controller: MeetingController
    private var shouldStopOrSave: Bool {
        controller.isRecording || controller.needsSaveRetry ||
            (!controller.isDraftReady && !controller.meeting.lines.isEmpty)
    }
    var body: some View {
        Button("Open Métis") { openWindow(id: "main") }
        if !controller.isDraftReady {
            Text("Open Métis to resolve secure drafts before recording.")
                .foregroundStyle(.secondary)
        }
        Divider()
        Button(controller.needsSaveRetry ? "Retry save" : controller.isRecording ? "Stop Recording" :
               shouldStopOrSave ? "Save transcript" : "Start Recording") {
            Task {
                do {
                    if shouldStopOrSave { try await controller.stopRecording() }
                    else { try await controller.startRecording() }
                } catch {
                    // Shared fixed error below; never acknowledge a failed stop/save or discard its data.
                }
            }
        }
        .disabled(controller.isTransitioning || !controller.isPersistenceReady ||
                  (!controller.isDraftReady && !shouldStopOrSave))
        if let message = controller.operationError?.errorDescription {
            Text(message).foregroundStyle(.orange)
        }
        Divider()
        Text(controller.intelligenceAvailable ? "On-device AI ready" : "Basic mode")
            .foregroundStyle(.secondary)
        Divider()
        Button("Quit Métis") { NSApplication.shared.terminate(nil) }
    }
}
#endif
