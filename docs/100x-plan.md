# Métis 100× plan: bottlenecks, deletions, property tests, invariants

Status: `DESIGNED` (plan only; nothing here is implemented). Planner: Cursor cloud agent acting as the
Opus-tier planner for this wave. Executor: Grok. Watcher: Haiku. Ticket: unassigned. The orchestrator
claims an `M2-####` id for each work package before execution (`ASSUMED`: one ticket per package).

Measured against `main` at `dfc11bc67` (2026-10-29, version 2.12.1), which is also the head of the last
green `Build & Test` run used for the CI numbers (run `40902263066`). Every number below carries an
evidence label: `OBSERVED` means read directly from CI logs, the git tree or git history; `DERIVED`
means computed from observed data; `ASSUMED` and `UNKNOWN` mean what they say.

Constraints honoured: GitHub only. Cap3 is deleted, so no package revives it (residual references are
listed in the deletion inventory for confirmation only). Onboarding is frozen, so no package edits
onboarding code or tests, even where they are slow or unreachable. No "Soft Digests" feature or
artifact is invented. D-28 holds: no package runs tests outside GitHub Actions. Every package that
fixes a bug lands a failing test first.

## 1. How this was measured

No repository code was executed. Inputs:

- CI job and step timings and per-file Vitest durations, from `gh run view --log` on run `40902263066`
  (Quality checks on ubuntu, macOS and Windows) and from `gh run list` across all 48 workflows.
- The renderer, main and preload bundle sizes that `npm run build` printed in that same CI log.
- A static import-graph walk (a throwaway script outside the repo that only reads files). It resolved
  relative, `@/` and `@shared/` imports from the 19 build entries in `electron.vite.config.ts` and the
  renderer HTML files, then from `package.json` and the workflow files for `scripts/`.
- `git log` over 3,366 commits: 1,216 `fix` commits, grouped by scope and by bug class.

## 2. Measured bottlenecks

### 2.1 CI feedback loop (OBSERVED)

The only end-to-end timings we have today are CI timings. They are the main bottleneck for every agent
and human in the program: each change waits about 18 minutes for a verdict.

| Measure | ubuntu | macOS | Windows |
|---|---|---|---|
| Quality job wall time | 15.0 min | 18.2 min | 17.7 min |
| `Run complete test pipeline` step | 693 s | ~830 s | ~880 s |
| Root Vitest wall (1,692 files) | 462.6 s | 626.8 s | 758.9 s |
| Root Vitest cumulative import time | 389.4 s | 319.4 s | 526.1 s |
| Root Vitest cumulative test time | 690.1 s | 668.4 s | 1,247.1 s |
| Operator scripts Vitest wall (156 files) | 219.7 s | 216.8 s | 56.8 s |
| `npm run typecheck` | 84 s | — | — |
| `npm run build` | 33 s | — | — |

Other jobs in the same run: Operator Worker 7.4 min, Native 6.1 min, Security 1 min. One green
`Build & Test` run therefore costs about 65 runner-minutes, about 18 of them on macOS.

Findings, in order of cost:

1. **B1. Every branch push runs `Build & Test` twice.** `gh run list` shows a `push` run and a
   `pull_request` run for the same head SHA on every active branch, for example
   `cursor/transcript-quality-1-b168` and `cursor/metis-mainline-prereq-b92f`. That doubles CI compute
   (about 130 runner-minutes per push). Five to seven other workflows also start on each push
   (Evidence, Program Velocity, isolation-canary, Agent Browser smoke, Lean packaging candidates).
2. **B2. Two subprocess contract tests take most of the wall time.**
   `operator/scripts/staging-local.contract.test.ts` takes 181.6 s on ubuntu and 182.3 s on macOS (it is
   skipped on Windows). It is 83% of the 219.7 s operator scripts suite, and the Windows run of that
   suite, without it, takes 56.8 s. `scripts/qa/freeze-repro/run-matrix.contract.test.ts` takes
   88.8 s / 107.3 s / 166.6 s, yet the workflow it guards (`freeze-repro.yml`) last ran on 2026-10-03.
   Together they add 3.0 to 4.8 minutes of wall time to every Quality job on every OS.
3. **B3. Module import costs more than the tests do.** Cumulative import is 389 s against 690 s of
   tests on ubuntu, and Vitest's `transform` adds another 45 s. `src/test-helpers/module-source.ts`
   imports the full TypeScript compiler (`import ts from 'typescript'`) only to resolve a path. 98
   files import that helper and 28 test files import `typescript` directly. `src/shared/ipc.ts`
   (2,159 lines) is imported by 516 files and `src/main/logger.ts` by 155.
4. **B4. The operator suites run four times per push**: inside `npm test` in each of the three Quality
   jobs (`test:operator`), and again in the dedicated Operator Worker job.
5. **B5. Real-time waits in unit tests.** `src/renderer/src/lib/cloud-speech-controller.test.ts` takes
   30 s on every OS (65 timer or wait sites, 6 of them fake-timer setups).
   `src/renderer/src/app-recap-lifecycle.test.ts` takes 17 to 22 s. On Windows,
   `src/main/import-job-store.summary-only.test.ts` takes 62 s, `src/main/brain/forget-person.test.ts`
   59 s and `src/main/brain/retract-meeting.test.ts` 31 s; on Linux they take 4 s or less. That gap
   points to synchronous filesystem work under Windows antivirus (`DERIVED`).
6. **B6. Each browser test launches its own Chromium.** All 16 `*.browser.test.ts` files call
   `chromium.launch`. The slowest are `PanelLoading` (28 to 34 s), `settings-hig` (23 to 28 s) and
   `VoiceActionsSection` (20 to 22 s).
7. **B7. Ratchet scans run as unit tests.** `scripts/check-architecture.test.ts` takes 19 to 30 s and
   `src/main/audit-event-coverage.contract.test.ts` takes 20 s. Both walk the source tree on each OS
   even though they are OS-independent.
8. **B8. Recent CI is mostly red or cancelled.** Of the last 40 completed `Build & Test` runs, none
   succeeded: 27 failed and 13 were cancelled. The median was 13.3 min, p90 165 min and the maximum
   295 min, the upper end on runs from older branches. Slowness and flakiness compound: a cancelled
   run is compute spent with no verdict.

### 2.2 Shipped app (OBSERVED from CI output, otherwise DERIVED)

There is no launch-time or interaction-latency baseline anywhere in the repo or its CI artifacts:
`packaged-smoke`, `resource-census` and `windows-acceptance` logs contain no timings. A 100× runtime
claim therefore cannot be made until package G07 creates one. What exists:

- **R1. The main event loop stalls for 1.5 s on the declared 4-hour meeting workload (OBSERVED).**
  `src/main/transcripts.speech-resources.test.ts` prints its measurements: 5,760 records, 69,120 words,
  8.47 MB. Results: `eventLoopMaxMs` 1,495 ms unencrypted and 1,353 ms encrypted; `workerRoundTripMs`
  4,116 / 4,690 ms; `codecMs` 1,275 ms; `draftSaveMs` 1,302 ms; `draftDecodeMs` 955 ms; `recallMs`
  890 ms; RSS grows from 173 MB to 640 MB. Under the mandate this is a slowness bug, because a 1.5 s
  stall freezes the overlay.
- **R2. The renderer bundle is 40.0 MB; main is 6.9 MB and preload 281 kB (OBSERVED from build output).**
  The largest renderer items are `ort-wasm-simd-threaded.jsep.wasm` (21.6 MB), the onboarding MP4
  (9.4 MB, frozen), a Goldberg aria `.ogg` (3.0 MB), `whisper.worker` (879 kB), the main `index` chunk
  (651 kB), `mermaid` (593 kB), `jarvis-orb` (412 kB), `Settings` (359 kB), and shiki grammars for
  typescript, jsx, tsx and javascript (about 175 kB each). The preload is 277 kB and parses before
  first paint because zod is bundled into it.
- **R3. Two Whisper runtimes ship (DERIVED).** One is the renderer WASM worker, created in
  `src/renderer/src/lib/listen.ts` line 903. The other is the main-process `whisper-asr-host`
  utility-process entry in `electron.vite.config.ts`. One of them may be dead weight; G13 must prove
  which path is live before deleting anything.
- **R4. Very large startup-path modules (OBSERVED).** `src/main/index.ts` has 9,680 lines and 18
  synchronous filesystem or process calls. Main-process production code has 444 such calls in total.
  `src/renderer/src/App.tsx` has 4,571 lines and `src/renderer/src/lib/listen.ts` 2,936.

## 3. 100× targets and success metrics

The 100× applies where a measured baseline exists. Each target is a measured ratio against the
baseline in this table, read from CI artifacts by the G01 harness and never from a local run.

| ID | Metric | Baseline (OBSERVED) | Target | Ratio |
|---|---|---|---|---|
| M1 | PR feedback wall time for a 1 to 3 module change (affected-tests lane) | 18.2 min (slowest Quality job) | ≤ 11 s test time, ≤ 3 min job wall | 100× on tests |
| M2 | Runner-minutes per push | ≈ 130 (two `Build & Test` runs × ≈ 65) | ≤ 13 on PR pushes; full matrix only at merge | 10× |
| M3 | Root Vitest wall, full suite, ubuntu | 462.6 s | ≤ 120 s (sharded ×4, imports halved) | ≈ 4× |
| M4 | Root Vitest cumulative import, ubuntu | 389.4 s | ≤ 100 s | ≈ 4× |
| M5 | Operator scripts suite wall | 219.7 s | ≤ 40 s on PR lanes | ≈ 5× |
| M6 | Main event-loop max stall on the 4 h workload | 1,495 ms | ≤ 15 ms | 100× |
| M7 | 4 h workload worker round trip | 4,116 ms | ≤ 400 ms | 10× |
| M8 | Renderer bundle shipped (excluding frozen onboarding media) | 30.6 MB | ≤ 8 MB | ≈ 4× |
| M9 | Tracked text lines (code, tests, docs, CI) | 876,669 | ≤ 438,000 | 2× (the "half") |
| M10 | Packaged cold launch to first interactive overlay | `UNKNOWN` (no harness) | baseline first, then 10× | — |
| M11 | Green rate of `Build & Test` | 0 of the last 40 completed | ≥ 90% over 20 runs | — |

M1 and M6 are the honest 100× candidates. The others are set by what the measurements support, and
we do not claim 100× where the data does not justify it.

## 4. Ordered Grok work packages

Rules for every package: one ticket and one PR, using `.github/pull_request_template.md`. A bug fix
starts with a failing test, and its red CI run is the record's `repro`. Each package records
before-and-after numbers from G01 artifacts. No package touches onboarding, Cap3, release, dist or
installer scripts, or tags. Haiku watches each PR and checks the acceptance line against CI, not
against the PR text.

| Order | ID | Package | Main files | Acceptance (read from CI) | Risk |
|---|---|---|---|---|---|
| 1 | G01 | **Baseline harness.** Turn the existing root JSON report (`METIS_CI_ROOT_REPORT`) into a per-file duration and import-time artifact for every Vitest lane, plus a bundle-size artifact from `npm run build`. Add a ratchet that fails when a file regresses by more than 2× and 5 s. | `.github/workflows/build.yml`, new `scripts/ci/test-timings.mjs` | Artifact present on 3 OSes; numbers match §2.1 within 10% | Low |
| 2 | G02 | **Stop duplicate CI.** Build & Test runs on `push` only for `main`, on `pull_request` for branches, with `concurrency: cancel-in-progress`. Do the same for Evidence, Program Velocity, isolation-canary, Agent Browser smoke and Lean packaging candidates where safe. | `.github/workflows/*.yml` | One `Build & Test` per head SHA; M2 halves | Low; keep required-check names stable |
| 3 | G03 | **Move the two slow subprocess contract tests off the per-OS matrix.** Run `staging-local.contract` in the Operator job only, and `run-matrix.contract` only in path-filtered `freeze-repro.yml` on ubuntu, excluded from the root include. | `vitest.config.ts`, `operator/scripts/vitest.config.ts`, `package.json`, `build.yml`, `freeze-repro.yml` | Each test still runs at least once per relevant change; Quality wall time drops by 3 to 4.8 min per OS | Low; changed-path filters must cover `operator/**` and `scripts/qa/freeze-repro/**` |
| 4 | G04 | **Remove the TypeScript compiler from test import paths.** Reimplement `readModuleSource` with a small extension and index resolver (keep the "throws when it doesn't resolve" contract), and migrate the 28 direct `typescript` importers that only need text or paths. | `src/test-helpers/module-source.ts` and its callers | M4 down ≥ 25%; no test count drop | Low |
| 5 | G05 | **Run the operator suites once per push**, in the Operator job, removing `test:operator` from the three Quality jobs (keep `npm test` local parity via a `test:all` alias). | `package.json`, `build.yml` | Operator tests appear exactly once per run; Quality jobs drop by about 220 s on ubuntu and macOS | Low |
| 6 | G06 | **Affected-tests fast lane.** A PR job runs `vitest related` on the changed files, on ubuntu only, with a 3-minute budget. The full 3-OS matrix runs on merge to `main` and when CI-relevant paths change (workflows, configs, lockfile). | new `.github/workflows/fast-lane.yml`, `build.yml` triggers | M1 met on 10 sampled PRs; the full matrix still gates `main` | Medium; the owner must accept that the full matrix moves to merge time (needs a decision) |
| 7 | G07 | **Fix the main event-loop stall (slowness bug R1).** Failing test first: the existing workload test asserts `eventLoopMaxMs ≤ 15` and fails today at about 1,495. Then move the codec, draft save and decode, and recall off the main loop (into the existing `meeting-speech-worker`) or chunk them with yields. Also add the packaged-launch timing harness that gives M10 its baseline. | `src/main/transcripts*.ts`, `src/main/meeting-speech-worker.ts`, `src/main/features/meetings/*` | M6 ≤ 15 ms and M7 ≤ 400 ms in CI output; no behaviour test lost | Medium; touches encryption at rest, so keep the codec byte-identical (§7 invariant I3) |
| 8 | G08 | **Deletion tier A1: obsolete workflows** and the scripts only they reference (§5.1). | `.github/workflows/*`, `scripts/*` | Workflow count drops from 48 to about 30; no required check removed | Low; confirm the list against branch protection settings first |
| 9 | G09 | **Deletion tier A2: unreferenced scripts and their tests** (§5.2): 52 files and 12,583 lines, plus 17 test files and 5,161 lines. | the sandbox acceptance suite under scripts/qa, and others | Static reference check stays at zero; CI green | Medium; that suite may be run by hand in the 2.12 goal loop, so it needs owner confirmation |
| 10 | G10 | **Property-test foundation.** Add `fast-check` as a dev dependency and land the first five properties from §6 (P1 to P5), each replacing at least one example-only regression test. | `package.json`, new `*.property.test.ts` beside each module | 5 properties green at 1,000 runs, with a seed in the CI log; net test lines go down | Low |
| 11 | G11 | **Convert source-text tests.** There are 237 test files (51,145 lines) that read source text through `module-source` or `readFileSync`. Turn guard-presence checks into one AST ratchet (extend `check:architecture`), turn the rest into behaviour tests, and delete what is redundant. This follows the existing FF-07 direction ("drop the source-reading test"). | `src/**/*.test.ts` | ≥ 150 files and ≥ 30,000 lines removed; guard call-site counts unchanged per the PR template | Medium |
| 12 | G12 | **Deletion tier A3: unreachable production modules** with their orphan tests (§5.3), excluding onboarding and fixtures. | `src/main/application-*.ts`, `src/shared/contracts/knowledge/*`, etc. | Re-run of the reachability walk shows zero non-allowlisted unreachable files | Low to medium |
| 13 | G13 | **Renderer weight.** Prove which Whisper runtime is live (R3) and remove the other; lazy-load mermaid and shiki grammars behind the view that needs them; replace bundled zod in the preload with hand validators or a split preload. | `src/renderer/src/lib/listen.ts`, `whisper.worker.ts`, `src/preload/*`, `electron.vite.config.ts` | M8 ≤ 8 MB; preload ≤ 60 kB; packaged smoke green | High (ASR paths); needs a separate DESIGN step and Opus validation |
| 14 | G14 | **Shard the root suite** ×4 on each OS and share a single Chromium across browser tests (B6). | `build.yml`, browser test helpers | M3 ≤ 120 s | Low |
| 15 | G15 | **Fake time in real-time tests** (B5): `cloud-speech-controller`, `app-recap-lifecycle`, `right-edge.layout`, and the Windows-slow brain and import tests. Each slow test is a slowness bug: write a failing time budget first. | listed test files and their modules | Each file under 3 s on all OSes | Low |
| 16 | G16 | **Split the hot fan-in modules**: `src/shared/ipc.ts` (516 importers) into per-domain contract files, and `src/main/index.ts` into lifecycle modules. Pure moves first, as the template requires. | `src/shared/ipc.ts`, `src/main/index.ts`, `docs/PLATFORM-MAP.md` | Import time down further; no behaviour change | Medium |
| 17 | G17 | **Property-test backlog P6 to P20** (§6), plus invariant proofs I1 to I15 (§7). | per item | Each item green or a recorded counterexample, filed as a bug with a failing test | Low |
| 18 | G18 | **Test-suite consolidation to reach the half.** Collapse per-bug example tests covered by properties, and drop duplicated per-OS runs of OS-independent ratchets (B7). | tests repo-wide | M9 ≤ 438,000 lines with CI green | Medium |

Dependencies: G01 comes before everything else, because every later package reports against its
artifacts. G02, G03, G04 and G05 are independent and can run in parallel. G06 needs G01 and an owner
decision. G10 comes before G11, G17 and G18. G12 needs G11 where orphan tests are source-text tests.
G13 needs its own DESIGN document.

## 5. Deletion inventory and risk

Size today (`OBSERVED`, text lines in tracked files): 876,669 lines in total. Production `src/` has
269,171. Tests in `src/` have 289,554, so the app has more test lines than product lines. `scripts/`
has 77,335 plus 59,628 test lines. `operator/` has 52,752 plus 33,212 test lines. Markdown docs have
26,004 lines and CI workflows 8,769. Tests across all packages total about 391,000 lines (45%).

The import walk found 1,670 of 1,729 production source files reachable from the 19 build entries,
covering 275,372 of 280,944 lines. **The app itself has little dead code**, so the half has to come from
tests, `scripts/`, workflows and program tooling, not from product features.

| Tier | Candidate | Lines | Evidence | Risk | Package |
|---|---|---|---|---|---|
| A1 | Obsolete workflows (§5.1) and scripts only they use | ≈ 2,500 workflow lines plus ≈ 3,000 script lines (`DERIVED`) | Last run before 2026-09-30 or never, or pinned to 1.9.7 while the package is 2.12.1 | Low | G08 |
| A2 | Unreferenced `scripts/` files and their tests (§5.2) | 12,583 + 5,161 | Not referenced from `package.json`, any workflow, electron-builder config, or any non-script import | Medium (manual goal-loop use) | G09 |
| A3 | Unreachable production modules and orphan tests (§5.3) | ≈ 3,500 + 1,317 | Not reachable from any build entry; tests import only unreachable modules | Low to medium | G12 |
| B | Source-text tests | 51,145 (237 files) | They grep source instead of executing it; FF-07 already ratchets them down | Medium | G11 |
| C | Contract tests that repeat behaviour tests, and OS-independent ratchets run on 3 OSes | 35,059 (223 files); partial | Overlap must be proven per file with G01 coverage artifacts | Medium | G18 |
| D | Example tests subsumed by properties (§6) | target ≥ 150,000 | Each deletion names the property that covers it | Medium | G18 |
| E | Duplicate Whisper runtime (R3) | code plus 21.6 MB wasm or the host | Needs proof of the live path | High | G13 |

Tiers A1 to C total about 115,000 lines (`DERIVED`). Reaching 438,000 also requires tier D, which is
why property tests (G10, G17) come before mass consolidation (G18). **No mass delete happens in this PR
or before G01 and G10 have landed.**

### 5.1 Obsolete workflows (A1)

- **Version-pinned:** `ship-1.9.7.yml`, `promote-1.9.7.yml` (never run).
- **Temporary red-proof workflows:** `metis-license-array-red.yml`, `metis-native-draft-red.yml`,
  `metis-speaker-window-red.yml` (last run 2026-10-09).
- **Never run:** `ledger.yml`, `m2-0018-traceability.yml`, `m2-0025-triage.yml`,
  `windows-baseline.yml`.
- **Last run in September, single-ticket:** `m2-0016-prd-lock.yml`, `m2-0119-services.yml`,
  `windows-signing-identity-preflight.yml`.
- **Review, then decide:** `m2-0238-backfill.yml`, `program-audit.yml` (it runs scripts from a second
  checkout under `.program-audit-scripts/`, so it may be used against the private program repo),
  `ubuntu-root-diagnostic.yml`, `candidate-report-readback.yml`, `owner-soak.yml`.
- **Keep:** `release.yml`, even though it last ran 2026-09-20, because it is the release pipeline.
- Scripts used only by deleted workflows: `scripts/github-triage.mjs`, `scripts/evidence/backfill.mjs`,
  `scripts/qa/candidate-report-readback.mjs`, `scripts/ci/root-report-diagnostic.mjs`. Delete only
  where no remaining workflow, script or test references them; run the G09 reference check again.

### 5.2 Unreferenced scripts (A2), largest first

The sandbox acceptance directory under scripts/qa (40 files, 11,643 lines: `stress.mjs`, `voice-actions.mjs`,
`upgrade.mjs`, `settings-hig.mjs`, `run-acceptance.mjs`, `soak.mjs` and others).
`scripts/qa/windows-acceptance/live/*.live.ts`, `scripts/qa/windows-acceptance/dpapi-probe.mjs`,
`scripts/qa/freeze-repro/cdp-observe.mjs`, `scripts/sign-win.mjs` (signing: confirm with the owner, it
may be invoked by hand), the eval extraction script, `scripts/qa/mock-llm-server.mjs`,
the exhaustion simulation script, `scripts/windows-signing-identity-preflight.ps1`.
Orphan tests that go with them: 17 files, including `scripts/qa/rebuild-waves.contract.test.ts` (780
lines) and 14 sandbox acceptance test files.

Risk: these may be run by hand through `_relay/goal-loop/isolate.sh` on the owner's Mac. Before
deleting, G09 checks the private relay baton for references and asks the orchestrator.

### 5.3 Unreachable production modules (A3)

- `src/main/features/meetings/meeting-public-projection.ts` (446 lines)
- `src/main/application-command-session.ts` (425), `application-catalog.ts` (186),
  `application-intents.ts` (114), `application-catalog-view.ts`, `application-discovery.ts`, with
  orphan tests of 617 + 286 + 200 lines
- `src/renderer/src/lib/bar-toolbar-layout.ts` (319)
- `src/shared/brain-analyze.ts` (167)
- `src/shared/contracts/knowledge/*` (6 files, 491 lines) and `knowledge.contract.test.ts`
- `src/renderer/src/components/ControlBar.tsx` (148), `CommandListeningPill.tsx` (114)
- `src/renderer/src/lib/scramble.ts` with its test
- `src/main/operator-test-keypair.ts`

Excluded:

- **Onboarding (frozen):** `src/renderer/src/lib/onboarding-starfield-*.ts`.
- **Test fixtures:** the `__fixtures__` helpers are test support, not dead code.
- **The QA-only design-capture entry**, which is built only when `METIS_DESIGN_CAPTURE=1`.

The walk uses regex import detection, so string-built dynamic imports would be missed. G12 must
confirm each file with `npx tsc --noEmit` and a search for the file's basename before deleting it.

**Cap3 residue (confirm only, do not extend):** `intelligence/src/lib/stand-snapshot.ts` (440 lines),
`src/main/metis-decide-client.ts` (225), and their callers `intelligence/src/views/BriefingView.tsx`
and `src/main/metis-command-runtime.ts`. The 2.12 commits `MI-1`, `MI-2` and `MI-4` still touch "Where
do we stand", so whether this code is shipping is `UNKNOWN`. The orchestrator decides; no package
touches it until then.

## 6. Property-test backlog from git history

Source: 1,216 `fix` commits. The scopes with the most fixes are operator (63), custom-mcp (58),
overlay (54), security (51), qa (45), onboarding (43, frozen), brain (31), boot (29), settings (28),
speech (25) and packaging (20). The repo has no property-testing library today (`fast-check` is
absent), so G10 adds it. Each property names the fix commit it would have caught. Each item is
`PROPOSED` until its PR lands.

| ID | Property | Module | Fix commits it would have caught |
|---|---|---|---|
| P1 | Truncating text never splits a code point or surrogate pair; output length ≤ budget; output is a prefix of the input. | custom-mcp research text cut | `f3bd9ca19`, `04fd3cf92` |
| P2 | The sanitiser's output contains no Unicode Cc/Cf or bidi control and no invisible carrier, for any input; sanitising twice gives the same result. | `src/main/features/custom-mcp/` sanitiser | `85cea0cf0`, `418577b23`, `a9b50f056` |
| P3 | Stdio path validation rejects every UNC, device and NT-namespace path before any filesystem call; no filesystem call is made on rejection. | custom-mcp registration | `9f9a019e3`, `f5d6a2407` |
| P4 | The registration environment is an allowlist: for any input environment, the output keys ⊆ the allowlist and never include loader, profiler, TLS or proxy names. | custom-mcp env | `e40d8f1b2`, `8b17ac5f2` |
| P5 | The protected-root check is NFC-, case- and separator-neutral: no path that normalises inside a protected root is accepted. | `src/main/features/attachments/protected-root.ts` | `06f1c3ebd` |
| P6 | An atomic write followed by a crash at any step leaves either the old bytes or the new bytes, never a partial file; launch recovery removes orphan temp files. | `src/main/infra/storage/atomic-saved-write.ts` | `4eb0dc436`, `7f0930891`, `fa6bde34f` |
| P7 | Journal merge is idempotent, commutative over independent segments, and keeps retractions: replaying never restores a retracted echo drop. | `src/main/features/meetings/journal-merge.ts`, `journal-recovery.ts` | `61a94f865` |
| P8 | The meeting envelope codec round-trips: decode(encode(x)) = x for any transcript, encrypted or not; encoded size is monotone in input size. | `meeting-envelope-codec.ts`, `incremental-record-canonical.ts` | supports G07 refactors |
| P9 | Brain ingest is deterministic: any permutation of the same meetings gives a byte-identical index (generalises the existing 6-permutation proof). | `src/main/brain/ingest.ts`, `merge-extraction.ts` | `be3701e1d`, `d292ed59e` |
| P10 | Corrections rebuild plus replay converges to the same state as applying corrections online. | `src/main/brain/corrections.ts` | existing convergence tests |
| P11 | Handoff nonces are single-use under any interleaving of accept, replay and restart. | `src/main/features/handoff/nonce-*.ts` | `83a4f52ec`, `aaa4b5287` |
| P12 | The rate limiter never admits more than N per window, for any arrival sequence. | `handoff-rate-limit.ts`, cloudflare-proxy DO limiter | `aaa4b5287`, `791150218` |
| P13 | Sign-out cleanup never deletes session files of a newer sign-in generation. | credentials and session store | `805a30527` |
| P14 | The newest secret wins: for any order of Keychain and file key states, the resolved key is the newest valid one; a zero-byte key is recovered, not used. | `src/main/secrets.ts` | `0f17e50be`, `fa6bde34f` |
| P15 | A retry wrapper with a concurrent trust install: every request that failed before the install is retried once, and none is retried twice. | net OS-trust wrapper | `607c984bd`, `d279c7ae8` |
| P16 | A YAML or JSON metadata writer escapes U+2028, U+2029 and CR for any string, and parse(write(x)) = x. | update metadata and YAML writers | branch `metis-61240-g2-yamlsafe-cr-u2028` |
| P17 | Clipboard file-URL decoding gives the same POSIX path on any host OS. | attachments | `8320a07cf` |
| P18 | Speech pack cancel always settles as cancelled, even when deletes are injected to fail. | `src/main/features/components/speech-pack/` | `cb14a07b3`, `505c1d93f` |
| P19 | Settings migration is idempotent and never rewrites at boot for stamp-only steps. | settings migration | `6e224adeb` |
| P20 | Licence and lease verification rejects every revoked or foreign lease, for any lease field mutation. | `src/main/license-lease-verify.ts` | `77f95f526`, `b8857eb84` |

Rule for G17 and G18: when a property lands, the example tests it subsumes are listed in the PR's
"Removed guards and tests" section, mapped to that property, and then deleted.

## 7. Implicit invariants: prove or counterexample

Each invariant gets a property test or a static proof (type-level or AST ratchet). A counterexample is
filed as a bug with a failing test. All are `PROPOSED`; none is proven yet.

| ID | Invariant | How to prove it |
|---|---|---|
| I1 | Every IPC handler validates its sender (`src/main/ipc/sender-auth.ts`). | AST ratchet: every `registerHandler` or `ipcMain.handle` call is wrapped; count equals the channel count in `src/shared/ipc.ts` |
| I2 | The audit log is an unbroken hash chain (`src/main/logger.ts`, `audit-meeting-ref.ts`, `custom-mcp/audit.ts`). | Property: any append sequence verifies; any single-byte mutation or deletion fails verification |
| I3 | Meeting content at rest is encrypted whenever encryption is enabled, and the codec is lossless. | P8, plus a scan that no plaintext transcript bytes appear in stored files under the encrypted profile |
| I4 | No test or app process resolves a real user path (`~/Documents/brain`, CloudStorage, Application Support). | Property over `hermeticEnv` plus a static check that path resolvers go through one module |
| I5 | Writes are atomic (P6). | Fault-injection property |
| I6 | Brain index determinism (P9). | Property |
| I7 | Retractions are monotone: once retracted, nothing restores the content (P7). | Property |
| I8 | Text cutting is safe at code points everywhere text is truncated (P1, generalised). | AST search for `.slice(`/`.substring(` on prompt and transcript strings, then a property on the shared helper |
| I9 | The renderer never gets a privileged channel: preload exposes only channels declared in `src/shared/ipc.ts`. | Static diff of `contextBridge` keys against the contract |
| I10 | Content protection is on for every overlay window. | AST ratchet on `BrowserWindow` construction |
| I11 | No network egress outside `docs/NETWORK-EGRESS.md` hosts. | Static extraction of URL literals and fetch hosts, compared with the doc |
| I12 | The main event loop never blocks more than 15 ms on any declared workload (the slowness invariant). | G07 budget test, extended to import, recall and brain rebuild |
| I13 | `QA_IDENTITY_BUILD` branches are absent from shipping bytes. | Already checked by `check-packaged-runtime.mjs`; add a property over the defines |
| I14 | Every skipped test is declared (MQA-252). | Existing `check:skips`; keep it |
| I15 | Each workflow references only scripts that exist (allowing for secondary checkouts such as `.program-audit-scripts/`). | Static check run in the Docs or Lint job |

## 8. Watcher (Haiku) checklist per PR

1. The package ID and ticket are in the PR title and every commit subject.
2. For a bug fix, the red run comes before the green run. Both URLs are in the evidence table.
3. Before-and-after numbers come from G01 artifacts on the head SHA, not from prose.
4. No onboarding, Cap3, release, dist, installer or tag changes.
5. Deletions: each deleted file appears in this inventory or in a re-run of the reachability or
   reference walk attached to the PR, and guard and test removals are listed line by line.
6. CI green on the head SHA.

## 9. Open decisions for the owner or orchestrator

- G06: may the full 3-OS matrix move from every PR push to merge time, with an affected-tests lane on
  PRs? Recorded default until decided: `ASSUMED` no; G06 lands behind `workflow_dispatch` only.
- G09: is the sandbox acceptance suite under scripts/qa still used by hand in the 2.12 goal loop?
- Cap3 residue: does "Where do we stand" still ship?
- G13: which Whisper runtime is the supported path?
