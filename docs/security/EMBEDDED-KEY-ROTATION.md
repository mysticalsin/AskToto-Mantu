# Embedded product-key revocation

The app no longer reads an installer-embedded Cloudflare key, and no build embeds one. This applies only to
installers built before that change.

Such an installer carries a **disclosed, scoped, revocable product key**: `npx asar extract` and the shipped
decryption material recover it. To revoke it:

`cd cloudflare-proxy && npx wrangler@4 secret put METIS_PROXY_KEYS`, keeping every other labeled key and leaving
out the `embedded-default:` entry. Old installers then stop at the Worker.

A release stops if a bundle from an older build is still present (`scripts/check-no-cloudflare-key.mjs`).
See [`docs/CLOUDFLARE.md`](../CLOUDFLARE.md).

The Cahê pilot edition, which used to embed a Kimi key the same way, was retired on 2026-09-26 (ticket M2-0214)
and removed from the repository entirely.
