# Settings and platform

**Area id**: `PLATFORM` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/main/store.ts`, `src/main/secrets.ts`, `src/main/settings/`, `src/main/auth.ts`,
`src/main/auth-enforcement.ts`, `src/main/win-security.ts`, `src/main/license/`, `src/main/license.ts`,
`src/main/updater.ts`, `src/main/update/`, `src/main/lifecycle/` (startup gate, quit, login item), `src/main/net/`,
`src/main/features/desktop-contract/`, `src/shared/platform-support.ts`, renderer `features/settings/**`,
`components/Settings.tsx`, `components/LicenseGate.tsx`; `electron-builder.yml`, `electron-builder.win.yml`;
`docs/PLATFORM-MAP.md`, `docs/WINDOWS.md`, `docs/NETWORK-EGRESS.md`, `docs/ENTERPRISE-DEPLOY-WINDOWS.md`, `README.md`
(Security & privacy) · **UI rules**: `resources/metis/DESIGN.md` (Chrome, Copy)

## Purpose

The ground the overlay stands on: how the app starts, stops and updates on macOS and Windows, where settings and keys
live and how they are protected, what IT can enforce, and which network hosts the app may reach.

## Who uses it

| Role | Can |
|---|---|
| User | Change settings, sign in, check for and install updates, recover an unreadable encrypted profile |
| IT administrator | Deploy a managed-config (per-user or machine-wide), lock keys, force sign-in, freeze or redirect updates, restrict network hosts |
| Release owner | Ship installers per OS; publish the update feed |

## Requirements

- **PLATFORM-FR-1**: On launch the system MUST refuse to start below macOS 14.4 or Windows 10 version 1809, showing
  one sentence naming the minimum version and quitting before taking the single-instance lock or touching user data.
  An unreadable OS version MUST NOT block startup.
- **PLATFORM-FR-2**: Only one instance MUST run per profile. A second launch MUST quit without booting anything; the
  running instance reveals its window and receives only the second launch's arguments (deep-link handoff).
- **PLATFORM-FR-3**: Closing every window MUST NOT quit the app (it stays in the tray). On quit during a live meeting the
  system MUST ask the overlay to flush the meeting and quit on its acknowledgement or after at most 12 seconds.
- **PLATFORM-FR-4**: Launch at login MUST follow the OS as the authority: the app never re-enables a login item the
  user turned off in system settings, and switches the OS item off when the setting is off.
- **PLATFORM-FR-5**: User settings MUST be stored per user as overrides only, encrypted at rest with AES-256-GCM;
  legacy plaintext settings are read and re-written encrypted.
- **PLATFORM-FR-6**: When the settings file exists but cannot be read, the system MUST keep a copy of its bytes,
  serve conservative defaults and refuse further settings writes rather than overwrite the only copy.
  Exception: a legacy V1 (`ATKENC1`) file under the master-key backend, which never probes safeStorage, is kept
  once in `settings.json.v1-legacy` (never overwritten) and the profile starts fresh; if that copy cannot be made or
  differs, writes stay refused.
- **PLATFORM-FR-7**: The master key MUST never be silently regenerated over existing encrypted data. (Windows) In the
  packaged app it is wrapped with DPAPI and bound to the signed-in Windows account; from another account the app fails
  closed and names the credential store. (macOS) In the packaged app it is kept in the login Keychain, falling back to
  a key file in the profile when the Keychain does not answer. A recovery action archives the unreadable files and
  starts a fresh profile without deleting anything.
- **PLATFORM-FR-8**: Provider keys MUST NOT reach the overlay; it only sees whether a key is set.
- **PLATFORM-FR-9**: A settings change coming from the overlay MUST NOT set the meetings folder (folder picker only) or
  the license server address, nor license, Operator entitlement or MCP connection state; changing a provider's base
  URL (custom, Cloudflare, Dust) MUST disconnect that provider's stored credential.
- **PLATFORM-FR-10**: Managed-config MUST be read from the per-user profile and from a machine-wide file
  (macOS `/Library/Application Support/Métis/`, Windows `%ProgramData%\Métis\`); machine values win. Keys listed as
  locked MUST be dropped from every user write, and each Settings switch for a locked key is disabled with "Managed by
  your organization".
- **PLATFORM-FR-11** (Windows): The machine-wide managed-config MUST be honoured only when it is owned by an
  administrator or SYSTEM principal and grants write to no other principal; otherwise it is ignored.
- **PLATFORM-FR-12**: Privileged actions MUST require a signed-in Microsoft (Entra) session when SSO is configured or
  when sign-in is forced (`requireAuth` in managed-config or the environment). A packaged build with no SSO
  configuration MUST wall the app unless the machine-wide policy sets `allowNoSso` (the per-user file cannot).
  The tenant id MUST be a single-tenant GUID. The allowed e-mail domain MAY be a comma-separated list
  (`mantu.com,amaris.com`); an account on any listed domain is accepted, any other is refused. SSO config ranks: environment, machine-wide managed-config, build-time
  default (`METIS_SSO_CLIENT_ID`, `METIS_SSO_TENANT_ID`, `METIS_SSO_ALLOWED_DOMAIN` at build; Mantu's values are the mac-installer and windows-installer pipelines' run-parameter defaults),
  Keychain, Settings, sticky last-known-good. A scripted launch with `ASKTOTO_ALLOW_NO_SSO=1` MAY ignore the build-time
  default only while the Node inspector is live, which the shipped fuses never allow (release-harness copies only).
- **PLATFORM-FR-13**: Device licensing MUST stay compiled off: no license gate, no activation form and no heartbeat,
  whatever `licenseGateEnabled` a setting or managed-config holds.
- **PLATFORM-FR-14**: The installed app (Windows NSIS, macOS dmg/zip) MUST check for updates at
  launch and every 6 hours and offer only a non-draft, non-prerelease release newer than the
  running version. Download and install are separate steps; a downloaded update is verified
  (size and hash) before it is offered.
- **PLATFORM-FR-15**: An update install MUST wait while a meeting, dictation, conversation, task or import is running,
  say why, and be re-offered quietly when the app is idle; the app never relaunches into an update by itself.
- **PLATFORM-FR-16**: The portable exe, the Microsoft Store (APPX) package, a Mac App Store build and an unpackaged run
  MUST NOT self-update; Settings › About says where updates come from. A machine-wide `disableAutoUpdate: true` freezes
  updates and `updateFeedUrl` (https only) points the updater at the organisation's feed.
- **PLATFORM-FR-17**: On the first launch after an update the system MUST re-verify its native helpers; on failure it
  quarantines them and tells the user how to reinstall the previous version.
- **PLATFORM-FR-18**: With an `egressAllowlist` set, the system MUST refuse every host not listed (exact or `*.`
  wildcard; loopback always allowed; `[]` = loopback only) on both the main-process fetch and the browser session,
  including redirect hops, failing like a dead network and auditing each refused host once per session by hostname.
  With no key, nothing is restricted. Child processes and raw library sockets are not covered.
- **PLATFORM-FR-19**: Main-process traffic MUST follow the system or environment proxy (PAC included) without
  blocking startup on a slow resolver; SOCKS proxies are not used. It MUST trust the OS certificate store in addition
  to the bundled roots.
- **PLATFORM-FR-20**: Crash reports MUST stay on the device (no upload, no analytics SDK).
- **PLATFORM-FR-21**: Every visible window MUST be hidden from screen capture by default in packaged builds; an
  environment override cannot turn this off in a packaged build, only the user's setting can.
- **PLATFORM-FR-22**: Installers per OS MUST be: (Windows) a per-user NSIS installer that lets the user choose the
  folder and adds a desktop shortcut, a portable exe and an APPX package, plus a silent per-machine MSI for IT
  deployment (Intune, SCCM, GPO) that IT updates; (macOS) one universal dmg and zip with no Dock icon, the dmg also serving
  MDM deployment (Intune DMG app); no pkg until a Developer ID Installer certificate exists. The Windows pipeline
  MUST publish the per-user installer next to the MSI, so a user without admin rights can install and update Métis;
  on macOS the app MUST run from the user's own `~/Applications`, which needs no admin rights.
- **PLATFORM-FR-23**: Dictated text MUST be inserted only into the exact target that was focused when dictation began
  (same process instance, window, element, selection and document revision), never into a secure or non-editable
  field, at most once per prepared insertion; a refused or superseded draft is kept for the user.
- **PLATFORM-FR-24** (macOS): A lean build asked to sign with the Developer ID (`lean-release.mjs --developer-id`, the
  Azure `pipelines/mac-installer.yml` default) MUST check its signing and notarization secrets before building, sign
  through electron-builder (never ad hoc), and fail unless Gatekeeper accepts each app (`verify-signing.mjs
  --require-notarized`). Every other lean mac build stays ad hoc.
- **PLATFORM-FR-25**: The hardware identity (serial, model) MUST be read once per process and a usable serial reused. A
  failed or empty read MUST be retried on the next call. (Windows: no repeat PowerShell spawns.)
- **PLATFORM-FR-26**: The boot sidecar reaper MUST check the llama runtime path and the run registry before it queries
  process identity, and MUST skip the query when either is missing.
- **PLATFORM-FR-27** (Windows): Low-end devices MUST get the Chromium disk-cache (64 MB) and media-cache (32 MB) caps
  with no V8 heap cap; low-end on other platforms gets no cap. Ultra-low-end settings are unchanged on all platforms.
- **PLATFORM-FR-28**: CI MUST build the Rust ontology engine on Linux, Windows and macOS, and the existing ontology and
  hindsight tests MUST check it against the JS fallback when the binary exists. Releases still ship the JS fallback.
- **PLATFORM-FR-29**: A report sent by email or saved to disk with "Include logs" on (the default for every kind,
  crash included) MUST also carry one redacted diagnostics zip, `diagnostics-<ticket id>.zip`: the files of the
  diagnostics bundle after the redaction gate, long logs cut to their newest part (8 MB each, about 5 MB for the zip, built off the main thread),
  a MANIFEST and a developer README. It MUST NOT hold meeting transcripts, the brain store, the wiki mirror,
  `settings.json` or crash minidumps. The preview MUST list the zip and each entry with its size and redaction count
  before anything leaves; the save path uses the existing save dialog (MEETINGS-FR-17). The Operator path and its
  payload contract are unchanged and carry the tail-cut logs only.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| PLATFORM-AC-1 | Windows older than 10 version 1809 | The app launches | The Windows minimum-version sentence shows once and the app quits without taking the lock | test `src/main/lifecycle/startup-gate.test.ts` |
| PLATFORM-AC-2 | Métis is running | It is launched a second time | The second launch quits without booting; the first reveals itself and gets only the argv | test `src/main/lifecycle/startup-gate.test.ts` |
| PLATFORM-AC-3 | Settings says launch at login on, the OS item is off | The app boots | The OS item stays off | test `src/main/lifecycle/login-item-reconcile.test.ts` |
| PLATFORM-AC-4 | A meeting is live | The user quits and the overlay never acknowledges | The overlay is asked to flush and the app quits at the 12 s ceiling | test `src/main/lifecycle/app-quit-lifecycle.test.ts` |
| PLATFORM-AC-5 | Context documents and profile are saved | The settings file is read from disk | Neither appears as plaintext | test `src/main/store.test.ts` |
| PLATFORM-AC-6 | The settings file exists but cannot be read | A settings write is attempted | The write fails closed and saved overrides are not erased | test `src/main/settings-persistence.mqa.test.ts` |
| PLATFORM-AC-6b | A legacy V1 settings file and the master-key backend | A settings write is attempted | Its bytes are kept in `settings.json.v1-legacy` and the write succeeds; a different kept copy keeps writes refused | test `src/main/store.test.ts` |
| PLATFORM-AC-7 (Windows) | A DPAPI-wrapped profile opened from a different Windows account | A settings write is attempted | It is refused; key and ciphertext stay byte-intact | test `src/main/windows-keystore-dpapi.test.ts` |
| PLATFORM-AC-8 | A custom, Cloudflare or Dust key is stored | The overlay sends a different base URL | That provider's credential is disconnected | test `src/main/settings/settings-set-guards.test.ts` |
| PLATFORM-AC-9 | Any state | The overlay sends `meetingsFolder` or `licenseServerUrl` | Those keys are dropped; other keys in the patch apply | test `src/main/settings/settings-set-guards.test.ts` |
| PLATFORM-AC-10 | Managed-config locks a key | The user changes that key | The change is dropped | test `src/main/store.test.ts` |
| PLATFORM-AC-11 (Windows) | A standard user planted the machine managed-config | The app reads policy | The file is not trusted | test `src/main/win-security.test.ts` |
| PLATFORM-AC-12 | Packaged build, no SSO config, `allowNoSso` only in the per-user file | A privileged action is requested | It is blocked and the sign-in wall shows | test `src/main/auth.no-sso-packaged.test.ts` |
| PLATFORM-AC-12b | Allowed domain `mantu.com,amaris.com` | A `@amaris.com` account signs in | It is accepted; a `@gmail.com` account is refused | test `src/main/auth-allowed-domains.test.ts` |
| PLATFORM-AC-13 | Managed-config sets `requireAuth: true`, SSO unconfigured | The user is signed out | Privileged actions are refused | test `src/main/auth.test.ts` |
| PLATFORM-AC-14 | Enforcement off | Checked | constant false; example omits the key | drift |
| PLATFORM-AC-15 | A Store (APPX) package or an admin-frozen fleet | The user checks for updates | The release feed is never contacted | test `src/main/updater.test.ts` |
| PLATFORM-AC-16 | The feed's Latest is a draft or prerelease | The user checks or chooses Update now | No update is offered or downloaded | test `src/main/updater.test.ts` |
| PLATFORM-AC-17 | An update is offered during a meeting | The meeting ends | It downloads only once the app is idle | test `src/main/updater.lifecycle.test.ts` |
| PLATFORM-AC-18 | A verified update is ready and a meeting is running | The user chooses Install and relaunch | Nothing relaunches and no install receipt is written | test `src/main/updater.lifecycle.test.ts` |
| PLATFORM-AC-19 | An `egressAllowlist` is set | A request goes to an unlisted host, directly or via redirect | It fails like a dead network before that host is contacted | test `src/main/net/egress-guard.test.ts` |
| PLATFORM-AC-20 | Dictation is running | Focus moves to another app before insertion | Insertion is refused and the draft is kept | test `src/main/features/desktop-contract/dictation-target-guard.test.ts` |
| PLATFORM-AC-21 | A build set the `METIS_SSO_*` triple, no runtime SSO source | SSO config is resolved | The build-time triple is used; env or machine policy override it; Keychain and Settings do not | test `src/main/auth-config.embedded.test.ts` |
| PLATFORM-AC-22 | A build set the `METIS_SSO_*` triple and the process has `ASKTOTO_ALLOW_NO_SSO=1` | SSO config is resolved | The triple is ignored only while the Node inspector is live (the release-harness copy); a shipped seat, inspector off, keeps it | test `src/main/auth-config.embedded.test.ts` |
| PLATFORM-AC-24 | `lean-release.mjs mac <arch> --developer-id` | The plan is built | The secrets check runs first, electron-builder signs with the `CSC_LINK` identity (no ad-hoc, no `mac.identity=null`), and `verify-signing --require-notarized` runs before the installers move; a plain build keeps ad hoc; a missing secret fails the gate | tests `scripts/lib/lean-release-plan.test.ts`, `scripts/check-release-secrets.test.ts` |

| PLATFORM-AC-25 | A Windows installer pipeline run succeeds | Its `windows` artifact is opened | It holds the signed per-user `Metis-Setup-<version>.exe` and the MSI | by hand |
| PLATFORM-AC-26 | Hardware identity was read once in this process | Licence status, activation or Operator ingest asks again | No new process is spawned and the same identity returns | test `src/main/license/device.test.ts` |
| PLATFORM-AC-27 | The first identity read failed or timed out | The identity is asked for again | The read is retried | test `src/main/license/device.test.ts` |
| PLATFORM-AC-28 | No llama runtime is installed, or no sidecar record exists | The app boots | The reaper returns without a process-identity query | test `src/main/infra/process/reaper.test.ts` |
| PLATFORM-AC-29 | The runtime and a sidecar record both exist | The app boots | The reaper reaps as before | test `src/main/infra/process/reaper.test.ts` |
| PLATFORM-AC-30 | A low-end device | Chromium switches are built | Disk cache is 64 MB, media cache 32 MB, and no V8 heap cap is set | test `src/shared/device-budget.test.ts`, `src/main/low-spec-switches.test.ts` |
| PLATFORM-AC-31 | The ontology engine binary exists in CI | The ontology and hindsight tests run | Their results match the JS fallback on the shared fixtures | test `src/main/brain/ontology-engine.test.ts`, `src/main/brain/hindsight-memory.test.ts` |
| PLATFORM-AC-32 | The engine was built once | Any Rust source file under the engine's `src/` changes | The build cache misses and the engine is rebuilt | test `scripts/build-ontology-engine.test.ts` |
| PLATFORM-AC-33 | Redacted files, one over the per-file cap | The diagnostics zip is built | It parses as a standard ZIP (CRC, sizes, UTF-8 names, empty files), refuses unsafe or duplicate names and more than 65535 entries, keeps the newest part of a long log with a truncation note, and fits the size limit | test `src/main/features/export/diagnostics-zip.test.ts` |
| PLATFORM-AC-34 | Logs holding an email, an API-key-shaped string and a transcript JSON key, plus settings.json, a minidump, meetings and .brain files | The zip is built from the bundle | No entry holds any of them and no entry is settings.json, a minidump or a content file | test `src/main/features/export/diagnostics-zip.test.ts` |
| PLATFORM-AC-35 | Email delivery, logs on or off | The ticket is dispatched | The .eml carries `diagnostics-<id>.zip` as base64 `application/zip` and the ticket folder holds it when logs are on, neither when off; the Outlook Web, mailto and copy text name the zip; a zip that cannot be written to the folder does not stop the .eml, which still embeds it | test `src/main/features/feedback/ticket-email-dispatch.test.ts` |
| PLATFORM-AC-36 | Email or save transport, logs on | The user previews, then sends or saves | The preview lists the zip entries with size and redaction count; send hands the same zip to the dispatch and save writes it; logs off or the Operator path add no zip; concurrent previews build once and send reuses the exact previewed report id and zip, even if enrolment changes after the draft began | tests `src/main/ipc/feedback-ipc.test.ts`, `src/renderer/src/features/feedback/ReporterPreview.test.tsx` |
| PLATFORM-AC-37 | A crash report is opened | The form shows | "Include logs" is on, the preview shows the zip and the receipt names it | test `src/renderer/src/features/feedback/ReporterForm.test.tsx` |

## Out of scope

- Provider routing, keys per provider and model choice (Ask area); speech engines and cloud speech consent (Listen area).
- The Operator and Cloudflare proxy (Services area).
- Build, signing and release mechanics (scripts, CI): this spec only states what each installer does for the user.
- The legacy SwiftUI app is removed. `native/` is the helper inside the Electron app.

## Open questions

- **Decided 2026-11-12**: intended: the per-user managed-config can only tighten sign-in (`requireAuth`); loosening (`allowNoSso`) is machine-wide only.
- Windows 10 1809 is an assumed floor (`platform-support.ts`), not checked on older Windows 10 builds.
- `docs/ENTERPRISE-DEPLOY-WINDOWS.md` asks to verify installer lifecycle, rollback and profile preservation on real
  hardware; no automated check covers the installed NSIS/MSI/APPX/dmg behaviour (PLATFORM-FR-22).
- The ontology engine child process should exit after 5 minutes without a request and restart on demand (004 FR-006).
  Deferred until a release packages the engine; today no shipped app runs it (PLATFORM-FR-28).

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-12-09 | PLATFORM-FR-24: Developer ID signing and notarization for the Azure mac-installer lean build | — |
| 2026-12-09 | PLATFORM-FR-22: macOS pkg dropped until a Developer ID Installer certificate exists | — |
| 2026-12-16 | PLATFORM-FR-25..28: identity read once, cheaper boot reaper, low-end cache caps (Windows), CI builds the Rust ontology engine | `004-low-end-windows-perf` |
| 2026-12-17 | PLATFORM-FR-29: reports by email or save carry a redacted diagnostics zip | none |
