# Tasks: Métis runs well on low-end Windows laptops

Plan: [plan.md](plan.md). Tests first; each test names the spec scenario it covers (`004-US1-AS1` = user story 1,
acceptance scenario 1). Tests run in CI only (D-28); locally only `tsc --noEmit`.

## Phase 1: US1, no PowerShell freezes (P1) — wave 1A

- [ ] T001 Test (004-US1-AS1): two `resolveDeviceIdentity` calls in one process spawn the identity commands once
- [ ] T002 `src/main/license/device.ts`: memoize `readHardwareIdentity` per platform; test-only reset export
- [ ] T003 Test (004-US1-AS2, AS3): boot reaper with no llama runtime or no records makes no process-identity call;
      with both present it reaps as today
- [ ] T004 `src/main/infra/process/reaper.ts`: check runtime path and records before `getProductionProcessInfo`

## Phase 2: US2, light overlay on low tiers (P1) — waves 1B and 1C

- [ ] T005 [P] Test (004-US2-AS1): orb cadence on low-end tier: rest <= 30 fps, active <= 60 fps; mid tier unchanged
- [ ] T006 [P] Test (004-US2-AS6): `resolveVisualQualityTier` returns `low` for tier `low-end` and `ultra-low-end`
- [ ] T007 [P] Test: `metisPerfFlags` parses `--metis-device-tier=<tier>`, ignores unknown values
- [ ] T008 `src/shared/perf-onboarding-compositor.ts`, `src/preload/index.ts`: expose `deviceTier` on `metisPerf`
- [ ] T009 `src/main/index.ts`: overlay window passes `--metis-device-tier` from the low resource profile
- [ ] T010 `decorative-frame-loop.ts`, `quality-tier.ts`: read the tier, keep the `navigator` fallback
- [ ] T011 [P] Test (004-US2-AS2): low-end profile has disk/media cache caps and no V8 cap; switches applied per field
- [ ] T012 [P] Test (004-US2-AS3): reader gates report battery saver on battery for low tiers, not for mid/high
- [ ] T013 [P] Test (004-US2-AS4): OCR helper idle timeout 20 s on low tiers, 120 s otherwise
- [ ] T014 [P] Test (004-US2-AS5): ontology engine child stops after 5 min idle and restarts on next request
- [ ] T015 `device-budget.ts`, `low-spec-switches.ts`, `reader-gates.ts`, `ocr-frame-parent.ts`, `ontology-engine.ts`

## Phase 3: US3, faithful 16 kHz audio (P1) — wave 1D

- [ ] T016 Test (004-US3-AS1): 48 and 44.1 kHz: tones <= 6 kHz within 1 dB; tones >= 9 kHz down >= 40 dB
- [ ] T017 Test (004-US3-AS2): 8 kHz upsampling: images above 4 kHz down >= 30 dB
- [ ] T018 Test (004-US3-AS3): exact duration for 8 to 192 kHz in 128-sample quanta; invalid input writes nothing;
      class source stays self-contained (replaces the box-filter value pins)
- [ ] T019 `pcm-format.ts`: band-limited resampler
- [ ] T020 [P] Test (004-US3-AS4) + code: PCM16 round and clamp in `whisper-worklet-src.ts`, `listen-audio-channels.ts`

## Phase 4: US4 and US5 (P2) — wave 2

- [ ] T021 Test + code (004-US4-AS1, AS2): worklet `skipPartials` option, set from the tier on ultra-low-end
- [ ] T022 CI job `native-ontology` (004-US5-AS1): build and `cargo test` on windows-latest and macos-latest, parity
      check vs JS fallback, upload artifacts; packaging unchanged (004-US5-AS2)

## Phase 5: Close

- [ ] T023 Typecheck node, web, tests (local)
- [ ] T024 Independent review of the diff; fix blocking findings
- [ ] T025 CI run green on Windows, macOS, Ubuntu (blocked on Actions budget)
- [ ] T026 Fold requirements into `specs/overlay`, `specs/listen`, `specs/platform`, `specs/computer` and list the
      feature in `specs/README.md`
