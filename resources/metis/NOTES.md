# Loop 8 inspector notes

Code commit: `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`

`ALLOW_TEMP_SSO_SKIP` stays true. The release blocker, sweep B SSO-1, and sweep D-2 stay red on purpose.

## Inspector delta on loop 6

- HIGH confirm step hidden after a named sign-in. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. `signedInProfileStep` no longer returns null when the session name is already stored. The form stays up until the person confirms, with the SSO name and title filled in.
- MED close on the empty-name step marked onboarding done and dropped the typed name. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. Close saves the draft (an empty field does not wipe a stored name or title) and continues the tour. It does not call `finish` and does not set `onboardingDone`.
- MED SignInWall "Close onboarding" did nothing unless the reset sheet was open. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. When skip is allowed, close hides the window. When `allowSkip` is false, the control is not rendered. Escape and the close control never call skip.
- LOW `npm run check:skips` exits 1. already-closed-with-evidence. This head measured 53 skips on linux against the declared baseline of 52 (48 plus 4 because `pwsh` is missing). The extra skip is `storage/dataless.test.ts` (a win32 PowerShell query). It is outside this pack. The inspector's extra 10 right-edge layout skips are not in this run's skip list and are not in the diff. This pack adds no `it.skip`. The baseline was not raised.

## Sentinel items still open on 03a2c6e8

- M-1 recording consent only lived in the listen toggle. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. `startListen` refuses an explicit `recordingConsent === false` before capture, so new meeting, resume, and the toggle share it. Main refuses a start unless `recordingConsent === true` (`no-recording-consent`) before `setListeningActive`.
- L-1 a failed Graph read cleared a typed job title. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. A title is filled only when the stored role is empty. An existing role is never replaced with empty.
- I-3 and I-4 the cap used UTF-16 and stored escaped text. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. Stored text is raw, capped by Unicode code points, and the escaped form stays within 128. `escapeProfileText` is the render helper.
- I-6 the job-title token call could hang. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. That call times out and leaves the title empty without clearing an existing role. Sign-in still completes. No new scope and no `/me` path on `graph-read.ts`.

## Inspector loop 5 findings

- SignInWall Escape skipped Microsoft sign-in, and the window listener broke `SignInWall.cancel`. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. Escape only closes the reset sheet, and only after that sheet is open. It does not hide the window and does not call skip. The cancel tests mount a window without `addEventListener`; the listener is not attached then.
- A missing auth state opened ask, capture, settings and toggle-listen. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. `appSignInBlocked` already returns true when auth is null. The hotkey handler now returns before those actions when auth status is missing, including settings. `sendHotkey` calls `requireAuth()` and returns before it reveals or sends. `index.ts` stays at 9702 lines.
- Any test could unlock the failed-skip guard. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. The wall refreshes only when skip returns `ok: true`. A missing result stays on the wall.
- Red proofs `app-audit-fixes.contract.test.ts`, the recap drain cases, `onboarding-quality-bar.test.ts`, `onboarding-tour-stay.test.ts`, and `Settings.contract.test.ts`. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. The Azure gate comment and the reveal anchor are back, the About footer is `Métis {appPackage.version} · Mantu` again, and the drain host can run the real meeting boundary. Those tests were not edited.
- The wall title was a div, and the wall ignored light theme. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. The title is an `h1`. Under `prefers-color-scheme: light` the sign-in stage uses the light palette.

## Preview-v5 welcome copy

- "Parakeet downloads from huggingface.co" on the woman welcome. already-closed-with-evidence. `OnboardingWelcomeScene.tsx` on this head has no speech-engine sentence. The welcome tagline is "Your on-device meeting copilot." `defaultSpeechDisclosure()` returns "The speech model downloads and runs on this device." and is not rendered on that screen.
- Render scan for Parakeet, huggingface, NVIDIA, and Whisper. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc` in `onboarding-engine-name.render.test.tsx`. A required download is rewritten on the generic step as "speech model".
- `fetchPriority` warning. fixed-in-sha `f8431c4dc54ed521e8efa433741bc7d06bfae3cc`. The poster no longer sets that prop. React 18.3.1 in this tree does not recognize it and warned to use `fetchpriority`.
