import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from './index'
import { hmacHex } from './hmac'
import { sha256Hex } from './crypto'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../src/shared/operator-hmac'
import { memoryStore } from './store'
import {
  TEST_ROOT_SECRET,
  TEST_INGEST_SECRET,
  TEST_PROMPT_KEY,
  TEST_ADMIN_EMAILS,
  syntheticSecretLikeText
} from './test-fixtures'
import { findBandSubpaths } from './map-bands'
import { FORBIDDEN_NAV, NAV_IDS } from './nav'
import { tokenPatternForTests } from './redact'
import { SPA_CSS_PATH, SPA_JS_PATH } from './spa/manifest'

const NOW = 1_725_000_000_000

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_ROOT_SECRET: TEST_ROOT_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused'
  }
}

const ownerAccess = {
  getIdentity: async () => ({ email: 'owner@example.test' })
}

async function signedRequest(
  path: string,
  bodyText: string,
  opts: { nonce?: string; deviceId?: string } = {}
): Promise<Request> {
  const ts = String(NOW)
  const nonce = opts.nonce ?? `nonce-${Math.random().toString(16).slice(2)}`
  const deviceId = opts.deviceId ?? 'device-a'
  const bodyHash = await sha256Hex(bodyText)
  const sig = await hmacHex(TEST_INGEST_SECRET, ingestCanonical(ts, nonce, deviceId, bodyHash))
  return new Request(`https://operator.test${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [OPERATOR_HMAC_HEADERS.ts]: ts,
      [OPERATOR_HMAC_HEADERS.nonce]: nonce,
      [OPERATOR_HMAC_HEADERS.device]: deviceId,
      [OPERATOR_HMAC_HEADERS.sig]: sig
    },
    body: bodyText
  })
}

async function page(store = memoryStore()): Promise<string> {
  const home = await handleRequest(
    new Request('https://operator.test/'),
    env(),
    { access: ownerAccess },
    { store, now: NOW }
  )
  return home.text()
}

/** Shoey land color and every other console rule now lives in the hashed external stylesheet
 * (plan D3: no inline <style>), not inline in the page HTML. Fetch it the same way a browser
 * would via the <link> the page prints. */
async function cssOf(store = memoryStore()): Promise<string> {
  const res = await handleRequest(new Request(`https://operator.test${SPA_CSS_PATH}`), env(), {}, { store, now: NOW })
  return res.text()
}

function eventsHtml(html: string): string {
  const start = html.indexOf('data-page="events"')
  const end = html.indexOf('data-page="licenses"')
  return start >= 0 && end > start ? html.slice(start, end) : html
}

describe('product sidebar (#105)', () => {
  it('fills the rail with real Operator routes and has no Scale/Change leftover', async () => {
    const html = await page()
    const nav = [...html.matchAll(/data-nav="([^"]+)"/g)].map((m) => m[1])
    expect(nav).toEqual([...NAV_IDS])
    expect(html).not.toMatch(/data-nav="(scale|change)"/)
    expect(html).not.toMatch(/>CONSOLE</)
    expect(html).not.toContain('orphan')
    for (const id of NAV_IDS) {
      expect(html).toContain(`data-nav="${id}"`)
      expect(html).toContain(`data-page="${id}"`)
    }
    for (const id of FORBIDDEN_NAV) {
      expect(html, id).not.toContain(`data-nav="${id}"`)
      expect(html, id).not.toContain(`data-page="${id}"`)
    }
  })

  it('keeps LIVE chrome plus Licenses: Sessions, Keys, Settings', async () => {
    const html = await page()
    expect(html).not.toContain('+ Create report')
    expect(html).not.toContain('Ask AI anything')
    expect(html).toContain('data-nav="overview"')
    expect(html).toContain('data-nav="realtime"')
    expect(html).toContain('data-nav="events"')
    expect(html).toContain('data-nav="sessions"')
    expect(html).toContain('data-nav="licenses"')
    expect(html).toContain('data-nav="keys"')
    expect(html).toContain('data-nav="settings"')
    expect(html).toContain('data-nav="notifications"')
    expect(html).not.toContain('data-nav="map"')
    expect(html).not.toContain('data-nav="macos"')
    expect(html).not.toContain('data-nav="windows"')
    expect(html).not.toContain('data-nav="skills"')
    expect(html).not.toContain('data-nav="rules"')
    expect(html).not.toContain('data-nav="pushes"')
    expect(html).not.toContain('data-nav="dashboards"')
    expect(html).not.toContain('data-nav="seo"')
    expect(html).not.toContain('/products/sneakers')
    expect(html).not.toContain('defaultServers')
    expect(html).not.toContain('Frankfurt')
    expect(html).toContain('id="key-add"')
    expect(html).toContain('data-licenses-empty')
    expect(html).toContain('No licenses in D1')
    expect(html).toContain('Generate license')
    expect(html).toContain('data-license-generate')
    expect(html).toContain('/v1/admin/licenses/generate')
    const overviewEmpty = html.slice(html.indexOf('data-page="overview"'), html.indexOf('data-page="realtime"'))
    expect(overviewEmpty).toContain('data-license-generate')
    expect(overviewEmpty).toContain('Generate license')
    expect(html).toContain('Live seats')
    expect(html).toContain('Time saved')
    expect(html).toContain('Value')
    expect(html).toContain('data-overview-kpis')
    expect(html).toContain('data-overview-toplists')
    expect(html).toContain('data-overview-activity')
    expect(html).toContain('data-overview-people')
    expect(html).toContain('Created at')
    expect(html).toContain('data-device-card')
    expect(html).toContain('Search devices')
    expect(html).toContain('Search events')
    expect(html).toContain('data-rt-live-strip')
    expect(html).toContain('Seats 30m')
    expect(html).toContain('Live events')
    expect(html).not.toContain('ROI today')
    expect(html).not.toContain('Unique Visitors')
    expect(html).not.toContain('data-login="1"')
    expect(html).toContain(`<link rel="stylesheet" href="${SPA_CSS_PATH}"`)
    expect(html).toContain(`<script src="${SPA_JS_PATH}"`)
    // No page-level inline <style> in <head> (plan D3) — an SVG-scoped <style> for the world
    // map's pulse animation is fine, that is not the page's own chrome CSS.
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'))
    expect(head).not.toContain('<style')
    expect(html).not.toMatch(/<script>(?!.*src=)/s)
    const css = await cssOf()
    // Amaris-skinned tokens (plan 3.2) replaced the measured-Shoey light map and rail-logo hex
    // literals: the map reads --map-land / --map-ocean (defined in both :root and
    // [data-theme="dark"]), the rail logo reads --accent, and neither retired hex remains.
    expect(css).toMatch(/--map-land:\s*#[0-9a-f]{3,8}/i)
    expect(css).toMatch(/--map-ocean:\s*#[0-9a-f]{3,8}/i)
    // Defined for both light and dark: :root (light), [data-theme="dark"], and the
    // prefers-color-scheme fallback for an unset cookie -- at least 2, never a single value.
    expect((css.match(/--map-land:/g) || []).length).toBeGreaterThanOrEqual(2)
    expect(css).toContain('fill: var(--map-land)')
    expect(css).toContain('.rail-logo')
    expect(css).toMatch(/--accent:\s*#[0-9a-f]{3,8}/i)
    expect(css).not.toContain('#E5E7EB')
    expect(css).not.toContain('#2563EB')
    expect(html).toContain('data-install-works')
    expect(html).toContain('data-access-solid')
    // Default theme is system (no data-theme attr) so Realtime never SSR-forces light land.
    expect(html).not.toContain('data-theme="light"')
    expect(html).toContain('data-map-theme="system"')
    const overview = html.slice(html.indexOf('data-page="overview"'), html.indexOf('data-page="realtime"'))
    expect(overview).toContain('data-overview-toplists')
    expect(overview).toContain('data-device-card')
    expect(overview).toContain('data-geo-corner')
    expect(overview).toContain('>Places<')
    expect(overview).toContain('>Map<')
    expect(overview.indexOf('data-overview-toplists')).toBeLessThan(overview.indexOf('data-geo-corner'))
    expect(overview.indexOf('data-geo-corner')).toBeLessThan(overview.indexOf('data-overview-activity'))
    const realtime = html.slice(html.indexOf('data-page="realtime"'), html.indexOf('data-page="sessions"'))
    expect(realtime.indexOf('data-world-map')).toBeLessThan(realtime.indexOf('data-rt-live-strip'))
    expect(realtime.indexOf('data-rt-live-strip')).toBeLessThan(realtime.indexOf('data-realtime-geo'))
  })

  it('puts pending seats on the Install → works path with Approve', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'device-a',
      seat_hash: 'seat-a',
      os: 'darwin',
      app_version: '1.8.2',
      first_seen: NOW,
      last_seen: NOW,
      country: 'CA',
      city: 'Longueuil',
      lat: 45.5,
      lon: -73.5,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'licensed',
      approval: 'pending'
    })
    const html = await page(store)
    const overview = html.slice(html.indexOf('data-page="overview"'), html.indexOf('data-page="realtime"'))
    expect(overview).toContain('data-install-works')
    expect(overview).toContain('Install → works')
    expect(overview).toContain('data-license-generate')
    expect(overview).toContain('Generate license')
    expect(overview).toContain('data-overview-kpis')
    expect(overview).toContain('data-overview-toplists')
    expect(overview).toContain('data-overview-activity')
    expect(overview).toContain('data-overview-people')
    expect(overview).toContain('data-geo-corner')
    expect(overview).toContain('data-geo-widget')
    expect(overview).toContain('data-geo-tab="cities"')
    expect(overview).toContain('data-device-card')
    expect(overview).toContain('data-device-tab="os"')
    expect(overview).toContain('class="vol-bar"')
    expect(overview).toContain('Longueuil')
    expect(overview).toContain('Example-MacBook-Pro')
    expect(overview).toContain('data-people-row')
    expect(overview).toContain('data-live="1"')
    expect(overview).toContain('data-license-approve="device-a"')
    expect(overview).toContain('pending')
    expect(html).toContain('data-nav="licenses"')
    expect(html).toContain('class="nav-count"')
  })

  it('lands a heartbeat on Overview people + activity with city', async () => {
    const store = memoryStore()
    const req = await signedRequest(
      '/v1/heartbeat',
      JSON.stringify({
        os: 'darwin',
        appVersion: '1.8.3',
        hostname: 'Example-MacBook-Pro',
        ssoEmail: 'admin@example.test',
        license: 'licensed'
      })
    )
    expect(
      (
        await handleRequest(
          req,
          env(),
          {},
          {
            store,
            now: NOW,
            geo: { country: 'CA', city: 'Longueuil', region: 'Quebec', lat: 45.531, lon: -73.518 }
          }
        )
      ).status
    ).toBe(200)
    const html = await page(store)
    const overview = html.slice(html.indexOf('data-page="overview"'), html.indexOf('data-page="realtime"'))
    expect(overview).toContain('data-overview-people')
    expect(overview).toContain('data-people-row')
    expect(overview).toContain('data-live="1"')
    expect(overview).toContain('data-city="Longueuil"')
    expect(overview).toContain('Example-MacBook-Pro')
    expect(overview).toContain('>live<')
    expect(overview).toContain('data-overview-activity')
    expect(overview).toMatch(/live|heartbeat/)
    expect(overview).toContain('Longueuil')
    expect(overview).toContain('data-geo-table="cities"')
    expect(overview).toContain('Generate license')
    expect(overview).toContain('class="ago"')
    expect(overview).toMatch(/>now</)
    expect(overview).toContain('city Longueuil')
    expect(overview).toContain('admin@example.test')
  })
})

describe('map has no repeating horizontal band', () => {
  it('renders Cloudflare geo without date-line slivers', async () => {
    const store = memoryStore()
    const req = await signedRequest(
      '/v1/heartbeat',
      JSON.stringify({ os: 'darwin', appVersion: '1.8.2', hostname: 'Example-MacBook-Pro' })
    )
    expect(
      (
        await handleRequest(
          req,
          env(),
          {},
          {
            store,
            now: NOW,
            geo: { country: 'CA', city: 'Longueuil', lat: 45.531, lon: -73.518 }
          }
        )
      ).status
    ).toBe(200)
    const html = await handleRequest(
      new Request('https://operator.test/'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    ).then((r) => r.text())
    expect(findBandSubpaths(html)).toEqual([])
    expect(html).not.toMatch(/repeating-linear-gradient/)
    expect(html).toContain('data-iso="CA"')
    expect(await cssOf(store)).toMatch(/--map-land:\s*#[0-9a-f]{3,8}/i)
    expect(await cssOf(store)).toContain('fill: var(--map-land)')
    expect(await cssOf(store)).not.toContain('#E5E7EB')
    expect(html).not.toMatch(/<rect class="world-ocean"[^>]*fill="#F5F5F5"/)
  })
})

describe('events keep seat OS after a later ask ingest', () => {
  it('does not wipe darwin when an ask arrives without os', async () => {
    const store = memoryStore()
    const hb = await signedRequest(
      '/v1/heartbeat',
      JSON.stringify({ os: 'darwin', appVersion: '1.8.2', hostname: 'Example-MacBook-Pro' }),
      { deviceId: 'mac-keep-os' }
    )
    expect(
      (
        await handleRequest(
          hb,
          env(),
          {},
          { store, now: NOW, geo: { country: 'CA', city: 'Longueuil', lat: 45.5, lon: -73.5 } }
        )
      ).status
    ).toBe(200)
    const ask = await signedRequest(
      '/v1/ingest',
      JSON.stringify({ id: 'ask-keep-os', provider: 'claude-cli', mode: 'answer' }),
      { deviceId: 'mac-keep-os', nonce: 'ask-keep-os' }
    )
    expect(
      (
        await handleRequest(
          ask,
          env(),
          {},
          { store, now: NOW, geo: { country: 'CA', city: 'Longueuil', lat: 45.5, lon: -73.5 } }
        )
      ).status
    ).toBe(200)
    const html = await handleRequest(
      new Request('https://operator.test/'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    ).then((r) => r.text())
    const events = eventsHtml(html)
    expect(events).toContain('darwin')
    expect(events).toContain('Example-MacBook-Pro')
    expect(events).toContain('Longueuil')
    const realtime = html.slice(html.indexOf('data-page="realtime"'), html.indexOf('data-page="sessions"'))
    expect(realtime).toContain('data-world-live')
    expect(realtime).toContain('LIVE 1')
    expect(realtime).toContain('class="ago"')
    expect(realtime).toContain('city Longueuil')
  })
})

describe('events never render token-like strings', () => {
  it('drops bearer, sk-, JWT, and HMAC-shaped values from the events page', async () => {
    const store = memoryStore()
    await store.insertEvent({
      id: 'tok-1',
      ts: NOW,
      kind: 'ask',
      actor: 'admin@example.test',
      device_id: 'device-a',
      country: 'CA',
      detail: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.signaturexx'
    })
    await store.upsertSeat({
      device_id: 'device-a',
      seat_hash: 'seat',
      os: 'darwin',
      app_version: '1.8.2',
      first_seen: NOW,
      last_seen: NOW,
      country: 'CA',
      city: 'Longueuil',
      lat: 45.5,
      lon: -73.5,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'approved'
    })
    const ingest = await signedRequest(
      '/v1/ingest',
      JSON.stringify({
        id: 'ask-token',
        mode: 'interview',
        question: `Bearer ${syntheticSecretLikeText('abcdefghijklmnopqrstuvwxyz012345')}`,
        cacheStatus: 'hit'
      })
    )
    expect((await handleRequest(ingest, env(), {}, { store, now: NOW })).status).toBe(200)
    const html = await handleRequest(
      new Request('https://operator.test/'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    ).then((r) => r.text())
    const events = eventsHtml(html)
    expect(events).not.toMatch(tokenPatternForTests())
    expect(events).not.toContain('Bearer')
    expect(events).not.toContain('sk-ant-')
    expect(events).toContain('data-event=')
  })
})

describe('licenses pane is real seats with owner approval, not Shoey demo rows', () => {
  it('lists computer, SSO, license, approval, and Approve for pending seats', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'device-a',
      seat_hash: 'seat-a',
      os: 'darwin',
      app_version: '1.8.2',
      first_seen: NOW - 31_000,
      last_seen: NOW,
      country: 'CA',
      city: 'Longueuil',
      lat: 45.5,
      lon: -73.5,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'licensed',
      approval: 'pending'
    })
    const html = await page(store)
    const licenses = html.slice(html.indexOf('data-page="licenses"'), html.indexOf('data-page="notifications"'))
    expect(licenses).toContain('Example-MacBook-Pro')
    expect(licenses).toContain('admin@example.test')
    expect(licenses).toContain('licensed')
    expect(licenses).toContain('pending')
    expect(licenses).toContain('data-license-approve="device-a"')
    expect(licenses).not.toContain('defaultServers')
    expect(licenses).not.toContain('Frankfurt')
    expect(html).toContain('data-nav="sessions"')
    expect(html).toContain('data-nav="notifications"')
    expect(html).toContain('data-nav="licenses"')
    expect(html).toContain('data-nav="settings"')
    const notices = html.slice(html.indexOf('data-page="notifications"'), html.indexOf('data-page="keys"'))
    expect(notices).toContain('data-notice-table')
    expect(notices).toContain('<th>Profile</th>')
    expect(notices).toContain('<th>City</th>')
    expect(notices).toContain('<th>OS</th>')
    expect(notices).toContain('Example-MacBook-Pro')
    expect(notices).toContain('Longueuil')
    expect(notices).toContain('darwin')
  })
})

describe('profiles hostname and SSO email', () => {
  it('renders hostname and email when the seat sent them', async () => {
    const store = memoryStore()
    const req = await signedRequest(
      '/v1/heartbeat',
      JSON.stringify({
        os: 'darwin',
        appVersion: '1.8.2',
        hostname: 'Example-MacBook-Pro',
        ssoEmail: 'Admin@Example.test'
      })
    )
    expect((await handleRequest(req, env(), {}, { store, now: NOW })).status).toBe(200)
    const html = await handleRequest(
      new Request('https://operator.test/'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    ).then((r) => r.text())
    expect(html).toContain('Example-MacBook-Pro')
    expect(html).toContain('admin@example.test')
    expect(html).toContain('data-page="sessions"')
    expect(html).toContain('data-page="licenses"')
    const seats = await store.listSeats()
    expect(seats[0]?.hostname).toBe('Example-MacBook-Pro')
    expect(seats[0]?.sso_email).toBe('admin@example.test')
  })

  it('uses a plain dash (no em dash) when hostname or email is missing, never invented people', async () => {
    const store = memoryStore()
    const req = await signedRequest('/v1/heartbeat', JSON.stringify({ os: 'win', appVersion: '1.8.2' }))
    expect((await handleRequest(req, env(), {}, { store, now: NOW })).status).toBe(200)
    const html = await handleRequest(
      new Request('https://operator.test/'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    ).then((r) => r.text())
    expect(html).toContain('>-<')
    expect(html).not.toContain('—')
    expect(html).not.toContain('Jane Doe')
    expect(html).not.toContain('visitor@')
    const seats = await store.listSeats()
    expect(seats[0]?.hostname).toBeNull()
    expect(seats[0]?.sso_email).toBeNull()
  })
})

describe('realtime and map use live heartbeats, not leftover OpenPanel', () => {
  it('paints real seats on the pre-Shoey map and fleet, never shoe SKUs', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'mac-a',
      seat_hash: 'seat-mac-a',
      os: 'darwin',
      app_version: '1.8.3',
      first_seen: NOW,
      last_seen: NOW,
      country: 'CA',
      city: 'Longueuil',
      lat: 45.531,
      lon: -73.518,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'licensed',
      approval: 'approved'
    })
    const html = await page(store)
    expect(html).toContain('Example-MacBook-Pro')
    expect(html).toContain('data-iso="CA"')
    expect(await cssOf(store)).toMatch(/--map-land:\s*#[0-9a-f]{3,8}/i)
    expect(await cssOf(store)).toContain('fill: var(--map-land)')
    expect(await cssOf(store)).not.toContain('#E5E7EB')
    expect(html).toContain('data-live-presence')
    expect(html).toContain('data-world-map')
    expect(html).toContain('data-live-feed')
    expect(html).toContain('data-realtime-geo')
    expect(html).toContain('data-geo-table="realtime"')
    expect(html).toContain('data-geo-tab="regions"')
    expect(html).toContain('data-city="Longueuil"')
    const realtime = html.slice(html.indexOf('data-page="realtime"'), html.indexOf('data-page="sessions"'))
    expect(realtime).toContain('WorldMap')
    expect(realtime).toContain('Live events')
    expect(realtime).toContain('data-live-feed')
    expect(realtime).toContain('data-rt-live-strip')
    expect(realtime).toContain('Seats 30m')
    expect(realtime).toContain('GeoTable')
    expect(realtime).toContain('class="rt-pin"')
    expect(realtime).toContain('data-country="Canada"')
    expect(realtime).toContain('data-city="Longueuil"')
    expect(realtime).not.toContain('data-geo-corner')
    expect(html).toContain('data-page="sessions"')
    expect(html).toContain('<th>City</th>')
    expect(html).toContain('<th>Device</th>')
    expect(html).toContain('Longueuil')
    expect(html).not.toContain('/products/sneakers')
    expect(html).not.toContain('defaultServers')
  })
})

function mapRootHtml(html: string): string {
  const start = html.indexOf('<div id="map-root"')
  if (start < 0) return ''
  const articleEnd = html.indexOf('</article>', start)
  return articleEnd > start ? html.slice(start, articleEnd) : ''
}

describe('realtime.geo.json is city-level Shoey rows', () => {
  it('returns 401 without Access', async () => {
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/realtime.geo.json'),
      env(),
      {},
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ ok: false, error: 'Access required' })
  })

  it('emits city rows after a heartbeat and never country-only', async () => {
    const store = memoryStore()
    const req = await signedRequest(
      '/v1/heartbeat',
      JSON.stringify({ os: 'darwin', appVersion: '1.8.3', hostname: 'Example-MacBook-Pro' })
    )
    expect(
      (
        await handleRequest(
          req,
          env(),
          {},
          {
            store,
            now: NOW,
            geo: { country: 'CA', city: 'Longueuil', region: 'Quebec', lat: 45.531, lon: -73.518 }
          }
        )
      ).status
    ).toBe(200)
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/realtime.geo.json'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      geo: { country: string; city: string; count: number; unique_sessions: number; avg_duration: number }[]
    }
    expect(body.ok).toBe(true)
    expect(body.geo[0]).toMatchObject({
      country: 'CA',
      city: 'Longueuil',
      count: 1,
      unique_sessions: 1
    })
    expect(body.geo[0]).toHaveProperty('avg_duration')
    expect(body.geo.every((r) => r.city)).toBe(true)
  })
})

describe('map land is in #map-root HTML', () => {
  it('inlines path[data-iso] land inside #map-root', async () => {
    const html = await page()
    const root = mapRootHtml(html)
    expect(root).toContain('id="map-root"')
    expect(root).toContain('data-iso="CA"')
    expect(html).toContain('data-page="map"')
    expect(html).toContain('data-nav="sessions"')
  })
})
