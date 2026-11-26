# Feature Specification: A friendlier, simpler Métis

**Feature Branch**: `ai/friendly-app`
**Created**: 2026-11-19
**Status**: Approved 2026-11-19; built on `ai/friendly-app` (plan, tasks); folded into the area specs
**Areas**: `specs/onboarding/spec.md` (ONBOARDING), `specs/overlay/spec.md` (OVERLAY), `specs/ask/spec.md` (ASK),
`specs/services/spec.md` (SERVICES); UI contract `resources/metis/DESIGN.md`
**Input**: Owner, 2026-11-19: "create a much more friendly human app, with simpler menu and stuff, even auth in dust
through the cli I guess, It should ask to auth?"

## Owner decisions (2026-11-19)

| Question | Decision |
|---|---|
| When to ask for Dust sign-in | At first run **and** whenever an answer needs Dust and the user is signed out |
| Settings | **Simple + Advanced**: about 5 everyday sections in plain words; everything technical behind one "Advanced" section, still available |
| Bar | **3 main tools + More**: Ask box, Listen, Capture screen; everything else in a labelled "More" menu |
| First run | **Short, 4 steps**: Welcome → Sign in → Allow microphone and screen → Where Métis sits → Done |

## Context (today)

- Dust sign-in exists but is hidden: Settings → AI → "Dust CLI · Your agents" installs `@dust-tt/dust-cli`, then
  runs the WorkOS device flow (`dust-oauth.ts`: browser page plus a code), then asks for a workspace and agents. The
  onboarding helper `connectDust` (`lib/onboarding-completion.ts`) is written but never called.
- The default provider is `cloudflare` (`shared/ipc.ts`), so an unmanaged install shows "Add your Cloudflare · AI
  Gateway endpoint URL" instead of a Dust prompt; only the Intune policy sets `provider: dust`.
- Settings has 9 tabs; the AI tab alone has about 10 sections (CLI integrations, Dust, Anthropic, Local AI, routing,
  other providers, Cloudflare gateway, more models, thinking mode). Speech has about 20 controls, some marked
  "development". A provider error says "Open Settings → Advanced", but no tab is called Advanced.
- The bar shows 6 icon tools (Capture, Spotlight Ref, Mode grid with 9 modes, Deep thinking, screen-share eye,
  Listen) plus History, orb and chevron; Agenda is reachable only from the tray.
- First run is up to 9 steps: hero video, story, scripted demo, appearance, setup check, personalize (mode + "Tell
  the room" consent), team interview, license (off), ready. Order is fixed in `DESIGN.md`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Métis asks me to sign in to Dust, once, in plain words (Priority: P1)

A Mantu user sets up Métis and is asked to sign in to Dust as part of setup. One button opens Dust's sign-in page in
their browser; they confirm the code shown in Métis, and Métis is connected. Later, if the session lapses, asking a
question shows the same one-button sign-in instead of an error pointing at Settings.

**Why this priority**: without Dust, Ask, summaries and Spotlight Ref do not work, and today nothing tells the user.

**Independent Test**: on a fresh throwaway profile, complete first run with a Dust account: Ask answers through Dust
without opening Settings. Then sign out of Dust and ask a question: a sign-in card appears; after signing in, the
same question can be asked again and is answered.

**Acceptance Scenarios**:

1. **Given** first run, **When** the user reaches Sign in, **Then** a "Sign in to Dust" button is shown with one
   sentence on why, and a "Later" link.
2. **Given** the user presses Sign in to Dust, **When** Métis starts the sign-in, **Then** Dust's page opens in the
   default browser and Métis shows the code to confirm and a "Waiting for you to finish in your browser" status; no
   terminal window opens.
3. **Given** the browser sign-in finishes and the account has exactly one workspace (or the IT policy names one),
   **When** Métis completes the sign-in, **Then** that workspace and its default agent are used without another
   question, and the step shows "Signed in as <name>".
4. **Given** the account has several workspaces and no policy, **When** the sign-in finishes, **Then** Métis lists
   them by name and the user picks one.
5. **Given** Dust is not connected (skipped at first run, signed out or the session expired beyond refresh),
   **When** the user asks something that needs Dust, **Then** the answer area shows a "Sign in to Dust" card with the
   same one-button flow, and after success the question can be sent again with one click.
6. **Given** the Dust CLI download fails, **When** the user signs in, **Then** sign-in still completes (the native
   flow does not need the CLI); only features that need the CLI (Spotlight Ref) show a quiet "Not available yet"
   status with a Retry action.

---

### User Story 2 - First run takes a minute, not a tour (Priority: P1)

A new user goes through 4 short steps and lands on a working bar: Welcome, Sign in, Allow microphone and screen
(with the "Tell the room" consent), Where Métis sits, then Done.

**Why this priority**: a long first run is the first thing a user sees, and the owner found it blocking.

**Independent Test**: on a fresh profile, count the screens from launch to the bar: 4 steps plus Done; consent is
recorded; the scripted demo is reachable from a "Show me what Métis does" link and is never required.

**Acceptance Scenarios**:

1. **Given** a fresh profile, **When** Métis starts, **Then** the steps are, in order: Welcome, Sign in, Allow
   microphone and screen, Where Métis sits, Done.
2. **Given** Sign in, **When** the org has Microsoft sign-in configured, **Then** Microsoft sign-in comes first and
   Dust second on the same step; without it, only Dust is shown.
3. **Given** Allow microphone and screen, **When** the user has not ticked "I'll tell the room when Métis is
   listening", **Then** they cannot continue (ONBOARDING-FR-14 keeps holding, with the pinned copy).
4. **Given** Done, **When** the user presses "Start using Métis", **Then** onboarding is saved as done (ONBOARDING-FR-16
   unchanged) and the bar appears.
5. **Given** Windows, **When** any first-run step is shown, **Then** it is an ordinary window that can be minimized
   and switched away from (owner decision 2026-11-18 unchanged).

---

### User Story 3 - A bar I understand at a glance (Priority: P2)

The bar shows the Ask box, Listen and Capture screen. Everything else is in a "More" menu with plain labels.

**Why this priority**: daily use; fewer icons to decode.

**Independent Test**: idle bar shows exactly Ask box, Capture screen, Listen, More, orb and chevron; every former
tool is reachable from More in at most 2 clicks.

**Acceptance Scenarios**:

1. **Given** the idle bar, **When** it is shown, **Then** it has the Ask box, Capture screen, Listen, More, orb and
   chevron, with no other icon tools.
2. **Given** More is opened, **When** it is shown, **Then** it lists, with a text label each: Mode (current mode
   shown), Deep thinking (on/off), Spotlight Ref, Show in screen share (on/off), History, Today's agenda, Settings.
3. **Given** a meeting is live, **When** the bar is shown, **Then** the listening controls stay as today (timer,
   Pause, Stop, Transcript) and the 4 quick actions stay under the bar.
4. **Given** any bar item, **When** hovered, **Then** its tooltip is plain words (no sample rates, engine names or
   codes; those move to Settings → Advanced → Diagnostics).

---

### User Story 4 - Settings in plain words, technical things tucked away (Priority: P2)

Settings opens on about 5 everyday sections. Everything technical is still there under one "Advanced" section.

**Why this priority**: today the AI tab alone has 10 technical sections; most users need 3 controls.

**Independent Test**: every current setting is reachable (by search or browsing) and none is lost; the everyday
sections contain no API key, endpoint, model ID, gateway, CLI, MCP or Operator field.

**Acceptance Scenarios**:

1. **Given** Settings opens, **When** it is shown, **Then** the sections are: Account & AI, Meetings & audio,
   Appearance, Privacy, About, and Advanced last.
2. **Given** Account & AI, **When** shown, **Then** it has: Microsoft account status, Dust status with Sign in /
   Sign out, Dust agent picker (by name), Language, and "Use on-device AI when Dust is unavailable".
3. **Given** Advanced, **When** opened, **Then** it holds every technical control from today (CLI integrations,
   other providers and keys, Cloudflare gateway, routing, Local AI tuning, ASR models, Brain consolidation, MCP and
   integrations, Operator reporting, diagnostics, developer toggles), grouped as today.
4. **Given** a setting locked by IT policy, **When** shown, **Then** it keeps today's managed lock behaviour.
5. **Given** any provider error that pointed at "Settings → Advanced", **When** shown, **Then** it names a section
   that exists, or offers the inline Sign in to Dust action.

### Edge Cases

- No network at first run: Sign in shows "Can't reach Dust right now" with Try again and Later; first run can finish.
- The user closes the browser without finishing: the code expires (server-given time); the step offers Try again.
- Dust account with no access to the policy's workspace: one sentence error, sign out, and "Use another account".
- Admin policy sets another provider (Anthropic, local): no Dust step and no Dust card; Account & AI shows that
  provider's status, locked.
- Existing users (onboarding already done): nothing is replayed; the new bar and Settings apply; if Dust is not
  connected, they meet the sign-in card on their next Ask.
- macOS: same steps and bar; the Windows-only window behaviour of feature 2026-11-18 is unchanged.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: First run MUST be, in order: Welcome, Sign in, Allow microphone and screen (with the "Tell the room"
  consent), Where Métis sits, Done. The story, scripted demo and team interview MUST NOT be required steps; the demo
  MUST stay reachable from a "Show me what Métis does" link on Welcome.
- **FR-002**: Sign in MUST offer Dust sign-in (and Microsoft first when configured) with a "Later" option; skipping
  MUST NOT block finishing first run.
- **FR-003**: Dust sign-in MUST use the native device flow (`dust-oauth.ts`): one button opens Dust's page in the
  default browser, Métis shows the code and a waiting status, and no terminal is shown.
- **FR-004**: The Dust CLI install MUST run in the background and its failure MUST NOT fail sign-in; features that
  need the CLI MUST show a quiet status with Retry.
- **FR-005**: After sign-in, Métis MUST choose the workspace automatically when the policy names one or the account
  has exactly one, and its default agent; otherwise it MUST list workspaces by name.
- **FR-006**: The default provider for a new profile MUST be Dust (existing profiles keep their choice; IT policy
  still wins).
- **FR-007**: When an Ask, summary or Spotlight Ref needs Dust and Dust is not connected or its session cannot be
  refreshed, the answer area MUST show an inline "Sign in to Dust" card running FR-003, then allow resending the same
  question with one click.
- **FR-008**: The idle bar MUST show only the Ask box, Capture screen, Listen, More, orb and chevron (plus the locked M
  logo, which DESIGN.md keeps and which opens Settings); More MUST hold
  Mode, Deep thinking, Spotlight Ref, Show in screen share, History, Today's agenda and Settings, each labelled.
- **FR-009**: Bar tooltips and status chips MUST use plain words; technical detail moves to Advanced → Diagnostics.
- **FR-010**: Settings MUST open on Account & AI, Meetings & audio, Appearance, Privacy, About, plus Advanced; no
  everyday section may contain an API key, endpoint, model ID, gateway, CLI, MCP or Operator field.
- **FR-011**: Every setting available today MUST remain reachable (Advanced or an everyday section) and findable by
  Settings search; managed (policy-locked) behaviour MUST be unchanged.
- **FR-012**: `DESIGN.md` MUST be updated in the same change for the new onboarding order, bar layout and Settings
  structure (constitution VII); existing rules (tokens, motion, copy, CTA sizes, no em dashes) still apply.
- **FR-013**: Security controls MUST be unchanged: IPC sender validation, the device code never reaching the
  renderer, tokens never reaching the renderer, consent before listening, content protection default.

### Key Entities

- **Dust connection**: signed in / signed out / expired; workspace (id, name); default agent; origin (oauth, cli,
  key). Existing `dustSessionOrigin`, `dustWorkspaceId`, agent settings; no new stored secret.
- **Settings section map**: which existing control lives in which new section (planning artefact, not stored).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A new user goes from launch to a Dust answer in under 3 minutes without opening Settings.
- **SC-002**: First run has 4 steps plus Done (today up to 9).
- **SC-003**: The idle bar shows 3 tools plus More (today 6 tools plus History).
- **SC-004**: Everyday Settings sections contain 0 technical fields; 100 % of today's settings remain reachable.
- **SC-005**: A signed-out Ask leads to a successful sign-in and answer with no visit to Settings.

## Assumptions

- Mantu users use Dust (owner decision 2026-11-12); other providers stay available under Advanced.
- The native Dust device flow keeps working with Dust's public WorkOS client, as today.
- The scripted demo, story and interview code stay in the app (reachable or dormant), not deleted, so they can return.
- Spotlight Ref keeps needing the Dust CLI (`dust chat`); everything else uses the REST client.
- Both platforms ship the same UI; checks on macOS are not possible on this machine and will be stated as such.
