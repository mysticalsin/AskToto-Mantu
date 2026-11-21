# Loop 9 notes

Base: `4004f8483d7cfb3e5c61f20874f064fee247458d`. Sentinel AGREED that loop at 0.78. `ALLOW_TEMP_SSO_SKIP` stays true. Sweep B SSO-1 and the release blocker still fail on purpose. Merge order is coach, then onboarding, then PIM. App.tsx edits stay additive for the rebase onto coach (`sweep-a-ux-a11y.red.test.ts` was not edited).

## Inspector on loop 7, checked against 4004f848

- HIGH job title reaches the confirm field, the step is not skipped because a name is saved, the same account does not lose a typed title, and an error does not clear it. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. A later title fills the field. A different account is the F-2 case below.
- HIGH erasure clears company, resume, job description, notes, the Microsoft session display name, and name and role. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. The test uses `createProductionDataRights` and the real settings store. A name-only clear fails that test.
- MED with skip off, welcome and confirm show no Close. Welcome Escape does not finish onboarding. Cmd-W and Ctrl-W follow Close. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611.
- LOW no double escape of `VP & Head`. already-closed-with-evidence on 4004f848 for raw storage, and fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611 keeps the raw store while the prompt escapes once.

## Devin on 809bc6dd

- `temporary-sso-skip.ts` skip flag is on. already-closed-with-evidence. It stays the documented merge blocker. SSO-1 still fails.
- SignInWall `addEventListener` during cancel. already-closed-with-evidence on 4004f848. The listener attaches only while the reset sheet is open and only when `addEventListener` exists. `SignInWall.cancel` passes.
- App.tsx `appSignInBlocked` undefined on the wall gate. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. A missing function fails closed instead of throwing. The MQA-066 settings exception stays.
- `db2d700d` shipped `onboarding-model-name.test.ts` already green. already-closed-with-evidence. It is a characterization of the scrub, not a release-blocker. The red commits that must fail are the release blocker and SSO-1, and both still fail.

## Sentinel F items

- F-1 prompt escaping of `< > & "`. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611 in `personas.ts`. The stored title stays raw. React escapes the inputs.
- F-2 a different account does not keep the previous role. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. The new title is used, or the role is cleared when that read fails, and the confirm step still shows.
- F-3 existing seats default `recordingConsent` to false. Known limit, not a code change. Release note: an existing seat stays without recording consent until the person grants it in Settings.
- F-4 command mic and cloud speech check consent in main. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. The command mic returns unauthorized without consent. Cloud speech capture sets `recordingAllowed` from `recordingConsent === true`.
- F-5 Close is not rendered when `allowSkip` is undefined. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611.
- F-6 Settings from the tray and the hotkey opens while signed out. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. `sendHotkey('settings')` is the only action that skips `requireAuth`. Ask, capture, and listening stay blocked.
- F-7 App.tsx indentation. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. The listen gate matches the surrounding indent. Biome is configured with `semicolons: asNeeded`, and formatting the whole file would rewrite it, so that rewrite was not applied. The coach rebase should stay additive.

## Preview-v7

- Ready and Replay halt, and the signed-out skip path, failed when onboarding was read alone because `onDone={async ({ mode, recordingConsent, destination })` was gone. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611. That callback is inline again, and `haltAllOnboardingAudio()` still runs before `onboardingDone`.
- Welcome image `fetchPriority`. fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611.
- Welcome does not name or identify the speech model, including a rendered component id. already-closed-with-evidence for the woman screen copy, and fixed-in-sha d89d8570bd9615b7e72beabbc418540d98d1c611 so an `asr.*` id in a status line is scrubbed to the generic speech-model wording.
