# Onboarding and first run

**Area id**: `ONBOARDING` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/renderer/src/components/OnboardingExperience.tsx` and `Onboarding*.tsx`,
`src/renderer/src/lib/onboarding-*.ts`, `src/renderer/src/lib/permission-ask.ts`,
`src/main/features/onboarding/` (role interview), `src/main/features/walkthrough/`, `src/main/capture-permissions/`,
`src/main/windows/permission-helper-window.ts`, `src/main/index.ts` (exclusive stage, `onboardingExit`) ·
**UI rules**: `resources/metis/DESIGN.md` (Onboarding, Onboarding appearance, After exclusive exit, Transient
pointers), `docs/design/ONBOARDING-FLOW.md`, `docs/ONBOARDING-EXPERIENCE.md`

## Purpose

The first-run tour that introduces Métis, picks where the overlay lives, checks and asks for the permissions it
needs, records the user's recording-consent promise and lands them on the overlay; plus the guided walkthrough
that coaches the owner through a task in another app.

## Who uses it

| Role | Can |
|---|---|
| New user | Go through the tour, grant microphone and screen access, choose placement, layout and mode, finish or skip |
| Returning user | Replay onboarding from Settings |
| IT administrator | Lock placement, layout or screen-ask through managed keys (the tour shows them read-only) |

## Requirements

- **ONBOARDING-FR-1**: Until onboarding is done, the app MUST show the tour on one opaque full-screen stage on the
  current display and nothing else of the overlay.
- **ONBOARDING-FR-2**: The tour MUST run in this order: hero, problem, demo, appearance, setup, personalize, role
  interview (only when signed in), license (only when the license gate is on), Ready.
- **ONBOARDING-FR-3**: The demo MUST drive the real Bar and answer components with scripted example data only, and
  that data MUST never be saved or mixed with real data.
- **ONBOARDING-FR-4**: The appearance step MUST ask placement first (top-center or right-edge), then "Where should
  Métis live?" (Hidden, Island, Bar), with Hidden selected on a fresh install and a saved choice kept on replay.
  Each pick MUST be saved at once and shown in a live preview; managed values MUST be shown read-only and the user
  MUST still be able to continue.
- **ONBOARDING-FR-5**: The setup step MUST show rows for on-device transcription (when the speech package has it),
  private meeting brain, microphone, meeting audio & screen, Métis AI and on-device model, each showing only real
  state (checking, loading with real progress, ready, needed, blocked, restart).
- **ONBOARDING-FR-6**: Showing the setup rows MUST NOT raise any OS prompt. The microphone row's Continue MUST raise
  exactly one microphone prompt; the screen row's Continue MUST open the OS privacy pane and the guided helper
  window, never a prompt (macOS).
- **ONBOARDING-FR-7**: A denied microphone or screen permission MUST NOT re-prompt: the row MUST say the OS will not
  ask again and offer one button to the matching privacy page (macOS: "Open System Settings"; Windows:
  "Open Settings" with the exact click path).
- **ONBOARDING-FR-8**: A grant made in the OS settings MUST show on the row when Métis becomes active again.
- **ONBOARDING-FR-9** (macOS): A screen grant made during this run MUST show "restart" with a Relaunch button, and
  a relaunch while setup is showing MUST resume at setup once.
- **ONBOARDING-FR-10** (Windows): The screen row MUST read ready without a grant, and blocked only when a real
  capture probe was refused.
- **ONBOARDING-FR-11**: Setup's Continue MUST never be blocked by permissions or transcription files; it reads
  "Continue anyway" while permissions still need attention, and unfinished downloads keep running and can be
  retried in Settings.
- **ONBOARDING-FR-12**: Accessibility permission MUST NOT be requested during onboarding (it is read only by the
  walkthrough and computer-control features).
- **ONBOARDING-FR-13**: Provider setup MUST be optional: the Métis AI row reports real provider readiness, and Ready
  offers an optional link to Settings → AI. No API key step blocks the tour.
- **ONBOARDING-FR-14**: Personalize MUST let the user pick a mode and MUST require the "Tell the room" consent
  checkbox ("I'll tell everyone on the call before I record.") before continuing.
- **ONBOARDING-FR-15**: The role interview MUST save every step, so a quit resumes at the same question with the
  same answers, and its answers MUST be stored sealed.
- **ONBOARDING-FR-16**: Only Ready's Get started (with consent) MUST mark onboarding done; it MUST save
  `onboardingDone` and consent durably before leaving the stage, and a failed save MUST keep Ready open for retry.
- **ONBOARDING-FR-17**: From personalize, interview or license, and only once consent is ticked, a "Skip setup"
  control MUST offer a sheet whose default (and Escape) is "Keep going"; confirming MUST abort a pending mic
  request, discard an unfinished interview, stop onboarding audio, then save and exit. Downloads and the appearance
  choice MUST be kept.
- **ONBOARDING-FR-18**: When onboarding finishes, the stage MUST close and the overlay MUST park in the chosen layout
  and placement; onboarding music MUST stop and stay stopped.
- **ONBOARDING-FR-19**: The tour MUST play quiet background music and portal sounds with a mute control; reduced
  motion MUST drop animation and video but MUST NOT mute.
- **ONBOARDING-FR-20**: Settings MUST offer "Replay onboarding", which restarts the tour from the hero without
  changing other settings, and is unavailable while a meeting is being listened to.
- **ONBOARDING-FR-21**: The walkthrough MUST be off unless its feature switch is on, MUST refuse to start during a
  meeting, without an owner window, or while another walkthrough is live, and MUST say plainly when it has no plan.
- **ONBOARDING-FR-22**: A walkthrough step MUST advance only when a fresh observation of the screen verifies it;
  screen text MUST never become an instruction; the walkthrough MUST stop honestly at 15 steps and MUST only guide,
  never act for the owner.
- **ONBOARDING-FR-23**: The walkthrough MUST pause on screen lock, when a meeting starts, or when another app holds
  focus too long, and MUST NOT resume into a meeting.
- **ONBOARDING-FR-24** (feature 003, 2026-11-19): First run MUST be Welcome, Sign in, Your setup (microphone,
  screen and the "Tell the room" consent, which gates its Continue), Where Métis sits, then Done (license between the
  last two only when enabled). The story and demo MUST stay reachable from Welcome's "Show me what Métis does" and
  rejoin at Sign in. Personalize and the role interview are not steps. Skip setup is offered from Where Métis sits.
- **ONBOARDING-FR-25** (feature 003): Sign in MUST show Microsoft sign-in first when the organisation configured it,
  then the one-button Dust sign-in (no terminal; the CLI installs in the background and never blocks it), and MUST
  let the user continue with "Set up later".

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| ONBOARDING-AC-1 | Demo scene | User presses Continue | Appearance shows, then setup, then personalize | test `resources/metis/src/renderer/src/lib/onboarding-flow.test.ts` |
| ONBOARDING-AC-2 | Personalize, signed in | User continues | Role interview shows; signed out goes to license or Ready | test `resources/metis/src/renderer/src/lib/onboarding-flow.test.ts` |
| ONBOARDING-AC-3 | Fresh install | Appearance step opens | Hidden is selected; a saved Island or Bar stays selected | test `resources/metis/src/renderer/src/lib/onboarding-appearance.test.ts` |
| ONBOARDING-AC-4 | Appearance step | User picks Bar | `overlayLayout: bar` and `autoHideOverlay: false` are saved at once; finish never rewrites them | test `resources/metis/src/renderer/src/lib/onboarding-appearance.test.ts` |
| ONBOARDING-AC-5 | Setup, nothing asked yet | Rows show | No OS prompt; each permission row has one Continue and no Allow | test `resources/metis/src/renderer/src/components/OnboardingPermissionRows.browser.test.ts` |
| ONBOARDING-AC-6 | Setup | User presses the microphone Continue | Exactly one prompt, for the microphone | test `resources/metis/src/renderer/src/components/OnboardingPermissionRows.browser.test.ts` |
| ONBOARDING-AC-7 | Setup (macOS) | User presses the screen Continue | The Screen Recording pane opens; no prompt | test `resources/metis/src/renderer/src/components/OnboardingPermissionRows.browser.test.ts` |
| ONBOARDING-AC-8 | Mic and screen denied (macOS) | Rows show | "macOS won't ask again" and Open System Settings; no Continue | test `resources/metis/src/renderer/src/components/OnboardingPermissionRows.browser.test.ts` |
| ONBOARDING-AC-9 | Mic and screen denied (Windows) | User grants in Settings and returns | Rows refresh and their buttons go away | test `resources/metis/src/renderer/src/components/OnboardingPermissionRows.browser.test.ts` |
| ONBOARDING-AC-10 | Windows, no capture probe refused | Screen row shows | Row is ready ("available") | test `resources/metis/src/renderer/src/components/OnboardingExperience.screen-row.test.ts` |
| ONBOARDING-AC-11 | macOS, setup showing | Métis relaunches | Setup resumes once; a normal relaunch starts from the hero | test `resources/metis/src/renderer/src/components/OnboardingExperience.screen-row.test.ts` |
| ONBOARDING-AC-12 | Ready, consent not ticked | Finish is attempted | Onboarding is not marked done; with consent it is, even if transcription is not ready | test `resources/metis/src/renderer/src/lib/onboarding-flow.test.ts` |
| ONBOARDING-AC-13 | Setup or earlier, or no consent | Skip is requested | Refused, nothing touched | test `resources/metis/src/renderer/src/lib/onboarding-skip.test.ts` |
| ONBOARDING-AC-14 | Personalize with consent | User confirms Skip setup | Mic aborted, interview discarded, audio silenced, then saved and exited, in that order | test `resources/metis/src/renderer/src/lib/onboarding-skip.test.ts` |
| ONBOARDING-AC-15 | Interview at step 2 | App restarts | Interview loads at step 2 with the same answers; nothing readable on disk | test `resources/metis/src/main/features/onboarding/interview-service.test.ts` |
| ONBOARDING-AC-16 | Onboarding finished | Stage closes | Overlay parks in the chosen layout; no music keeps playing | by hand |
| ONBOARDING-AC-17 | Settings | User confirms Replay onboarding | `onboardingDone` is set false and the tour restarts | test `resources/metis/src/renderer/src/components/OnboardingExperience.mqa283.test.ts` |
| ONBOARDING-AC-18 | A meeting is live | Walkthrough start is requested | Refused with status "meeting" | test `resources/metis/src/main/features/walkthrough/walkthrough-runtime.test.ts` |
| ONBOARDING-AC-19 | A 20-step plan | 15 steps are verified | Walkthrough stops with reason "budget" and says 15 | test `resources/metis/src/main/features/walkthrough/walkthrough-engine.test.ts` |
| ONBOARDING-AC-20 | Fresh profile | Welcome → Next | Sign in, then Your setup, then Where Métis sits, then Done | test `resources/metis/src/renderer/src/lib/onboarding-flow.test.ts` |
| ONBOARDING-AC-21 | Your setup, consent not ticked | Continue | Disabled | test `resources/metis/src/renderer/src/components/OnboardingExperience.mqa283.test.ts` (source), by hand |
| ONBOARDING-AC-22 | Org configured Microsoft sign-in, signed out | Sign in step | Microsoft first; Dust waits for it | test `resources/metis/src/renderer/src/components/onboarding-sign-in-scene.test.ts` |

## Out of scope

- The overlay's rest, reveal and park behaviour after onboarding (OVERLAY).
- Sign-in, licensing and provider configuration themselves (their own areas); this area only links to them.
- Listen, transcription models and their downloads (onboarding shows their status only).

## Open questions

- **Decided 2026-11-12**: the walkthrough stays in this area as a preview until it ships.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Owner decisions recorded; comment/doc gaps fixed | — |
| 2026-11-19 | Four-step first run with a Sign in step (FR-24, FR-25; FR-14 consent now on Your setup) | `003-friendly-app/` |
