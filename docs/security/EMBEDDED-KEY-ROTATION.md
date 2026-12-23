# Embedded product-key revocation

The app no longer reads an installer-embedded Cloudflare key, and no build embeds one. This applies only to
installers built before that change.

Such an installer carries a **disclosed, scoped, revocable product key**: `npx asar extract` and the shipped
decryption material recover it. To revoke it:

1. Take the other labeled keys from the team's secret store. `secret put` replaces the whole value, and the old
   value cannot be read back from Cloudflare.
2. Run `npx wrangler@4 secret put METIS_PROXY_KEYS --name <worker name>` and enter every labeled key except the
   `embedded-default:` entry. The Worker's project is not in this repository; its name is in the Cloudflare
   dashboard under Workers.

Old installers then stop at the Worker.

A release stops if a bundle from an older build is still present (`scripts/check-no-cloudflare-key.mjs`).
See [`docs/CLOUDFLARE.md`](../CLOUDFLARE.md).

The Cahê pilot edition, which used to embed a Kimi key the same way, was retired on 2026-09-26 (ticket M2-0214)
and removed from the repository entirely.
