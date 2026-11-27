# Métis Onboarding — "An Experience" (VibeIsland-grade)

Tony's brief: rebuild Métis onboarding to feel like Vibe Island's ("this was an experience").
Reference extracted 2026-07-18 from Vibe Island 1.0.42's Localizable.strings + live run.

## Why Vibe Island's onboarding works (the anatomy)

Their flow is a **five-act narrative**, not a settings wizard:

1. **Hero** — one line of identity ("A Dynamic Island for your AI coding tools"), three crisp
   feature bullets, a single CTA ("Get Started"). No form fields on screen one, ever.
2. **Problem story, staged** — escalating lines revealed one at a time with motion:
   "Context switches" → "You have 4 agents running." → "One of them has been waiting for you."
   → "That's 15 hours a week." You *feel* the pain before the pitch.
3. **Solution reveal** — three punchy parallel statements: "Everything. One glance." /
   "Approve without switching." / "Jump to the exact tab."
4. **The magic moment** — "Your Environment": a LIVE scan of the user's real machine, rows
   animating to "detected", closing with "Everything's configured. No action needed." The app
   does the setup work *in front of you*. This is the moment that converts.
5. **Personalization + themed landing** — "Choose your vibe" (mascot/theme pick), launch-at-login,
   then "Ready to land?" → "Welcome aboard" → "Start Vibing". Playful thematic language end-to-end.

## The Métis translation (goddess motif, meeting copilot)

Five scenes, full-window, keyboard/click to advance, ~40s total, skippable at every step.

### Scene 1 — Hero
Constellation animation: the Métis goddess mark draws itself from star-points (SVG stroke
animation over the existing icon). Then:
> **Métis.** The wisdom before the moment.
Three bullets (fade in sequence): "Answers grounded in YOUR meeting" · "Everything on-device —
never uploaded" · "Visible to everyone on the call". CTA: **Begin**.

### Scene 2 — Problem story (staged lines, one at a time, dark screen, large type)
> "You're in the meeting."
> "The question lands on you."
> "You know that you know it."
> "…and the moment passes."
Timing: ~1.2s per line, ease-in, previous lines dim to 40%. This is the emotional core — do not
rush it, do not add UI.

### Scene 3 — Reveal (the turn)
The Métis bar slides up from the bottom (the REAL Bar component, live), a simulated transcript
line appears, a suggestion materializes in the answer panel:
> **Métis sees it coming.**
> "The answer, before you need it." / "In your voice, from your meetings." / "On your device."

### Scene 4 — "Your setup" (the magic moment — live, real checks)
Rows animate from spinner → state, using REAL signals (all already exposed via IPC):
- Apple Silicon acceleration — ✓ detected
- On-device transcription (Parakeet + Whisper) — ✓ bundled, ready
- Local meeting brain — ✓ initialized
- Microphone — request inline (platform-perms) → ✓
- Screen context — request inline → ✓ (or "later" without blocking)
- (cut from v1: calendar connect — revisit once calendar has an onboarding-safe connect flow)
Close: **"Everything's ready. Nothing to configure."** (only show rows that are actually true —
never fake a check.)

### Scene 5 — Personalization + landing
"How will you use Métis?" → mode cards: General / Sales / Recruiting (sets `settings.mode`).
Language pick (existing selector). Then:
> **Ready when you are.** — CTA: **Start listening** (or "Explore first")
Consent line (the existing record-consent copy) sits HERE, as the last gate before finish.

## Implementation notes
- New `src/renderer/src/components/OnboardingExperience.tsx`; replaces the current tour when
  `onboardingDoneAt` is unset. Keep the old component behind a flag for one release.
- Motion: CSS keyframes + transition-delay staging (the app already uses fade-up etc. in
  index.css). No animation libraries — stay dependency-free.
- Scene 3 reuses the real `Bar` + answer-panel components in a sandbox container (no live mic) —
  authenticity beats a mockup.
- Scene 4 / Act 3 wires: `platform-perms` IPC for mic/screen status+request, `asrAssetsStatus` /
  `asrAssetsEnsure` for on-device transcription (progress, never skip, never “models missing in
  this build”), brain-init status. Every row must reflect reality — the honesty rule. Continue
  on this act never waits on the Parakeet + Whisper-floor files: while they are missing it shows
  "still finishing in the background" and stays live; they finish in Settings. Ready’s Get started
  needs only recording consent (`canMarkOnboardingDone` ignores `asrReady`), and Skip setup only
  consent too; while files are missing Ready shows the ASR hint and Retry instead of blocking. `asrBundled` remains a
  resources-manifest probe for Listen, not a setup skip.
- Sign-in (Microsoft/local) stays BEFORE the experience (it gates data), but restyle to match.
- All copy through the i18n path like the rest of the renderer.


## Implementation status (2026-07-18)
Shipped as OnboardingExperience.tsx + OnboardingV2 wrapper (legacy entered at provider step).
Consent is a REQUIRED checkbox gating Start in Scene 5 (per spec; restored after CMO-QA finding #1 —
the Skip path routes through the full legacy flow so it hits legacy slide 1's consent instead).
Calendar row cut from Scene 4. Demo transcript is mode-agnostic with an explicit Example label.

## Implementation status — Act 6 "Ready" + the tail re-point (MQA-283)
The narrative grew a sixth, terminal act closing out the flow the teardown's own canonical order
uses (welcome→demo→config→vibe→license→ready):

```
hero -> problem -> reveal -> appearance -> setup -> personalize -> [license, only if licenseGateEnabled] -> ready -> finish
```

- **Scene 6 — Ready.** A tasteful, Apple-grade closing beat: the Métis mark gets a one-shot conic
  "gleam" sweep plus a handful of one-shot spark motes (`.ready-mark-wrap`/`.ready-spark`,
  `styles.css`) — deliberately NOT Vibe Island's confetti cannon + collectible edition card, and
  fully `prefers-reduced-motion`-safe (the sweep is suppressed outright; the spark keyframes only
  ever touch opacity/transform, so the blanket reduced-motion rule already lands them correctly).
  The active mode is named ("Sales mode" etc.) under the heading, then the honest empty-state line —
  Métis's own equivalent of the teardown's "restart your sessions" last line:
  > "Métis is ready. It starts listening only when you press Listen and tell the room — nothing is
  > captured before that."
  CTA: **Get started** — this is what actually finishes onboarding now (marks `onboardingDone` /
  `onboardingDoneAt`). A second, visually secondary link — "Add your own AI provider — optional,
  never required" — opens Settings' AI tab; it is OPTIONAL and never a gate, because the embedded-
  Cloudflare-default install (`src/main/embedded-cloudflare-key.ts`, MQA-273) already makes a fresh
  install `providerReady` with zero user action.
- **The tail re-point.** The experience used to hand off, after Scene 5, to the LEGACY
  `Onboarding.tsx` component entered at its provider/API-key step (`initialStep={5}`) — forcing a
  config screen for something already configured on every fresh install. That hop is gone: the
  experience now finishes itself at Ready. `OnboardingV2`'s `phase` state dropped its `'provider'`
  member (`'experience' | 'legacy-full'` only); the legacy component is only ever entered now via the
  "Skip the tour" escape hatch, at its own slide 1, consent gate included.
- **Where it lives.** Appearance ("Where should Métis live?") sits right after the demo, then
  Your setup, then personalize. License (when on) still sits after personalize. See
  `docs/design/ONBOARDING-FLOW.md`.
- **Pure flow logic.** Scene hops live in `src/renderer/src/lib/onboarding-flow.ts`
  (`sceneAfterReveal` / `sceneAfterAppearance` / `sceneAfterSetup` / `sceneAfterPersonalize` /
  `sceneAfterLicense`), independently unit-tested in `onboarding-flow.test.ts`.
- **Replay in Settings.** The existing reset-onboarding footer action in `Settings.tsx` was
  relabelled "Replay onboarding" with honest confirm copy ("Replay onboarding from the start? Your
  settings won't change."). It patches `onboardingDone: false` and closes the Settings panel — the
  same gate `App.tsx` checks on every render, so the very next render remounts the six-act experience
  fresh from hero, with no separate replay state machine to keep in sync.

## Meeting audio & screen, end to end (F9)

One flow, three places: onboarding's "Meeting audio & screen" row, Settings, and Listen's start toast and banner all
run `useCaptureRights` (see `src/shared/capture-rights.ts`). Allow raises the real macOS request (a capture probe, never
only a Settings pane); the rights are polled every second for a minute and on every return to the app; a grant that
macOS applies only after a relaunch gets one step, "Reopen now", and onboarding resumes on the same step; System
Settings opens only if macOS still says no (exact pane, with fallback addresses for newer macOS). The row is Ready
only after the two 3 s self-tests pass (a tone through the loopback, one screen frame that is not blank). Windows loopback
needs no grant: the row reads Ready after the tests and the Listen preflight always starts.

Listen asks first (`lib/listen-preflight.ts`): rights not granted means no microphone-only meeting with a red banner;
the start toast says "Meeting audio is off" with one button, "Turn on Meeting audio", and starts Listen by itself once
Ready. A grant during a meeting re-attaches system audio (`listen.recoverSystem`) without a manual restart.

### Why grants disappear after a rebuild, and the fix for QA builds

macOS ties a Screen Recording grant to the app's designated requirement. An ad-hoc signed build's requirement is its
code-directory hash, which changes on every build, so a grant from an earlier build never applies to the next one (the
app can even be missing from the list). A QA build signed with a stable local identity keeps one requirement across
rebuilds, so the grant survives. Opt in for `--qa-identity` builds only:

    METIS_QA_SIGN_IDENTITY="<keychain identity name>" node scripts/lean-release.mjs mac arm64 --qa-identity

Distributable builds never use it and stay ad-hoc or Developer ID signed by their own lanes.
