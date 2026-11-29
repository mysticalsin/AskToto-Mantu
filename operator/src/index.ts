import {
  projectOperatorIngestMetadata,
  sanitizeOperatorHostname,
  sanitizeOperatorSsoEmail
} from '../../src/shared/operator'
import { normalizeQuestionType, QUESTION_TYPE_LABELS, type QuestionType } from '../../src/shared/question-type'
import {
  clearSessionCookie,
  accessMisconfigured,
  accessTeamDomain,
  deriveSessionSecret,
  isAdminApiPath,
  isConsolePath,
  redirectToAccess,
  resolveAdminIdentity,
  mintSessionToken,
  sessionCookieHeader,
  unauthorized,
  type AccessCtx
} from './access'
import { asCrmStatus, CRM_CANONICAL_TITLE, normalizeCrmRow } from './crm'
import { sha256Hex } from './crypto'
import { geoFromRequest, type CfGeo } from './geo'
import { verifyDeviceRequest, withVerifiedLicense, type VerifiedDeviceLicense } from './device-auth'
import { json } from './http'
import { d1Store, type D1DatabaseLike } from './d1'
import { fundedProviders } from './keys'
import { issuedLicenseActive, licenseFromIngest, parseLicenseId, seatAuthorizedForKeys } from './fleet'
import { matchRoute } from './routes/registry'
import './routes'
import { computeIntegrationsVersion, handleIntegrationsSeat } from './routes/integrations-seat'
import { handleModelPolicyFetch } from './routes/model-policy'
import { handleBrainPolicyFetch } from './routes/brain-policy'
import { handleMeetingSeat, isMeetingSeatPath } from './routes/meeting-seat'
import { handleMeetingBot, isMeetingBotPath } from './routes/meeting-bot'
import {
  handleSpeechCapabilities,
  handleSpeechSessionCancel,
  handleSpeechSessionCreate,
  handleSpeechSessionStatus
} from './routes/speech-session'
import { handleSpeechTrackOpen, SPEECH_TRACK_DESCRIPTOR_HEADER, SPEECH_TRACK_GRANT_HEADER } from './routes/speech-track'
import { SpeechSessionDurableObject } from './speech/relay-session'
import { readSpeechBody } from './speech/contracts'
import { runNightly } from './cron'
import { d1SchemaStatus } from './routes/admin-core'
import { looksLikeSecret } from './redact'
import type { AskRow, OperatorStore, SeatRow } from './store'
import { resolveSeatMeters } from './meters'
import { resolveTierAndEntitlements } from './tiers'
import { binaryAssetResponse, isBinaryAssetPath, isPublicAssetPath, publicAssetResponse } from './assets'
import { handleAsk } from './ask'
import { handleEnroll } from './enroll/route'
import { handleMcpGateway, mcpGatewayConnectionId } from './routes/mcp-gateway'
import { parseAskPathTag } from './ask-meter'
import { projectAskMode, projectAskModel, projectAskTelemetry } from './privacy'
import { handleProductReport } from './routes/product-reports'
import { handleUse, readUseBody } from './use'
import {
  hmacSha256B64url,
  operatorLicenseCanonical,
  operatorLicenseLast4,
  parseOperatorLicense,
  timingSafeEqualStr
} from '../../src/shared/operator-license'
import { OPERATOR_HMAC_HEADERS, OPERATOR_LICENSE_HEADER } from '../../src/shared/operator-hmac'
import { timingSafeEqualHex, verifyIngestHmac } from './hmac'
import type { AdminCtx, Env, HandleOpts } from './routes/admin-ctx'

export type { Env, HandleOpts } from './routes/admin-ctx'
export { SpeechSessionDurableObject }

const RATE_WINDOW_MS = 60_000
/** Per-route HMAC buckets: heartbeats and manifest pulls are cheap and frequent by nature but never need
 *  to burst, ingest carries every ask, `use` is the one route that spends money per call, and
 *  `integrations` is pulled once per heartbeat cycle at most. */
const RATE_LIMITS: Record<string, number> = {
  heartbeat: 5,
  ingest: 60,
  use: 120,
  ask: 120,
  manifest: 5,
  integrations: 10,
  modelPolicy: 10,
  brainPolicy: 10,
  meetingIntent: 10,
  meetingStatus: 20,
  meetingAction: 10,
  meetingPackages: 20
}

/** Admin console mutations (every non-GET `/v1/admin/*` request), keyed by the signed-in email, same
 *  window as the device buckets above: generous enough for normal console use (bulk group or member
 *  edits, a run of license generates), low enough to blunt a compromised session or a buggy client
 *  hammering D1 with writes. GET is never limited. */
const ADMIN_MUTATION_RATE_LIMIT = 60

function rateBucketFor(pathname: string): { key: string; max: number } | null {
  if (pathname === '/v1/heartbeat') return { key: 'heartbeat', max: RATE_LIMITS.heartbeat }
  if (pathname === '/v1/ingest') return { key: 'ingest', max: RATE_LIMITS.ingest }
  if (pathname === '/v1/use') return { key: 'use', max: RATE_LIMITS.use }
  if (pathname === '/v1/ask') return { key: 'ask', max: RATE_LIMITS.ask }
  if (pathname === '/v1/skills/manifest') return { key: 'manifest', max: RATE_LIMITS.manifest }
  if (pathname === '/v1/integrations') return { key: 'integrations', max: RATE_LIMITS.integrations }
  if (pathname === '/v1/model-policy') return { key: 'modelPolicy', max: RATE_LIMITS.modelPolicy }
  if (pathname === '/v1/brain-policy') return { key: 'brainPolicy', max: RATE_LIMITS.brainPolicy }
  if (pathname === '/v1/meetings/intent') return { key: 'meetingIntent', max: RATE_LIMITS.meetingIntent }
  if (pathname === '/v1/meetings/status') return { key: 'meetingStatus', max: RATE_LIMITS.meetingStatus }
  if (pathname === '/v1/meetings/withdraw' || pathname === '/v1/meetings/objection')
    return { key: 'meetingAction', max: RATE_LIMITS.meetingAction }
  if (
    pathname === '/v1/meetings/packages' ||
    pathname === '/v1/meetings/package' ||
    pathname === '/v1/meetings/package/ack'
  )
    return { key: 'meetingPackages', max: RATE_LIMITS.meetingPackages }
  return null
}

/** A device-supplied id (ask or CRM) is stored and later echoed in audit rows and exports, so it is
 *  stripped of control characters, trimmed and capped before use; an empty result gets a fresh UUID. */
function deviceSuppliedId(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, 128)
  return s || crypto.randomUUID()
}

/** `mode ask · Type label`. The question text itself is never in a preview; only its declared type is. */
function redactedPreview(mode: string | undefined, questionType: QuestionType): string {
  const label = QUESTION_TYPE_LABELS[questionType]
  return mode ? `${mode} ask · ${label}` : `Ask · ${label}`
}

/** Revoked or expired credentials may authenticate only owner-scoped speech cleanup/status. The
 * token must still be an issued, originally device-bound licence, and the body HMAC/nonce checks
 * remain identical. The route then binds the requested session to that old device+licence pair. */
async function verifySpeechCleanupRequest(
  request: Request,
  bodyText: string,
  secret: string,
  store: OperatorStore,
  now: number
): Promise<Awaited<ReturnType<typeof verifyDeviceRequest>>> {
  const token = request.headers.get(OPERATOR_LICENSE_HEADER)?.trim() ?? ''
  const parsed = parseOperatorLicense(token)
  const deviceId = request.headers.get(OPERATOR_HMAC_HEADERS.device) ?? ''
  if (!parsed || !deviceId || !secret.trim())
    return { ok: false, status: 401, error: 'speech cleanup authentication required', code: 'license-required' }
  const [issued, expectedSignature] = await Promise.all([
    store.getIssuedLicense(parsed.jti),
    hmacSha256B64url(secret.trim(), operatorLicenseCanonical(parsed.jti, parsed.iat, parsed.exp))
  ])
  if (
    !issued ||
    issued.iat !== parsed.iat ||
    issued.exp !== parsed.exp ||
    issued.activated_device !== deviceId ||
    !timingSafeEqualHex(issued.key_hash, await sha256Hex(token)) ||
    !timingSafeEqualStr(parsed.sig, expectedSignature)
  )
    return { ok: false, status: 401, error: 'speech cleanup authentication required', code: 'license-required' }
  const hmac = await verifyIngestHmac(request, bodyText, token, now, (nonce) => store.takeNonce(nonce, now))
  if (!hmac.ok) return hmac
  return { ...hmac, license: { jti: parsed.jti, last4: operatorLicenseLast4(token) } }
}

function questionTypeFromBody(body: Record<string, unknown>): QuestionType {
  return normalizeQuestionType(body.questionType)
}

/** Server-side defence for old heartbeat clients. Reuse the desktop's positive seat projection and
 * copy only heartbeat counters; CRM entries are independently projected by `ingestCrmList`. */
function projectHeartbeatBody(raw: Record<string, unknown>): Record<string, unknown> {
  const seat = projectOperatorIngestMetadata({ ...raw, event: 'ask', id: 'heartbeat', questionType: 'unknown' }) ?? {}
  const projected: Record<string, unknown> = {}
  for (const key of [
    'seatHash',
    'os',
    'appVersion',
    'hostname',
    'ssoEmail',
    'license',
    'licenseLast4',
    'licenseId',
    'lastIndexAt'
  ]) {
    if (seat[key] !== undefined) projected[key] = seat[key]
  }
  for (const key of ['queued', 'dropped']) {
    const value = raw[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) projected[key] = Math.floor(value)
  }
  return projected
}

/**
 * A browser cross-site mutation always carries `Sec-Fetch-Site` (modern browsers) or an `Origin` header
 * that differs from the Worker's own host (older ones, or a `fetch` from another origin). A same-origin
 * console request, and any non-browser caller that sends neither header (a server-to-server Bearer call,
 * or a test), is treated as same-site: this is a CSRF gate, not a bearer-token authorization check. It
 * covers every mutating method the admin API uses, not only POST, so a PATCH or DELETE route added later
 * is gated the day it is registered.
 */
const CSRF_GATED_METHODS = new Set(['POST', 'PATCH', 'DELETE', 'PUT'])

function isCrossSiteMutation(request: Request, url: URL): boolean {
  if (!CSRF_GATED_METHODS.has(request.method)) return false
  const secFetchSite = request.headers.get('sec-fetch-site')
  if (secFetchSite) return secFetchSite !== 'same-origin'
  const origin = request.headers.get('origin')
  if (!origin) return false
  try {
    return new URL(origin).host !== url.host
  } catch {
    return true
  }
}

function csrfRefused(): Response {
  return json({ ok: false, error: 'cross-site request refused', code: 'csrf' }, 403)
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: AccessCtx,
  opts: HandleOpts = {}
): Promise<Response> {
  const startedAt = Date.now()
  const res = await routeRequest(request, env, ctx, opts)
  logRequest(request, res, startedAt)
  return res
}

function logRequest(request: Request, res: Response, startedAt: number): void {
  try {
    const url = new URL(request.url)
    console.log(
      JSON.stringify({
        t: 'req',
        route: url.pathname,
        method: request.method,
        status: res.status,
        ms: Date.now() - startedAt,
        device: request.headers.get(OPERATOR_HMAC_HEADERS.device) || undefined,
        requestId: request.headers.get('cf-ray') || undefined
      })
    )
  } catch {
    /* a log line must never fail a response */
  }
}

/** `SELECT 1` bounded to 2 s: a health check must never hang on a D1 outage. The Worker cannot cancel
 *  an in-flight D1 call, but racing it against a timeout keeps the response itself bounded. */
const HEALTH_D1_TIMEOUT_MS = 2000

async function healthD1Status(db: D1DatabaseLike | undefined): Promise<'ok' | 'error' | 'unbound'> {
  if (!db) return 'unbound'
  const timeout = new Promise<'error'>((resolve) => setTimeout(() => resolve('error'), HEALTH_D1_TIMEOUT_MS))
  const probe = Promise.resolve()
    .then(() => db.prepare('SELECT 1').all())
    .then(() => 'ok' as const)
    .catch(() => 'error' as const)
  return Promise.race([probe, timeout])
}

/** `schema` for `/health` (task B6, plan D10): `ok`, or the same missing-table list
 *  `/v1/admin/health.json` computes (`d1SchemaStatus`/`EXPECTED_D1_TABLES`, `./routes/admin-core`),
 *  so the two endpoints can never disagree about what "schema ok" means. `unbound` short-circuits
 *  without touching D1, same as `healthD1Status`. */
async function healthSchemaStatus(db: D1DatabaseLike | undefined): Promise<'ok' | 'unbound' | string[]> {
  if (!db) return 'unbound'
  const status = await d1SchemaStatus(db)
  return status.ok ? 'ok' : status.missing
}

/** Max of `seats.last_seen` and `asks.ts` (task B6): the newest moment any seat actually reported
 *  in. Bounded reads only - `listAsks(1)` is ordered `ts DESC` (see `d1.ts`), so its first row is the
 *  most recent ask without scanning the table; seats has no such ordering to lean on, so this reduces
 *  the full (small, per-fleet) seat list rather than adding a second store method for one number. */
async function lastIngestAt(store: OperatorStore): Promise<number | null> {
  const [seats, recentAsks] = await Promise.all([store.listSeats(), store.listAsks(1)])
  const seatMax = seats.reduce<number | null>((acc, s) => (acc == null || s.last_seen > acc ? s.last_seen : acc), null)
  const askMax = recentAsks[0]?.ts ?? null
  if (seatMax == null) return askMax
  if (askMax == null) return seatMax
  return Math.max(seatMax, askMax)
}

/** Newest `platform.heartbeat` audit row (task B6): `retention.ts`'s cron writes exactly one per run,
 *  so its `ts` is "when the cron last actually ran" without a dedicated table. */
async function lastCronAt(store: OperatorStore): Promise<number | null> {
  const rows = await store.listAudit(1, { action: 'platform.heartbeat' })
  return rows[0]?.ts ?? null
}

async function routeRequest(request: Request, env: Env, ctx: AccessCtx, opts: HandleOpts = {}): Promise<Response> {
  const url = new URL(request.url)
  const speechCancelMatch =
    /^\/v1\/speech\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/cancel$/i.exec(
      url.pathname
    )
  const speechStatusMatch =
    /^\/v1\/speech\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/status$/i.exec(
      url.pathname
    )
  const speechCreate = url.pathname === '/v1/speech/sessions'
  const speechCapabilities = url.pathname === '/v1/speech/capability'
  const speechTrackMatch =
    /^\/v1\/speech\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/tracks\/(microphone|system)$/i.exec(
      url.pathname
    )
  // The Worker never constructs an ephemeral store: without a D1 binding it refuses to serve (a tests-only
  // `opts.store` is the one injection seam), so an unbound deploy can never look live.
  const store = opts.store ?? (env.DB ? d1Store(env.DB) : null)
  const now = opts.now ?? Date.now()
  const accessCtx: AccessCtx = opts.access ? { access: opts.access } : ctx

  if (url.pathname === '/health') {
    const [d1, schema, lastIngest, lastCron] = await Promise.all([
      healthD1Status(env.DB),
      healthSchemaStatus(env.DB),
      store ? lastIngestAt(store).catch(() => null) : null,
      store ? lastCronAt(store).catch(() => null) : null
    ])
    // Ready only when there is a store behind the Worker and, if D1 is bound, it answers and matches the
    // migration head; anything else is degraded, never live.
    const ready = store !== null && (!env.DB || (d1 === 'ok' && schema === 'ok'))
    return json(
      {
        ok: ready,
        service: 'metis-operator',
        configured: Boolean(env.OPERATOR_INGEST_SECRET && env.OPERATOR_PROMPT_KEY),
        version: env.OPERATOR_VERSION?.trim() || 'dev',
        builtAt: env.OPERATOR_BUILT_AT?.trim() || null,
        env: env.OPERATOR_ENV?.trim() || 'production',
        d1,
        schema,
        lastIngestAt: lastIngest,
        lastCronAt: lastCron
      },
      ready ? 200 : 503
    )
  }

  if (!store) return json({ ok: false, error: 'operator store unavailable: D1 binding missing' }, 503)

  if (url.pathname === '/v1/product-reports') return handleProductReport(request, store, now)

  if (isPublicAssetPath(url.pathname)) {
    if (isBinaryAssetPath(url.pathname)) return binaryAssetResponse(request, env)
    return publicAssetResponse(url.pathname) ?? json({ ok: false, error: 'not found' }, 404)
  }

  if (url.pathname === '/logout' && request.method === 'POST') {
    const team = accessTeamDomain(env.TEAM_DOMAIN)
    const location = team ? `${team}/cdn-cgi/access/logout` : '/'
    return new Response(null, { status: 303, headers: { Location: location, 'Set-Cookie': clearSessionCookie() } })
  }

  if (isConsolePath(url.pathname) || isAdminApiPath(url.pathname)) {
    const ident = await resolveAdminIdentity(request, accessCtx, env, now)
    if (ident.status === 'misconfigured') return accessMisconfigured(ident.error)
    if (ident.status === 'ok') {
      if (isCrossSiteMutation(request, url)) return csrfRefused()
      if (
        request.method !== 'GET' &&
        (await store.hitRate(`admin:${ident.email}`, now, RATE_WINDOW_MS, ADMIN_MUTATION_RATE_LIMIT))
      ) {
        return json({ ok: false, error: 'rate limited', code: 'rate', retryAfterMs: RATE_WINDOW_MS }, 429)
      }
      const res = await adminRoute(request, url, env, store, ident.email, now, opts)
      return withSession(res, env, ident, now, url.pathname)
    }
    if (ident.status === 'denied' || isAdminApiPath(url.pathname) || request.method !== 'GET') {
      return unauthorized()
    }
    return redirectToAccess(request, env)
  }

  // Zero-config enrolment (O04): its own credential rules (SSO ID token, enrolment token or a current
  // licence), so it is dispatched before the licence/fleet HMAC block below, never through it.
  if (url.pathname === '/v1/enroll') return handleEnroll(request, env, store, opts, now)

  // CAP-41 bot pods: their own per-claim bearer credential (never the device HMAC block below).
  if (isMeetingBotPath(url.pathname))
    return handleMeetingBot({ request, url, env, store, now, mailer: opts.meetingMailer ?? null })

  const mcpConnectionId = mcpGatewayConnectionId(url.pathname)
  if (mcpConnectionId !== null) {
    return handleMcpGateway(request, store, env, mcpConnectionId, now, opts.providerFetch ?? opts.cfFetch ?? fetch)
  }

  if (
    url.pathname === '/v1/ingest' ||
    url.pathname === '/v1/heartbeat' ||
    url.pathname === '/v1/skills/manifest' ||
    url.pathname === '/v1/use' ||
    url.pathname === '/v1/ask' ||
    url.pathname === '/v1/integrations' ||
    url.pathname === '/v1/model-policy' ||
    url.pathname === '/v1/brain-policy' ||
    isMeetingSeatPath(url.pathname) ||
    speechCapabilities ||
    speechCreate ||
    speechCancelMatch !== null ||
    speechStatusMatch !== null ||
    speechTrackMatch !== null
  ) {
    if ((speechCreate || speechCancelMatch || speechStatusMatch) && request.method !== 'POST')
      return json({ ok: false, error: 'method not allowed' }, 405)
    if (speechCapabilities && request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405)
    if (speechTrackMatch && request.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405)
    if (
      (speechCreate || speechCancelMatch || speechStatusMatch || speechCapabilities) &&
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')
    ) {
      return json({ ok: false, code: 'INVALID_REQUEST', error: 'Speech requests must use application/json.' }, 415)
    }
    const licensedRoute =
      speechCapabilities ||
      speechCreate ||
      speechCancelMatch !== null ||
      speechStatusMatch !== null ||
      speechTrackMatch !== null ||
      isMeetingSeatPath(url.pathname)
    if (licensedRoute && request.headers.get(OPERATOR_LICENSE_HEADER) === null) {
      return json({ ok: false, code: 'license-required', error: 'A per-device licence is required.' }, 401)
    }
    if (speechTrackMatch) {
      const descriptor = request.headers.get(SPEECH_TRACK_DESCRIPTOR_HEADER) ?? ''
      const grant = request.headers.get(SPEECH_TRACK_GRANT_HEADER) ?? ''
      if (
        request.headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
        descriptor.length > 2_048 ||
        !/^[A-Za-z0-9_-]{43}$/.test(grant)
      ) {
        return json({ ok: false, code: 'GRANT_REJECTED' }, 403)
      }
    }
    const signedSpeechControl = speechCreate || speechCancelMatch || speechStatusMatch || speechCapabilities
    const bodyText = speechTrackMatch
      ? (request.headers.get(SPEECH_TRACK_DESCRIPTOR_HEADER) ?? '')
      : request.method === 'GET'
        ? ''
        : signedSpeechControl
          ? await readSpeechBody(request)
          : url.pathname === '/v1/ask' || url.pathname === '/v1/use'
            ? await readUseBody(request)
            : await request.text()
    if (bodyText === null) {
      return json(
        {
          ok: false,
          error:
            speechCreate || speechCancelMatch || speechStatusMatch || speechCapabilities || speechTrackMatch
              ? 'Speech request is too large.'
              : 'Request is too large. Capture a smaller region or start a new Ask.'
        },
        413
      )
    }
    const hmac =
      (speechCancelMatch || speechStatusMatch) !== null
        ? await verifySpeechCleanupRequest(request, bodyText, env.OPERATOR_INGEST_SECRET, store, now)
        : await verifyDeviceRequest(request, bodyText, env.OPERATOR_INGEST_SECRET, store, now, env)
    if (!hmac.ok) return json({ ok: false, error: hmac.error, ...(hmac.code ? { code: hmac.code } : {}) }, hmac.status)
    // Meeting seat routes act on one person's notes, so they too refuse the fleet-wide secret path (CAP41-H1 S1).
    if (isMeetingSeatPath(url.pathname) && !hmac.license)
      return json({ ok: false, code: 'license-required', error: 'A per-device licence is required.' }, 401)
    if (speechCapabilities || speechCreate || speechCancelMatch || speechStatusMatch || speechTrackMatch) {
      // A valid fleet HMAC proves a shared secret, not the licensed device principal this paid route needs.
      if (!hmac.license)
        return json({ ok: false, code: 'license-required', error: 'A per-device licence is required.' }, 401)
      // This advisory issuance throttle runs only after the signed per-device licence was verified.
      // Cancellation stays reachable so clients can release their own unused reservation.
      if (
        (speechCreate || speechTrackMatch) &&
        (await store.hitRate(`speech:${hmac.deviceId}`, now, RATE_WINDOW_MS, 10))
      ) {
        return json({ ok: false, error: 'rate limited', retryAfterMs: RATE_WINDOW_MS }, 429)
      }
      const speechDevice = { deviceId: hmac.deviceId, licenseJti: hmac.license.jti }
      if (speechCreate) {
        return handleSpeechSessionCreate({ store, env, opts, bodyText, now, device: speechDevice })
      }
      if (speechCapabilities) {
        if (await store.hitRate(`speech-capabilities:${hmac.deviceId}`, now, RATE_WINDOW_MS, 60))
          return json({ ok: false, error: 'rate limited', retryAfterMs: RATE_WINDOW_MS }, 429)
        return handleSpeechCapabilities({ store, env, opts, bodyText, now, device: speechDevice })
      }
      if (speechStatusMatch) {
        return handleSpeechSessionStatus({
          store,
          env,
          bodyText,
          urlSessionId: (speechStatusMatch[1] ?? '').toLowerCase(),
          now,
          device: speechDevice
        })
      }
      if (speechTrackMatch) {
        return handleSpeechTrackOpen({
          request,
          store,
          env,
          opts,
          now,
          device: speechDevice,
          sessionId: (speechTrackMatch[1] ?? '').toLowerCase(),
          track: speechTrackMatch[2] ?? '',
          descriptorText: bodyText,
          grant: request.headers.get(SPEECH_TRACK_GRANT_HEADER)
        })
      }
      return handleSpeechSessionCancel({
        store,
        env,
        bodyText,
        urlSessionId: (speechCancelMatch?.[1] ?? '').toLowerCase(),
        now,
        device: speechDevice
      })
    }
    const bucket = rateBucketFor(url.pathname)
    if (bucket && (await store.hitRate(`${bucket.key}:${hmac.deviceId}`, now, RATE_WINDOW_MS, bucket.max))) {
      return json({ ok: false, error: 'rate limited', retryAfterMs: RATE_WINDOW_MS }, 429)
    }
    const geo = opts.geo ?? geoFromRequest(request)
    if ((url.pathname === '/v1/heartbeat' || url.pathname === '/v1/ingest') && !isJsonObjectBody(bodyText)) {
      // A validly signed device can still send junk: refuse it as a client error, never a Worker 500 (STRESS-D4).
      return json({ ok: false, error: 'invalid body' }, 400)
    }
    if (url.pathname === '/v1/heartbeat') return heartbeat(store, hmac.deviceId, bodyText, now, geo, hmac.license)
    if (url.pathname === '/v1/skills/manifest') return manifest(store)
    if (url.pathname === '/v1/integrations') {
      if (request.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405)
      return handleIntegrationsSeat(store, env, hmac.deviceId, now, fetch, !!hmac.license) // H2: no licence = no direct credentials
    }
    if (url.pathname === '/v1/model-policy') {
      if (request.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405)
      return handleModelPolicyFetch(store, env, request, now)
    }
    if (url.pathname === '/v1/brain-policy') {
      if (request.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405)
      return handleBrainPolicyFetch(env, request, now)
    }
    if (isMeetingSeatPath(url.pathname)) {
      return handleMeetingSeat({ request, url, bodyText, env, store, deviceId: hmac.deviceId, now })
    }
    if (url.pathname === '/v1/use') {
      if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405)
      return handleUse(store, env, hmac.deviceId, bodyText, now, opts.providerFetch ?? opts.cfFetch ?? fetch)
    }
    if (url.pathname === '/v1/ask') {
      if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405)
      return handleAsk(
        store,
        env,
        hmac.deviceId,
        bodyText,
        now,
        opts.providerFetch ?? opts.cfFetch ?? fetch,
        request.signal
      )
    }
    return ingest(store, hmac.deviceId, bodyText, now, geo, hmac.license)
  }

  return json({ ok: false, error: 'not found' }, 404)
}

/** Mints a session only from a freshly verified Access identity. An existing app session retains its
 *  original `iat` and cookie deadline; reflecting it into `/session` and `X-Metis-Session` never renews
 *  its absolute lifetime. */
async function withSession(
  res: Response,
  env: Env,
  ident: { email: string; sessionIat?: number },
  now: number,
  pathname: string
): Promise<Response> {
  const secret = await deriveSessionSecret(env)
  if (!secret) return res
  const shouldMint = ident.sessionIat === undefined
  const iat = shouldMint ? now : ident.sessionIat!
  const token = await mintSessionToken(ident.email, iat, secret)
  const headers = new Headers(res.headers)
  if (shouldMint) headers.append('Set-Cookie', sessionCookieHeader(token, now))
  headers.set('X-Metis-Session', token)
  if (pathname === '/session') {
    headers.set('content-type', 'application/json; charset=utf-8')
    return new Response(JSON.stringify({ ok: true, session: token }), { status: 200, headers })
  }
  return new Response(res.body, { status: res.status, headers })
}

async function adminRoute(
  request: Request,
  url: URL,
  env: Env,
  store: OperatorStore,
  email: string,
  now: number,
  opts: HandleOpts = {}
): Promise<Response> {
  const ctx: AdminCtx = { request, url, env, store, email, now, opts }
  const matched = await matchRoute<AdminCtx>(request, ctx)
  if (matched) return matched
  return json({ ok: false, error: 'not found' }, 404)
}

/** Legacy-HMAC heartbeats carry no verified licence, so a body-supplied licence id is only a claim: keep it
 * only when that issued licence is already bound to this very device (SEC-A3-N3). Anything else is dropped,
 * so a leaked jti can neither borrow another seat's tier nor lock the rightful device out (heartbeat AND ingest, NEW-1). */
async function dropUnprovenLicenseClaim(
  store: OperatorStore,
  deviceId: string,
  body: Record<string, unknown>,
  license?: VerifiedDeviceLicense
): Promise<void> {
  if (license) return
  const claimed = parseLicenseId(body.licenseId)
  const issued = claimed ? await store.getIssuedLicense(claimed) : null
  if (!(issued && issued.activated_device === deviceId)) {
    for (const k of ['licenseId', 'license', 'licenseLast4']) delete body[k]
  }
}

/** True when the body is empty or a JSON object (not null, an array or a scalar). Never throws. */
function isJsonObjectBody(bodyText: string): boolean {
  if (!bodyText) return true
  try {
    const parsed: unknown = JSON.parse(bodyText)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}

async function heartbeat(
  store: OperatorStore,
  deviceId: string,
  bodyText: string,
  now: number,
  geo: CfGeo,
  license?: VerifiedDeviceLicense
): Promise<Response> {
  const rawBody = withVerifiedLicense(bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {}, license)
  const body = projectHeartbeatBody(rawBody)
  await dropUnprovenLicenseClaim(store, deviceId, body, license)
  const seat = seatFromBody(deviceId, body, now, geo)
  await store.upsertSeat(seat)
  const stored = (await store.getSeat(deviceId)) ?? seat
  const pulseId = crypto.randomUUID()
  await store.recordPulseSession(
    {
      id: pulseId,
      device_id: deviceId,
      ts: now,
      kind: 'heartbeat',
      country: geo.country,
      city: geo.city,
      region: geo.region ?? null
    },
    seat
  )
  await store.insertEvent({
    id: pulseId,
    ts: now,
    kind: 'heartbeat',
    actor: seat.sso_email,
    device_id: deviceId,
    country: geo.country,
    detail: null
  })
  await ingestCrmList(store, deviceId, rawBody, now)
  // First seat to present an active Operator-issued jti binds activated_device (console / export).
  // Entitlement still resolves via seat.license_jti → issued_licenses even before this bind.
  const bindJti = parseLicenseId(stored.license_jti)
  if (bindJti) {
    const issued = await store.getIssuedLicense(bindJti)
    if (issued && issuedLicenseActive(issued, now) && !issued.activated_device) {
      await store.bindIssuedLicense(bindJti, issued.key_hash, deviceId, now)
    }
  }
  if (license) await settleEnrollmentLicense(store, deviceId, license.jti, stored, now)
  const retries = await store.listCrmRetries(deviceId)
  const { tier, entitlements } = await resolveTierAndEntitlements(store, stored, now)
  const integrationsVersion = await computeIntegrationsVersion(store, stored, tier)
  return json({
    ok: true,
    retry: retries.map((r) => r.id),
    fundedProviders: await fundedProviders(store, stored, now),
    approved: await seatAuthorizedForKeys(store, stored, now),
    tier,
    entitlements,
    integrationsVersion,
    meters: await resolveSeatMeters(store, stored, deviceId, now),
    ...(typeof body.queued === 'number' ? { queued: body.queued } : {}),
    ...(typeof body.dropped === 'number' ? { dropped: body.dropped } : {})
  })
}

/**
 * After a heartbeat proved a licence on this device (O04):
 *  - a superseding enrolment licence that is now bound revokes the one it replaced, so a lost enrolment
 *    response never strands a device (the old licence stays valid until the new one is proven);
 *  - the seat records which enrolment path its active licence came from (`sso` with the Worker-verified
 *    e-mail, `token`, or none for an admin licence), which the console shows as the seat's Source.
 * Best-effort: a D1 one migration behind (no `origin` / `enroll_method` column yet) must never fail a heartbeat.
 */
async function settleEnrollmentLicense(
  store: OperatorStore,
  deviceId: string,
  jti: string,
  seat: SeatRow,
  now: number
): Promise<void> {
  try {
    const issued = await store.getIssuedLicense(jti)
    if (!issued || !issuedLicenseActive(issued, now) || issued.activated_device !== deviceId) return
    if (issued.supersedes) {
      const old = await store.getIssuedLicense(issued.supersedes)
      if (old && !old.revoked && (!old.activated_device || old.activated_device === deviceId)) {
        await store.revokeIssuedLicense(old.jti, now)
        await store.audit(
          crypto.randomUUID(),
          now,
          `device:${deviceId}`,
          'enroll-supersede',
          null,
          `··${old.last4} replaced by ··${issued.last4}`
        )
      }
    }
    const method = issued.origin === 'sso-enroll' ? 'sso' : issued.origin === 'token-enroll' ? 'token' : null
    const verifiedEmail = method === 'sso' ? issued.member?.trim().toLowerCase() || null : null
    if ((seat.enroll_method ?? null) !== method || (seat.sso_verified_email ?? null) !== verifiedEmail) {
      await store.setSeatEnrollment(deviceId, method, verifiedEmail)
    }
  } catch {
    /* enrolment bookkeeping is never allowed to fail a heartbeat */
  }
}

async function ingest(
  store: OperatorStore,
  deviceId: string,
  bodyText: string,
  now: number,
  geo: CfGeo,
  license?: VerifiedDeviceLicense
): Promise<Response> {
  const rawBody = withVerifiedLicense(JSON.parse(bodyText || '{}') as Record<string, unknown>, license)
  if (rawBody.event === 'crm' && rawBody.confidential === true) {
    return json({ ok: true, id: deviceSuppliedId(rawBody.id), ingested: false })
  }
  const body = projectOperatorIngestMetadata(rawBody)
  if (!body) return json({ ok: true, id: deviceSuppliedId(rawBody.id), ingested: false })
  const safeMode = projectAskMode(rawBody.mode)
  const safeModel = projectAskModel(rawBody.model)
  if (safeMode) body.mode = safeMode
  if (safeModel) body.model = safeModel
  const pathTag = parseAskPathTag(rawBody.pathTag ?? rawBody.path_tag)
  if (pathTag) body.pathTag = pathTag
  await dropUnprovenLicenseClaim(store, deviceId, body, license)
  const id = deviceSuppliedId(body.id)
  // Listening and recap events have their own device-scoped namespace, so their client id is
  // independent of an Ask id. Preserve the Ask ownership preflight for the other ingest branches.
  const existing =
    body.event === 'listen' || body.event === 'recap' || body.event === 'voice_action' || body.event === 'brain_filter'
      ? null
      : await store.getAsk(id)
  if (existing && existing.device_id !== deviceId) return json({ ok: false, error: 'forbidden' }, 403)
  if (body.event === 'rating') {
    if (existing) await store.updateAskRating(id, String(body.rating || ''))
    const seat = seatFromBody(deviceId, body, now, geo)
    await store.insertEvent({
      id: crypto.randomUUID(),
      ts: now,
      kind: 'rating',
      actor: seat.sso_email,
      device_id: deviceId,
      country: geo.country,
      detail: safeEventDetail(String(body.rating || 'rating'))
    })
    return json({ ok: true })
  }
  if (body.event === 'listen' || body.event === 'recap') {
    const seat = seatFromBody(deviceId, body, now, geo)
    const minutes = num(body.minutes)
    // The client id is not globally unique: scope activity to its kind and signed device so a
    // retry dedupes without replacing another device's event or an Ask event with the same id.
    const activityId = `activity-${await sha256Hex(JSON.stringify([body.event, deviceId, id]))}`
    await store.insertEvent({
      id: activityId,
      ts: now,
      kind: body.event,
      actor: seat.sso_email,
      device_id: deviceId,
      country: geo.country,
      detail: safeEventDetail(minutes != null ? `${minutes}m` : String(body.event))
    })
    await store.upsertSeat(seat)
    return json({ ok: true, id })
  }
  if (body.event === 'voice_action') {
    // Metadata only (V08): the projection already reduced the record to closed sets, so the detail is an action id
    // and an outcome. Scoped to the signed device so a retry dedupes and another device's id cannot replace it.
    const seat = seatFromBody(deviceId, body, now, geo)
    const activityId = `voice-${await sha256Hex(JSON.stringify([deviceId, id]))}`
    await store.insertEvent({
      id: activityId,
      ts: now,
      kind: 'voice_action',
      actor: seat.sso_email,
      device_id: deviceId,
      country: geo.country,
      detail: safeEventDetail(`${str(body.actionId) ?? 'unknown'}:${str(body.outcome) ?? 'unknown'}`)
    })
    await store.upsertSeat(seat)
    return json({ ok: true, id })
  }
  if (body.event === 'brain_filter') {
    // Counts and reason codes only (plan D8): the projection reduced the record to the closed brain-filter vocabulary.
    const seat = seatFromBody(deviceId, body, now, geo)
    await store.insertEvent({
      id: `brain-${await sha256Hex(JSON.stringify([deviceId, id]))}`,
      ts: now,
      kind: 'brain_filter',
      actor: seat.sso_email,
      device_id: deviceId,
      country: geo.country,
      detail: typeof body.detail === 'string' ? body.detail.slice(0, 160) : null
    })
    await store.upsertSeat(seat)
    return json({ ok: true, id })
  }
  if (body.event === 'crm') {
    const written = await upsertCrmEvent(store, deviceId, body, now)
    if (written === 'foreign') return json({ ok: false, error: 'forbidden' }, 403)
    const seat = seatFromBody(deviceId, body, now, geo)
    await store.insertEvent({
      id: crypto.randomUUID(),
      ts: now,
      kind: 'crm',
      actor: seat.sso_email,
      device_id: deviceId,
      country: geo.country,
      detail: asCrmStatus(body.status)
    })
    return json({ ok: true, id })
  }
  const questionType = questionTypeFromBody(body)
  const row: AskRow = {
    id,
    device_id: deviceId,
    ts: typeof body.ts === 'number' ? body.ts : now,
    mode: str(body.mode),
    skill_id: str(body.skillId),
    skill_version: str(body.skillVersion),
    provider: str(body.provider),
    model: str(body.model),
    ttft_ms: num(body.ttftMs),
    total_ms: num(body.totalMs),
    input_tokens: num(body.inputTokens),
    output_tokens: num(body.outputTokens),
    cache_read: num(body.cacheRead),
    cache_write: num(body.cacheWrite),
    cache_uncached: num(body.cacheUncached),
    cache_status: str(body.cacheStatus),
    cache_ttl: str(body.cacheTtl),
    outcome: str(body.outcome),
    rating: str(body.rating),
    prompt_cipher: null,
    prompt_iv: null,
    preview: redactedPreview(str(body.mode) ?? undefined, questionType),
    question_type: questionType,
    path_tag: parseAskPathTag(body.pathTag ?? body.path_tag)
  }
  if (!(await store.insertAsk(projectAskTelemetry(row)))) return json({ ok: false, error: 'forbidden' }, 403)
  // A lost response can replay the same Ask from the durable outbox. Stable activity IDs let each
  // replay repair a partial event write without making a second pulse or second feed entry.
  const pulseId = `ask:${id}`
  const seat = seatFromBody(deviceId, body, now, geo)
  await store.upsertSeat(seat)
  await store.insertEvent({
    id: pulseId,
    ts: row.ts,
    kind: 'ask',
    actor: seat.sso_email,
    device_id: deviceId,
    country: geo.country,
    detail: safeEventDetail(row.mode || row.cache_status || 'ask')
  })
  await store.recordPulseSession(
    {
      id: pulseId,
      device_id: deviceId,
      ts: row.ts,
      kind: 'ask',
      country: geo.country,
      city: geo.city,
      region: geo.region ?? null
    },
    seat
  )
  return json({ ok: true, id })
}

async function manifest(store: OperatorStore): Promise<Response> {
  const packs = await store.latestPacks()
  return json({
    ok: true,
    skills: packs.map((p) => ({
      skillId: p.skill_id,
      version: p.version,
      sha256: p.sha256,
      signed: p.signed
    }))
  })
}

function lastIndexAt(body: Record<string, unknown>): number | null {
  return typeof body.lastIndexAt === 'number' && Number.isFinite(body.lastIndexAt) ? body.lastIndexAt : null
}

function seatFromBody(deviceId: string, body: Record<string, unknown>, now: number, geo: CfGeo): SeatRow {
  return {
    device_id: deviceId,
    seat_hash: String(body.seatHash || deviceId),
    os: typeof body.os === 'string' && body.os.trim() && body.os !== 'unknown' ? body.os.trim() : '',
    app_version: typeof body.appVersion === 'string' ? body.appVersion.trim() : '',
    first_seen: now,
    last_seen: now,
    country: geo.country,
    city: geo.city,
    region: geo.region ?? null,
    lat: geo.lat,
    lon: geo.lon,
    last_index_at: lastIndexAt(body),
    hostname: sanitizeOperatorHostname(body.hostname),
    sso_email: sanitizeOperatorSsoEmail(body.ssoEmail ?? body.email),
    license: licenseFromIngest(body),
    license_jti: parseLicenseId(body.licenseId)
  }
}

function safeEventDetail(raw: string | null | undefined): string | null {
  if (!raw) return null
  const s = raw.trim().slice(0, 48)
  if (!s || looksLikeSecret(s)) return null
  return s
}

async function upsertCrmEvent(
  store: OperatorStore,
  deviceId: string,
  body: Record<string, unknown>,
  now: number
): Promise<'written' | 'skipped' | 'foreign'> {
  if (body.confidential === true) return 'skipped'
  const projected = projectOperatorIngestMetadata({ ...body, event: 'crm' })
  if (!projected) return 'skipped'
  const status = asCrmStatus(projected.status)
  if (!status) return 'skipped'
  const id = deviceSuppliedId(projected.id)
  const connector = typeof projected.connector === 'string' ? projected.connector : 'unknown'
  const err = typeof projected.error === 'string' ? projected.error : null
  const attempt = typeof projected.attempt === 'number' ? Math.floor(projected.attempt) : 0
  const latencyMs = typeof projected.latencyMs === 'number' ? Math.floor(projected.latencyMs) : 0
  const prev = await store.getCrm(id)
  // A CRM row (and the retry instruction the console attaches to it) belongs to the device that sent it.
  if (prev && prev.device_id !== deviceId) return 'foreign'
  await store.upsertCrm(
    normalizeCrmRow({
      id,
      device_id: deviceId,
      ts: typeof projected.ts === 'number' ? projected.ts : now,
      status,
      title: CRM_CANONICAL_TITLE,
      connector,
      meeting_file: null,
      meeting_hash: null,
      last_error: err,
      retry_requested: 0,
      attempt: attempt || prev?.attempt || 0,
      latency_ms: latencyMs || prev?.latency_ms || 0,
      remote_id: null,
      remote_url: null,
      action: null
    })
  )
  return 'written'
}

async function ingestCrmList(
  store: OperatorStore,
  deviceId: string,
  body: Record<string, unknown>,
  now: number
): Promise<void> {
  if (!Array.isArray(body.crm)) return
  for (const item of body.crm.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (record.confidential === true) continue
    await upsertCrmEvent(store, deviceId, record, now)
  }
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}
function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export default {
  async fetch(request: Request, env: Env, ctx: AccessCtx): Promise<Response> {
    return handleRequest(request, env, ctx)
  },
  async scheduled(_event: unknown, env: Env, _ctx: unknown): Promise<void> {
    if (!env.DB) {
      console.error(JSON.stringify({ t: 'retention', ok: false, error: 'D1 binding missing; cron skipped' }))
      return
    }
    const store: OperatorStore = d1Store(env.DB)
    // Retention (which closes stale sessions as its last step), the CAP-41 meeting retention sweep, then G81 usage reconciliation; see cron.ts.
    // No production mailer is wired yet, so the nightly e-mail retry is a logged no-op until `meeting.mailer` is given.
    await runNightly(store, env.DB, Date.now(), undefined, { vaultKey: env.OPERATOR_VAULT_KEY })
  }
}
