# Services

**Area id**: `SERVICES` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `operator/` (Worker `src/index.ts`, `src/routes/**`, `src/enroll/`, `src/export/`,
`src/licenses/`, console SPA `client/`, `schema.sql`, `schema-alter.sql`), `cloudflare-proxy/src/index.ts`,
`license-server/` (`server.mjs`, `lib/app.mjs`), `meeting-bot/src/**`, `services/compose.yml`;
`operator/README.md`, `cloudflare-proxy/README.md`, `license-server/README.md`, `services/README.md`,
`docs/license-v1.openapi.yaml`, `docs/NETWORK-EGRESS.md` · **UI rules**: `resources/metis/DESIGN.md` (Operator)

## Purpose

The server-side pieces beside the desktop app: the Operator (fleet control plane and admin console), the Cloudflare
AI proxy that holds the provider account token, the standalone license server, the meeting note-taker bot, and the
local profile for the server intelligence plane.

## Who uses it

| Role | Can |
|---|---|
| Owner / admin (browser) | Sign in to the Operator console; approve and revoke seats; mint licences and enrolment tokens; pause enrolment; review sessions, events and audit; export tables; set meeting-bot switches |
| Métis desktop seat | Only when an Operator / proxy URL is configured (none ships, feature 002): enrol, heartbeat, report usage metadata, fetch skill packs and integrations, register meetings for the note-taker, stream cloud speech; call the AI proxy |
| Operator of the proxy / license server | Set secrets, rotate or revoke keys, administer licences |
| Meeting participant | See the bot's announcement and stop it from the meeting chat |

## Requirements

### Operator

- **SERVICES-FR-1**: The console and `/v1/admin/*` MUST be reachable only by identities on the admin allowlist
  (Cloudflare Access, or a minted session of at most 12 hours). An unauthenticated console GET redirects to Access
  sign-in (503 when Access is not configured); an unauthenticated `/v1/admin/*` call answers 401 JSON, even when it
  carries a valid device signature. Cross-site admin POSTs are refused with 403 `csrf`; admin responses are no-store.
- **SERVICES-FR-2**: Device routes MUST require a request signature over timestamp, nonce, device id and body hash:
  a timestamp more than 5 minutes off, a missing or reused nonce, or a bad signature is refused; per-device rate
  limits answer 429.
- **SERVICES-FR-3**: `POST /v1/enroll` MUST mint a licence for a device that proves one of: a Microsoft Entra ID token
  verified server-side (tenant, audience, allowed e-mail domain, issued within 10 minutes, single use) → 90-day
  licence; an enrolment token → at most 30-day `reporting` licence; its current licence (`renew`) → a superseding
  licence. The licence string is returned once; only its hash and last 4 characters are kept. Refusals are JSON with
  a `code`.
- **SERVICES-FR-4**: Enrolment MUST be controllable without a deploy: the owner can pause all minting (existing seats
  keep working); tokens are bound to their channel (release, qa, staging), capped per device count and per day, and
  revocable with an optional cascade to the licences they minted. A revoked seat is refused across reinstalls; a seat
  an admin approved or licensed answers `admin-licensed` and is never downgraded. A superseded licence is revoked only
  after the new one binds through a heartbeat.
- **SERVICES-FR-5**: A heartbeat MUST return the seat's approval, tier, entitlements and funded providers; a
  `reporting` seat gets no entitlements and no funded providers until an admin approves it.
- **SERVICES-FR-6**: The Operator MUST store usage metadata only: no Ask question text, no ciphertext of it, no
  transcripts, audio or screens; a legacy Ask is never decrypted for reveal. Location is the country/city the edge
  network reports; the client IP and client-sent coordinates are never stored.
- **SERVICES-FR-7**: Admins MUST be able to list activity sessions (filter by country, OS, text) and open a session
  timeline of events and asks, which never shows prompt text.
- **SERVICES-FR-8**: Admins MUST be able to mint a licence (token shown once), list issued licences, and approve or
  revoke seats and licences; every admin mutation is written to the audit log.
- **SERVICES-FR-9**: Admins MUST be able to export `audit`, `events`, `sessions`, `asks`, `licenses`, `integrations`
  or `seats` as CSV or XLSX, with the same redaction as the console (credentials as last 4 only); each export writes
  one audit row with table, format, row count and filters, and exports are limited to 10 per minute per admin.
- **SERVICES-FR-10**: The meeting note-taker routes (`/v1/meetings/*`) MUST accept only requests signed with the
  device's own licence (a fleet-signed request gets 401), and only after the user's explicit opt-in; they are closed
  while the org switch is off or the kill switch is on. The meeting join link is sealed and returned only to the bot
  holding the claim. Stop-and-delete removes the transcript, stops the bot and refuses any new intent for that meeting.
- **SERVICES-FR-11**: Cloud speech sessions MUST refuse a fleet-signed request and fail closed without verified
  privacy evidence; the Operator keeps only session metadata, never audio or transcript text.
- **SERVICES-FR-12**: `GET /health` MUST be open and say whether the service is configured, never what a secret or
  binding holds.

### Cloudflare AI proxy

- **SERVICES-FR-13**: The proxy MUST serve only `POST /v1/chat/completions` (404 elsewhere, 405 on a wrong method)
  to callers presenting a configured proxy key (single shared key and/or a per-user key list), answering 401 otherwise
  without calling upstream. It injects the account token itself and never forwards the caller's key.
- **SERVICES-FR-14**: A malformed per-user key list MUST make the proxy refuse every request, and `/health` reports
  `configured: false`.
- **SERVICES-FR-15**: The proxy MUST forward only allowlisted models, refuse an output limit above 8192 tokens (and set
  8192 when none is given), refuse an oversized body with 413, and rate-limit per caller and fleet-wide before spending
  the account token (503 without its rate-limiter binding).
- **SERVICES-FR-16**: Streaming replies MUST pass through as they arrive; upstream error bodies are never relayed
  (429 is kept, upstream 5xx and fetch failures become 502).

### License server

- **SERVICES-FR-17**: `POST /activate` MUST consume one seat for a new machine on a valid licence, re-activate a known
  machine without consuming a seat, and refuse unknown, revoked or expired licences and a full licence
  (`seat_limit_reached`); it is rate-limited. When a signing key is configured, activate and heartbeat return a signed
  Ed25519 lease.
- **SERVICES-FR-18**: Admin routes MUST require the admin bearer token or a session cookie (HttpOnly, SameSite=Strict,
  12 hours); without a configured token they answer 503; an IP is locked out after 10 failed attempts. Freeing a seat
  is admin-only.
- **SERVICES-FR-19**: `POST /v1/licenses/activate` and `POST /v1/installs/register` MUST validate their body and then
  answer `activation_unavailable`, never inventing a licence or member number.
- **SERVICES-FR-20**: A deployed license server MUST refuse plain HTTP except `GET /health` and `GET /metrics`;
  `/health` never discloses the licence count.

### Meeting bot and intelligence plane

- **SERVICES-FR-21**: The bot MUST join as "Métis notes for <host>" with camera and microphone off (refusing to stay
  otherwise), post the announcement in the configured language (en, fr, pt, es, de) before accepting any audio, wait
  at most 10 minutes in a lobby, and re-announce for new participants at most once per minute.
- **SERVICES-FR-22**: The bot MUST stop within one audio frame, drop its buffers and have the meeting deleted when a
  participant types a stop phrase in any supported language; it also stops when the host removes it, when its lease
  is fenced, or at the next heartbeat after the kill switch or org switch turns off. Its audit trail is content-free.
- **SERVICES-FR-23**: The local intelligence-plane profile MUST run Postgres with vector search and the Hindsight API
  bound to loopback only, with test credentials and a mock model provider, and discard its data on shutdown. Nothing
  in it is deployed.
- **SERVICES-FR-24** (feature 003, 2026-11-19): A new profile MUST default to provider Dust (existing profiles and
  IT policy unchanged). Dust sign-in MUST pick the saved or policy workspace, or the only one, without asking, and the
  managed Dust CLI install MUST NOT block sign-in.
- **SERVICES-FR-25** (feature 003): Settings MUST show Account & AI, Meetings & audio, Appearance, Privacy, About and
  Advanced; every technical control lives in Advanced and older tab ids open the section that holds them.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| SERVICES-AC-1 | No admin identity, valid device signature | `/v1/admin/*` is called | 401 JSON | test `operator/src/index.test.ts` |
| SERVICES-AC-2 | An Access identity not on the allowlist | It opens the admin API | Refused | test `operator/src/index.test.ts` |
| SERVICES-AC-3 | A signed device request was accepted | The same nonce is sent again | Refused | test `operator/src/index.test.ts` |
| SERVICES-AC-4 | A seat heartbeats with coordinates | The Operator stores it | Edge geo is kept; client coordinates and IP are not | test `operator/src/index.test.ts` |
| SERVICES-AC-5 | Enrolment is paused | A device enrols | `enroll-paused`; after unpausing it succeeds | test `operator/src/enroll/enroll.test.ts` |
| SERVICES-AC-6 | A valid enrolment token | A device enrols with it | A 30-day `reporting` licence; the audit holds no licence string | test `operator/src/enroll/enroll.test.ts` |
| SERVICES-AC-7 | A qa or staging token | It is used against production | Refused | test `operator/src/enroll/enroll.test.ts` |
| SERVICES-AC-8 | A seat was revoked | The same device reinstalls and enrols | Refused | test `operator/src/enroll/enroll.test.ts` |
| SERVICES-AC-9 | Admin signed in | Exports a table as CSV | BOM-prefixed CSV, no-store, one `export` audit row | test `operator/src/routes/export.test.ts` |
| SERVICES-AC-10 | Admin signed in | Exports an unknown table | 400 | test `operator/src/routes/export.test.ts` |
| SERVICES-AC-11 | A request signed with the fleet secret | It calls any `/v1/meetings/*` route | 401 `license-required`; nothing registered | test `operator/src/routes/meeting-seat-licence.test.ts` |
| SERVICES-AC-12 | A registered meeting | A participant sends stop-and-delete | Transcript removed, bot fenced, re-intent refused | test `operator/src/routes/meeting-routes.test.ts` |
| SERVICES-AC-13 | No Authorization header | A completion is requested from the proxy | 401 and upstream is never called | test `cloudflare-proxy/src/index.test.ts` |
| SERVICES-AC-14 | Per-user key list is malformed | A caller presents the valid shared key | Refused | test `cloudflare-proxy/src/index.test.ts` |
| SERVICES-AC-15 | Proxy configured | A model outside the allowlist is requested | Refused without calling upstream | test `cloudflare-proxy/src/index.test.ts` |
| SERVICES-AC-16 | A licence at its seat cap | A new machine activates | `seat_limit_reached` | test `license-server/server.test.mjs` |
| SERVICES-AC-17 | A licence was revoked | Activate or heartbeat is called | Both refused | test `license-server/server.test.mjs` |
| SERVICES-AC-18 | Any valid body | `POST /v1/licenses/activate` | `activation_unavailable` | test `license-server/v1.test.mjs` |
| SERVICES-AC-19 | The bot is recording | A participant types a stop phrase | It stops within one frame and drops its buffers | test `meeting-bot/src/core/bot-runner.test.ts` |
| SERVICES-AC-20 | The local profile is up | A non-loopback client connects to Postgres or Hindsight | The ports are not reachable | by hand |
| SERVICES-AC-21 | New profile | Settings created | provider is dust | test `resources/metis/src/shared/default-provider.contract.test.ts` |
| SERVICES-AC-22 | Dust account with one workspace | Browser sign-in finishes | Signed in without a workspace question | test `resources/metis/src/renderer/src/features/dust-signin/dust-sign-in-flow.test.ts` |
| SERVICES-AC-23 | CLI download fails | Sign in to Dust | Sign-in completes | test `resources/metis/src/renderer/src/features/dust-signin/dust-sign-in-flow.test.ts` |
| SERVICES-AC-24 | Any older tab id | Settings opened on it | The section that holds its content | test `resources/metis/src/renderer/src/features/settings/settings-sections.test.ts` |

## Out of scope

- What the desktop app sends and when, and its Operator settings (Platform area; `docs/NETWORK-EGRESS.md`).
- Deploy, migrate, backup and secret rotation procedures (`docs/operator/RUNBOOKS.md`, the service READMEs).
- Hosting, region and owner of the intelligence plane (pending decision ADR-014).
- A real meeting-platform join adapter for the bot: only a test provider exists in `meeting-bot/`.

## Open questions

- Fleet secret: device requests authenticated by `verifyDeviceRequest` (`operator/src/device-auth.ts`) without a licence header still pass with the legacy fleet HMAC until `LEGACY_FLEET_HMAC_SUNSET_MS` (2027-06-30), then need a per-device licence. Update `operator/README.md` when it retires.
- The meeting bot has no production join adapter or deployment in this repository; how and where it runs is
  undecided.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Owner decisions recorded; comment/doc gaps fixed | — |
| 2026-11-12 | Desktop reaches these services only when configured; none ships (feature 002) | `002-windows-intune-delivery` |
| 2026-11-19 | Dust default, auto workspace, non-blocking CLI; Settings sections (FR-24, FR-25) | `003-friendly-app/` |
