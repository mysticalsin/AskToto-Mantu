# Métis 1.2.0 — Physical End-to-End QA Report

Built app under test: `out/main/index.js` (real bytecode-loader build, `bytecode-loader.cjs` + `index.jsc`), launched via `node_modules/electron/dist/Electron.app/Contents/MacOS/Electron` with an isolated `--user-data-dir` (`/tmp/metis-phys-final-udd`, plus its `-dev` suffix per `app.setPath` behavior in `src/main/index.ts`).

Driver script: `.forge/qa-phys-final.mjs` (left in place — throwaway, observation-only, no product code touched). Run with plain `node .forge/qa-phys-final.mjs`, four full passes total while iterating the driver itself (each pass launched/closed/cleaned Electron under the shared coordinator lock; no concurrent instance was ever running — verified via `ps aux | grep -i electron` before start).

Overall: **21 of 21 automated checks PASS.** No product bugs found. Two environment-driven observation limits (both anticipated by the task brief, not defects) are called out below.

## 1. Onboarding (fresh isolated profile)

| Check | Result | Evidence |
|---|---|---|
| Five-act flow renders (hero → reveal → setup → mode/consent → main app) | PASS | `01-onboarding-hero.png`, `02-onboarding-start-disabled.png`, `03-onboarding-start-enabled.png` |
| Hero copy plain — no em-dash (`—`) anywhere in onboarding text | PASS | scanned `document.body.innerText` at hero, reveal, and setup scenes; zero `—` matches |
| No literal phrase "wisdom before the moment" | PASS | zero matches, all scenes |
| Consent checkbox required — Start disabled until ticked | **PASS** | `startDisabledBeforeConsent: true` (checked `isEnabled()` before ticking), `startEnabledAfterConsent: true` (checked again after `.check()`); visually confirmed in `02` (greyed Start) vs `03` (solid purple Start) |
| Flow completes to reach main app | PASS | Settings bar (`[aria-label="Settings"]`) present after the flow finished |

Onboarding hero copy observed: "Métis. Your on-device meeting copilot." / "Answers grounded in your own meeting" / "Runs on your device. Nothing is uploaded." / "Recording always asks first, so you stay in control." — clean, no AI-slop phrasing, no em-dashes (the "on-device" hyphen is a normal compound-word hyphen, not an em-dash).

## 2. Settings

| Check | Result | Evidence |
|---|---|---|
| a. Modes & Display: all built-in modes visible in text (General, Interview, Recruiting, Sales, Negotiation, Presentation, **Meeting**) | PASS | `modesAllLabelsPresent: true`, `modesMissingLabels: []`; `04-settings-modes.png` shows the MEETINGS group with "Meeting" present |
| a. Mode list has no separate inner `overflow-y:auto` scrollbar (only the outer `main.cl-content` scrolls) | PASS | `modesInnerListScrollCapped: false` |
| b. Audio tab: Desk Tap Control card present | PASS | `05-settings-audio.png` |
| b. Enable control present | PASS | "Enable tap control" toggle (`role="switch"`) found and clickable |
| b. Calibrate control present | PASS | Calibrate only renders once tap control is enabled (`TapCalibration.tsx`); toggled it on and confirmed "Calibrate" text appears — `05b-settings-audio-tap-enabled.png` |
| c. Privacy tab: screen-access copy says "Métis", never "AskToto" | PASS | `privacySaysMetisNotAsktoto: true` across all visible Privacy text |
| d. Em-dash / AI-slop scan (Onboarding + Audio + Privacy text) | PASS, clean | zero `—` characters found; no suspicious AI-slop phrasing noticed |
| e. Settings bar + Intelligence tab screenshot for manual "M" mark centering review | Captured | `07-settings-intelligence-bar.png` — **needs human eyeball confirmation**, not programmatically assertable. On inspection the mark looks reasonably centered inside its rounded-square button, but a human should make the final call. |

## 3. Screen auth flow

The Privacy tab's Permissions section (`PermissionsSection` in `Settings.tsx`) renders a "why" note for each permission **unconditionally** (regardless of grant state) — e.g. "Needed so Métis can answer questions about your screen and capture system audio. Grant in System Settings → Privacy & Security → Screen Recording." A deep-link fix button ("Open ... Settings") only renders additionally when the permission's status is `denied` (confirmed by reading the component's `showFix = denied || ...` logic).

**Observed in this environment:** both Microphone and Screen/system-audio permissions were already `granted` — confirmed both via UI (`08-screen-auth-state.png` shows green "Granted" dots/pills) and programmatically via `window.toto.getPermissions()` → `{"microphone":"granted","screenRecording":"granted"}`. This is a leftover grant from prior QA/dev sessions sharing this machine's unsigned dev Electron bundle identity (TCC grants key off bundle ID, not per-run user-data-dir), not something this driver could reset (`tccutil`/`TCC.db` are SIP-protected and inaccessible from this sandbox).

**Consequence:** the "denied" branch of the UI (why-line + grant button, in both the onboarding setup scene and the Settings > Privacy row) could not be visually exercised in this run — only the "granted" branch was observable. Per the task brief this is an explicit, anticipated, known limitation of this environment, **not a product bug**. The why-line text and deep-link button code paths were verified to exist and be correctly gated by reading `OnboardingExperience.tsx` (lines 281–294) and `Settings.tsx` (lines 5998–6060) directly. No attempt was made to click the deep-link (per instructions, since it would open real macOS System Settings outside Electron's control).

## 4. Updater / stability

| Check | Result |
|---|---|
| App runs the full session without crashing | PASS |
| Uncaught page errors | **0** |
| Console messages (entire session) | **1** — `[whisper] engine: wasm` (info-level, routine startup log, not a warning or error) |
| App still responsive at end of run (`document.readyState === 'complete'`) | PASS |

Updater itself was not triggerable (no real update artifact available), as expected — only crash-free operation and console/error hygiene were verified, per the task scope.

## Anomalies (most severe first)

1. **Worth an engineer's confirmation (not confirmed as a bug):** the Intelligence tab, opened from a completely fresh onboarding run against a brand-new isolated `--user-data-dir`, showed "16 indexed meetings" and a populated meeting history list ("Locked — 6555e39f0910", "Locked — general meeting" ×3+, dated Jul 15–18). A fresh profile showing real historical meeting data suggests Mantu Intelligence indexing is **not scoped to the Electron user-data-dir / profile** — it likely reads from a machine-global index path. This may be entirely intentional (single-tenant-per-machine design, same brain regardless of which Electron profile is active), but it was unexpected enough during a "fresh install" QA pass that it's worth a deliberate look, since it means a fresh/new-user onboarding on a machine that has prior Métis usage will surface the previous user's meeting data (row-level "Locked" badges suggest some gating already exists, so this may be handled — just flagging the observation).
2. Screen Recording/Microphone TCC permissions were already granted in this environment (see section 3) — expected limitation, documented above, not a defect.
3. Minor: the Modes & Display list also includes a "Support" mode not in the required label set for this pass — extra content, not a problem.

## Screenshots

All in `PHYS-FINAL-SHOTS/` (relative to repo root):
- `01-onboarding-hero.png`
- `02-onboarding-start-disabled.png`
- `03-onboarding-start-enabled.png`
- `04-settings-modes.png`
- `05-settings-audio.png`
- `05b-settings-audio-tap-enabled.png` (extra — Calibrate control revealed)
- `06-settings-privacy.png`
- `07-settings-intelligence-bar.png`
- `08-screen-auth-state.png`

## Driver script

`.forge/qa-phys-final.mjs` — left in the repo (untracked, throwaway). No files under `src/`, `out/`, or any product code were modified. The shared coordinator lock (`/Users/tony/AI-Brain-build/.metis-ui-lock`) was acquired before the first run and released after the final run; no other Electron process was ever observed running during this session. All isolated user-data-dir paths (`/tmp/metis-phys-final-udd` and `-dev` suffix) were cleaned before and after every run.
