# Tasks: A friendlier, simpler Métis

Plan: [plan.md](plan.md). Tests first where there is logic.

## Phase 1: Dust sign-in (US1, P1)

- [x] T001 Test + code: `autoPickDustWorkspace` (policy match, single workspace, else list)
- [x] T002 Test + code: `use-dust-sign-in` state machine (start, CLI install in background, waiting, auto pick,
      choose, finish, errors, Try again)
- [x] T003 `DustSignInCard.tsx` (full and compact variants), DESIGN.md tokens only
- [x] T004 Test + code: default provider `dust` for new profiles; existing profiles unchanged

## Phase 2: Sign in when needed (US1, FR-007)

- [x] T005 Test + code: `requireProvider` shows the inline card for Dust instead of Settings; "Ask again" re-sends
- [x] T006 Persistent nudge under the bar uses the compact card for Dust

## Phase 3: First run in 4 steps (US2)

- [x] T007 Test + code: onboarding scene order `welcome → signin → permissions → place → done`; demo behind a link
- [x] T008 `signin` scene: Microsoft when configured, then Dust card, Later
- [x] T009 `permissions` scene: microphone and screen rows plus the pinned consent; skip rules from here

## Phase 4: Bar (US3)

- [x] T010 Test + code: `MoreMenu` with labelled items; toolbar shows Capture, Listen, More only
- [x] T011 Plain tooltips; technical live-chip detail to Diagnostics

## Phase 5: Settings (US4)

- [x] T012 Test + code: tab list Account & AI, Meetings & audio, Appearance, Privacy, About, Advanced; search still
      finds every control
- [x] T013 Account & AI section; Advanced holds today's technical panels
- [x] T014 Fix "Settings → Advanced" copy to name a real section

## Phase 6: Contract and verification

- [x] T015 `DESIGN.md`: onboarding order, bar layout, Settings structure
- [x] T016 Fold into `specs/onboarding`, `specs/overlay`, `specs/ask`, `specs/services`
- [x] T017 Typecheck, affected tests, `check:architecture`; build the installer and check on Windows (2026-11-19:
      first-run window 1671x983 centred in a 1920x1080 work area, not topmost, minimizable, in the taskbar; Minimize/
      Quit added after owner feedback; Dust sign-in itself not exercised: needs the owner's account)
