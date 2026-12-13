/**
 * G81 / CAP-34: one RBAC matrix over EVERY registered `auth: 'admin'` route. A route added without a matrix row
 * fails `every auth:admin route from listRoutes() has a matrix row`, so a new admin surface can never ship unreviewed.
 * `role` is the minimum role the route enforces today: 'admin' (any ADMIN_EMAILS identity) or 'owner' (OWNER_EMAILS).
 */
import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from '../index'
import { hmacHex } from '../hmac'
import { sha256Hex } from '../crypto'
import { buildDashboard, sanitizeDashboardForViewer } from '../dashboard'
import { memoryStore } from '../store'
import {
  TEST_ADMIN_EMAIL,
  TEST_ADMIN_EMAILS,
  TEST_INGEST_SECRET,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_TEAM_DOMAIN
} from '../test-fixtures'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../../src/shared/operator-hmac'
import { listRoutes } from './registry'

const NOW = 1_800_000_000_000
const STRANGER = 'stranger@example.test'
const VIEWER = 'excom-viewer@example.test'
const UUID = '123e4567-e89b-12d3-a456-426614174000'
const KID = '0123456789abcdef'

interface Row {
  method: string
  path: string
  role: 'admin' | 'owner'
  viewerAllowed?: boolean
  body?: Record<string, unknown>
}

const RBAC_MATRIX: Row[] = [
  // admin-core
  { method: 'GET', path: '/session', role: 'admin' },
  { method: 'GET', path: '/cloudflare/connect', role: 'admin' },
  { method: 'GET', path: '/cloudflare/callback', role: 'admin' },
  { method: 'GET', path: '/', role: 'admin', viewerAllowed: true },
  { method: 'GET', path: '/v1/admin/dashboard', role: 'admin' },
  { method: 'GET', path: '/v1/admin/health.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/audit.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/keys', role: 'admin' },
  { method: 'POST', path: '/v1/admin/keys', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/keys/k1/rotate', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/keys/k1/revoke', role: 'admin', body: {} },
  { method: 'GET', path: '/v1/admin/summary', role: 'admin' },
  { method: 'GET', path: '/v1/admin/asks', role: 'admin' },
  { method: 'GET', path: '/v1/admin/asks/a1', role: 'admin' },
  { method: 'POST', path: '/v1/admin/skills/draft', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/skills/s1/approve', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/crm/c1/retry', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/licenses/generate', role: 'admin', body: {} },
  { method: 'GET', path: '/v1/admin/licenses/issued', role: 'admin' },
  { method: 'GET', path: '/v1/admin/licenses', role: 'admin' },
  { method: 'POST', path: '/v1/admin/licenses', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/licenses/l1/approve', role: 'admin', body: {} },
  { method: 'DELETE', path: '/v1/admin/licenses/issued/j1', role: 'admin' },
  { method: 'POST', path: '/v1/admin/seats/rescan', role: 'admin', body: { mode: 'rescan' } },
  { method: 'DELETE', path: '/v1/admin/seats/s1', role: 'admin' },
  // events, live, sessions, export
  { method: 'GET', path: '/v1/admin/events.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/live.json', role: 'admin', viewerAllowed: true },
  { method: 'GET', path: '/v1/admin/realtime.geo.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/realtime/geo.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/realtime/live-seats.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/search.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/sessions.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/sessions/s1.json', role: 'admin' },
  { method: 'GET', path: '/v1/admin/export.csv', role: 'admin' },
  { method: 'GET', path: '/v1/admin/export.xlsx', role: 'admin' },
  // groups and tiers
  { method: 'GET', path: '/v1/admin/groups', role: 'admin' },
  { method: 'POST', path: '/v1/admin/groups/seed-governance', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/groups', role: 'admin', body: {} },
  { method: 'GET', path: '/v1/admin/groups/g1', role: 'admin' },
  { method: 'PATCH', path: '/v1/admin/groups/g1', role: 'admin', body: {} },
  { method: 'DELETE', path: '/v1/admin/groups/g1', role: 'admin' },
  { method: 'POST', path: '/v1/admin/groups/g1/members', role: 'admin', body: {} },
  { method: 'DELETE', path: '/v1/admin/groups/g1/members/m1', role: 'admin' },
  { method: 'POST', path: '/v1/admin/groups/g1/licenses/generate', role: 'admin', body: {} },
  { method: 'GET', path: '/v1/admin/tiers', role: 'admin' },
  { method: 'PATCH', path: '/v1/admin/tiers/t1', role: 'admin', body: {} },
  // integrations and connectors
  { method: 'GET', path: '/v1/admin/connectors/catalog', role: 'admin' },
  { method: 'GET', path: '/v1/admin/integrations', role: 'admin' },
  { method: 'POST', path: '/v1/admin/integrations/test', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/integrations', role: 'admin', body: {} },
  { method: 'PATCH', path: '/v1/admin/integrations/i1', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/integrations/i1/rotate', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/integrations/i1/revoke', role: 'admin', body: {} },
  { method: 'POST', path: '/v1/admin/integrations/i1/test', role: 'admin', body: {} },
  { method: 'DELETE', path: '/v1/admin/integrations/i1', role: 'admin' },
  { method: 'GET', path: '/v1/admin/connectors/github/oauth/start', role: 'admin' },
  { method: 'GET', path: '/v1/admin/connectors/oauth/callback', role: 'admin' },
  // settings (meters/seats/policy): the budget key is owner-only, every other key is any-admin
  { method: 'GET', path: '/v1/admin/settings.json', role: 'admin' },
  { method: 'PATCH', path: '/v1/admin/settings.json', role: 'admin', body: { currency: 'EUR' } },
  { method: 'PATCH', path: '/v1/admin/settings.json', role: 'owner', body: { dailyTokenBudgetPerSeat: 1000 } },
  { method: 'GET', path: '/v1/admin/meters.json', role: 'admin' },
  { method: 'POST', path: '/v1/admin/meters/reconcile', role: 'admin', body: { day: 0 } },
  // fleet model policy
  { method: 'GET', path: '/v1/admin/model-policy.json', role: 'admin' },
  { method: 'PUT', path: '/v1/admin/model-policy.json', role: 'owner', body: {} },
  { method: 'GET', path: '/v1/admin/brain-policy.json', role: 'admin' },
  { method: 'PUT', path: '/v1/admin/brain-policy.json', role: 'owner', body: {} },
  { method: 'GET', path: '/v1/admin/brain-privacy.json', role: 'admin' },
  // enrolment: reads are any-admin, every mutation is owner-only
  { method: 'GET', path: '/v1/admin/enroll-tokens', role: 'admin' },
  { method: 'POST', path: '/v1/admin/enroll-tokens', role: 'owner', body: {} },
  { method: 'POST', path: `/v1/admin/enroll-tokens/${KID}/revoke`, role: 'owner', body: {} },
  { method: 'POST', path: '/v1/admin/settings/enroll', role: 'owner', body: {} },
  // speech route evidence: readiness is any-admin, import/revoke are owner-only
  { method: 'GET', path: '/v1/admin/speech/readiness', role: 'admin' },
  { method: 'POST', path: '/v1/admin/speech/evidence', role: 'owner', body: {} },
  { method: 'POST', path: `/v1/admin/speech/evidence/${UUID}/revoke`, role: 'owner', body: {} },
  // Feedback inbox: every route is owner-only (D-FB-04). Ticket creation is a later brief.
  { method: 'GET', path: '/v1/admin/feedback.json', role: 'owner' },
  { method: 'GET', path: `/v1/admin/feedback/${UUID}.json`, role: 'owner' },
  { method: 'GET', path: `/v1/admin/feedback/${UUID}/screenshot`, role: 'owner' },
  { method: 'POST', path: `/v1/admin/feedback/${UUID}/decision`, role: 'owner', body: {} },
  { method: 'POST', path: `/v1/admin/feedback/${UUID}/ticket`, role: 'owner', body: {} },
  // Impact & ExCom executive dashboard (zero message content; ?mode=excom strips PII)
  { method: 'GET', path: '/v1/admin/impact.json', role: 'admin', viewerAllowed: true },
  { method: 'POST', path: '/v1/admin/impact/reclaim-dormant', role: 'admin', body: { dryRun: true } },
  { method: 'DELETE', path: `/v1/admin/licenses/issued/${KID}`, role: 'admin' },
  { method: 'DELETE', path: `/v1/admin/seats/${UUID}`, role: 'admin' }
]

function env(overrides: Partial<Env> = {}): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OWNER_EMAILS: TEST_OWNER_EMAIL,
    TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    ...overrides
  }
}

const as = (email: string | null) => ({ getIdentity: async () => (email ? { email } : null) })

function request(row: Row, headers: Record<string, string> = {}, bodyText?: string): Request {
  const hasBody = row.method !== 'GET' && row.method !== 'DELETE'
  return new Request(`https://operator.test${row.path}`, {
    method: row.method,
    headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
    body: hasBody ? (bodyText ?? JSON.stringify(row.body ?? {})) : undefined
  })
}

async function call(row: Row, email: string | null): Promise<Response> {
  return handleRequest(request(row), env(), { access: as(email) }, { store: memoryStore(), now: NOW })
}

async function callAsSeat(row: Row): Promise<Response> {
  const bodyText = row.method === 'GET' || row.method === 'DELETE' ? '' : JSON.stringify(row.body ?? {})
  const nonce = `rbac-${Math.random().toString(16).slice(2)}`
  const device = 'rbac-seat-device-0001'
  const sig = await hmacHex(TEST_INGEST_SECRET, ingestCanonical(String(NOW), nonce, device, await sha256Hex(bodyText)))
  const headers = {
    [OPERATOR_HMAC_HEADERS.ts]: String(NOW),
    [OPERATOR_HMAC_HEADERS.nonce]: nonce,
    [OPERATOR_HMAC_HEADERS.device]: device,
    [OPERATOR_HMAC_HEADERS.sig]: sig
  }
  return handleRequest(request(row, headers, bodyText), env(), { access: as(null) }, { store: memoryStore(), now: NOW })
}

/** Denied = 401/403, or the Access login redirect for a console GET. Never a 2xx and never a handler 4xx/5xx. */
function denied(res: Response): boolean {
  return res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)
}

async function ownerRefusal(res: Response): Promise<boolean> {
  if (res.status !== 403) return false
  const body = (await res
    .clone()
    .json()
    .catch(() => ({}))) as { error?: string; code?: string }
  return body.error === 'OWNER_REQUIRED' || body.code === 'OWNER_REQUIRED' || body.code === 'not-owner'
}

function matches(route: { method: string; pattern: RegExp | string }, row: Row): boolean {
  if (route.method !== row.method) return false
  return typeof route.pattern === 'string' ? route.pattern === row.path : route.pattern.test(row.path)
}

describe('RBAC matrix over every admin route (G81, CAP-34)', () => {
  const adminRoutes = () => listRoutes().filter((r) => r.auth === 'admin')

  it('every auth:admin route from listRoutes() has a matrix row', () => {
    expect(adminRoutes().length).toBeGreaterThan(60)
    const uncovered = adminRoutes().filter((route) => !RBAC_MATRIX.some((row) => matches(route, row)))
    expect(uncovered.map((r) => `${r.method} ${String(r.pattern)}`)).toEqual([])
  })

  it('every matrix row maps to a registered admin route (no stale rows)', () => {
    const stale = RBAC_MATRIX.filter((row) => !adminRoutes().some((route) => matches(route, row)))
    expect(stale.map((r) => `${r.method} ${r.path}`)).toEqual([])
  })

  it('anonymous is denied on every admin route', async () => {
    for (const row of RBAC_MATRIX) {
      const res = await call(row, null)
      expect(denied(res), `${row.method} ${row.path} -> ${res.status}`).toBe(true)
    }
  })

  it('a non-admin Access identity is denied', async () => {
    for (const row of RBAC_MATRIX) {
      const res = await call(row, STRANGER)
      expect(denied(res), `${row.method} ${row.path} -> ${res.status}`).toBe(true)
    }
  })

  it('a valid HMAC seat cannot reach /v1/admin/*', async () => {
    for (const row of RBAC_MATRIX) {
      const res = await callAsSeat(row)
      expect(denied(res), `${row.method} ${row.path} -> ${res.status}`).toBe(true)
    }
  })

  it('admin is not 401/403 on admin-role rows', async () => {
    for (const row of RBAC_MATRIX.filter((r) => r.role === 'admin')) {
      const res = await call(row, TEST_ADMIN_EMAIL)
      expect(res.status, `${row.method} ${row.path}`).not.toBe(401)
      expect(await ownerRefusal(res), `${row.method} ${row.path} must not be owner-gated`).toBe(false)
    }
  })

  it('admin gets 403 on owner-role rows', async () => {
    for (const row of RBAC_MATRIX.filter((r) => r.role === 'owner')) {
      const res = await call(row, TEST_ADMIN_EMAIL)
      expect(res.status, `${row.method} ${row.path}`).toBe(403)
      expect(await ownerRefusal(res), `${row.method} ${row.path}`).toBe(true)
    }
  })

  it('owner passes owner-role rows', async () => {
    for (const row of RBAC_MATRIX.filter((r) => r.role === 'owner')) {
      const res = await call(row, TEST_OWNER_EMAIL)
      expect(res.status, `${row.method} ${row.path}`).not.toBe(401)
      expect(await ownerRefusal(res), `${row.method} ${row.path}`).toBe(false)
    }
  })

  it('owner-role rows fail closed when OWNER_EMAILS is unset', async () => {
    for (const row of RBAC_MATRIX.filter((r) => r.role === 'owner')) {
      const res = await handleRequest(
        request(row),
        env({ OWNER_EMAILS: undefined }),
        { access: as(TEST_OWNER_EMAIL) },
        { store: memoryStore(), now: NOW }
      )
      expect(res.status, `${row.method} ${row.path}`).toBe(403)
    }
  })

  describe('E7: Read-only ExCom Viewer RBAC (VIEWER_EMAILS)', () => {
    const viewerEnv = () => env({ VIEWER_EMAILS: VIEWER })

    it('viewer fails closed with 403 on EVERY mutating route and EVERY non-viewer admin/PII route', async () => {
      for (const row of RBAC_MATRIX) {
        if (row.viewerAllowed) continue
        const res = await handleRequest(
          request(row),
          viewerEnv(),
          { access: as(VIEWER) },
          { store: memoryStore(), now: NOW }
        )
        expect(res.status, `viewer must get 403 on ${row.method} ${row.path}`).toBe(403)
      }
      // Viewer also gets 403 on non-impact console subpages and PII export tables
      for (const blockedPath of [
        '/keys',
        '/licenses',
        '/audit',
        '/sessions',
        '/v1/admin/export.xlsx?table=impact_users',
        '/v1/admin/export.xlsx?table=seats',
        '/v1/admin/export.xlsx?table=audit',
        '/v1/admin/export.xlsx?table=licenses',
        '/v1/admin/export.csv?table=impact_users',
        '/v1/admin/export.csv?table=seats'
      ]) {
        const res = await handleRequest(
          new Request(`https://operator.test${blockedPath}`),
          viewerEnv(),
          { access: as(VIEWER) },
          { store: memoryStore(), now: NOW }
        )
        expect(res.status, `viewer must get 403 on GET ${blockedPath}`).toBe(403)
      }
    })

    it('viewer can access /, /impact, /v1/admin/impact.json (server-locked excom), /v1/admin/live.json (sanitized), and excom_pack / impact_groups exports with zero PII', async () => {
      const store = memoryStore()
      await store.upsertSeat({
        device_id: 'dev-secret-1',
        seat_hash: 'h-1',
        os: 'darwin',
        app_version: '2.1.0',
        first_seen: NOW - 5 * 86_400_000,
        last_seen: NOW - 1000,
        country: 'FR',
        city: 'Paris',
        region: 'IDF',
        lat: 48.85,
        lon: 2.35,
        last_index_at: null,
        hostname: 'Executive-Private-MBP',
        sso_email: 'private.person@amaris.test',
        license: 'licensed',
        approval: 'approved',
        license_jti: null
      })

      // 1. /v1/admin/impact.json even when requesting ?mode=change forces excom-aggregated, users: [], and mapDots: [] (country-only)
      const impRes = await handleRequest(
        new Request('https://operator.test/v1/admin/impact.json?mode=change&days=30'),
        viewerEnv(),
        { access: as(VIEWER) },
        { store, now: NOW }
      )
      expect(impRes.status).toBe(200)
      const impBody = (await impRes.json()) as {
        ok: boolean
        role: string
        impact: { privacyMode: string; users: unknown[]; mapDots: unknown[]; countries: { country: string }[] }
      }
      expect(impBody.role).toBe('viewer')
      expect(impBody.impact.privacyMode).toBe('excom-aggregated')
      expect(impBody.impact.users).toEqual([])
      expect(impBody.impact.mapDots).toEqual([])
      expect(impBody.impact.countries.map((c) => c.country)).toEqual(['FR'])
      const impRaw = JSON.stringify(impBody)
      expect(impRaw).not.toContain('private.person@amaris.test')
      expect(impRaw).not.toContain('Executive-Private-MBP')
      expect(impRaw).not.toContain('Paris')

      // 1b. sanitizeDashboardForViewer strips city-level pins (map.dots, geo, geoRegions, impact.mapDots) while preserving country aggregates
      const rawDash = await buildDashboard(store, VIEWER, NOW, undefined, undefined, undefined, undefined, undefined, {
        role: 'viewer'
      })
      const viewerDash = sanitizeDashboardForViewer(rawDash)
      expect(viewerDash.map.dots).toEqual([])
      expect(viewerDash.map.countries).toEqual([{ iso: 'FR', devices: 1 }])
      expect(viewerDash.geo).toEqual([])
      expect(viewerDash.geoRegions).toEqual([])
      expect(viewerDash.impact.mapDots).toEqual([])

      // 2. /v1/admin/live.json strips events, liveSeatsTable, and city-level geo pins
      const liveRes = await handleRequest(
        new Request('https://operator.test/v1/admin/live.json'),
        viewerEnv(),
        { access: as(VIEWER) },
        { store, now: NOW }
      )
      expect(liveRes.status).toBe(200)
      const liveBody = (await liveRes.json()) as {
        role: string
        events: unknown[]
        liveSeatsTable: unknown[]
        geo: unknown[]
      }
      expect(liveBody.role).toBe('viewer')
      expect(liveBody.events).toEqual([])
      expect(liveBody.liveSeatsTable).toEqual([])
      expect(liveBody.geo).toEqual([])
      expect(JSON.stringify(liveBody)).not.toContain('private.person@amaris.test')
      expect(JSON.stringify(liveBody)).not.toContain('Paris')

      // 3. Console shell / and /impact succeed with zero PII in HTML
      for (const shellPath of ['/', '/impact']) {
        const shellRes = await handleRequest(
          new Request(`https://operator.test${shellPath}`),
          viewerEnv(),
          { access: as(VIEWER) },
          { store, now: NOW }
        )
        expect(shellRes.status).toBe(200)
        const htmlText = await shellRes.text()
        expect(htmlText).not.toContain('private.person@amaris.test')
        expect(htmlText).not.toContain('Executive-Private-MBP')
      }

      // 4. Exports: excom_pack & impact_groups allowed for viewer
      for (const expPath of [
        '/v1/admin/export.xlsx?table=excom_pack&days=30',
        '/v1/admin/export.xlsx?table=impact_groups&days=30'
      ]) {
        const expRes = await handleRequest(
          new Request(`https://operator.test${expPath}`),
          viewerEnv(),
          { access: as(VIEWER) },
          { store, now: NOW }
        )
        expect(expRes.status, `viewer allowed on ${expPath}`).toBe(200)
        const bytes = new Uint8Array(await expRes.arrayBuffer())
        const decoded = new TextDecoder().decode(bytes)
        expect(decoded).not.toContain('private.person@amaris.test')
        expect(decoded).not.toContain('Executive-Private-MBP')
      }
    })

    it('viewer email is denied (401) when VIEWER_EMAILS is unset', async () => {
      const res = await handleRequest(
        new Request('https://operator.test/v1/admin/impact.json'),
        env({ VIEWER_EMAILS: undefined }),
        { access: as(VIEWER) },
        { store: memoryStore(), now: NOW }
      )
      expect(res.status).toBe(401)
    })
  })
})
