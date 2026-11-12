# Implementation Plan: Deliver Métis to Mantu Windows PCs through Intune

**Spec**: [spec.md](spec.md) · **Date**: 2026-11-12 · **Code root**: `resources/metis/`

## Summary

Four workstreams: (A) make a delivered build talk only to Mantu-chosen endpoints (no built-in Operator, AI proxy or
GitHub update feed; managed updates never call out), (B) a per-machine signed installer wrapped as an Intune Win32 app
with the policy file, (C) an Azure DevOps pipeline that builds and signs it on Windows, (D) Mantu-side setup (Entra,
Trusted Signing, Dust, Intune) and pilot qualification. A and B are code in this repo; C is a pipeline file in this
repo plus ADO configuration; D is owner/IT work this plan only lists.

## Research and decisions

| Question | Decision | Evidence |
|---|---|---|
| How to switch the Operator off | Ship **no default Operator URL** (`DEFAULT_OPERATOR_URL = ''`). An Operator is used only when policy/settings/env names one | Every caller of `resolveOperatorBaseUrl` already no-ops on an empty URL (`brain-policy-client`, `model-policy-client`, `metis-command-register`, `operator-seat`, `operator-integrations`, `speech-policy-authority`, `index.ts` open link); enrolment returns `none` when `urlOk` is false (`operator-enrollment-machine.ts:71`); `cloudflareConnectHref` returns null without https. To verify: `operator-overlay.ts`, `operator-ingest.ts`, `meeting-participant/runtime.ts` |
| Cloudflare AI proxy | Default `cloudflareBaseUrl` becomes empty (Cloudflare provider needs an explicit URL, like Custom); `METIS_WORKER_URL` constant removed or emptied | `src/shared/ipc.ts:922,963,1615`; `embedded-cloudflare-key.ts:119` compares against it |
| Update feed | `publish` in `electron-builder.yml` becomes `generic` with a Mantu placeholder URL (or none); GitHub constants in `updater.ts` go behind a "public feed configured" check | `electron-builder.yml` publish → `mysticalsin/Metis-Releases`; `updater.ts:130-133` |
| Managed updates must not call out | When admin policy sets `disableAutoUpdate`, `checkForUpdateNow` answers "Updates are managed by your IT department" before any network call | `updater.ts:218-232` checks `blockedUpdateChannel` and `adminUpdateFeedUrl` but not `disableAutoUpdate`, and runs on every About open |
| Installer shape | New `electron-builder.intune.yml` extending `electron-builder.win.yml`: NSIS `perMachine: true`, `oneClick: false` kept, no portable/appx targets, `artifactName: Metis-Intune-Setup-${version}.exe`. The per-user config stays for any other channel | Intune system-context install of a per-user NSIS lands in the SYSTEM profile |
| Silent install / uninstall | Install: `Metis-Intune-Setup-<v>.exe /S`; uninstall: `"%ProgramFiles%\Métis\Uninstall Métis.exe" /S` (exact path verified on a build) | electron-builder NSIS supports `/S`; per-machine dir is `$PROGRAMFILES64\<productName>` |
| Detection rule | Registry: `HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\<electron-builder app GUID>` `DisplayVersion` ≥ package version (GUID read from a built installer) | Avoids the accented `Métis` path in the rule |
| Policy file delivery | `intune/install.ps1` in the package: run the installer silently, write `managed-config.json` to `%ProgramData%\Métis\`, set ACL (SYSTEM + Administrators full, Users read). `intune/uninstall.ps1` removes the app, leaves user profiles | App trusts that path only when admin-owned (`win-security.ts`) |
| Mantu policy content | `intune/managed-config.mantu.json` (no secrets): `requireAuth`, Entra IDs (filled at package time from pipeline variables), `azureAllowedDomain: mantu.com`, `provider: dust`, `allowedProviders: [dust]`, Dust URL + workspace, encryption/redaction/content protection/consent on, `disableAutoUpdate: true`, `egressAllowlist` = Microsoft sign-in + Graph + Dust + WorkOS | `build/managed-config.enterprise.example.json`; `docs/NETWORK-EGRESS.md` |
| Signing | Azure Trusted Signing through electron-builder `win.azureSignOptions` (endpoint, account, certificate profile, publisherName) with a pipeline service connection; `scripts/verify-signing.mjs` with `WIN_CSC_EXPECTED_SUBJECT` gates the result | electron-builder 26.15.3 in `package.json`. Note: the signing env names `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` are the same names the app reads for SSO at runtime; they exist only in the build agent, never in the package |
| Build host | ADO pipeline `resources/metis/pipelines/windows-intune.yml` on `windows-latest` (not a root `azure-pipelines-*.yml`, which VibeApps generates). Steps: Node 22.22.3, `npm ci`, restore ffmpeg, `predist:win`, build, `electron-builder --config electron-builder.intune.yml`, sign, release gates, `IntuneWinAppUtil.exe`, publish artifact | `docs/WINDOWS.md` (bytecode must be built on Windows); `dist:win` gate list |
| ffmpeg sidecar | Mantu keeps its own reviewed `ffmpeg.exe` matching `resources/ffmpeg/manifest.json` (ADO secure file or artifact feed); the pipeline verifies the hash before use | `docs/ENTERPRISE_RELEASE.md`; the original copy is a release on the developer's GitHub |
| Embedded keys | None: `METIS_CLOUDFLARE_*` and `METIS_OPERATOR_ENROLL_TOKEN` unset, so both embed steps no-op | `scripts/embed-*.mjs` ("a keyless build is the normal, supported case") |
| Intune upload | Manual by IT for the pilot (upload `.intunewin`, commands, detection rule from the artifact's `README`); Graph automation later | Keeps tenant permissions out of the pipeline |

## Touched files (repo)

| File | Change |
|---|---|
| `src/shared/operator.ts` | `DEFAULT_OPERATOR_URL = ''`; doc comments |
| `src/renderer/src/features/settings/OperatorUrlField.tsx` | placeholder/help text without a built-in URL |
| `src/shared/ipc.ts`, `src/main/embedded-cloudflare-key.ts` | no built-in Cloudflare proxy URL |
| `src/main/updater.ts`, `src/shared/update-lifecycle.ts` | managed-updates short-circuit; GitHub feed only when configured |
| `electron-builder.yml` | `publish` no longer the developer's repo |
| `electron-builder.intune.yml` (new) | per-machine Intune installer |
| `intune/install.ps1`, `intune/uninstall.ps1`, `intune/managed-config.mantu.json`, `intune/README.md` (new) | package scripts, policy, IT instructions |
| `pipelines/windows-intune.yml` (new) | ADO build/sign/package |
| `docs/NETWORK-EGRESS.md`, `docs/PLATFORM-MAP.md`, `docs/WINDOWS.md` | Intune channel, no built-in Operator/proxy |
| `specs/platform/spec.md`, `specs/services/spec.md` | fold back the new behaviour |

## Mantu-side prerequisites (owner / IT, not code)

1. Entra app registration (Mobile and desktop, redirect `http://localhost`), admin consent `User.Read` +
   `Calendars.Read`; client ID + tenant ID into pipeline variables.
2. Azure Trusted Signing account + certificate profile (identity validation), ADO service connection.
3. Dust: Mantu workspace ID; optionally Dust SSO with Entra.
4. ADO: Windows agent pool, secure file for `ffmpeg.exe`, variable group.
5. Intune: pilot device group; confirmation that a Win32 app (wrapped `.exe`) is accepted instead of `.msi`.

## Constitution check

- III two platforms: only Windows packaging changes; the empty Operator/proxy defaults apply to macOS too (no
  built-in third-party endpoint on either). ✅ Stated, not hidden.
- IV privacy: fewer outbound destinations; `NETWORK-EGRESS.md` updated. ✅
- V security: signing added; policy file ACL enforced; no keys embedded. ✅
- VI real behaviour: no fake Operator; features that need it say they are unavailable. ✅
- VIII: tests for the URL defaults and the managed-update short-circuit; typecheck; pilot qualification by hand.
- Governance: no root `azure-pipelines-*.yml`; no release/dist scripts run locally; no tags.

## Risks

- Bundle size (~1 GB+ with models): Intune content limits are fine, but first install time on slow links; measure.
- Hidden dependence on the default Operator in a code path not covered by the URL gate: mitigated by the egress
  allowlist and a first-run network capture (SC-002).
- Per-machine install with an existing per-user self-install on the same PC: two copies; detect and document.
