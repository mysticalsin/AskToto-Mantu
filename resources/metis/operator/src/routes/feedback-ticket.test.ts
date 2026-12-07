import { describe, expect, it, vi } from 'vitest'
import { memoryStore } from '../store'
import { migratedDb, sqliteD1 } from '../test-d1'
import {
  TEST_ADMIN_EMAIL,
  TEST_ADMIN_EMAILS,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_TEAM_DOMAIN
} from '../test-fixtures'
import { handleRequest, type Env } from '../index'
import { decideFeedback, getFeedback, insertFeedback, REPORT_RETAIN_MS } from '../feedback/store'

const NOW = 1_800_000_000_000
const ID = '11111111-1111-4111-8111-000000000061'
const PAT = 'fictitious-pat-value-9f3a'
const LOG = 'boot-sequence-line'
const DEVICE = 'device-feedback-0001'

function baseEnv(db: ReturnType<typeof sqliteD1>, configured: boolean): Env {
  return {
    OPERATOR_INGEST_SECRET: 'operator-ingest-secret-for-tests',
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OWNER_EMAILS: TEST_OWNER_EMAIL,
    TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    DB: db,
    ...(configured
      ? {
          ADO_ORG: 'FictitiousOrg',
          ADO_PROJECT: 'FictitiousProject',
          ADO_PAT: PAT,
          ADO_AREA_PATH: 'Fictitious\\Area',
          OPERATOR_PUBLIC_URL: 'https://console.example.test'
        }
      : {})
  }
}

const owner = { getIdentity: async () => ({ email: TEST_OWNER_EMAIL }) }

function ticketBody(over: Record<string, unknown> = {}) {
  return {
    type: 'bug',
    title: 'Overlay freeze',
    description: 'The overlay froze after a click.',
    severity: 2,
    includeLogs: true,
    includeScreenshot: false,
    factory: true,
    ...over
  }
}

async function seed(db: ReturnType<typeof sqliteD1>): Promise<void> {
  await insertFeedback(db, {
    id: ID,
    deviceId: DEVICE,
    licenseJti: 'jti-not-for-the-ticket',
    receivedAt: NOW,
    kind: 'bug',
    text: 'The overlay froze after a click.',
    appVersion: '2.20.0',
    platform: 'win32',
    arch: 'x64',
    osVersion: '10.0',
    crashJson: null,
    purgeAfter: NOW + REPORT_RETAIN_MS,
    diagnostics: { body: JSON.stringify({ files: [{ name: 'app.log', text: LOG }] }), bytes: 40, purgeAfter: NOW },
    screenshot: { body: 'AAAA', bytes: 3, purgeAfter: NOW }
  })
}

async function validate(db: ReturnType<typeof sqliteD1>): Promise<void> {
  await decideFeedback(db, ID, { action: 'validate', severity: 2, title: 'Overlay freeze', now: NOW })
}

describe('feedback work item draft', () => {
  it('does not call Azure for an invalid body, a non-owner, a new report, or missing tokens', async () => {
    const db = sqliteD1(migratedDb())
    await seed(db)
    const fetches: string[] = []
    const providerFetch = vi.fn(async (url: string) => {
      fetches.push(String(url))
      return new Response('{}', { status: 500 })
    })
    const invalid = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'x' })
      }),
      baseEnv(db, true),
      { access: owner },
      { store: memoryStore(), now: NOW, providerFetch }
    )
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toEqual({ ok: false, error: 'invalid ticket' })

    const stranger = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ticketBody())
      }),
      baseEnv(db, true),
      { access: { getIdentity: async () => ({ email: TEST_ADMIN_EMAIL }) } },
      { store: memoryStore(), now: NOW, providerFetch }
    )
    expect(stranger.status).toBe(403)

    const fresh = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ticketBody())
      }),
      baseEnv(db, true),
      { access: owner },
      { store: memoryStore(), now: NOW, providerFetch }
    )
    expect(fresh.status).toBe(409)
    expect(fetches).toEqual([])

    await validate(db)
    const unconfigured = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ticketBody())
      }),
      baseEnv(db, false),
      { access: owner },
      { store: memoryStore(), now: NOW, providerFetch }
    )
    expect(unconfigured.status).toBe(503)
    expect(JSON.stringify(await unconfigured.json()).toLowerCase()).toContain('not configured')
    expect(fetches).toEqual([])
    expect((await getFeedback(db, ID))?.ticketId).toBeNull()
  })

  it('sends one work item on the owner click and none on the second click', async () => {
    const db = sqliteD1(migratedDb())
    await seed(db)
    await validate(db)
    const calls: Array<{ url: string; body: string; type: string }> = []
    const logs: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((item) => String(item)).join(' '))
    })
    const providerFetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: typeof init?.body === 'string' ? init.body : '',
        type: String(init?.headers && new Headers(init.headers).get('content-type'))
      })
      if (String(url).includes('/attachments')) {
        return new Response(JSON.stringify({ url: 'https://dev.azure.com/FictitiousOrg/_apis/wit/attachments/9' }), {
          status: 201
        })
      }
      return new Response(JSON.stringify({ id: 42 }), { status: 200 })
    })
    const send = () =>
      handleRequest(
        new Request(`https://operator.test/v1/admin/feedback/${ID}/ticket`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(ticketBody({ description: 'saw <script> and nothing else' }))
        }),
        baseEnv(db, true),
        { access: owner },
        { store: memoryStore(), now: NOW, providerFetch }
      )
    const first = await send()
    expect(first.status).toBe(200)
    const created = (await first.json()) as { id: number; url: string }
    expect(created.id).toBe(42)
    expect(calls.some((call) => call.url.includes('/workitems/$Bug'))).toBe(true)
    expect(calls.some((call) => call.url.includes('api-version=7.1'))).toBe(true)
    const patch = calls.find((call) => call.url.includes('/workitems/'))
    expect(patch?.body).toContain('&lt;script&gt;')
    expect(patch?.body).not.toContain(LOG)
    expect(patch?.body).not.toContain(DEVICE)
    expect(patch?.body).not.toContain(PAT)
    expect(calls.filter((call) => call.url.includes('/attachments'))).toHaveLength(1)
    const again = await send()
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ id: 42 })
    expect(calls.filter((call) => call.url.includes('/workitems/'))).toHaveLength(1)
    expect(logs.join('\n')).not.toContain(PAT)
    expect(logs.join('\n')).not.toContain(LOG)
    spy.mockRestore()
  })

  it('scrubs the token from an upstream refusal on darwin-shaped and windows reports', async () => {
    for (const platform of ['darwin', 'win32']) {
      const db = sqliteD1(migratedDb())
      await insertFeedback(db, {
        id: ID,
        deviceId: DEVICE,
        licenseJti: null,
        receivedAt: NOW,
        kind: 'feature',
        text: 'A quieter overlay.',
        appVersion: '2.20.0',
        platform,
        arch: platform === 'win32' ? 'x64' : 'arm64',
        osVersion: '15',
        crashJson: null,
        purgeAfter: NOW + REPORT_RETAIN_MS,
        diagnostics: null,
        screenshot: null
      })
      await decideFeedback(db, ID, { action: 'validate', severity: 4, title: 'Quieter', now: NOW })
      const refused = await handleRequest(
        new Request(`https://operator.test/v1/admin/feedback/${ID}/ticket`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(ticketBody({ type: 'feature', includeLogs: false, description: 'help' }))
        }),
        baseEnv(db, true),
        { access: owner },
        {
          store: memoryStore(),
          now: NOW,
          providerFetch: async () => new Response(`no ${PAT}`, { status: 500 })
        }
      )
      expect(refused.status).toBe(502)
      const body = JSON.stringify(await refused.json())
      expect(body).not.toContain(PAT)
      expect(body.toLowerCase()).not.toContain(DEVICE)
    }
  })
})
