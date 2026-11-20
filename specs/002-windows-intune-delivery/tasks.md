# Tasks: Deliver Métis to Mantu Windows PCs through Intune

Plan: [plan.md](plan.md). Tests first where there is code. `[P]` = can run in parallel. `[IT]` = Mantu IT / owner,
not code.

## Phase 1: Mantu-owned endpoints only (US4, P1)

- [x] T001 Test: with no Operator URL in settings/env, `resolveOperatorBaseUrl` is empty and enrolment, heartbeat,
      ingest, model policy, integrations, speech policy and meeting participant make no request
- [x] T002 `src/shared/operator.ts`: `DEFAULT_OPERATOR_URL = ''`; verify `operator-overlay.ts`, `operator-ingest.ts`,
      `meeting-participant/runtime.ts` no-op on empty; update existing tests that pin the old default
- [x] T003 [P] `OperatorUrlField.tsx`: copy without a built-in address ("Not connected to an Operator")
- [x] T004 [P] Test + code: no built-in Cloudflare proxy URL (`ipc.ts`, `embedded-cloudflare-key.ts`)
- [x] T005 Test: with admin `disableAutoUpdate: true`, `checkForUpdateNow` returns a managed-by-IT message and makes
      no network call (already true and tested in `updater.test.ts`; added the no-feed case)
- [x] T006 `updater.ts` / `update-lifecycle.ts`: managed short-circuit; GitHub constants only used when that feed is
      configured
- [x] T007 `electron-builder.yml`: `publish` off the developer's repo (generic, Mantu placeholder)
- [x] T008 Typecheck + affected tests; update `docs/NETWORK-EGRESS.md`, `docs/PLATFORM-MAP.md`

## Phase 2: Intune package (US1, US3, P1)

- [ ] T009 `electron-builder.intune.yml`: per-machine NSIS, Intune artifact name, no portable/appx
- [ ] T010 [P] `intune/managed-config.mantu.json`: Mantu policy with placeholders for Entra IDs and Dust workspace
- [ ] T011 [P] `intune/install.ps1`: silent install, write policy to `%ProgramData%\Métis\`, ACL, exit codes Intune
      understands; `intune/uninstall.ps1`: silent uninstall, keep user profiles
- [ ] T012 [P] `intune/README.md`: IT steps: upload, install/uninstall commands, detection rule, requirements
      (x64, Windows 10 1809+, disk), supersedence for upgrades

## Phase 3: Build pipeline (FR-008)

- [ ] T013 `pipelines/windows-intune.yml`: windows-latest, Node 22.22.3, `npm ci`, ffmpeg from secure file with
      manifest hash check, `predist:win`, `build:intelligence`, `build`, electron-builder intune config
- [ ] T014 Signing: `win.azureSignOptions` in the intune config, service connection, `verify-signing.mjs` with the
      expected subject
- [ ] T015 Release gates from `dist:win` (packaged runtime, fuses, launch, ASR, no dev tooling), then
      `IntuneWinAppUtil.exe`, publish `.intunewin` + installer + README as the pipeline artifact
- [ ] T016 Fill the policy's Entra IDs and Dust workspace from a variable group at package time

## Phase 4: Mantu setup [IT]

- [x] T017 [IT] Entra app registration + admin consent; IDs to the variable group (2026-11-20: "Métis" created in
      the Mantu tenant: single tenant, public client, redirect http://localhost, delegated User.Read + Calendars.Read,
      tenant-wide admin consent. IDs are kept out of git; the pilot PC reads them from the per-user
      `managed-config.json` `azure` block. Still to do: put them in the variable group for the Intune policy)
- [ ] T018 [IT] Azure Trusted Signing account, certificate profile, ADO service connection
- [ ] T019 [IT] Dust workspace ID (+ optional Dust SSO with Entra)
- [ ] T020 [IT] ADO Windows agent, ffmpeg secure file, variable group
- [ ] T021 [IT] Confirm Win32 app (wrapped `.exe`) is accepted; create the pilot device group

## Phase 5: Pilot qualification (SC-001..005)

Local pre-pilot run on a Mantu laptop: [local-build-test-2026-11-12.md](local-build-test-2026-11-12.md) (unsigned, no FFmpeg,
per-user installer, no Entra/Dust sign-in).


- [ ] T022 Install on a pilot PC via Intune: no prompts, Start menu for a standard user, policy file ACL correct
- [ ] T023 Sign in: Mantu account accepted, external account refused; Dust sign-in and an Ask work
- [ ] T024 First-run network capture: every host on the allowlist, none on the developer's accounts
- [ ] T025 Upgrade N → N+1 via supersedence with existing data: nothing lost; uninstall keeps profiles
- [ ] T026 Fold results into `specs/platform/spec.md` and `specs/services/spec.md`; mark feature Built in `specs/README.md`
