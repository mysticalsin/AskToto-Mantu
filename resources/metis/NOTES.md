# Loop 10 notes

Base: `3a1fa937efcb924d9d178ecc6073d81ce63014a1`. Sentinel AGREED loop 9 at 0.78. `ALLOW_TEMP_SSO_SKIP` stays true. SSO-1 and the release blocker stay red. Merge order is coach, then onboarding, then PIM.

## Screenshot review

- Confirm close sat beside the title. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. `.onboard-close` is `fixed` at 16 px from the top and left. The placement test requires that box within 48 px on welcome, confirm, Set me up, and the sign-in wall. Measured at 16,16 on a 900x640 window.
- Set me up read like a status dump. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. The lines are "Getting Métis ready", "Downloading the speech model.", the hidden-top and right-edge coach line, and the consent line. A progress bar is on the card. No engine name.
- Confirm and Set me up were flat black. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. Both sit on `onboard-bed`, a purple gradient in the dark theme and a light lavender gradient in the light theme. Light inputs and the Continue button keep contrast.

## Sentinel on loop 9

- F-1/L-1 one escape for every profile field. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. `escapeProfileText` strips CR/LF and `System:` / `Assistant:`, then escapes `< > & "`. The prompt uses it for name, role, company, résumé, job description, and notes. Stored text stays raw.
- F-2/L-2 account memory survives a restart. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. The account id is written to `signed-in-account.txt` in the user data folder and read back before a later sign-in.
- L-3 session name clear must not hide a write failure. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. `clearSessionDisplayName` writes first and returns false when it cannot. Erasure returns false if the name is still there.
- I-1 `recordingAllowed` is required on the speech runtime. fixed-in-sha eb0884b682425d14f3741bffa11d53b0a017dde0. Bootstrap supplies `recordingConsent === true`.
- I-2 Settings while signed out. already-closed-with-evidence. Tony allowed Settings while signed out, so `sendHotkey('settings')` is the one hotkey that does not call `requireAuth`. Ask, capture, and listening still do.
- F-3 existing seats default recording consent to false. Known limit. Release note: recording stays off until the person grants it in Settings.

## Devin leftovers

- Skip stays on. already-closed-with-evidence. It is the merge blocker. SSO-1 still fails.
- Sign-in cancel does not call `addEventListener` on the stub window. already-closed-with-evidence.
- Biome 2.3.10 formatted the files this loop edited. `tokens.css` was left alone because Biome's CSS parser rejects `@theme`. App.tsx was not reformatted, so the coach rebase stays additive.
