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
