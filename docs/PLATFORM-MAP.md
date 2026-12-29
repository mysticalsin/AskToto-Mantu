# Platform & dispatch map

The current desktop target is Electron for Windows and macOS, with the required native helpers.
This map answers "where do I fix X, and how does the fix reach users?"

There is **no per-OS fork of the Electron source**. Windows and macOS share `src/**` and differ only by
runtime checks and per-platform packaging overlays. The legacy SwiftUI app is removed. `native/` holds the
compiled helpers that ship inside the Electron app, among them `mac-helper` (macOS) and `win-helper` (Windows).

---

## 1. Métis for Windows — Electron `.exe`

- **Build config:** `electron-builder.win.yml` (extends `electron-builder.yml`).
- **Artifacts:** NSIS installer `Metis-Setup-<v>.exe`, per-machine `Metis-<v>.msi`, `Metis-Portable-<v>.exe`, and
  APPX (Store, built into `release-appx/`). `pipelines/windows-installer.yml` publishes the MSI (artifact `windows`)
  and the Intune `.intunewin` wrapping the setup `.exe` (artifact `intune`).
- **Windows-only code / resources:** `src/main/win-security.ts` (managed-config ACL trust), DPAPI-backed
  keystore, `resources/llama/win`, and the win `sharp`/sherpa native packages. Runtime branch points use
  `isWindows` / `process.platform === 'win32'`.
- **Windows helper program:** `native/win-helper/` → `resources/win-helper/metis-win-helper.exe`
  (`scripts/build-win-helper.mjs`, needs Rust). It watches the window in front and the modifier keys and answers
  the cloud-file check, the process list and the battery level. PowerShell (`resources/win-ax/metis-keywatch.ps1`
  and scripts inside `src/main`) does the same job when it cannot.
- **Build scripts (`package.json`):** `dist:win`, `release:build:win`, `predist:win`, `installers:win`.
- **Dispatch / auto-update:** `release/latest.yml` → `electron-updater` (NSIS). Portable + APPX/Store do
  not auto-update via this feed.

## 2. Métis for macOS — Electron `.dmg`

- **Build config:** `electron-builder.yml` (mac section). Universal (arm64 + x64) keeps V8 bytecode
  **OFF** (`ASKTOTO_MAC_UNIVERSAL=1`; see BUG-LEDGER MQA-207 / MQA-240). Electron 43 also keeps it off
  for a single-architecture lean arm64 build: electron-vite 5's cache wedges `snapshot_deserialize_main`.
- **macOS-only code / resources:** `native/mac-helper/` (the shipped Swift sidecar: `watch-frontmost`,
  `ocr`, `transcribe`) → `resources/mac-helper`; `resources/llama/mac`; ScreenCaptureKit loopback +
  Apple Speech paths. Runtime branch points use `process.platform === 'darwin'`.
- **Build scripts:** `dist`, `dist:local`, `release:build:mac`, `release:mas` (Mac App Store),
  `installers:mac`.
- **Dispatch / auto-update:** `release/latest-mac.yml` (`.zip` / `.dmg`) → `electron-updater`. MAS uses
  the App Store, not this feed.

## Shared across the Electron products

`src/main` (the trust boundary), `src/preload`, `src/renderer`, `src/shared`. Platform differences are
runtime checks, never separate source trees. Orthogonal services that are **not** part of any app build:
`intelligence/` (dashboard bundle). The Operator backend is not in this repository.

---

## How a fix gets dispatched

### Electron (Windows + macOS DMG, released together)

```mermaid
flowchart LR
  bump["Bump package.json version"] --> tag["Tag v&lt;version&gt;"]
  tag --> ci[".github/workflows/release.yml: build + sign mac and win"]
  ci --> verify["check-update-metadata.mjs: asset set + latest*.yml SHA/size parity"]
  verify --> publish["Publish to mysticalsin/Metis-Releases"]
  publish --> feed["Installed apps poll latest.yml / latest-mac.yml"]
```

- The public **update feed** is the `mysticalsin/Metis-Releases` GitHub repo (the "update folder"), not a
  tracked `release/` directory — `release/` is gitignored build output.
- Enterprise fleets can point at a private generic feed via managed-config `updateFeedUrl`.
- A version bump also sets `$required` in `deploy/intune/Detect.ps1` (a repository test compares it with
  `package.json`; the Intune packaging step stamps the published copy).

---

## Quick "where do I fix it?" index

- After-update boot check, rollback link and failed-install notice → `src/main/update/boot-reconcile.ts`.
- Per-machine (MSI) install detection, which keeps the per-user updater off → `src/main/update/machine-install.ts`.
- Windows-only bug → `electron-builder.win.yml`, `src/main/win-security.ts`, win branches in `src/main/**`,
  `native/win-helper/**`.
- macOS(Electron)-only bug → `electron-builder.yml` mac section, `native/mac-helper/**`, darwin branches.
- Cross-platform Electron bug → `src/main/**`, `src/renderer/**`, `src/shared/**`.
- Draft autosave integration coverage → `scripts/qa/draft-autosave-receipt.test.ts`, relocated from
  `src/main/draft-autosave-receipt.test.ts` because it exercises the backend, IPC, preload and renderer.
- Saved meetings → `src/main/transcripts.ts` owns writes/encryption and draft lifecycle;
  `src/main/features/meetings/transcript-format.ts` owns the pure display projection;
  `src/main/features/meetings/meeting-document.ts` owns frontmatter and recap-section boundaries;
  `src/main/recall.ts` owns typed History reads and edits.
- The meetings folder itself (making it, its README.md and index.md, free file names) →
  `src/main/infra/storage/meetings-folder.ts`, moved from `src/main/transcripts.ts`, which still exports it.
- Files the running app knows from memory, so that a disk that hangs cannot hold it (settings, sign-in files, company
  policy) → `src/main/infra/storage/known-files.ts`; `src/main/sign-in-files.ts` names the sign-in and policy files.
- main.log in the background → `src/main/logger.ts` with `src/main/infra/storage/background-lines.ts`; audit records
  that wait while the disk hangs → `src/main/infra/storage/disk-answers.ts`.
- Incremental record canonicalization → `src/main/infra/storage/incremental-record-canonical.ts`
  owns canonical bytes, record limits and identity digests.
- Incremental record canonicalization coverage → `src/main/infra/storage/incremental-record-canonical.test.ts`
  owns canonicalization regression cases.
- Incremental record receipt custody → `src/main/infra/storage/incremental-record-receipt.ts`
  owns the shared receipt authority used by the speech host and meeting persistence.
- Damaged or newer settings.json → `src/main/damaged-settings.ts` keeps damaged bytes aside, restores the app's own
  backup, and shows the one-time notice; `src/main/store.ts` owns reads and writes of the file.
- Settings, key and sign-in files that wait for the disk → `src/main/infra/storage/held-writes.ts` keeps the newest bytes in
  memory for readers, writes them while the app goes on, and at quit writes what still waits.
- Recording imports → `src/main/import-retention-policy.ts` resolves trusted retention policy;
  `src/main/import-job-retention-coordinator.ts` owns bounded checkpoint inventory, explicit Resume, and
  owner-bound checkpoint writes; `src/main/import-job-store.ts` owns encrypted checkpoints and content-free
  hold markers; `src/main/import-job-pipelines.ts` owns VAD consumption and save/recap finalization.
- Optional speech models → `src/main/features/components/index.ts` (public service API),
  `src/main/features/components/speech-pack/**` (pinned transfer, activation and readiness),
  `src/main/infra/process/speech-pack-host.ts` (owned utility process), and
  `src/main/speech-pack-bootstrap.ts` (desktop lifecycle). The package-owned
  `build/speech-pack-profile.json` keeps the shipping full profile until a lean package is qualified.
- Live cloud speech in the desktop renderer → `src/renderer/src/App.tsx` owns the selected live-speech settings
  and consent UI; `src/renderer/src/lib/cloud-speech-consent.ts` validates the explicit disclosure decision, and
  `src/renderer/src/lib/cloud-speech-listen.ts` binds the controller to Listen lifecycle callbacks. The Listen
  hook in `src/renderer/src/lib/listen.ts` owns capture admission, stop/drain and transcript application;
  `listen-audio-channels.ts` owns acquired streams and audio graph setup/teardown, while
  `listen-audio-recovery.ts` owns recovery policy and fails broker capture closed when a track cannot be
  safely reattached. `listen-startup-policy.ts` owns the cached Operator Listen gate and effective engine
  selection; `cloud-speech-startup.ts` validates live broker capability/readiness and bounds startup events.
- Live cloud speech in main → `speech-desktop-bootstrap.ts` composes the registered runtime, fresh authority
  boundaries and revocation; `speech-desktop-boundary.ts` provides the actual Electron/store adapters.
  `settings-observation.ts` publishes memory snapshots without reading files; `speech-bootstrap-state.ts`
  owns metadata freshness and publication checks. `auth.ts` owns opaque speech authorization leases,
  backed by its private configuration, bounded boundary readers and lease controller. Repeated speech
  authority checks use these memory snapshots; explicit boundaries refresh the trusted files and policy.
  Cloud capture handlers, renewal and finishing ownership live under `src/main/ipc/cloud-speech-*.ts`.
- ASR asset IPC → `src/main/ipc/asr-assets-ipc.ts`, `src/main/ipc/parakeet-assets-ipc.ts`, and
  `src/main/ipc/speech-pack-ipc.ts`; ASR status wire types live in `src/shared/asr-assets.ts` and are
  re-exported by `src/shared/ipc.ts`. Metadata-only probes use `src/main/asr-metadata-readiness.ts`.
- Saved meetings → `src/main/transcripts.ts` owns writes/encryption and draft lifecycle;
  `src/main/features/meetings/transcript-format.ts` owns the pure display projection;
  `src/main/features/meetings/meeting-document.ts` owns frontmatter and recap-section boundaries;
  `src/main/recall.ts` owns typed History reads and edits.
  Exact final speech provenance is owned by `features/meetings/speech-provenance.ts`
  (finite injected budgets and framed association), `meeting-speech.ts` (main-owned
  configuration/public projection), and `meeting-save-document.ts` (pure saved document).
  The legacy parser remains in `features/meetings/legacy-transcript.ts`; public history,
  export and brain inputs project private records out while internal edits and Open retain them.
  Brain field display gates live in `brain/publish-provenance.ts`, called by `brain/publish.ts`.

- Settings panel bug → section code in `src/renderer/src/features/settings/**`, shared primitives in
  `src/renderer/src/ui/**`, and the compatibility export at `src/renderer/src/components/Settings.tsx`.
- Teams meeting consent notice and transcript sync → `src/main/teams-chat-notice.ts` (bilingual EN-first
  Graph chat notice and logo attachment), `src/main/teams-transcript-sync.ts` (one-click Graph transcript
  import into Meetings), and `src/main/ipc/teams-ipc.ts` (IPC handlers).
- Lean per-architecture DMG packaging → `scripts/lean-release.mjs`, `electron-builder.yml` (plain white
  `dmg.backgroundColor`), and `scripts/check-lean-package.mjs`.
- "How does it ship" → Windows: the Intune package (feature 002); a self-updating channel needs a Mantu-hosted feed first.
