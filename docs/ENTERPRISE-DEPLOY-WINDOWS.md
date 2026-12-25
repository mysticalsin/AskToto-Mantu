# Windows deployment

Start with [ADMIN-GUIDE.md](ADMIN-GUIDE.md): silent install, the policy file, updates, firewall and support.
The machine policy file is
`%ProgramData%\Métis\managed-config.json`. Intune: [deploy/intune/README.md](../deploy/intune/README.md). This page grants no approval to deploy.

## What the release packages contain

Local AI was removed from the product. The installers that `release.yml` builds use the full package profile: they still
carry a local model file, the llama runtime and speech models. The lean installers built by `pipelines/` carry none of
these; speech models are then optional downloads that the app offers, and `localSpeechPack: blocked` stops them.

The device licence check is compiled off (`LICENSE_ENFORCEMENT` is false). Do not advertise activation, seats or
revocation as features.

## Check before a wide rollout

On hardware you support: install, upgrade over an existing profile (encrypted data still opens), recovery, rollback and
uninstall. Signed and unsigned installers are accepted separately.
