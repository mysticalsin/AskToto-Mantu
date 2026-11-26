# Feature Specification: Deliver Métis to Mantu Windows PCs through Intune

**Feature Branch**: `ai/test-package` (work stays on the topic branch)
**Created**: 2026-11-12
**Status**: Draft, clarified 2026-11-12 (ready for `/speckit-plan`)
**Areas**: `specs/platform/spec.md` (PLATFORM), `specs/services/spec.md` (SERVICES), `specs/onboarding/spec.md`
**Input**: Owner, 2026-11-12: "package it as .msi or something so we can deliver it to users … gaps like Entra ID
auth?" → delivery channel decided: **Microsoft Intune**.

## Context (today)

- `electron-builder.win.yml` builds a per-user NSIS installer, a portable `.exe` and an APPX; no MSI, no Intune
  package.
- Entra ID sign-in is implemented (MSAL public client, tenant- and domain-locked, `User.Read` + `Calendars.Read`);
  it only needs an app registration and its IDs.
- A machine-wide policy file `%ProgramData%\Métis\managed-config.json` already sets and locks sign-in, providers,
  encryption, retention, egress allowlist, update feed (`updateFeedUrl`) and `disableAutoUpdate`.
- Built-in defaults point at infrastructure Mantu does not own: updates from the original developer's GitHub
  (`mysticalsin/Metis-Releases`), the Operator and the Cloudflare AI proxy on their personal `workers.dev` account.
- No code-signing certificate; no pipeline that builds the Windows package (GitHub workflows do not run in Azure
  DevOps, and the Windows build must run on Windows because main is compiled to V8 bytecode).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - IT installs Métis on a pilot group (Priority: P1)

An Intune administrator uploads one Métis package, assigns it to a pilot group, and every PC in the group gets
Métis installed for all users, with Mantu's policy file in place, without any user action or admin prompt.

**Why this priority**: it is the delivery itself.

**Independent Test**: assign the package to one test device group; after the Intune sync, Métis is in the Start
menu for a standard (non-admin) user and `%ProgramData%\Métis\managed-config.json` exists, owned by administrators.

**Acceptance Scenarios**:

1. **Given** a managed Windows 10/11 x64 PC in the pilot group, **When** Intune installs the package in system
   context, **Then** Métis is installed per machine (Program Files), shows in the Start menu for every user, and
   Intune's detection rule reports it installed.
2. **Given** the install, **When** a standard user opens Métis, **Then** no SmartScreen or "unknown publisher"
   warning is shown.
3. **Given** the package is unassigned or set to Uninstall, **When** Intune runs, **Then** Métis is removed and the
   users' profiles (meetings, brain, settings) are left in place.

---

### User Story 2 - A user signs in with their Mantu account (Priority: P1)

A Mantu employee opens Métis for the first time and signs in with their Microsoft work account; accounts outside the
Mantu tenant or domain are refused.

**Why this priority**: a packaged build without sign-in configuration keeps the sign-in wall up and is unusable.

**Independent Test**: on a pilot PC, sign in with a Mantu account (succeeds) and with a personal Microsoft account
(refused); privileged features are blocked until sign-in.

**Acceptance Scenarios**:

1. **Given** the policy file carries the Entra client ID, tenant ID and domain, **When** a Mantu user signs in,
   **Then** onboarding continues and the agenda can read their calendar without a second consent prompt.
2. **Given** an account from another tenant or domain, **When** it signs in, **Then** it is refused with a clear
   message and the wall stays up.

---

### User Story 3 - IT ships an update (Priority: P2)

IT publishes a new Métis version through Intune; pilot PCs upgrade without losing any user data.

**Why this priority**: every later fix depends on it, but the first install comes first.

**Independent Test**: install version N, create a meeting and settings, deploy N+1 as a supersedence; the meeting,
brain and encrypted settings are intact and readable after the upgrade.

**Acceptance Scenarios**:

1. **Given** version N installed with user data, **When** Intune installs N+1, **Then** N+1 runs and every encrypted
   setting, transcript and brain record from N is readable.
2. **Given** managed updates, **When** Métis runs, **Then** it never downloads or installs an update by itself.

---

### User Story 4 - Only Mantu-owned endpoints (Priority: P1)

Security can confirm that a delivered Métis talks only to Microsoft, the AI providers Mantu allows, and services
Mantu owns.

**Why this priority**: the built-in defaults send enrolment, usage metadata and update checks to infrastructure
owned by a third party.

**Independent Test**: on a pilot PC, capture outbound hosts during first run, sign-in, Ask and Listen; every host is
on the Mantu egress allowlist and none belongs to the original developer's accounts.

**Acceptance Scenarios**:

1. **Given** the delivered build, **When** it starts, **Then** it makes no request to the original developer's GitHub
   or `workers.dev` hosts.
2. **Given** the policy file's `egressAllowlist`, **When** any feature calls a host outside it, **Then** the call is
   blocked.

### Edge Cases

- A user already ran a self-installed per-user Métis: the per-machine install must not break it or lose their data;
  the per-user copy is detected and the user is told how to remove it (or IT removes it).
- PC offline at first sign-in: the wall says sign-in needs a connection; nothing else breaks.
- Policy file missing or unreadable: the app stays behind the sign-in wall (fails closed), as today.
- Not enough disk for the bundled models (~1 GB+ payload): Intune reports the install failed; no half-installed app.
- Corporate TLS inspection: works once the inspecting root CA is in the Windows store (already supported).
- Uninstall during a running session: install/uninstall waits for or closes Métis gracefully.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The build MUST produce a per-machine Windows x64 installer that installs silently in system context
  and a matching silent uninstall, packaged for Intune (Win32 app `.intunewin`) with a documented detection rule.
- **FR-002**: The Intune package MUST place the Mantu `managed-config.json` at `%ProgramData%\Métis\` with
  administrator-only write access.
- **FR-003**: Every executable and installer delivered MUST be Authenticode-signed with a Mantu-owned identity
  through Azure Trusted Signing, and the release gate MUST verify the signer.
- **FR-004**: A delivered build MUST NOT contact the original developer's update repository, Operator or AI proxy;
  every built-in endpoint MUST be Mantu-owned or switched off by default.
- **FR-005**: Updates MUST be delivered by Intune; the app's own updater MUST be off on managed PCs
  (`disableAutoUpdate: true`).
- **FR-006**: Sign-in MUST use a Mantu Entra app registration, locked to the Mantu tenant and domain, requesting only
  the scopes the shipped features use.
- **FR-007**: An upgrade MUST keep every user's encrypted settings, transcripts and brain readable.
- **FR-008**: The Windows package MUST be built, signed and checked by an Azure DevOps pipeline on a Windows agent,
  running the existing release gates (packaged runtime, fuses, launch, ASR, no dev tooling, signing).
- **FR-009**: The AI provider users get by default MUST be decided and configured in the policy file, with no
  per-user key paste needed for the default path.
- **FR-010**: The egress allowlist in the delivered policy MUST cover exactly the hosts the enabled features need.
- **FR-011**: The Operator and the Cloudflare AI proxy MUST be off in the first release: with no Operator configured
  the app MUST make no Operator request (today an empty `operatorUrl` falls back to the developer's host, and Entra
  sign-in enrols through it), and cloud speech, which runs through the Operator, is unavailable (on-device speech
  recognition is used).
- **FR-012**: Users MUST reach Mantu's Dust workspace by signing in to Dust with their Mantu account (Dust's own
  WorkOS login); the policy MUST set `provider: dust`, the Dust base URL and Mantu's workspace.

### Key Entities

- **Release package**: signed installer + `.intunewin` + detection rule + install/uninstall commands, per version.
- **Mantu policy file**: the filled `managed-config.json` delivered with the package.
- **Entra app registration**: public client, redirect `http://localhost`, admin-consented scopes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A pilot PC goes from assigned to "Métis ready to sign in" with zero user or admin interaction.
- **SC-002**: 100% of outbound hosts seen in a first-run capture are on the Mantu allowlist; 0 to third-party
  developer accounts.
- **SC-003**: An N → N+1 upgrade on a PC with existing data loses 0 meetings, settings or brain records.
- **SC-004**: 0 SmartScreen or unknown-publisher prompts on a standard pilot PC.
- **SC-005**: A non-Mantu account is refused 100% of the time.

## Assumptions

- Windows 10 1809+ / Windows 11, x64 only (no ARM64 build for now).
- Per-machine NSIS installer wrapped as an Intune Win32 app; a real `.msi` is not required by Mantu IT (to confirm
  with IT). If it is, electron-builder's `msi` target replaces NSIS with updates still through Intune.
- The policy file ships inside the same Intune package (install script) rather than a separate Intune script.
- Licensing stays compiled off (MQA-068); no licence server is deployed for this feature.
- The macOS build is out of scope for this feature (separate delivery).
- Pilot first (a small device group), then broad rollout after SC-001..005 hold.

## Clarifications

### Session 2026-11-12

- Q: Delivery channel? → A: Microsoft Intune.
- Q: Operator and Cloudflare AI proxy for v1? → A: Off. Métis works with Dust directly (owner: "metis should be able
  to work with dust"; confirmed in code: Dust sign-in is WorkOS device flow and Ask calls `dust.tt` directly, with no
  Operator or proxy in that path).
- Q: Default AI provider? → A: Mantu's Dust workspace.
- Q: Code signing? → A: Azure Trusted Signing.

## Open questions

- Does Mantu IT require a real `.msi`, or is an Intune Win32 app wrapping the signed per-machine `.exe` accepted?
  (Assumed `.exe`; ask IT.)
- Mantu's Dust workspace ID, and whether Dust sign-in can be tied to Entra (SSO) for Mantu accounts (Dust-side
  setting, not Métis code).
