# Windows deployment

Start with [ADMIN-GUIDE.md](ADMIN-GUIDE.md): silent install, the policy file, updates, firewall and support.
The machine policy file is
`%ProgramData%\Métis\managed-config.json`. Intune: [deploy/intune/README.md](../deploy/intune/README.md). This page grants no approval to deploy.

## What the release packages contain

Local AI was removed from the product. The installers that `release.yml` builds use the full package profile: they still
carry a local model file, the llama runtime and speech models. The lean installers built by
`.github/workflows/unsigned-release-candidate.yml` and by `pipelines/` carry none of these: Métis downloads the speech
model the PC can run by itself after the first launch, and `localSpeechPack: blocked` stops that
([what is downloaded](NETWORK-EGRESS.md)). The speech library of TinyASR is not signed on its own
([ADMIN-GUIDE.md](ADMIN-GUIDE.md)). Both tell voices apart, in a meeting and in an imported recording.
On a PC with at most 2 processors or 4 GB the voices of a meeting are compared after Stop, for the first 20 minutes of what
the others said. The full package compares the voices over the sound as a whole, after Stop and for an import, which
corrects mistakes. The lean one compares them passage by passage.

The device licence check is compiled off (`LICENSE_ENFORCEMENT` is false). Do not advertise activation, seats or
revocation as features.

## Check before a wide rollout

On hardware you support: install, upgrade over an existing profile (encrypted data still opens), recovery, rollback and
uninstall. Signed and unsigned installers are accepted separately.
