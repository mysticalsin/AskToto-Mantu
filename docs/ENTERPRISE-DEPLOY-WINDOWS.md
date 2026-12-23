# Windows deployment

Start with [ADMIN-GUIDE.md](ADMIN-GUIDE.md): silent install, the policy file, updates, firewall and support.
The machine policy file is
`%ProgramData%\Métis\managed-config.json`. Intune: [deploy/intune/README.md](../deploy/intune/README.md). This page grants no approval to deploy.

## What the release packages contain

The released installers carry no AI model and no speech model. Speech models are optional downloads that the app offers;
`localSpeechPack: blocked` stops them. Local AI was removed from the product.

The device licence check is compiled off (`LICENSE_ENFORCEMENT` is false). Do not advertise activation, seats or
revocation as features.

## Check before a wide rollout

On hardware you support: install, upgrade over an existing profile (encrypted data still opens), recovery, rollback and
uninstall. Signed and unsigned installers are accepted separately.
