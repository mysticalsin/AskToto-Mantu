# Tasks: A friendlier, simpler Métis

Plan: [plan.md](plan.md). Tests first where there is logic.

## Phase 1: Dust sign-in (US1, P1)

- [ ] T001 Test + code: `autoPickDustWorkspace` (policy match, single workspace, else list)
- [ ] T002 Test + code: `use-dust-sign-in` state machine (start, CLI install in background, waiting, auto pick,
      choose, finish, errors, Try again)
- [ ] T003 `DustSignInCard.tsx` (full and compact variants), DESIGN.md tokens only
- [ ] T004 Test + code: default provider `dust` for new profiles; existing profiles unchanged

## Phase 2: Sign in when needed (US1, FR-007)

- [ ] T005 Test + code: `requireProvider` shows the inline card for Dust instead of Settings; "Ask again" re-sends
- [ ] T006 Persistent nudge under the bar uses the compact card for Dust

## Phase 3: First run in 4 steps (US2)

- [ ] T007 Test + code: onboarding scene order `welcome → signin → permissions → place → done`; demo behind a link
- [ ] T008 `signin` scene: Microsoft when configured, then Dust card, Later
- [ ] T009 `permissions` scene: microphone and screen rows plus the pinned consent; skip rules from here

## Phase 4: Bar (US3)

- [ ] T010 Test + code: `MoreMenu` with labelled items; toolbar shows Capture, Listen, More only
- [ ] T011 Plain tooltips; technical live-chip detail to Diagnostics

## Phase 5: Settings (US4)

- [ ] T012 Test + code: tab list Account & AI, Meetings & audio, Appearance, Privacy, About, Advanced; search still
      finds every control
- [ ] T013 Account & AI section; Advanced holds today's technical panels
- [ ] T014 Fix "Settings → Advanced" copy to name a real section

## Phase 6: Contract and verification

- [ ] T015 `DESIGN.md`: onboarding order, bar layout, Settings structure
- [ ] T016 Fold into `specs/onboarding`, `specs/overlay`, `specs/ask`, `specs/services`
- [ ] T017 Typecheck, affected tests, `check:architecture`; build the installer and check on Windows
