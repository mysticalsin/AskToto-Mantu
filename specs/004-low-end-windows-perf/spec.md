# Feature Specification: Métis runs well on low-end Windows laptops

**Feature Branch**: `fix/low-end-windows-perf` (work stays on the topic branch)
**Created**: 2026-12-16
**Status**: Draft, clarified 2026-12-16 with recorded defaults (ready for `/speckit-plan`)
**Areas**: `specs/overlay/spec.md` (OVERLAY), `specs/listen/spec.md` (LISTEN), `specs/computer/spec.md` (screen OCR),
`specs/platform/spec.md` (PLATFORM), `specs/brain/spec.md` (BRAIN)
**Input**: Owner, 2026-12-16: "the experience on windows is terrible and super slow, transcripts aren't the best, so
make sure this can run on terrible low end device" and "leverage Rust and Go to make this app more responsive and
better on low end device without breaking anything".

## Context (today, GitHub `main` 10050a057, v2.21.3)

Read-only audit, four tracks (Windows responsiveness, transcript pipeline, low-end resources, native code). Evidence
and line references are in [research.md](research.md). Headlines:

- A device tier exists (`src/shared/device-budget.ts`: ultra-low-end = 2 cores or 4 GB, low-end = 4 cores or 8 GB),
  but most savings apply only to ultra-low-end. A typical 4-core / 8 GB corporate laptop is "low-end" and gets no
  Chromium cache limits, a 120 fps idle orb, and no battery pause for background screen reading on Windows.
- The renderer never sees the device tier: the orb uses its own `navigator` check that only knows ultra-low.
- Windows-only gaps: background screen OCR has no battery or power-saver pause (both signals it reads are macOS-only),
  and the OCR helper and the Rust ontology engine stay resident long after their last use.
- Transcripts: the realtime resampler is a box filter (aliasing when downsampling, sample-and-hold imaging when
  upsampling 8 kHz Bluetooth hands-free audio), PCM16 spooling truncates instead of rounding.
- Native code: only `ocr-core.node` reaches Windows users. The Rust `ontology-engine` and `okf-organizer` binaries are
  never built by CI or release, so every shipped build runs their JavaScript fallbacks. The PCM16 functions added to
  `ocr-core` (b86e9066b) have no production caller. There is no Go in the repository.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Windows never freezes on hidden PowerShell work (Priority: P1)

A Windows user clicks around Métis, opens Settings or the licence panel, or launches the app; the overlay never
stops responding while Métis asks Windows for hardware facts or checks for leftover helper processes.

**Why this priority**: a synchronous PowerShell spawn on the main thread freezes every window and every IPC call for
0.5 to 2 s on a managed Windows install (measured figure quoted in `win-security.ts:234`); it is the sharpest
"Windows is slow" cause found.

**Independent Test**: call the device-identity resolver twice in one process and count child-process spawns; boot
with no local-model runtime installed and count spawns made by the sidecar reaper.

**Acceptance Scenarios**:

1. **Given** the device identity was resolved once in this process, **When** anything asks for it again (licence
   status, activation, Operator ingest), **Then** no new process is spawned and the same identity is returned.
2. **Given** no local-model runtime is installed or no sidecar record exists, **When** Métis boots, **Then** the
   sidecar reaper returns without spawning PowerShell.
3. **Given** a sidecar record and the runtime exist, **When** Métis boots, **Then** the reaper runs as today.

---

### User Story 2 - The overlay stays light on a low-end laptop (Priority: P1)

A consultant on a 4-core / 8 GB Windows laptop with integrated graphics keeps Métis open all day. The overlay must not
make the machine feel slow when idle, and it must back off further when the laptop is on battery.

**Why this priority**: "terrible and super slow on Windows" is the owner's first complaint, and the overlay is always on.

**Independent Test**: on a low-end profile, measure the overlay's idle frame rate and the Chromium switches applied at
launch; unplug the charger and confirm background screen reading pauses.

**Acceptance Scenarios**:

1. **Given** a low-end (Windows) or ultra-low-end (any OS) device, **When** the overlay is idle and visible, **Then**
   the decorative orb redraws at no more than 30 fps (15 fps when unfocused on ultra-low-end, as today, and also when
   the `navigator` check says ultra-low), and at no more than 60 fps while the user engages it.
2. **Given** a low-end Windows device, **When** Métis starts, **Then** the Chromium disk cache and media cache are
   capped, as they already are on ultra-low-end; the V8 heap cap stays ultra-low-end only. A low-end Mac gets no cap.
3. **Given** a low-end (Windows) or ultra-low-end (any OS) device on battery power, **When** background screen reading
   would run, **Then** it pauses until the charger is back, the same way macOS low-power mode pauses it today.
4. **Given** any device, **When** no screen frame has been read for 120 s, **Then** the OCR helper process exits
   (twice the slowest background read pace, so a weak PC does not restart it at every read).
5. **Given** the Rust ontology engine was started, **When** it has had no request for 5 minutes, **Then** it exits
   and restarts on the next request.
6. **Given** a low-end (Windows) or ultra-low-end (any OS) device, **When** the overlay renders, **Then** it uses the
   `low` visual quality tier (small blur radius, orb canvas DPR <= 1.25), whatever `navigator` reports.
7. **Given** a low-end (Windows) or ultra-low-end (any OS) device whose `navigator` reports a fast machine, **When** the
   Jarvis orb, the liquid island or the Settings warm-up runs, **Then** they follow main's tier: Jarvis backing DPR
   <= 1.25 with no supersampling, the resting island repaints at <= 30 fps (15 fps on ultra-low-end), and Settings is
   not parsed in the background. On ultra-low-end the glass orb draws in 2D.
8. **Given** the `low` visual quality tier, **When** any glass surface renders, **Then** it has no `backdrop-filter`;
   the denser low-tier fills keep text legible. Other tiers keep their blur.
9. **Given** an ultra-low-end Mac or Linux machine (for example 2 cores or 4 GB), **When** a window opens, **Then** its
   renderer is told `ultra-low-end`, so partial decodes are skipped there too (FR-009); higher tiers off Windows are
   not told and keep the `navigator` heuristic.
10. **Given** a fresh profile, **When** the live speech engine default is chosen, **Then** an ultra-low-end device (2
    cores or fewer, or 4 GB or less) gets Whisper (Whisper Base there), a low-end device that meets Cohere's floor (8 GB
    and 4 cores) gets Cohere Transcribe 2, any other low-end device gets Whisper, and mid-range and high-end devices
    keep Parakeet; invalid readings keep Parakeet unless one valid reading is already ultra-low. Existing, explicit,
    managed and locked choices are unchanged.
11. **Given** the hardware default (or the user) selected Cohere but its model is not yet downloaded, **When** a
    meeting starts, **Then** it waits for the download, which post-install provisioning started at first launch, with
    visible progress, as for a user who picked Cohere.

---

### User Story 3 - Transcripts keep every word the speaker said (Priority: P1)

Audio that reaches the speech engine is a faithful 16 kHz copy of what the microphone or the meeting played, whatever
rate the Windows device runs at.

**Why this priority**: "transcripts aren't the best" is the owner's second complaint; Windows devices and Bluetooth
headsets often run at rates other than 16 kHz, which sends audio through the realtime resampler.

**Independent Test**: feed known tones and speech-band signals at 8, 11.025, 44.1 and 48 kHz through the resampler and
check passband flatness, alias rejection and exact duration.

**Acceptance Scenarios**:

1. **Given** a 44.1 or 48 kHz capture, **When** it is converted to 16 kHz, **Then** speech-band content up to 6 kHz
   passes within 1 dB and content above 9 kHz is attenuated by at least 40 dB (no aliasing into the speech band).
2. **Given** an 8 kHz Bluetooth hands-free capture, **When** it is upsampled to 16 kHz, **Then** images above 4 kHz
   are attenuated by at least 30 dB (no sample-and-hold buzz).
3. **Given** any supported rate (8 to 192 kHz), **When** audio streams in 128-sample quanta, **Then** one second in
   gives exactly one second out, with no allocation on the audio thread (unchanged contract).
4. **Given** a Float32 sample, **When** it is spooled as PCM16, **Then** it is rounded to the nearest integer and
   clamped to the Int16 range.

---

### User Story 4 - Live transcription keeps up on a weak CPU (Priority: P2)

On a 2-core machine the engine decodes each turn once (final only) when partial captions would make it fall behind,
so audio is not dropped from the queue. The opening turn of a capture is the exception: it sends one partial, so the
first words do not wait for the end of a long sentence.

**Why this priority**: dropped windows are lost words; the queue drops the oldest audio when full (32 windows).

**Independent Test**: on an ultra-low-end profile, or when first-partial latency is over budget, confirm the worklet
emits at most one partial, in the opening turn of the capture, and the final for every turn is still decoded.

**Acceptance Scenarios**:

1. **Given** an ultra-low-end device, **When** a meeting runs, **Then** at most one partial window is sent for decoding,
   in the opening turn of the capture, and every final window is.
2. **Given** a mid or high-end device, **When** a meeting runs, **Then** partial captions behave as today.

---

### User Story 5 - The Rust we already wrote reaches Windows users (Priority: P2)

The Rust ontology engine is built for macOS and Windows in CI, checked against the JavaScript fallback, and packaged
only once that check passes.

**Why this priority**: it is the largest native win available and costs no new language; today it never ships.

**Independent Test**: CI builds `ontology-engine` on `windows-latest` and `macos-latest`, runs the parity check, and
uploads the binaries as artifacts.

**Acceptance Scenarios**:

1. **Given** a CI run, **When** the native build job finishes, **Then** an `ontology-engine` binary exists for
   win32-x64 and darwin-arm64 and the parity check against the JS fallback passes on the shared fixtures.
2. **Given** the binary is missing or fails to start, **When** a brain query runs, **Then** the JS fallback answers as
   today (unchanged).

### Edge Cases

- A machine reports 6 GB RAM: the main process tier (whole-GB, rounded up) decides; the renderer receives that tier
  instead of guessing from `navigator.deviceMemory`, which Chromium rounds and caps at 8.
- Battery state unknown or the API throws: treated as mains power (no pause), as the current macOS gate does.
- The charger is reconnected during a pause: reading resumes on the next gate check.
- The OCR helper or ontology engine is stopped while a request is in flight: the idle timer starts only after the
  last reply, and a new request restarts the process.
- The resampler receives NaN, Infinity, an unsupported rate or a short output buffer: it writes nothing, as today.
- `prefers-reduced-motion`: the orb keeps stopping to a still frame (unchanged, stricter than any fps cap).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The decorative orb MUST cap its resting cadence at 30 fps and its active cadence at 60 fps on low-end
  (Windows) and ultra-low-end (all platforms) devices; mid and high-end keep today's cadence. No machine may rest at a
  higher cadence than before this feature.
- **FR-002**: On Windows the renderer MUST receive the main process device tier and use it for every low-end decision
  (Windows); it is never lower than the `navigator` ultra-low verdict, which still applies (ultra-low if either says
  so). Other platforms receive the tier only when it is ultra-low-end (so FR-009 and FR-014 hold on every OS) and
  otherwise keep the `navigator` heuristic unchanged.
- **FR-003**: Low-end devices (Windows) MUST get the Chromium disk-cache (64 MB) and media-cache (32 MB) caps; the V8
  heap cap and renderer-process limit stay ultra-low-end only. Ultra-low-end keeps its caps on all platforms.
- **FR-004**: Background screen reading MUST pause on battery power on low-end (Windows) and ultra-low-end (all
  platforms) devices. macOS already pauses it in low-power mode.
- **FR-005**: The OCR helper MUST exit after 120 s idle on every device. It was 20 s on low tiers, which restarted the
  helper, and reloaded the reader, at each change after a quiet spell.
- **FR-006**: The ontology engine child process MUST exit after 5 minutes without a request and restart on demand.
  *Deferred (tasks T014)*: no release packages the engine yet, so no shipped app runs this child; it lands with the
  change that packages it.
- **FR-007**: The realtime resampler MUST band-limit with a windowed-sinc filter for every supported rate while keeping
  its exact-duration, allocation-free, self-contained (stringified into worklets) contract.
- **FR-008**: PCM16 conversion in the capture worklet MUST round to nearest and clamp.
- **FR-009**: The capture worklet MUST skip partial windows on ultra-low-end devices, except one in the opening turn of
  each capture (after 2.5 s of audio, counted from just before the voice starts): without it the first words wait for
  the end of the turn or the 6 s cap.
- **FR-010**: CI MUST build the Rust ontology engine for win32-x64 and darwin-arm64 and run a parity check against the
  JS fallback; packaging the binary into releases is a separate, later change gated on that check.
- **FR-011**: Nothing in this feature adds a new programming language, toolchain or outbound destination.
- **FR-012**: The hardware identity (serial, model) MUST be read at most once per process; later calls reuse it.
- **FR-013**: The boot sidecar reaper MUST check for the local-model runtime and for sidecar records before it asks
  the OS for any process identity.
- **FR-014**: The renderer's visual quality tier MUST be `low` on low-end (Windows) and ultra-low-end (all platforms)
  devices (from FR-002).
- **FR-015**: Every renderer gate that sizes decorative work (glass orb renderer, Jarvis pixel ratio, line step and
  supersampling, liquid island resting cadence, Settings warm-up) MUST read main's device tier, keeping the
  `navigator` heuristic only as a stricter fallback.
- **FR-016**: The `low` visual quality tier MUST draw glass without any `backdrop-filter`.
- **FR-017**: A fresh profile's default live speech engine MUST follow the device tier (US2 AS10, LISTEN-FR-11), because
  Parakeet's recognizer measured 1.2-1.5 GB RSS on one thread, about all the free RAM on a 4 GB laptop. The thresholds
  reuse `isUltraLowSpec`, `adaptiveDeviceBudget`, `COHERE_MIN_RAM_GB` and `COHERE_MIN_CORES`; no new constants.
- **FR-018**: The hardware default's model MUST be downloaded at first launch by post-install provisioning; a meeting
  started before it finishes MUST wait for it with visible progress, as for a user who picked Cohere (US2 AS11).

### Key Entities

- **Device tier**: `ultra-low-end`, `low-end`, `mid-range`, `high-end`, computed once in main from cores and RAM.
- **Low resource profile**: the per-tier settings in `computeLowResourceProfile`, now also read by the renderer.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Idle orb redraws per second on a low-end device drop from 120 to at most 30 (75% fewer GPU wakeups).
- **SC-002**: On battery, background screen reading makes 0 OCR passes on low-end devices.
- **SC-003**: Resident helper processes 1 minute after the last OCR frame on a low-end device: 0 OCR helpers.
- **SC-004**: Resampler alias rejection above 9 kHz from 48 kHz input: at least 40 dB (box filter today: about 13 dB).
- **SC-006**: PowerShell spawns on the main thread after the first identity read: 0 (2 to 3 per call today).
- **SC-007**: PowerShell spawns by the boot reaper on a machine without the local-model runtime: 0 (1 today).
- **SC-005**: No existing test changes meaning except the resampler cases that pinned box-filter output values, which
  are replaced by frequency-response cases.

## Assumptions

- Target low-end hardware: Windows 10/11 x64, 4 to 8 GB RAM, 2 to 4 cores, integrated GPU.
- The device tier thresholds in `adaptiveDeviceBudget` are kept; this feature changes what the tiers do, not where
  they start.
- Real-hardware measurement (frame rate, RSS, decode real-time factor) needs a low-end Windows laptop and is recorded
  as `BLOCKED_EXTERNAL` until one is available; unit tests cover the logic.
- Tests run only in GitHub Actions (D-28). Typecheck runs locally.

## Clarifications

### Session 2026-12-16 (defaults recorded; owner asked to execute)

- Q: Use Go? → A: Not in this feature. No workload found where a Go sidecar beats the existing Rust (in-process N-API
  or child binary) or Node workers; it would add a third toolchain to build, sign and notarize on both platforms.
  Revisit only if profiling on a low-end Windows laptop shows a concurrent I/O daemon is the bottleneck. (`ASSUMED`
  default; owner can overrule.)
- Q: Do the low-end (<= 4 cores or <= 8 GB) effects apply on macOS? → A: No (2026-12-16). Low-end effects are Windows
  only; ultra-low-end (<= 2 cores or <= 4 GB) effects stay on all platforms. 8 GB Macs are not the target, and macOS
  already pauses OCR in low-power mode. `profile.tier` itself is unchanged.
- Q: Phantom-word filter ("Okay.", "Thanks." dropped as hallucinations) → A: Out of this feature. Changing it touches
  the live path, saved meetings and Review's legacy cleanup, and needs the audio level at the filter. Tracked as an
  open question below.
- Q: Windows microphone `autoGainControl` → A: Not changed here. The double-AGC effect is unmeasured; a change to the
  capture chain without a recording on real Windows hardware risks quiet microphones.
- Q: A user-facing "Performance: Auto / Lean / Full" setting → A: Later feature; it needs a `DESIGN.md` note first.

## Open questions

- Phantom-word filter: drop "Okay." / "Thanks." only when the window is faint or short? Needs the owner's call and an
  audio-level signal at `listen-transcript-pipeline.ts`.
- Resolved: default engine drift. The fresh default now follows the device tier (FR-017, amended LISTEN-FR-11).
- Smaller ASR tier for 4 GB / 2-core machines (decode real-time factor of Parakeet 0.6B int8 on 1-2 threads is
  unmeasured).
- Window overlap (0.3-0.5 s) with text dedupe at 6 s cuts.
