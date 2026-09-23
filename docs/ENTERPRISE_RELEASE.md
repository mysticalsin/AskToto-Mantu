# Enterprise Release Checklist - Métis

**Public release publication is blocked until all three production signing lanes and exact-app live QA on Mac and Windows pass.**

`.github/workflows/release.yml` requires Developer ID signing and notarization for both the Electron
macOS installer and the native SwiftUI Mac ZIP, plus a trusted Authenticode identity for Windows.
The ad-hoc native QA ZIP remains separate and cannot enter the release bundle. The workflow stages
the same ten verified assets as **drafts only** on both `mysticalsin/AskToto-Mantu` and
`mysticalsin/Metis-Releases`, comparing GitHub's SHA-256 digest and size to each local asset.
Publication is a separate, approval-gated job: it rechecks the original build artifacts and drafts,
then publishes the source release before marking the update feed latest. A signed, notarized build
does not establish product parity. This repository holds no signing material, and a merged version
bump or staged draft is not a published release.

Use this before any customer build or public tag.

**External-state check required:** a 2026-07-10 observation recorded GitHub Actions runs ending before
their first step because of an organization billing block. Re-check the current run before naming that
as today's cause; repository code cannot prove mutable GitHub billing or secret state. If it recurs,
none of the gates below execute. See `docs/MANTU-IT-REQUEST.md` for the recorded Mantu IT ask.

## Verified In Repo

- Direct macOS updates publish through GitHub Releases in `electron-builder.yml`.
- Direct Windows updates publish through the same feed.
- Windows tagged release scripts fail if `WIN_CSC_*` signing inputs are missing. macOS tagged
  release fails unless Developer ID + notarization inputs are present, then verifies Gatekeeper
  acceptance before the public publish job can run.
- `scripts/verify-signing.mjs` checks the produced artifacts on the current platform.
- Machine-wide managed config can lock SSO, license server, license gate, provider policy, encryption, redaction, and retention.
- The license server supports activation, heartbeat, revocation, expiry, and seat caps.

## Operator Setup

1. Deploy `license-server/` behind HTTPS.
2. Set a long random `LICENSE_ADMIN_TOKEN`.
3. Back up `licenses.json` daily.
4. Mint the customer license and seat cap.
5. Fill `build/managed-config.enterprise.example.json`.
6. Deploy the filled file as machine-wide `managed-config.json`.
7. Add release secrets in GitHub Actions. The Apple set is `CSC_LINK`, `CSC_KEY_PASSWORD`,
   `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. The current updater source has
   no blanket Darwin guard to remove; its packaged-app, distribution and managed-policy checks
   already govern update attempts. Verify a signed/notarized DMG install, a ZIP update, and an
   upgrade from an existing ad-hoc install on real Macs before approving the `updates` check.
8. Seed the `ffmpeg-sidecar-v1` release once (see "ffmpeg Sidecar Provisioning" below) — release CI cannot
   build without it.
9. Ensure `CSC_LINK` is a base64-encoded Developer ID Application `.p12` for the native CI keychain
   import. `GH_TOKEN` needs release read/write access to **both** GitHub repositories. Bump
   `package.json`'s `version`, then tag `vX.Y.Z` from `main` — the tag must exactly match, or
   `release.yml`'s first step fails the job before any build work starts.
10. Create the matching release tag on the `tony/Metis-Releases` Forgejo twin **before** the
    GitHub publish job runs, and confirm that its GitHub mirror has the tag. The publisher refuses
    to auto-create a GitHub-only feed tag. Forgejo push-mirrors both repos to GitHub and deletes any
    ref it does not hold — a tag that exists only on GitHub gets deleted on the next sync, which can
    demote the published release and roll `/releases/latest` back. A release is not landed until
    its tag exists on both remotes. As a backstop, the
    GitHub ruleset `protect-release-tags` on Metis-Releases blocks tag deletion outright; to
    intentionally delete a release tag, disable the ruleset, delete, and re-arm it.
11. The same mirror rule binds this code repo: `tony/AskToto-Mantu` on Forgejo push-mirrors to
    GitHub every 8h and deletes any ref it does not hold. The source GitHub repository was verified
    public on 2026-09-23, with active branch rulesets but no release-tag ruleset; do not rely on
    those branch rules to protect a one-sided tag. Push through `bash scripts/push-both.sh <refspec>` (pushes GitHub and Forgejo in one
    command, fails loudly if either is unreachable), and after merging a PR in the GitHub web UI,
    fetch and push the merge to Forgejo before the next sync. Before using the push script, configure
    `github` for the matching `github.com/mysticalsin/{AskToto-Mantu|Metis-Releases}` repository and
    `origin` for the matching `tony/{AskToto-Mantu|Metis-Releases}` repository on your verified Forgejo
    host. Set `METIS_FORGEJO_HOST` to that host name (no scheme or path). The script checks both
    effective push URLs—including `pushurl` and Git URL rewrites—before its first push. An absent,
    duplicate, swapped, or untrusted destination aborts without pushing; a partial remote failure
    exits nonzero and must be reconciled before the mirror sync.
12. Keep the existing `native-release-approval` GitHub Actions environment protected by required
    reviewers, and put `RELEASE_QA_APPROVAL` in that environment, not in the repository. After
    staging, download the **exact draft installers** and run the live acceptance matrix on a clean
    Mac and Windows device. The JSON approval must contain `tag`, `sourceSha`, an HTTPS
    `evidenceUrl`, `artifacts` with `sha256:` digests for `macDmg`, `macZip`, `windowsSetup`,
    `windowsPortable`, and `nativeMacZip`, plus `checks` objects named `macos`, `windows`, and
    `nativeMac`. Every platform must have true `onboarding`, `liveMeeting`, `audioImport`,
    `automaticRecap`, `intelligenceIndex`, `transcriptQuality`, `speakerAttribution`,
    `recapFactuality`, `performance`, `licenseAndPortal`, `screenCapture`, `rightEdge`,
    `voiceTrigger`, `updates`, and `systemAudio` checks. The evidence record must include
    English/French reference-transcript comparisons, named-speaker error counts, unsupported
    recap/Intelligence claims, and measured 8/16 GB CPU, memory, latency and visible stutter; a
    source-only test or a transcript-save event is not a pass. Before running the comparison,
    record the acceptable word/speaker error and interaction-latency thresholds in the evidence
    record, then include observed results and a reviewer sign-off. Missing thresholds or results
    mean the quality checks stay false. The sampled runs must have no lost final words, fabricated
    decision/number/quote, wrong action owner, visible fullscreen flash, or unresponsive Stop.
    Mac also requires `dmgInstall` and
    `zipInstall`; Windows requires `setupInstall` and `portableLaunch`; native Mac requires
    `zipInstall` and `offlineTranscription`. These variant checks mean a successful DMG install
    cannot silently stand in for the ZIP updater payload, or a Windows Setup install for Portable.
    A missing, false, or mismatched value keeps **both**
    releases as drafts. Record the actual installed-app results behind the evidence URL; do not
    set a check true from source tests or a launch screen alone. Any rebuild changes a digest and
    requires a new live QA record. The workflow retains build artifacts for seven days, and the
    publish job downloads those same artifacts. The former native-only
    `NATIVE_RELEASE_QA_APPROVAL` secret is deliberately not accepted; create the new secret only
    after the full matrix is evidenced. CI verifies the approval's schema and exact digests, not
    the contents of the HTTPS evidence record; a reviewer must inspect the device results before
    setting the environment secret.
13. Verify install, activation, heartbeat, revoke, and auto-update on clean devices as part of
    that exact-app evidence before approving publication.

## ffmpeg Sidecar Provisioning

The reviewed platform binaries under `resources/ffmpeg/` are untracked, but their hash-pinned
`manifest.json` and LGPL license are tracked in git. `.github/workflows/build.yml` and `release.yml`
restore the binaries from this repo's `ffmpeg-sidecar-v1` GitHub release, with `actions/cache` as an
optimization; the tracked manifest remains the verification trust anchor. Seed the release once from a
checkout that already has the reviewed binaries:

```bash
cp resources/ffmpeg/darwin-arm64/ffmpeg /tmp/ffmpeg-darwin-arm64
cp resources/ffmpeg/darwin-x64/ffmpeg /tmp/ffmpeg-darwin-x64
cp resources/ffmpeg/win32-x64/ffmpeg.exe /tmp/ffmpeg-win32-x64.exe
gh release create ffmpeg-sidecar-v1 \
  /tmp/ffmpeg-darwin-arm64 /tmp/ffmpeg-darwin-x64 /tmp/ffmpeg-win32-x64.exe \
  resources/ffmpeg/manifest.json resources/ffmpeg/LICENSE.LGPL-2.1.txt \
  --repo <owner>/<repo> --title "ffmpeg sidecar v1" \
  --notes "Reviewed LGPL-only ffmpeg binaries for CI provisioning (see manifest.json for SHA256s)."
```

One asset per binary pinned in `manifest.json` — three, not two. The mac build is **universal**, so
both mac arches are load-bearing: `predist` runs `check-ffmpeg-sidecar.mjs mac arm64` *and* `mac x64`,
and `check-packaged-runtime.mjs mac --arches=arm64,x64` hashes both `darwin-<arch>/ffmpeg` files back
out of the finished `.app`. Omitting `ffmpeg-darwin-x64` does not yield an arm64-only build; it fails
`npm run dist` on its second command, on every Mac and in CI's own `build-macos` job.

Adding one asset to a release that already exists (no delete, no re-upload of the others):

```bash
gh release upload ffmpeg-sidecar-v1 /tmp/ffmpeg-darwin-x64 --clobber --repo <owner>/<repo>
```

Re-run the full seed above (deleting the old release first, `gh release delete ffmpeg-sidecar-v1 --repo
<owner>/<repo>`) only if the reviewed binaries themselves change — CI's `scripts/check-ffmpeg-sidecar.mjs` verifies the
downloaded binary's SHA256 against `manifest.json` regardless of how it was provisioned.

### Building the macOS sidecar

**Never seed a macOS binary copied from a package manager or from a build that picked up locally
installed libraries.** A binary built on a Mac that has Homebrew links Homebrew's dylibs by absolute
path, runs perfectly on that Mac, and then fails on every user's machine with `Library not loaded`.
This shipped once: the seeded asset linked `/opt/homebrew/opt/sdl2/lib/libSDL2-2.0.0.dylib`, matched
its reviewed SHA-256, and aborted under dyld on the CI runner.

Build it from source instead — on a Mac, `./scripts/build-ffmpeg-sidecar-mac.sh arm64` and
`./scripts/build-ffmpeg-sidecar-mac.sh x64`. The x64 asset is a **cross-build produced on Apple
Silicon**: it needs `nasm` on the build host (x86 SIMD) and Rosetta 2 to run the licence-banner
check, neither of which is linked into the result — see the `darwin-x64/ffmpeg` note in
`resources/ffmpeg/manifest.json`. Without nasm that cross-build fails at `configure`, not at the
licence check. Each run verifies
the FFmpeg source tarball against the reviewed SHA-256, configures with `--disable-gpl
--disable-nonfree --disable-autodetect` (the last flag is what stops configure linking whatever it
finds on the build machine), confirms with `otool -L` that the result links nothing outside `/usr/lib`
and `/System/Library`, checks the LGPL banner, ad-hoc signs it, and prints the new SHA-256 plus the
re-seed commands. **Full step-by-step, including how to verify it in the packaged app:
[`MAC_SIDECAR_REBUILD.md`](MAC_SIDECAR_REBUILD.md).**

`check-ffmpeg-sidecar.mjs` independently reads the Mach-O load commands and fails the build if the
sidecar declares any non-system dylib, so a non-portable binary cannot reach a release even if it was
seeded by mistake. That check runs from any host, so `node scripts/check-ffmpeg-sidecar.mjs mac arm64`
is a valid pre-flight from a Windows or Linux checkout too.

## Sherpa (Native ASR) Provisioning

`sherpa-onnx-node` (the native Parakeet on-device ASR addon) ships as per-platform optional npm
packages (`sherpa-onnx-darwin-arm64`, `-win-x64`, etc.). `scripts/check-sherpa-platform.mjs` is wired
into every relevant npm script (`release`, `release:win`, `release:mas`, `release:win:store`,
`installers*`, `dist:local`, `predist:win`) and hard-fails the build if the target platform's addon
package isn't present, after first attempting an auto-provision (`npm install --force`). If
auto-provision fails (no network access, or the package genuinely isn't published for that
platform/arch), build on a native host or CI runner matching the target platform instead — there is
no manual seeding step for this one, unlike the ffmpeg sidecar above.

## Release CI Gates

- `scripts/check-version-parity.mjs` runs first in every release job: the pushed tag must equal
  `v<package.json version>` exactly, and (best-effort) must not already exist as a release — otherwise
  electron-builder would publish onto/overwrite an existing release instead of creating a new one.
- `release-native-macos` runs MetisKit tests, builds the SwiftUI app with a Developer ID identity
  from the configured Apple team, notarizes a submission ZIP, staples the app, then verifies the
  **final** ZIP after re-extraction. It cannot use the ad-hoc QA builder.
- `release-stage` needs Electron macOS, native macOS, and Windows jobs. It rejects missing or
  unexpected files, missing GitHub asset digests, changed bytes, and partial drafts; it only
  creates/verifies drafts. A retry can fill only verified missing assets in a draft; it refuses to
  mutate an already public release.
- `release-publish` waits for the protected approval environment and a per-release
  `RELEASE_QA_APPROVAL` matching the exact tag, source SHA, five installer digests, HTTPS evidence
  record, and every platform's live capability checks. It rechecks both drafts before either goes public.
  Environment protection is configured on GitHub, not proven by this repository; the JSON gate
  remains mandatory even if a reviewer rule is accidentally omitted.
- Publishing two repositories is not an atomic GitHub transaction. If the feed publication fails
  after source publication, the source release can be public while the feed remains a draft. The
  workflow fails and requires operator reconciliation; it never reports success in that state.

## Direct Release Commands

macOS:

```bash
npm run release
```

Windows:

```bash
npm run release:win
```

Windows releases are not deferred or allowed to publish unsigned. The tagged workflow fails closed
unless `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, and `WIN_CSC_EXPECTED_SUBJECT` are provisioned, then
verifies that the Authenticode certificate subject or common name matches that expected value exactly.

## Store Release Commands

Mac App Store:

```bash
MAS_PROVISIONING_PROFILE="/secure/path/Métis_AppStore.provisionprofile" npm run release:mas
```

Microsoft Store:

```bash
npm run release:win:store
```

## Customer Control Proof

Before shipping, demonstrate:

- Managed config prevents user edits to locked keys.
- Auto-update installs a newer signed direct-release build.

Device licensing is **not** on this list, and must not be added back to it while enforcement is compiled
off (MQA-068). The six seat/revocation/grace proofs that used to sit here — "a fresh install blocks when
`licenseGateEnabled` is true", seat consumption, seat cap, revocation, offline grace — describe behaviour
no shipped build can produce: `App.tsx`'s `LICENSE_ENFORCEMENT` and `Settings.tsx`'s `LICENSE_UI_ENABLED`
are both `false`, so the gate never renders, there is no activation form, `licenseValid` can never be set
and the revocation heartbeat never runs. A pre-ship proof that can never pass is worse than no proof: it
gets ticked off. Restore them in the same change that flips both constants.

## Store Caveat

Mac App Store builds must pass sandbox testing and Apple review. Métis's overlay, screen/system-audio capture, local CLI providers, and native ASR resources are all review-sensitive. Treat MAS as a separate Store profile, not a guarantee that the full direct build will be accepted unchanged.
