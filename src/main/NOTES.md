# Speech loop 11

## Dropped test

`3d0ac634335906af6c6457b10783af9d9a74f091` added `tsconfig-node-clean.test.ts`, which runs `tsc -p tsconfig.node.json` and expects exit 0. On `514c24b9` plus the speech commits that preceded it, that command already exited 0, so the test passed. It could not fail by assertion. The commit is not in this history. The ceiling declaration that used to follow it is still here (`08ce3184babd6ba7197f54fd613ac825f8b87dfa`): `package-contract.ts` still needs the `.d.mts` names for the two inventory constants.

## Red stubs

These exports exist in the test commit and return a wrong or neutral value, so the new tests fail by assertion. The next fix replaces them.

- `6842f1178731f121a8c82c3e41f8eb0e13c75f84` (was `7277c5f0a`): `dropsMeetingStartGrant` returns false. The test expects true for consent-wait, decline, cancel, and dismiss.
- `86c6ebeefdb263fbd7c292dd8b76735392f1540a` (was `14f07dbd2`): `runSpeechPackBoot` records nothing. `speechBootTraceAllowsWindow` returns true, so every order is treated as allowed and the kill assertions fail. `freshConsentReminderSession` returns a dismissed session. `consentReminderOpen` returns false and `dismissConsentReminder` returns the same session, so the session assertions run instead of throwing on a missing export.
- `1e7f706eda78f458c51515932fb668e7118fab1d` (was `87aca3cb2`): `beginPreCaptureWait` returns the same session, so a dismissal survives the next pre-capture wait.

`34468df3338c687d4181f88a72d2536d23395bc4` replaces the boot stubs with the reachable-path checker and rewrites that runtime test. `4331d988e5faa339e8f05aaa33c6d1237d1d7007` implements `beginPreCaptureWait`. `dropsMeetingStartGrant` returns true from `34468df33`.

## Suite on this machine

Playwright Chromium was installed with `npx playwright install chromium` (no package change). `npm run build` produced `out/renderer/assets/index-*.css` on `514c24b9` and on this head.

`514c24b9` vitest failures, and the same two on the code head before this notes file:

- `src/renderer/src/components/ForgetPerson.test.tsx:43` expected true to be false
- `scripts/check-color-literals.test.ts:262` expected '' to be '#7f00da'

The head added no failures. `src/main/index.ts` is 9683 lines, the same count as `514c24b9`.
