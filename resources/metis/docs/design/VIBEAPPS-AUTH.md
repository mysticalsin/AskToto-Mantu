# Métis sign-in through VibeApps

Status: revision 2 (2026-11-26) implemented in code, see the next section; `LOCALLY_TESTED` not reached: tests run
in CI only. Graph removal dropped (owner decision 2026-11-26): Graph answers "not configured" under a VibeApps config.

Owner decision 2026-11-24: Métis stops signing users in with its own Microsoft Entra app registration (MSAL in the
desktop app) and uses the VibeApps sign-in instead.

## Revision 2: no identity service (current design)

Owner decision 2026-11-26: the desktop app uses the VibeApps sign-in directly, without the Métis identity service.

1. `signIn()` opens the Métis app URL on VibeApps in a Métis window with its own in-memory browser session
   (`src/main/auth-vibeapps-window.ts`: sandboxed, no Node, pop-ups refused, session erased on close).
2. VibeApps sends the person through the Mantu Microsoft sign-in and back.
3. After each navigation that lands on the VibeApps origin, Métis calls the platform's `GET <origin>/api/me` with that
   window's session (`src/main/auth-vibeapps.ts`). The first answer with `isAuthenticated: true` and an e-mail in the
   allowed domain opens the usual encrypted session; the window and its cookies are destroyed.

Observed on 2026-11-26: `/api/me` answers `{ user: { id, email, name, roles, isAuthenticated, ... } }` for a signed-in
browser (OBSERVED). It is not in the VibeApps authoring guide: confirm with the VibeApps admin that it is a stable,
supported endpoint (UNKNOWN).

What this changes against sections 4 and 5 below:

- No identity service, no Key Vault secrets, no signing keys, no degraded mode: the identity comes from VibeApps itself
  over TLS, through a session only that window holds. Section 4.3's header-trust blocker does not apply.
- Configuration (env or admin-trusted managed config only, never Settings or the per-user file, because it names the
  server whose answer about the user is believed): `METIS_IDENTITY_URL` / `url`, `AZURE_TENANT_ID` / `tenantId`,
  `ASKTOTO_ALLOWED_DOMAIN` / `allowedDomain`. `/api/me` reports no tenant; the session takes the configured one, which
  assumes VibeApps admits the Mantu tenant only (ASSUMED).
- The window follows Private View (hide from screen capture), refuses every permission request and pop-up, allows
  only https navigations, and its session is under the same managed `egressAllowlist` as the rest of the app. A seat
  with an allowlist must list the VibeApps host and the Microsoft sign-in hosts, or sign-in cannot complete.
- Each attempt starts from a blank session, so the person types their Microsoft credentials every time (no SSO with the
  system browser). An embedded window has no OS sign-in broker: a Conditional Access rule that requires a compliant
  device may refuse it (UNKNOWN for Mantu until tried).
- No silent re-validation: the session lasts the local maximum age (7 days), then the person signs in again.
- Operator SSO enrolment is unavailable under a VibeApps config (there is no proof Operator can verify); devices enrol
  with the token embedded in the build. The Operator Métis-token verifier (section 5.4) stays in the code, unused.
- The identity service (`vibeapps/app/`, sections 4.1 to 4.3) is not needed. It was deployed to `metis-dev` on
  2026-11-26 (run 517724) without secrets, so its sign-in answers 503; the landing page it serves is harmless.

Sections 1 to 8 below describe revision 1 and are kept for the record.

## 1. What changes for the user

- Sign-in opens the system browser on the Métis page on VibeApps. A user already signed in to VibeApps passes
  straight through; otherwise VibeApps shows the Microsoft sign-in for the Mantu tenant. The browser then hands the
  session back to Métis.
- Access is decided by VibeApps: only people VibeApps lets in can use Métis. Métis still checks the e-mail domain.
- The Outlook agenda, Outlook drafts and events, Teams transcript speaker names and the Microsoft 365 read tools
  disappear. Apple Calendar and every non-Microsoft connector stay.
- Existing users sign in once more after the update. Their local memory stays theirs (section 5.3).

## 2. What the current sign-in does, and what replaces it

| Today (`src/main/auth.ts`, MSAL) | After the switch |
|---|---|
| Mantu-only gate: tenant + `ASKTOTO_ALLOWED_DOMAIN` | VibeApps sign-in + domain check in the identity service and in the desktop app |
| Signed-in identity for the audit log and owner session | Métis session token (section 4) |
| Graph tokens: `calendar.ts`, `outlook-write.ts`, `graph-transcript.ts`, `features/m365/*`, Outlook connector grants (`graphScopeGrants`) | Removed (section 6) |
| Entra ID token for Operator enrolment (`auth-enrollment-token.ts` → `operator/src/entra-idtoken.ts`) | Métis enrolment token verified by Operator (section 5.4) |
| Speech auth lease bound to the session epoch | Unchanged, bound to the new session |
| Tenant for the memory partition (`auth-session-tenant.ts`) | Tenant claim set by the identity service (section 5.3) |

## 3. Facts this design relies on

| Fact | Label |
|---|---|
| `metis-dev` is registered on `dev.vibeapps.mantu.com`; an unsigned visit to `/run/metis-dev/` is redirected to the Mantu tenant's Microsoft sign-in | OBSERVED 2026-11-24 |
| VibeApps forwards `X-Forwarded-User-Email`, `X-Forwarded-User-Name` and `X-Forwarded-User-Id` to a containerapp, and nothing else about the user (no token, no tenant id) | PROVIDED (VibeApps authoring guide §5) |
| A container's own address can be reached without going through VibeApps, so those headers can be forged by a direct caller | PROVIDED (guide §5) |
| Containers must be safe to run as several instances: no in-memory sessions, state in Postgres or signed values | PROVIDED (guide §3a) |
| VibeApps only admits members of the Mantu tenant (no guests) | ASSUMED, to confirm with the VibeApps admin |

## 4. Design

### 4.1 Identity service on VibeApps

One `containerapp` resource `app` in the `metis` VibeApps app (`vibeapps/app/`), with a `keyvault` dependency for its
secrets. It serves both the landing page and the sign-in hand-off, which avoids depending on how VibeApps splits
`/run/<slug>/` between a static site and a container (UNKNOWN). It is stateless: nothing is kept in memory between
requests, and Key Vault secrets are loaded on the first request that needs them (retried after a minute, never on a
timer).

`GET /run/<slug>/auth/desktop/start?state=<s>&challenge=<c>&port=<p>`

1. Refuse the request unless it came through VibeApps (section 4.3) and the three `X-Forwarded-User-*` headers are
   present.
2. Refuse an e-mail outside the allowed domains (`METIS_ALLOWED_DOMAINS`).
3. Refuse `port` outside 1024–65535 and any `challenge` that is not a base64url SHA-256 (43 characters).
4. Sign a **session token** (section 4.2) bound to `challenge`.
5. Answer with an HTML page that names the account and asks the person to click **Continue to Métis**, which posts
   `state` and both tokens to `http://127.0.0.1:<p>/callback`. A form post keeps the tokens out of browser history and
   server logs. The page never submits by itself: any web site can open the start URL in a signed-in browser with a
   challenge and port of its choosing, and an automatic post would hand the tokens to whatever listens on that port.
   The page has no script and cannot be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`).

The page sends `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, and is never logged with its body.

### 4.2 Métis session token

A compact JWS signed with an Ed25519 key kept in the app's Key Vault. The format and its verifier live in
`src/shared/metis-identity-token.ts`; the signer is `vibeapps/app/src/tokens.mjs`. The app owner writes these secrets
with `az keyvault secret set`; until they exist the sign-in answers 503:

| Secret | Content |
|---|---|
| `metis-identity-signing-key` | Ed25519 private key, PKCS#8 PEM (`openssl genpkey -algorithm ed25519`) |
| `metis-tenant-id` | Mantu tenant id, written into `tid` |
| `metis-proxy-secret` | trust mode `proxy` only: the value the VibeApps proxy adds as `X-Metis-Proxy-Secret` |

| Claim | Value |
|---|---|
| `iss` | `metis-identity/<registered slug>` (`metis` in prod, `metis-dev` in dev) |
| `aud` | `metis-desktop` |
| `sub` | `X-Forwarded-User-Id` |
| `email`, `name` | from the headers, e-mail lower-cased |
| `tid` | the configured Mantu tenant id (`METIS_TENANT_ID`), see section 5.3 |
| `pkce` | the PKCE `challenge` |
| `trust` | `proxy` or `unverified` (section 4.3) |
| `iat`, `exp` | `exp = iat + 7 days`, the current `MAX_SESSION_AGE_MS` |
| `jti` | random 128-bit id |

The public key is built into the desktop app and set as an Operator secret; it is never fetched from behind VibeApps,
because VibeApps would demand a browser sign-in.

### 4.3 Header trust (blocker)

The service must only believe `X-Forwarded-User-*` on requests that came through VibeApps. Today the guide says the
container is reachable directly, so anyone could call it with forged headers and obtain a token for any Mantu user.
The VibeApps admin must provide one of: internal-only ingress for the container, an IP restriction to the VibeApps
proxy, or a proxy-added secret header the container can check. Status: `BLOCKED_EXTERNAL`; unblock step: ask the
VibeApps admin which of the three the platform supports.

Until then the service runs in **degraded mode** (owner decision 2026-11-26), bounded so the gap cannot reach users
unnoticed:

- `METIS_TRUST_MODE=unverified` (the Dockerfile default today) believes the headers without proof. The service refuses
  to start with it when `APP_ENVIRONMENT` is `prod`, so **a prod deployment of this image crash-loops on purpose**
  until the Dockerfile switches to `proxy` and the proxy can send its secret.
- Every token it signs carries `trust: "unverified"`. Every verifier refuses those unless told otherwise: Operator
  needs the issuer in `ENROLL_METIS_ALLOW_UNVERIFIED`, the desktop will need its own explicit switch.
- Residual risk, accepted as the usual limit of loopback sign-in for desktop apps: a site can open the start URL with
  its own challenge and port and talk the person into clicking **Continue**. The tokens then reach whatever listens on
  that port on the person's own machine (another local user, a low-trust local app). The click, the account shown and
  the warning are the mitigation.
- Accented names: Node reads header bytes as Latin-1. If VibeApps forwards `X-Forwarded-User-Name` as raw UTF-8, a
  name like "Hélène" is signed garbled (UNKNOWN until observed). The e-mail, which is what Métis checks, is ASCII.
- `METIS_TRUST_MODE=proxy` (the code default) checks `X-Metis-Proxy-Secret` against `metis-proxy-secret` in constant
  time and signs `trust: "proxy"`. It is ready for the third option above; the first two need no code change beyond
  switching the mode.

### 4.4 Desktop sign-in (`src/main/auth.ts`)

`signIn()` keeps its current shape (single flight, 300 s timeout, backoff, loopback server on `127.0.0.1` with a
dynamic port, `shell.openExternal`):

1. Generate `state` and a PKCE verifier; open
   `<METIS_IDENTITY_URL>/auth/desktop/start?state&challenge&port` in the system browser.
2. Accept exactly one `POST /callback`; check `state`.
3. Verify the token: Ed25519 signature with the built-in key, `iss`, `aud`, `exp`, `tid` equal to the configured
   tenant, e-mail domain allowed, and `pkce` equal to the S256 challenge of the verifier. The verifier never leaves the process, so a
   token captured from another sign-in is refused.
4. Store the session as today: encrypted with `safeStorage`, never logged.

Code: `src/main/auth-vibeapps.ts` (loopback flow, enrolment hand-off) and `src/main/auth-identity-config.ts`
(configuration), called from `signIn()` in `auth.ts`. The session, sticky flag, backoff, sign-in latch, audits and
owner boundary are the existing ones. No last-known-good config is written for this path.

Configuration, from the environment or the admin-trusted managed config only. Never the per-user
`managed-config.json` and never Settings: it decides which keys sign valid sessions and wins over every Entra source,
so a user-writable file could otherwise replace a fleet's Entra policy with a key its writer holds:

| env | managed-config `identity` block | |
|---|---|---|
| `METIS_IDENTITY_URL` | `url` | app base on VibeApps, https only |
| `METIS_IDENTITY_PUBLIC_KEYS` | `publicKeys` | raw Ed25519 keys, base64url |
| `METIS_IDENTITY_ISSUER` | `issuer` | `metis-identity/<slug>` |
| `AZURE_TENANT_ID` | `tenantId` | must equal the token's `tid` |
| `ASKTOTO_ALLOWED_DOMAIN` | `allowedDomain` | |
| `METIS_IDENTITY_ALLOW_UNVERIFIED` | `allowUnverified` | accept degraded-mode tokens; dev only |

A complete identity config wins over every Entra source, in `readConfig()` and in the speech lease's
`resolveLeaseConfig()` alike. It maps to a tenant + domain policy whose `clientId` is the marker `metis-vibeapps`, so
the Graph token, refresh probe and tenant back-fill paths answer "not configured" instead of calling MSAL. A release
build points at prod (`https://vibeapps.mantu.com/run/metis/`); only QA builds may point at dev.

Known edge: a VibeApps sign-in sets the sticky "configured" flag but writes no last-known-good config. If IT later
removes the identity config, the device stays walled with nothing to sign in with until IT restores a config (identity
or Entra); a stale Entra LKG from an earlier sign-in would be revived instead. Both need an admin change, so this is
accepted.

`AuthStatus.provider` tells the sign-in wall which flow runs, so the waiting hint asks the person to select
**Continue to Métis** in the browser.

Renewal: there is no silent refresh, because the desktop cannot call VibeApps without a browser cookie. When the
session reaches seven days the user signs in again; if their VibeApps cookie is still valid this is one browser tab
that closes itself.

## 5. Knock-on changes

### 5.1 Audit and owner session

`setAuditActor`, `owner-session-authority.ts` and the speech lease read the signed-in e-mail and session epoch from
`authStatus()`. Their inputs do not change, only where the session comes from.

### 5.2 Admin-managed config (Windows enterprise)

The `identity` block of the trusted managed file configures the VibeApps sign-in (section 4.4). Enforced sign-in
(`requireAuth`, `isAdminManagedEnforced`) keeps working unchanged. The Microsoft 365 feature reports
`not_configured` under a VibeApps config instead of calling MSAL with the marker client id.

### 5.3 Memory partition

Local memory is partitioned by tenant. VibeApps forwards no tenant id, so the identity service writes the configured
Mantu tenant id into `tid`. It is the same value MSAL reported, so a user's partition does not change. This holds only
if VibeApps admits no guests from other tenants (section 3); if it does, the service must refuse e-mails outside the
allowed domains (it already does) and the design stays correct for Mantu users only.

### 5.4 Operator enrolment

`POST /v1/enroll` method `sso` accepts a Métis enrolment token instead of an Entra ID token:

- The identity service issues it with the session token (`aud` `metis-operator`, valid 10 minutes, single use by
  `jti`). The desktop presents it with the sign-in's PKCE verifier in the body field `pkceVerifier`; otherwise
  enrolment waits for the next sign-in.
- `operator/src/metis-idtoken.ts` verifies it: Ed25519 only, issuer and audience pinned, keys from the Worker secret
  `ENROLL_METIS_PUBLIC_KEYS`, issued no more than 10 minutes ago and not in the future, `pkce` matching the verifier,
  domain allowlist, replay key `jti` through `store.takeNonce`.
- Degraded-mode tokens are accepted only from issuers named in `ENROLL_METIS_ALLOW_UNVERIFIED`, so turning it on for
  `metis-identity/metis-dev` never opens production. A Métis secret that is set but malformed answers
  `enroll-unconfigured` rather than falling back to Entra.
- The Entra verifier stays until every enrolled device runs the new build, then is removed in its own ticket.

### 5.5 Network egress

After section 6, no code calls `graph.microsoft.com` or `login.microsoftonline.com`; the only new host is the VibeApps
host of the build's environment. `src/main/net/egress-policy.ts` reads its allowed hostnames from settings, so the
change is in the documented and admin-managed host lists, not in code: update `docs/NETWORK-EGRESS.md` and
`src/shared/data-disclosure.ts` to match.

## 6. Removed with Microsoft Graph

| Remove | Notes |
|---|---|
| `src/main/calendar.ts` and the Outlook agenda UI | Apple Calendar stays |
| `src/main/outlook-write.ts`, Outlook connector kinds, `graphScopeGrants` in `connector-runtime.ts` | |
| `src/main/graph-transcript.ts` | Speaker names fall back to audio channels |
| `src/main/features/m365/*`, `src/renderer/src/features/settings/m365-copy.ts` | CAP-30 read tools |
| `src/main/auth-enrollment-token.ts`, MSAL parts of `auth.ts` and `auth-session-tenant.ts` | |
| `@azure/msal-node` in `package.json` | Lockfile change in its own commit |
| Graph consent prompts and copy in `Review.tsx`, Settings | |
| Cached MSAL data on disk | Deleted at first start by `credential-clearers.ts` |

Every removal deletes or rewrites its tests in the same change; `npm run check:skips` must stay clean.

## 7. Delivery order

Each step is its own ticket, tests first, tests in CI only (`AGENTS.md` §3).

1. **Header trust** (section 4.3). `BLOCKED_EXTERNAL`; degraded mode in the meantime.
2. **Identity service** (done in code): `vibeapps/app/`, tests in `vibeapps/app/test/` and
   `src/shared/metis-identity-token.test.ts`. Not deployed: `docs/vibeapps/AZURE-DEVOPS.md` forbids dev deployments
   from agents for this repository. The deploy is an `update` of `metis` with manifest
   `[{type: keyvault, name: vault}, {type: containerapp, name: app, path: app, port: 8080, dependsOn: [vault]}]`,
   run by a person.
3. **Operator verifier** (done in code): `operator/src/metis-idtoken.ts`, wired into `/v1/enroll` method `sso`. A
   token whose header says `EdDSA` goes to the Métis verifier when its secrets are set; anything else to Entra.
4. **Desktop sign-in swap** (done in code): active as soon as an identity config resolves (4.4). The enrolment
   runtime presents the Métis enrolment token once, with its verifier, within nine minutes of sign-in; after that,
   enrolment waits for the next sign-in.
5. **Graph removal** (section 6).
6. **Prod**: deploy the `metis` app to prod (human merge plus a second-person approval), point release builds at it.
7. **Clean-up**: remove the Entra enrolment path from Operator once no enrolled device uses it.

## 8. Deployment caveat

A VibeApps deploy commits only the package to the app repository and deletes everything else on the target branch. The
first dev deploy removed the Métis source from the `dev` branch of `metis`. A prod deploy opens a pull request into
`main`: check that it does not delete `resources/metis/` before anyone merges it, and settle with the VibeApps admin how
the app package and the Métis source share one repository.
