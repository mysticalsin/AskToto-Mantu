# Implementation Plan: A friendlier, simpler Métis

**Branch**: `ai/friendly-app` | **Date**: 2026-11-19 | **Spec**: [spec.md](spec.md) (approved by the owner 2026-11-19)

## Summary

Reuse what exists; change what the user sees. The native Dust device flow (`main/dust-oauth.ts` and the
`dustLoginBegin/Poll/PickWorkspace` IPC) stays as is: one renderer hook and card drive it from first run, from the
Ask path and from Settings. The onboarding stage, the bar toolbar and the Settings tab list are re-arranged around
existing components; technical panels move, they are not rewritten or deleted.

## Technical context

Electron 43 main/preload/renderer, React 18, Tailwind 4, vitest. UI contract `DESIGN.md` (gate, constitution VII).
No new IPC for sign-in; no new stored secret; no new outbound host (Dust and npm are already in
`docs/NETWORK-EGRESS.md`).

## Constitution check

| Rule | How it holds |
|---|---|
| I. Main is the trust boundary | Sign-in stays in main; the device code and tokens never reach the renderer (unchanged handlers) |
| IV. Private data | No new destination; the CLI download already exists |
| V. Security controls | Consent before listening kept in first run; content protection default unchanged |
| VII. One UI | `DESIGN.md` updated in the same change for onboarding order, bar and Settings structure |
| VIII. Gates | Typecheck, affected tests, `check:architecture`; new behaviour gets tests first |

## Design

### 1. Dust sign-in, one hook for every surface (US1, FR-002..007)

- `features/dust-signin/use-dust-sign-in.ts`: state machine `idle → starting → waiting → choosing → finishing →
  done | error` over the existing IPC, polling with the existing `useDustOAuthPolling`.
  - Start: `dustLoginBegin` (main opens the browser). The CLI install (`dustInstallCli`) is fired in the background
    and its result ignored for sign-in (FR-004).
  - Workspaces: pure `autoPickDustWorkspace(workspaces, policyWorkspaceId)` returns the one to use (policy match,
    else the only one) or null to show the list (FR-005).
  - Finish: `dustLoginPickWorkspace`, then `patch({ provider: 'dust' })` unless the provider is locked by policy.
- `features/dust-signin/DustSignInCard.tsx`: the card (button, code, waiting status, workspace list, errors with
  Try again), used by first run, the Ask path and Settings → Account & AI.
- Default provider for new profiles: `dust` (`BaseSettingsSchema` + `DEFAULT_SETTINGS`, FR-006); existing stored
  settings keep their value because the default only fills a missing key.

### 2. Sign-in when needed (FR-007)

- `App.tsx` `requireProvider`: when the provider is Dust and not ready (and not blocked by org policy), it opens the
  inline sign-in card in the answer area instead of Settings and remembers the question; after `done`, "Ask again"
  re-sends it.
- The persistent nudge under the bar (`ApiKeyPrompt`) becomes the compact sign-in card for Dust.
- Main's "reconnect Dust" error text in an answer maps to the same card.

### 3. First run in 4 steps (US2, FR-001)

- `OnboardingExperience.tsx` scene list becomes `welcome → signin → permissions → place → done`; `hero` keeps its
  scene with a "Show me what Métis does" link that plays the existing demo scene and returns.
- `signin`: Microsoft (existing SSO action, when configured) then `DustSignInCard`, plus Later.
- `permissions`: the existing setup rows (microphone, screen) and the "Tell the room" consent (pinned copy), moved
  from personalize; mode picking is dropped from first run (default General, changeable from More).
- `place`: the existing appearance picker. `done`: the existing ready/finish path (FR-16 unchanged).
- Skip rules (ONBOARDING-FR-17) apply from `permissions` once consent is ticked.

### 4. Bar: 3 tools + More (US3, FR-008/009)

- `Bar.tsx` toolbar keeps Capture and Listen; Spotlight Ref, Mode, Deep thinking and the screen-share eye move into a
  new `MoreMenu` popover (reusing `ModePicker` for the Mode submenu), plus History, Today's agenda and Settings.
- In-flow reserved slots and `BAR_WIDTH` 880 stay (DESIGN.md ship blocker). Listening row unchanged.
- Tooltips/chips in plain words; the live chip's technical tooltip moves to Diagnostics.

### 5. Settings: everyday sections + Advanced (US4, FR-010/011)

- `SettingsRoot.tsx` `TABS`: Account & AI, Meetings & audio, Appearance, Privacy, About, Advanced.
- Account & AI: Microsoft status, Dust card (sign in/out, agent by name), language, on-device fallback toggle.
- Advanced: today's AI section (`AiSection`), technical Speech rows, Brain, Calendar org IDs, Operator reporting,
  diagnostics, developer toggles, each in a collapsible group; search keywords keep pointing to them.

## Order of work

1 (sign-in hook, card, default) → 2 (Ask path) → 3 (first run) → 4 (bar) → 5 (Settings) → DESIGN.md and area specs →
build and check on Windows. Each step is committed on its own.

## Risks

- Contract tests pin current layout and copy (Settings polish, onboarding flow, bar slots); they are updated to the
  new contract in the same commit, never deleted.
- `App.tsx`, `SettingsRoot.tsx`, `OnboardingExperience.tsx` are near their FF-04 line caps: new code goes in new
  modules; any rise is a reviewed baseline edit.
- macOS cannot be checked on this machine; stated in the report.
