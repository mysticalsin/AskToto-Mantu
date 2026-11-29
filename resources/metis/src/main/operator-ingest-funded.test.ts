import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { enqueueOperatorItem, loadQueueState, purgeOperatorQueue } from './operator-queue'
import { configureOperatorReportingPolicy } from './operator-reporting-policy'
import { nextAskRoute } from '@shared/ask-routing'
import { readModuleSource } from '../test-helpers/module-source'

vi.mock('electron', () => ({ app: { getVersion: () => '1.8.2', getPath: () => '/tmp' } }))
const durableMachineId = vi.hoisted(() => vi.fn((): string | null => 'machine-test'))
vi.mock('./license', () => ({ getMachineId: () => 'machine-test', getDurableMachineId: durableMachineId }))
vi.mock('./logger', () => ({
  mainLog: { warn: vi.fn() },
  // auth.ts registers an audit actor at module load — a real seatMeta() now imports it for ssoEmail.
  setAuditActor: () => {},
  auditLog: () => {}
}))

const metadata = vi.hoisted(() => {
  const settings = {
    operatorUrl: '',
    operatorIngestSecret: '',
    operatorTier: 'none',
    operatorEntitlements: null,
    operatorEntitlementsAt: 0,
    operatorIntegrationsVersion: 0,
    meetingsFolder: '/private/tmp/metis-operator-funded-metadata-never-read'
  }
  return {
    settings,
    getSettings: vi.fn(() => settings),
    setSettings: vi.fn(),
    authStatus: vi.fn(() => ({ signedIn: false })),
    lastIndexedAt: vi.fn(() => 1_700_000_000_222)
  }
})
vi.mock('./store', () => ({ getSettings: metadata.getSettings, setSettings: metadata.setSettings }))
vi.mock('./auth', () => ({ authStatus: metadata.authStatus }))
vi.mock('./brain/intelligence-index', () => ({ lastIndexedAt: metadata.lastIndexedAt }))

import {
  fundedProvidersFromHeartbeat,
  confirmOperatorLicenseConnection,
  operatorAskTransport,
  operatorFundedProviders,
  operatorHeartbeat,
  recordOperatorAsk,
  setOperatorFetchForTests,
  setOperatorFundedProvidersForTests,
  setOperatorQueueDirForTests,
  stopOperatorRuntime
} from './operator-ingest'

describe('heartbeat fundedProviders — IDs only, never secrets', () => {
  // Isolated per-test queue dir: operatorHeartbeat now drains/reports the durable outbox on every
  // call, and a shared literal '/tmp' would leak queue state across test files and runs.
  let queueDir: string
  beforeEach(() => {
    durableMachineId.mockReturnValue('machine-test')
    metadata.getSettings.mockClear()
    metadata.authStatus.mockClear()
    metadata.lastIndexedAt.mockClear()
    setOperatorFundedProvidersForTests([])
    setOperatorFetchForTests(null)
    queueDir = mkdtempSync(join(tmpdir(), 'operator-ingest-funded-test-'))
    setOperatorQueueDirForTests(queueDir)
  })
  afterEach(() => {
    configureOperatorReportingPolicy(null)
    setOperatorQueueDirForTests(null)
    rmSync(queueDir, { recursive: true, force: true })
  })

  it('keeps Operator-hosted IDs and drops CLI, Dust, local, and vault-looking rows', () => {
    expect(
      fundedProvidersFromHeartbeat({
        ok: true,
        fundedProviders: ['anthropic', 'claude-cli', 'dust', 'local', 'cloudflare-account', 'openai', 'sk-ant-secret']
      })
    ).toEqual(['anthropic', 'openai'])
  })

  it.each([401, 403])('MQA-294 clears managed readiness on authoritative denial (%s)', async (status) => {
    setOperatorFundedProvidersForTests(['cloudflare'])
    metadata.setSettings.mockClear()
    setOperatorFetchForTests(
      async () =>
        new Response(JSON.stringify({ ok: false, code: 'license-revoked' }), {
          status,
          headers: { 'content-type': 'application/json' }
        })
    )
    const beat = await operatorHeartbeat({
      operatorUrl: 'https://operator.test',
      operatorLicenseToken: 'METIS-OP-1.test'
    })
    expect(beat.ok).toBe(false)
    expect(operatorFundedProviders()).toEqual([])
    expect(metadata.setSettings).toHaveBeenCalledWith(expect.objectContaining({ operatorTier: null }))
  })

  it('a licensed seat with no personal API key gets the managed provider from an array-shape heartbeat', async () => {
    setOperatorFetchForTests(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            approved: true,
            tier: 'metis',
            entitlements: ['ask', 'operator_keys'],
            fundedProviders: ['cloudflare']
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    )
    // A configured licence seat is gated by the entitlements it was told about: the live settings must say so.
    const live = metadata.settings as Record<string, unknown>
    const before = { ...live }
    Object.assign(live, { operatorUrl: 'https://operator.test', operatorLicenseToken: 'METIS-OP-1.test' })
    try {
      const beat = await operatorHeartbeat({
        operatorUrl: 'https://operator.test',
        operatorLicenseToken: 'METIS-OP-1.test'
      })
      expect(beat.ok).toBe(true)
      const fundedProviders = operatorFundedProviders()
      expect(fundedProviders).toEqual(['cloudflare'])
      expect(nextAskRoute({ cliConnected: {}, fundedProviders })).toEqual({ provider: 'cloudflare', tier: 'operator' })
    } finally {
      for (const key of Object.keys(live)) delete live[key]
      Object.assign(live, before)
    }
  })

  it('stores heartbeat IDs in RAM only and never treats a secret as a provider id', async () => {
    setOperatorFetchForTests(
      async () =>
        new Response(JSON.stringify({ ok: true, retry: [], fundedProviders: ['anthropic', 'dust'] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )
    const beat = await operatorHeartbeat({
      operatorUrl: 'https://operator.test',
      operatorIngestSecret: 'ingest-secret'
    })
    expect(beat.ok).toBe(true)
    expect(operatorFundedProviders()).toEqual(['anthropic'])
    expect(JSON.stringify(operatorFundedProviders())).not.toContain('ingest-secret')
    expect(metadata.lastIndexedAt).toHaveBeenCalledWith(metadata.settings)
  })

  it('stays offline without a durable device id and leaves queued events untouched', async () => {
    durableMachineId.mockReturnValue(null)
    const old = Date.now() - 70_000
    enqueueOperatorItem(
      queueDir,
      { path: '/v1/ingest', body: { id: 'queued-before-offline', ts: old } },
      undefined,
      old
    )
    const network = vi.fn(async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }))
    setOperatorFetchForTests(network)

    const result = await operatorHeartbeat({
      operatorUrl: 'https://operator.test',
      operatorLicenseToken: 'METIS-OP-1.test'
    })

    expect(result).toEqual({ ok: false, retry: [] })
    expect(network).not.toHaveBeenCalled()
    expect(loadQueueState(queueDir).items).toMatchObject([
      { body: { id: 'queued-before-offline', ts: old }, attempts: 0 }
    ])
  })

  it('queues ingest without sending a transient HMAC device identity', async () => {
    durableMachineId.mockReturnValue(null)
    const network = vi.fn(async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }))
    setOperatorFetchForTests(network)

    await recordOperatorAsk(
      { operatorUrl: 'https://operator.test', operatorLicenseToken: 'METIS-OP-1.test' },
      { id: 'offline-ask' }
    )

    expect(network).not.toHaveBeenCalled()
    const queued = loadQueueState(queueDir).items
    expect(queued).toMatchObject([{ body: { id: 'offline-ask' }, attempts: 0 }])
    expect(queued[0].body).not.toHaveProperty('seatHash')
  })

  it('does not treat Access login HTML as a successful heartbeat', async () => {
    setOperatorFetchForTests(
      async () =>
        new Response(
          '<!DOCTYPE html><html><body>Sign in · Cloudflare Access https://team.cloudflareaccess.com</body></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
    )
    const beat = await operatorHeartbeat({
      operatorUrl: 'https://operator.test',
      operatorIngestSecret: 'ingest-secret'
    })
    expect(beat.ok).toBe(false)
    expect(operatorFundedProviders()).toEqual([])
  })

  it('Ask transport is URL + ingest secret only — never an LLM key', () => {
    const t = operatorAskTransport({
      operatorUrl: 'https://operator.test',
      operatorIngestSecret: 'ingest-secret'
    })
    expect(t).toEqual({ url: 'https://operator.test', secret: 'ingest-secret' })
    expect(JSON.stringify(t)).not.toMatch(/sk-ant|sk-|ANTHROPIC/)
  })

  it('returns no ask transport when IT has turned reporting off', () => {
    configureOperatorReportingPolicy({ readAdmin: () => '{"operatorReporting":false}' })
    expect(
      operatorAskTransport({
        operatorUrl: 'https://operator.test',
        operatorIngestSecret: 'ingest-secret'
      })
    ).toBeNull()
    const text = readModuleSource(__dirname, './operator-ingest').text
    const start = text.indexOf('export function operatorAskTransport')
    const end = text.indexOf('export async function confirmOperatorLicenseConnection')
    expect(text.slice(start, end)).toMatch(/if \(!operatorReportingAllowed\(\)\) return null/)
  })

  it('uses the pasted licence to connect without requiring a separate shared secret', () => {
    const token = 'METIS-OP-1.abcdef0123456789.100.200.abcdefghijklmnopqrstuv'
    expect(operatorAskTransport({ operatorUrl: 'https://operator.test', operatorLicenseToken: token })).toEqual({
      url: 'https://operator.test',
      secret: token
    })
    expect(
      operatorAskTransport({
        operatorUrl: 'https://operator.test',
        operatorLicenseToken: token,
        operatorIngestSecret: 'old-shared-secret'
      })?.secret
    ).toBe(token)
  })

  it('refuses to activate a licence when the Operator address is explicitly cleared (no request)', async () => {
    let called = false
    setOperatorFetchForTests(async () => {
      called = true
      return new Response('{}')
    })
    const prior = process.env.METIS_OPERATOR_URL
    process.env.METIS_OPERATOR_URL = ''
    try {
      const result = await confirmOperatorLicenseConnection({ operatorLicenseToken: 'METIS-OP-1.test' })
      expect(result).toEqual({ ok: false, error: 'Set a valid Métis service address before activating.' })
    } finally {
      if (prior === undefined) delete process.env.METIS_OPERATOR_URL
      else process.env.METIS_OPERATOR_URL = prior
    }
    expect(called).toBe(false)
  })

  it('confirms a licence immediately without changing local grants before the caller saves it', async () => {
    metadata.setSettings.mockClear()
    let requestHeaders: Headers | undefined
    setOperatorFetchForTests(async (_url, init) => {
      requestHeaders = new Headers(init?.headers)
      return new Response(
        JSON.stringify({
          ok: true,
          approved: true,
          tier: 'metis',
          entitlements: { operator_keys: true },
          fundedProviders: ['cloudflare']
        }),
        { headers: { 'content-type': 'application/json' } }
      )
    })
    const token = 'METIS-OP-1.abcdef0123456789.100.200.abcdefghijklmnopqrstuv'
    const result = await confirmOperatorLicenseConnection({
      operatorUrl: 'https://operator.example.test',
      operatorLicenseToken: token
    })
    expect(result.ok).toBe(true)
    expect(requestHeaders?.get('x-metis-license')).toBe(token)
    expect(metadata.setSettings).not.toHaveBeenCalled()
    expect(operatorFundedProviders()).toEqual([])
  })

  it('refuses to bind a licence when its device id cannot survive a restart', async () => {
    durableMachineId.mockReturnValue(null)
    const network = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, approved: true, tier: 'metis' }), {
          headers: { 'content-type': 'application/json' }
        })
    )
    setOperatorFetchForTests(network)

    const result = await confirmOperatorLicenseConnection({
      operatorUrl: 'https://operator.example.test',
      operatorLicenseToken: 'METIS-OP-1.test'
    })

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/device identity.*data folder.*writable/i)
    expect(network).not.toHaveBeenCalled()
  })

  it.each([
    [401, { ok: false, code: 'license-invalid' }, /not valid/i],
    [403, { ok: false, code: 'license-device' }, /another device/i],
    [200, { ok: false }, /confirm/i],
    [200, { ok: true, approved: false, tier: null }, /approved/i]
  ])('refuses an unconfirmed licence (%s) with an actionable safe error', async (status, body, error) => {
    setOperatorFetchForTests(
      async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    )
    const result = await confirmOperatorLicenseConnection({
      operatorUrl: 'https://operator.example.test',
      operatorLicenseToken: 'METIS-OP-1.test'
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(error as RegExp)
  })

  it('overlapping heartbeats send each due outbox item once', async () => {
    const at = Date.now() - 5_000
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'due-a', ts: 1 } }, { retryAfterMs: 0 }, at)
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'due-b', ts: 2 } }, { retryAfterMs: 0 }, at + 1)
    const gate = openGate()
    const started: string[] = []
    setOperatorFetchForTests(async (input, init) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown }
      if (url.includes('/v1/ingest')) {
        started.push(String(body.id))
        await gate.wait
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const settings = { operatorUrl: 'https://operator.test', operatorIngestSecret: 'ingest-secret' }
    const first = operatorHeartbeat(settings)
    const second = operatorHeartbeat(settings)
    try {
      await vi.waitFor(() => expect(started.length).toBeGreaterThan(0))
      await Promise.resolve()
      expect(started).toEqual(['due-a'])
      gate.open()
      const beats = await Promise.all([first, second])
      expect(beats.map((beat) => beat.ok)).toEqual([true, true])
      expect(started).toEqual(['due-a', 'due-b'])
      expect(loadQueueState(queueDir).items).toEqual([])
    } finally {
      gate.open()
      await Promise.allSettled([first, second])
    }
  })

  it('a kill switch during a heartbeat drain sends nothing further and leaves the purge empty', async () => {
    const at = Date.now() - 5_000
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'due-a', ts: 1 } }, { retryAfterMs: 0 }, at)
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'due-b', ts: 2 } }, { retryAfterMs: 0 }, at + 1)
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'waiting', ts: 3 } }, undefined, Date.now())
    const gate = openGate()
    const started: string[] = []
    setOperatorFetchForTests(async (input, init) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown }
      if (url.includes('/v1/ingest')) {
        started.push(String(body.id))
        await gate.wait
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const beat = operatorHeartbeat({ operatorUrl: 'https://operator.test', operatorIngestSecret: 'ingest-secret' })
    try {
      await vi.waitFor(() => expect(started).toEqual(['due-a']))
      configureOperatorReportingPolicy({ readAdmin: () => '{"operatorReporting":false}' })
      purgeOperatorQueue(queueDir)
      gate.open()
      await beat
      expect(started).toEqual(['due-a'])
      expect(loadQueueState(queueDir)).toEqual({ items: [], droppedSinceReport: 0 })
    } finally {
      gate.open()
      configureOperatorReportingPolicy(null)
      await Promise.allSettled([beat])
    }
  })

  it('a runtime stop during a heartbeat drain does not send the rest of the outbox', async () => {
    const at = Date.now() - 5_000
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'due-a', ts: 1 } }, { retryAfterMs: 0 }, at)
    enqueueOperatorItem(queueDir, { path: '/v1/ingest', body: { id: 'due-b', ts: 2 } }, { retryAfterMs: 0 }, at + 1)
    const gate = openGate()
    const started: string[] = []
    setOperatorFetchForTests(async (input, init) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown }
      if (url.includes('/v1/ingest')) {
        started.push(String(body.id))
        await gate.wait
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const beat = operatorHeartbeat({ operatorUrl: 'https://operator.test', operatorIngestSecret: 'ingest-secret' })
    try {
      await vi.waitFor(() => expect(started).toEqual(['due-a']))
      stopOperatorRuntime()
      gate.open()
      await beat
      expect(started).toEqual(['due-a'])
      const left = loadQueueState(queueDir)
      expect(left.items.map((item) => item.body.id)).toEqual(['due-a', 'due-b'])
      expect(left.items[0]).toMatchObject({ attempts: 0 })
    } finally {
      gate.open()
      await Promise.allSettled([beat])
    }
  })
})

function openGate(): { wait: Promise<void>; open: () => void } {
  let opened = false
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = () => {
      if (opened) return
      opened = true
      resolve()
    }
  })
  return { wait, open: finish }
}
