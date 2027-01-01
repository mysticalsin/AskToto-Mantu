# Install Métis

## What you need

- macOS 14.4 or later, or Windows 10 version 1809 or later (64-bit).
- 2 processor cores and 4 GB of memory are enough: Métis then picks a small speech model (TinyASR for English and
  French, otherwise Whisper Base).

Métis ships as normal desktop installers:

- macOS (Electron): `.dmg` — the cross-platform overlay app
- Windows: x64 setup `.exe`; the portable `.exe` is a QA-only, non-updating build

## Download And Install

1. Open the [Métis releases page](https://github.com/mysticalsin/Metis-Releases/releases). That is the
   PUBLIC feed the app itself updates from (`electron-builder.yml` → `publish`, `src/main/updater.ts`).
   In December 2026 the newest published builds there (2.12.0 and 2.12.1) are unsigned pre-releases for manual
   installation. 2.22.0 is the next unsigned lean set (DMG, Setup EXE and MSI). Installed apps never auto-update from
   an unsigned pre-release.
2. Download the latest file for your OS.
3. Install:
   - macOS Electron, signed release: open the Developer ID-signed, notarized `.dmg` and drag Métis to Applications. Without admin
     rights, drag it into your own `~/Applications` folder instead (create it in your home folder if missing).
   - Windows: run `Metis-Setup-*.exe`. It installs for the current user only and needs no admin rights.
     `Metis-*.msi` is the per-machine install for IT (Program Files, admin rights, `msiexec /i Metis-<version>.msi /qn`).
     The unsigned GitHub candidate (`unsigned-release-candidate.yml`) and the Azure pipeline
     (`pipelines/windows-installer.yml`) both produce it. The MSI does not auto-update; IT ships each version.
     Later MSIs keep the UpgradeCode electron-builder derives from appId, the same code Azure already ships, so an
     upgrade replaces the previous copy.
   - macOS Electron, unsigned 2.22.0 lean set: this DMG is ad-hoc signed and not notarized, so the
     Developer ID and notarization checks below do not apply to it. Follow the macOS steps in
     [RELEASE-NOTES-2.22.md](RELEASE-NOTES-2.22.md) to allow the first launch.
   - Windows Portable builds (`Metis-Portable-*.exe`) are QA-only artifacts. They never
     auto-update because electron-updater only supports the NSIS-installed app, so they are not
     promoted or published as customer release assets.

Each platform's tagged public release fails closed on
that platform's own production signing and identity-verification gates, so a held or failing lane never
blocks the other platform's signed release.

## macOS trust check

This section applies to signed releases only. Install only a Developer ID-signed, notarized DMG from the releases page. Do not remove macOS
quarantine attributes or use a helper to bypass a trust warning. If the public signed DMG is unavailable,
the macOS release gate has not completed; wait for the signed release.

## Updating from 2.21 on a Mac

Version 2.21 locked the key of your saved chats, memory and personal settings with your Mac's keychain, and macOS asks for
the login password before another version may use it. The first start of 2.22 therefore shows "Your saved chats, memory and
personal settings are still locked":

- **Continue**: macOS asks for the password you log in to this Mac with, twice in a row and in different words. The second
  time does not mean that it was wrong. Métis never sees it, and the next starts do not ask for it.
- **Later**: Métis listens and answers, but your chats, memory and personal settings stay locked, and changes to those
  settings are not saved. It asks again at the next start.

A Mac that never ran 2.21 or an earlier version sees neither question.

## Build Installers Locally

From the repo root:

```bash
npm ci
npm run installers
```

That builds the installer for your current OS and prints the files created in `release/`.
By default this builds the lean profile: no speech model is inside, and the app downloads the one this computer can run.
`npm run installers -- --full` builds the legacy installer with the models inside; on macOS it first runs
`check:xcode`.

Local macOS installer builds use a complete ad-hoc signature by default, avoiding keychain prompts while
still supporting packaged-runtime launch checks. They are private QA artifacts, not customer downloads.
To use an available Developer ID identity instead:

```bash
ASKTOTO_SIGN_INSTALLER=1 npm run installers:mac -- --full
```

Use that only when the signing identity is already available locally. Customer releases should use `npm run release`.

Explicit targets:

```bash
npm run installers:mac
npm run installers:win
```

Each target builds only on its own operating system.

GitHub Actions gives the cleanest two-platform build. `unsigned-release-candidate.yml` builds the lean `.dmg`, Setup
`.exe` and `.msi` and never publishes. The portable `.exe` is QA-only and is not a customer asset. The signed tag
workflow (`release.yml`) still builds the full-profile DMG and Setup EXE only, and needs signing secrets.

## Publish For Auto-Update

After signing secrets are configured, bump `package.json`'s `version` first, then tag and push
`v<that version>` exactly — the release workflow's first step rejects any tag that doesn't match
`package.json` exactly. See [the update runbook](runbooks/update.md) for the
release path, its gates and a rollback, and [signing](SIGNING.md) for the secrets it needs.

In the same bump, set `$required` in `deploy/intune/Detect.ps1` to the new version: a repository test fails when the two
differ, and the Intune packaging step stamps the published script from `package.json`.

The Release workflow publishes signed installers to `mysticalsin/Metis-Releases`, not to this source
repo. `release.yml` derives the publish target by reading `owner:`/`repo:` out of
`electron-builder.yml`'s `publish` block, which names `mysticalsin/Metis-Releases` — the same public
feed `src/main/updater.ts` polls. Installed direct-release apps update from that public feed only. The Windows portable exe
has no update mechanism and is not a customer release asset.

## Publish an unsigned lean set (no auto-update)

Do not push a `v*` tag for this channel. That starts `release.yml`, which needs signing secrets, builds the full
profile, and does not produce an MSI. Do not create the GitHub release by hand: that skips the candidate and provenance
gates.

After merge, wait for Build & Test on that commit of `main`, then dispatch `unsigned-release-candidate.yml` on `main`.
When that run is green, dispatch `promote-unsigned.yml` on `main` with `candidate_run_id` set to it. Leave `publish`
false for a dry run. To publish, set `publish=true`, `confirm_version` to the exact version, and pass residual risks.
The dry run preflights both repositories with `secrets.GH_TOKEN` so a dead token or missing feed access fails before
any tag is created. Release state is read by listing `GET /releases` (paginated, drafts included) and filtering on
`tag_name`, never `GET /releases/tags/{tag}`, which 404s for drafts. Publish creates both releases as drafts, compares
GitHub's asset digests to `SHA256SUMS.txt` (and refuses extra assets), then publishes both by release id as prereleases
(never Latest, no `latest*.yml` or blockmaps). A rerun for the same candidate and identical bytes finishes a side that
is still missing, including leftover drafts that have no git tag yet; mismatched bytes are refused and the existing
records are printed:

- this repository: `metis-unsigned-v<version>`
- `mysticalsin/Metis-Releases`: `v<version>`

Installed apps never auto-update from that prerelease.
