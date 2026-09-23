# Métis Native — Apple flagship (macOS · iPadOS · iOS)

**Status:** roadmap steps 1–4 in progress. The shared core includes the on-device
intelligence, typed `@Generable` results (summary, suggestion, **next steps**), App Intents, a
platform-neutral **`MeetingController`** (owns the live meeting, the App Intents seam, AND a live-transcript
consumer — the app's logic, unit-tested here), **`SpeechTranscription`** — the on-device
`SpeechAnalyzer`/`SpeechTranscriber` (macOS/iOS 26) Speech→text mapping, an explicitly on-device
`SFSpeechRecognizer` fallback when the newer asset is not installed, and the new
**`OnboardingModel`** five-act first-run state machine (see [Onboarding](#onboarding)).
Apple documents a one-minute audio-duration limit for the OS recognizer. The fallback now has an
**experimental** serial handoff at 45 seconds: a bounded microphone FIFO retains frames during
finalization, then replays them with a short pre-roll into the next on-device task. Synthetic 130-second
audio and boundary-stitching tests pass, but this is **not yet accepted for long meetings**: a consented
real-microphone recording over two minutes must prove the OS releases each task and that boundary words
survive without duplication. Overflow or a recognizer that cannot stop fails visibly and retains captured
lines for saving. See [Apple's recognizer guidance](https://developer.apple.com/documentation/speech/sfspeechrecognizer).
The tap now copies PCM into a bounded FIFO; a serial worker performs the OS Speech appends. Stop
has a deadline and quarantines a worker that never returns, without closing or reusing its request.
This has only been measured synthetically on a 32 GB Mac, not with an active recognizer or on the
expected 8–16 GB devices. A recognizer that never delivers a final
result may leave its last words incomplete even though the app warns and keeps the partial
transcript. Both belong in the physical acceptance pass.
The newer SpeechAnalyzer path also uses a bounded Stop wait. If OS finalization does not return
within eight seconds, the app saves captured lines with an explicit warning and refuses another
recording until restart; a permission-free synthetic gate passes, but no real OS stall was reproduced.
The SwiftUI app target (`App/` + `project.yml`) is a real shell now: animated onboarding, permissions UX,
SwiftData meeting history, Settings, and a refined main view. It still **requires Xcode on a Mac** to build
and run (`xcodegen generate` + Xcode). This is a
**new native product**, not an Electron conversion — it exists to use
Apple Intelligence, App Intents/Siri, and (on the 27 SDK) Private Cloud Compute *natively*, which the
notarized Electron app structurally cannot. The Electron app remains the **Windows / cross-platform** path.

## Why native (the whole point)

Verified by compiling against the SDK on this machine:
- **Foundation Models on-device** — `SystemLanguageModel`, `LanguageModelSession`, streaming, and
  `@Generable` **guided generation** (typed `MeetingSummaryResult`/`SuggestionResult` straight from the
  model, no JSON parsing). Zero bundled weights, zero API keys, on-device privacy. *(compiles today)*
- **Private Cloud Compute** — `PrivateCloudComputeLanguageModel` is **macOS/iOS 27-SDK only** (confirmed
  absent from the macOS 26 SDK here). It is the **free 2M-downloads tier** (App Store Small Business
  Program, `com.apple.developer.private-cloud-compute` entitlement) — a native **App Store** build
  qualifies where the Electron dmg cannot. Wired in `Intelligence.swift` behind a documented gate; flip it
  on when the project moves to the 27 SDK.
- **App Intents / Siri / Spotlight / Shortcuts** — verified (WWDC 2024/2025 + docs, 3-0): registered
  **in-process** via an `AppShortcutsProvider` in the app's `init`, **no App Store and no separate
  extension required for the intents themselves**. Shipped here: `ToggleRecordingIntent`,
  `SummarizeMeetingIntent`, `LastThingSaidIntent` + `MetisShortcuts`. "Hey Siri, summarize my meeting"
  works with no user setup once registered.
- **Onscreen awareness** — the `.appEntityIdentifier` SwiftUI modifier exposes the app's *own* visible
  entities to Apple Intelligence/Siri so the assistant can act on them (distinct from system-only screen
  reading, which stays private to the OS).

## The hard iOS constraint (product-shaping — Apple-sourced)

**iOS/iPadOS cannot capture another app's or a phone/VoIP call's audio.** There is no loopback API; the OS
forbids it (confirmed against Apple audio-session guidance and shipping recorder apps). So:

| | macOS | iPadOS / iOS |
|---|---|---|
| Own mic ("ME") | Implemented in source; device QA required | Implemented in source; device QA required |
| Remote party ("THEM") system loopback | Not implemented; ScreenCaptureKit/Core Audio tap planned | ❌ **not possible** |
| Realistic meeting mode today | Microphone-side notes only | **In-person meetings** (one room mic) |

Design consequence: macOS is not yet a full two-sided meeting copilot; **iOS is the in-person / on-the-go
companion**. The current native code cannot attribute or transcribe remote-party system audio.

## Architecture

```
native-app/
  MetisKit/                         Swift package — shared, platform-neutral core
    Sources/MetisKit/
      Intelligence.swift            Foundation Models wrapper (on-device now, PCC on 27 SDK) + heuristic fallback
      MeetingModels.swift           Meeting/TranscriptLine + @Generable typed results
      MeetingController.swift        platform-neutral live-meeting logic + App Intents seam
      MeetingIntents.swift          App Intents (in-process) + AppShortcutsProvider + MeetingActions seam
      Onboarding.swift              five-act onboarding state machine + permission/row verdicts (pure, unit-tested)
    Tests/MetisKitTests/            core + OnboardingModel + persistence Codable tests
  App/                              one SwiftUI multiplatform app target depending on MetisKit (needs Xcode/Mac)
    MetisApp.swift                  @main App: onboarding gate, shared durable store + macOS MenuBarExtra
    ContentView.swift               meeting screen — transcript, say-next / summarize / next-steps, stop control
    AudioCapture.swift              microphone capture, conversion, permissions, stop/finalization
    LegacySpeechSession.swift       gated, on-device OS recognizer fallback (no asset download)
    LegacyAudioRouter.swift         bounded PCM FIFO + serial recognition-task handoff
    Onboarding/     OnboardingView  the animated SwiftUI skin over MetisKit's OnboardingModel (five scenes)
    Permissions/    PermissionsService  real OS impl of MetisKit's OnboardingPermissions seam (#if os edges)
    Store/          PersistedModels     SwiftData StoredMeeting + shared RecordingStore (transcript as Codable blob)
    History/        HistoryView         on-device saved-meeting list + read-only detail + delete
    Settings/       SettingsView        mode/language, consent, live permission rows + deep-links, About
    UI/             Theme, MetisMark    visual language + the self-drawing constellation mark
    Assets.xcassets                 AccentColor + AppIcon scaffold (drop real PNGs before an App Store build)
    project.yml                     xcodegen spec (macOS + iOS destinations) — `xcodegen generate`
```

**Code sharing:** one app target across all three platforms; only audio capture and windowing are
`#if os(...)`-conditional. Everything AI/data/intents is shared in `MetisKit`.

## Onboarding

A five-act first-run experience — the Métis translation of the Vibe-Island onboarding anatomy already
shipped in the Electron app (`docs/ONBOARDING-EXPERIENCE.md`):

1. **Hero** — the welcome beat: the mark draws itself from star-points, the promise, `Begin` (or `Skip the tour`).
2. **Problem story** — the emotional core, staged one line at a time (auto-advance + tap-to-advance), then `Continue`.
3. **Reveal** — a blurred-to-sharp example answer grounded in a meeting; `Set me up`.
4. **Your setup** — live checks (Apple Intelligence, on-device transcription, private brain,
   Microphone) with real verdicts and permission actions. On Mac, optional Screen Recording enables
   a single on-request screenshot preview; it does not capture other participants' audio. No screen
   permission is requested automatically.
5. **Personalize + consent** — a `General`/`Sales`/`Recruiting` mode card, a language picker, and the
   required recording-consent gate before `Start`.

The flow **logic** — every scene transition, each row-state verdict, and the consent gate — lives in
`MetisKit/Onboarding.swift` (`OnboardingModel`, `@Observable @MainActor`) so it is **unit-tested by
`swift test`** with a deterministic permissions mock; the OS-specific piece is injected through the
`OnboardingPermissions` seam. The animated SwiftUI **skin** is `App/Onboarding/OnboardingView.swift`
(native motion only — staged fades, `Path.trim` self-draw, blur-to-sharp reveal). Completion is persisted
to `@AppStorage("metis.onboardingDoneAt")`, so onboarding shows once and the app opens straight to the
meeting view on later launches. The "honesty rule" is enforced in the model: a row reads *ready* only when
a real probe/permission said so — the magic moment is never faked.

## Build

```
cd native-app/MetisKit && swift build && swift test    # shared core
```

The app-source SwiftData save/deduplication check runs without changing real meeting history:

```sh
cd native-app
bin="$(cd MetisKit && swift build --show-bin-path)"
swiftc -swift-version 6 -strict-concurrency=complete -target "$(uname -m)-apple-macos14.0" \
  -I "$bin" -L "$bin" -lMetisKit App/Store/PersistedModels.swift \
  Tests/RecordingStoreHarness.swift -o /tmp/metis-recording-store-harness
/tmp/metis-recording-store-harness
```

The microphone-frame handoff check likewise needs no permission and uses generated 130-second PCM:

```sh
cd native-app
swiftc -parse-as-library -swift-version 6 -strict-concurrency=complete \
  -target "$(uname -m)-apple-macos14.0" App/LegacyAudioRouter.swift \
  Tests/LegacyAudioRouterHarness.swift -o /tmp/metis-legacy-audio-router-harness
/tmp/metis-legacy-audio-router-harness
```

The analyzer Stop deadline/quarantine gate is also tested without microphone permission:

```sh
cd native-app
swiftc -parse-as-library -swift-version 6 -strict-concurrency=complete \
  -target "$(uname -m)-apple-macos14.0" App/AnalyzerStopGate.swift \
  Tests/AnalyzerStopGateHarness.swift -o /tmp/metis-analyzer-stop-gate-harness
/tmp/metis-analyzer-stop-gate-harness
```

The permission-free callback benchmark uses the production router with 48 kHz float mono PCM and
reports p50/p95/p99/max for active and handoff paths at 256–16,384 frames. Its Speech request is
**not** attached to a running recognition task, so these numbers do not establish live STT latency:

```sh
cd native-app
swiftc -parse-as-library -O -swift-version 6 -strict-concurrency=complete \
  -target "$(uname -m)-apple-macos14.0" App/LegacyAudioRouter.swift \
  Tests/LegacyAudioRouterBenchmark.swift -o /tmp/metis-legacy-audio-router-benchmark
/tmp/metis-legacy-audio-router-benchmark
```

On a 32 GB arm64 Mac with Xcode 27, paired 4,096-frame Speech-request runs at source
`711323e5` and after the lock split measured p50/p95/p99/max 0.8/7.1/17.8/31.0 µs before
and 0.8/3.6/11.2/27.9 µs after (300 callbacks each). Those small unloaded differences are noise,
not a speedup claim. A synthetic 25 ms stalled append held the state lock and made
`forceRollover()` take p50/p95/p99/max 33,402/35,051/35,383/35,383 µs (50 trials).
Moving only the append outside that lock, with deferred handoff and bounded FIFO for any
overlapping tap frame, reduced the contended result to 0.2/0.4/1.5/1.5 µs on the same machine.
The newer serial-worker design moves the OS append off the realtime tap entirely. Its synthetic
4,096-frame Speech-request callback benchmark measured p50/p95/p99/max 5.2/22.0/35.5/47.0 µs
(300 callbacks, request without recognition task). This is a different benchmark path, not a
comparable live-transcription speedup claim. Stalled active and replay appends now have bounded
Stop/quarantine tests, but OS-level hangs and actual microphone quality remain unverified.
Physical mic/long-meeting and low-RAM tests remain required before release.

The SwiftUI app target needs Xcode on a Mac: `brew install xcodegen`, then `cd native-app && xcodegen
generate && open Metis.xcodeproj`. The `project.yml` spec already wraps `MetisKit` + the `App/` sources
(macOS + iOS destinations, asset-catalog icon/accent, the Speech usage key). On an Apple-Intelligence Mac
the on-device model may run live; see `docs/QA-CHECKLIST.md` for the required device verification pass.

Local QA zip (`Metis-Native-<version>.zip`, contains `Metis.app`) — **macOS only**:

```
brew install xcodegen          # once
npm run package:native-mac:local     # syncs version from package.json, xcodegen, xcodebuild, ditto zip
```

This ad-hoc artifact is local-only and is never uploaded by tagged Release CI. CI runs the separate
`scripts/build-native-mac-release.mjs` lane, which tests MetisKit, builds the SwiftUI shell with a
Developer ID identity, notarizes and staples the app, and verifies the final ZIP before upload. A
matching `Metis-Native-<version>.zip` filename alone is not release evidence. Neither path uses
electron-builder. The signed ZIP is staged as a draft only. Public release also requires live QA
approval bound to the exact ZIP digest, tag, and source commit; signing and compilation do not prove
screen/system-audio capture, offline transcription, or product parity. See
`docs/ENTERPRISE_RELEASE.md` for that gate.
`npm run package:native-mac:local` runs `xcodegen generate` for you.

## Roadmap (next, in order)

1. Xcode app target (SwiftUI multiplatform) wrapping MetisKit — runnable on-device Foundation Model.
2. macOS audio: microphone → installed SpeechTranscriber or on-device OS recognizer is wired in source;
   ScreenCaptureKit loopback is still missing. Neither route requests an asset download at recording time.
3. Speaker ID: port the CAM++ embedding + online clustering (same approach as the Electron app).
4. SwiftData + CloudKit persistence/sync; Data Protection on transcripts + voice profiles.
5. iOS in-person mode + Live Activity recording control + widgets.
6. PCC path on the 27 SDK for heavy summaries; entitlement application (already advised for the Electron side).

## Verified vs assumed

- **Verified by compiling here:** Foundation Models on-device API surface (availability, session, streaming,
  `@Generable`), all four frameworks import, PCC absent from the 26 SDK.
- **Offline fixture probe on this Mac:** the already-present OS recognizer transcribed a bundled English
  sentence with `requiresOnDeviceRecognition` enabled inside a sandbox without network-client access.
  It misheard one word (`waits` as `weights`); this is limited evidence, not an accuracy guarantee.
- **Verified by research (3-0):** App Intents in-process registration, `.appEntityIdentifier`, Spotlight
  actions on Mac, PCC = the 2M free tier / App-Store-gated.
- **Requires device QA:** permission prompts, real microphone-to-final-transcript behavior, save-on-stop,
  and iOS recording. macOS system-audio capture is not implemented and remains a native-release blocker.
