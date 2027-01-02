# What Métis still uses Cloudflare for

Cloudflare is **not** an answer provider in Métis. The Cloudflare AI provider, the Company AI card, the
one-click connect flow and the remote screen reading were removed. Screen questions use on-device text reading.

## Cloud speech

Speech is recognized on the device by default. Cloud speech, when a person or IT chooses it, runs through Cloudflare on
one of two transports:

- `broker-v1`: audio goes to the organization's Operator, which calls the speech engine. No Cloudflare
  credential is stored on the device.
- `direct-token` (cloud-only profiles): the app opens `gateway.ai.cloudflare.com` itself with a Cloudflare
  account token. Settings > Audio takes the token, the account id and an optional gateway id. The
  `METIS_PROXY_KEY` environment variable overrides the saved token.

[NETWORK-EGRESS.md](NETWORK-EGRESS.md) lists the hosts and what leaves the device.

## Profiles saved before the removal

- A saved `cloudflare` provider, fallback entry or allowed-provider entry is ignored. Every other setting is kept.
- `cloudflareBaseUrl` is dropped. An account id inside it moves to `cloudflareAccountId`.
- The saved token is erased once, unless cloud speech on this device reads it. A token pasted for speech is
  therefore lost on a device using on-device speech at that first launch (add it again in Settings > Audio),
  and an older build installed afterwards finds no key.
- An `allowedProviders` list that named only `cloudflare` becomes empty, which allows no provider.
- A managed policy that locks `provider` to `cloudflare` also allows no provider.

## Operator dashboard

The Operator is a separate Cloudflare Worker: see [operator setup](runbooks/operator-setup.md).

## Build scripts

No build embeds a Cloudflare key. `scripts/check-no-cloudflare-key.mjs` runs in every release chain and stops
it when a key bundle left by an older build is in `build/cloudflare-embed/` or in the packaged output. Delete
the named files and build again.
