# Tasks: Métis runs well on low-end Windows laptops

Plan: [plan.md](plan.md). Tests first; each test names the spec scenario it covers (`004-US1-AS1` = user story 1,
acceptance scenario 1). Tests run in CI only (D-28); locally only `tsc --noEmit`.

## Phase 1: US1, no PowerShell freezes (P1), wave 1A

- [x] T001 Test (004-US1-AS1): two `resolveDeviceIdentity` calls in one process spawn the identity commands once
- [x] T002 `src/main/license/device.ts`: memoize `readHardwareIdentity` per platform; test-only reset export. Only a
      usable serial is memoized: a failed or timed-out read is retried on the next call, as before (tested).
- [x] T003 Test (004-US1-AS2, AS3): boot reaper with no llama runtime or no records makes no process-identity call;
      with both present it reaps as today
- [x] T004 `src/main/infra/process/reaper.ts`: check runtime path and records before `getProductionProcessInfo`

## Phase 2: US2, light overlay on low tiers (P1), waves 1B and 1C

- [x] T005 [P] Test (004-US2-AS1): orb cadence on low-end tier: rest <= 30 fps, active <= 60 fps; mid tier unchanged
- [x] T006 [P] Test (004-US2-AS6): `resolveVisualQualityTier` returns `low` for tier `low-end` and `ultra-low-end`
- [x] T007 [P] Test: `metisPerfFlags` parses `--metis-device-tier=<tier>`, ignores unknown values
- [x] T008 `src/shared/perf-onboarding-compositor.ts`: expose `deviceTier` on `metisPerf` (`src/preload/index.ts`
      already bridges whatever `metisPerfFlags` returns; only its type in `src/preload/index.d.ts` changed)
- [x] T009 Overlay window passes `--metis-device-tier`. Moved from `src/main/index.ts` to `bootWindowOptions` in
      `src/main/boot-window-rendering.ts`: index.ts is over 800 lines and the architecture ratchet (FF-04) fails CI
      when such a file grows. The island lives in the overlay window, so it gets the tier too.
- [x] T009a Coach window and dictation HUD (the other windows that call `installQualityTier`) get the argument from
      `rendererDeviceTierArgs()` in the new `src/main/renderer-device-tier.ts` (Windows only, computed once). Their
      sandboxed preloads parse it inline and bridge `metisPerf.deviceTier`: a value import shared between preload
      entries would split a chunk a sandboxed preload cannot load; a test pins the literals to the shared ones.
      The permission helper and connector confirm windows have no animation loop and are left as they are.
- [x] T010 `decorative-frame-loop.ts`, `quality-tier.ts`: read the tier, keep the `navigator` fallback.
      `lazy-views.ts`, `liquid-island-morph.ts` and the jarvis-orb pixel-ratio helpers still used the `navigator`
      heuristic directly: done in T027/T028.
- [x] T011 [P] Test (004-US2-AS2): low-end profile has disk/media cache caps and no V8 cap; switches applied per field
- [x] T012 [P] Test (004-US2-AS3): reader gates report battery saver on battery for low tiers, not for mid/high
- [x] T013 [P] Test (004-US2-AS4): OCR helper idle timeout 20 s on low tiers, 120 s otherwise
- [ ] T014 [P] Test (004-US2-AS5): ontology engine child stops after 5 min idle and restarts on next request.
      **Deferred with FR-006**: the Rust engine is not packaged in any release (FR-010 builds it in CI only), so no
      shipped app runs this child and the idle stop saves nothing yet. `ontology-engine.ts` is also over 800 lines
      (FF-04). Do it with the change that packages the engine, after extracting the daemon class to its own file.
- [x] T015 `device-budget.ts`, `low-spec-switches.ts`, `reader-gates.ts` (tier read once per process),
      `ocr-frame-parent.ts`; `ontology-engine.ts` deferred (T014)

## Phase 3: US3, faithful 16 kHz audio (P1), wave 1D

- [x] T016 Test (004-US3-AS1): 48 and 44.1 kHz: tones <= 6 kHz within 1 dB; tones >= 9 kHz down >= 40 dB
- [x] T017 Test (004-US3-AS2): 8 kHz upsampling: images above 4 kHz down >= 30 dB
- [x] T018 Test (004-US3-AS3): exact duration for 8 to 192 kHz in 128-sample quanta; invalid input writes nothing;
      class source stays self-contained (replaces the box-filter value pins)
- [x] T019 `pcm-format.ts`: band-limited resampler (Kaiser-windowed sinc, 12 zero crossings, beta 7)
- [x] T019a `pcm-format.ts`: precomputed polyphase bank for rates with few phases (48 kHz has one, 44.1 kHz 160;
      cap 16384 coefficients, about 95 KB at most), bit-identical to the interpolated path at 13 rates from 8 to
      192 kHz (standalone check). About 2x faster than the interpolated filter; still more CPU than the old box
      filter, which did no anti-aliasing (roughly 1 to 4 ms per second of audio on an M-series Mac, noisy)
- [x] T020 [P] Test (004-US3-AS4) + code: PCM16 round and clamp in `whisper-worklet-src.ts`, `listen-audio-channels.ts`

## Phase 4: US4 and US5 (P2), wave 2

- [x] T021 Test + code (004-US4-AS1, AS2): worklet `skipPartials` option, set from the tier on ultra-low-end
      (`listen-audio-channels.ts` is the only place that builds the whisper worklet; the cloud capture worklet has
      no partials and ignores the option)
- [x] T022 (004-US5-AS1) Build step in the existing `quality` matrix (ubuntu, windows, macos) instead of a new job:
      `ontology-engine.test.ts` and `hindsight-memory.test.ts` switch to the native engine when the binary exists
      and check parity with the JS fallback. The build cache hash now covers every `src/*.rs` (it missed
      `hindsight.rs`). Packaging unchanged (004-US5-AS2). First CI run is the first time parity is ever checked.

## Phase 4b: Follow-ups found after the first CI run (owner: "smooth on very low-end Windows")

- [x] T027 Test (004-US2-AS7): `isLowVisuals` / `isUltraLowVisuals`, `liquidRestingIdleFrameMs`,
      `settingsWarmupAllowed`, bridged-tier Jarvis DPR and line step, each with a fast `navigator` so main's tier decides
- [x] T028 `decorative-frame-loop.ts` exports the two tier-aware gates; `liquid-island-morph.ts`, `jarvis-orb.ts`,
      `lazy-views.ts` and `GlassOrb.tsx` use them instead of the bare `navigator` check (FR-015)
- [x] T029 Test (004-US2-AS8): the low tier rule in `tokens.css` turns every `backdrop-filter` off, other tiers keep it
- [x] T030 `tokens.css`: low tier sets `backdrop-filter: none` on every element and pseudo-element (FR-016);
      onboarding glass, which relied on blur alone, gets the dense `--glass-fill` on that tier; `DESIGN.md` blur rule updated
- [x] T031 Test (004-US2-AS9) + `renderer-device-tier.ts`: the ultra-low-end tier reaches the renderer on every OS
      (FR-002 amended); a 2-core / 4 GB Mac now skips partial decodes like Windows (FR-009)
- [x] T032 Test (004-US2-AS10) + `asr-hardware-preference.ts`, `store.ts`: the fresh default engine follows the device
      tier (Whisper ultra-low and non-Cohere low-end, Cohere where its floor is met, Parakeet otherwise); Cohere and
      Whisper are persisted when setup completes (FR-017, LISTEN-FR-11)
- [x] T033 Test (004-US2-AS11) + `src/main/lifecycle/post-install-models.ts`: the hardware default's model (Cohere or
      Whisper) is downloaded at first launch; a meeting started earlier waits with progress (FR-018; covered by
      `post-install-models.test.ts`)

## Phase 5: Close

- [x] T023 Typecheck node, web, tests (local)
- [x] T024 Independent review of the diff; fix blocking findings. Fixed: the boot reaper's empty-registry skip had
      also dropped the legacy ppid-1 orphan scan (now Windows-only, where that scan cannot match); low-end effects
      reached 8 GB Macs (now Windows-only, see spec Clarifications); a bridged tier overrode a stricter navigator
      verdict (now either one makes the orb ultra-low); the engine hash skipped nested module folders. Kept: the
      identity memo keys on the serial only (an empty model is display-only).
- [ ] T025 CI run green on Windows, macOS, Ubuntu (jobs run since the repo went public; the dependency audit
      needed vite 7.3.8 for a critical advisory that failed every branch from main)
- [x] T026 Fold requirements into `specs/overlay`, `specs/listen`, `specs/platform`, `specs/computer` and list the
      feature in `specs/README.md`
