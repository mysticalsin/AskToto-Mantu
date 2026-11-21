# Embedded product-key retirement

Installers used to embed a `METIS_PROXY_KEY` (`src/main/embedded-cloudflare-key.ts`) as a **disclosed, scoped, revocable product key**; `npx asar extract` recovers it. New packages no longer embed one: the build step and the rotation command are removed, and `scripts/check-embedded-cloudflare-key.mjs` fails any package or staged `build/cloudflare-embed/key.json` that carries a key, with no opt-in.

Installers that already shipped still carry the key until the Worker stops accepting it.

It must never become:

- the Cloudflare **account** token (`CLOUDFLARE_API_TOKEN`)
- the operator's own `METIS_PROXY_KEY`
- a license admin token, Graph token, or MCP bearer

The Cahê pilot edition, which used to embed a Kimi key the same way, was retired on 2026-09-26 (ticket M2-0214) and removed from the repository entirely.

## Revoke the shipped key

This is an operator action outside the repository:

1. `cd cloudflare-proxy && npx wrangler@4 secret put METIS_PROXY_KEYS` — keep every other labeled key; drop only the `embedded-default:` entry.
2. Old installers then stop at the Worker.

See `docs/CLOUDFLARE.md`.
