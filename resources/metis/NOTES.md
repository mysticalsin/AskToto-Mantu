# Loop 13 notes

Base: `6d29b90c727205e3b1d06733c0c4760805833daa` (loop 12). `ALLOW_TEMP_SSO_SKIP` is false for release. `applyTemporarySsoSkip` refuses with "Sign in with your Mantu account." A customer installer guard exits 0. The guard still exits 1 if the flag is turned back on, unless `METIS_INTERNAL_PREVIEW=1`.

Release tests that were red, now green: `refuses Skip for now when the app is packaged`, `RELEASE BLOCKER: signed-out people cannot reach the app`, `ALLOW_TEMP_SSO_SKIP is off`. Sweep D copy tests that name Mac or Parakeet were already red and were not changed.

# Loop 12 notes

Base: `aad85097177a3423fab7b5aa6ee3eefff4fc2f93` (loop 11). `src/main/index.ts` is 9679 lines. Main `514c24b9` was 9683. The onboarding and session wiring now lives in `src/main/ipc/onboarding-session-ipc.ts`. `index.ts` calls `handleAuthSignIn` and `registerAuthSkip` in one line each. Unrelated lines were not reformatted.

`check:architecture` matches `scripts/architecture-baseline.json`. The only baseline edits are fallen line counts: `index.ts` 9683 to 9679, `auth.ts` 969 to 967, `App.tsx` 4562 to 4552, `OnboardingExperience.tsx` 1547 to 1541. No count was raised. Sync account-file reads moved to async fs so `graph-profile.ts` adds no synchronous fs calls. `ipcMain` registrations in `index.ts` are back to 101.

`check:skips` on this Linux host is 53, and the declared base is 52 (48 plus 4 when PowerShell is missing). The extra skip is `storage/dataless.test.ts` (Windows PowerShell). It was already the extra skip before this loop. The baseline was not raised, and this loop adds no skip.

## Loop 10 items still present

- One escape on every profile field. `escapeProfileText` strips CR/LF and the role markers `System:` and `Assistant:`, then escapes `& < > "`. `promptField` in `personas.ts` calls it for name, role, company, job description, resume, and notes. Stored text stays raw.
- Account-switch memory is persisted. The signed-in account id is `signed-in-account.txt` under userData. A different account resets the title. The same account keeps a typed title. The read and write are async.
- `clearSessionDisplayName` still returns false when the nameless session cannot be written, and the host returns false before it clears the profile. The session name survives that failure.
- `recordingAllowed` is required on the speech runtime. Capture is denied when it is not true. Bootstrap supplies it from `recordingConsent === true`.
- `sendHotkey('settings')` is the only hotkey that skips `requireAuth`. Tony allowed Settings while signed out. Ask, capture, and listening still require auth.
- The X is `fixed left-4 top-4` on every step. Measured boxes on a 900x640 page: welcome dark and light 16,16; sign-in dark and light 17,17; confirm dark and light 16,16; set me up dark and light 16,16. All are within 48 px.
- Light and dark beds are still `--onboard-bed-dark` and `--onboard-bed-light`. The light confirm step uses the lavender bed and the purple Continue button. Set me up still says "Getting Métis ready" and "Downloading the speech model." and does not name an engine.

`ALLOW_TEMP_SSO_SKIP` stays true. The release blocker and sweep B SSO-1 stay red.

# Loop 11 notes

Base: `6ba09e0f30f5f622afa56131655bad2aa68ddbf3` (loop 10, already exported). Inspector failed loop 8 `4004f848`. Each item was checked on this head.

## High

- Job title read only on first render. already-closed-with-evidence. `OnboardingProfileConfirm` keeps the field synced from the title prop until the person edits it. An early `Guide` updates when a later title arrives. Test: `keeps the job title synced until the person edits it`.
- Erasure cleared only name and role. already-closed-with-evidence on the host since loop 9 (`company`, `resume`, `jobDescription`, `notes`, and the session display name). The cited test now uses that real host. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070.
- Tour Close finished onboarding with recording consent off. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. Close hides the window and does not call `onDone`. Escape on the welcome tour is not bound to Close, so it does not finish either.

## Medium

- `settings-profile.eraser.test.ts` used a fake clearer. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. It now calls `createProductionDataRights` and checks every profile field.
- Session display name was persisted, and live cloud speech copied name and role. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. `saveSession` writes `name: undefined`. The cloud speech start passes an empty profile. `index.ts` stayed at 9702 lines.
- Alt-only Escape mutant. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. Plain Escape closes. Alt by itself does not.
- Mantu mark disappeared on the light sign-in wall. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. The white filter is removed under `prefers-color-scheme: light` inside `.signin-exclusive-fill`.
- Bare NVIDIA and huggingface.co lines. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. Those lines become "Getting the speech model ready."
- 401/403/500, saved-role overwrite, and length-cap mutants. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. An empty role stays empty on those statuses, a typed role is kept for the same account, and the 128 cap still holds.

## Low

- HTML entities such as `VP &amp; Head`. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. `plainProfileText` decodes them before storing the raw title.
- Close had no visible focus ring on the sign-in wall. fixed-in-sha 8877b2b3e42f005157aacbcdd84731f1746ec070. The button uses `focus-ring`.

`ALLOW_TEMP_SSO_SKIP` stays true. The release blocker and sweep B SSO-1 stay red.
