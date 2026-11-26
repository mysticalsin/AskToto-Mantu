import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_OPERATOR_URL } from '@shared/operator'
import {
  operatorHeartbeat,
  recordOperatorAsk,
  setOperatorFetchForTests,
  setOperatorQueueDirForTests,
  stopOperatorRuntime
} from './operator-ingest'
import { configureOperatorEnrollment, enrollmentTick } from './operator-enrollment'
import { loadQueueState } from './operator-queue'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '1.8.0-test' }
}))
vi.mock('./license', () => ({
  getMachineId: () => 'machine-test-default-url',
  getDurableMachineId: () => 'machine-test-default-url'
}))
vi.mock('./logger', () => ({
  mainLog: { warn: () => {}, info: () => {}, error: () => {} },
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
    meetingsFolder: '/private/tmp/metis-operator-default-url-metadata-never-read'
  }
  return {
    settings,
    getSettings: vi.fn(() => settings),
    setSettings: vi.fn(),
    authStatus: vi.fn(() => ({ signedIn: false })),
    lastIndexedAt: vi.fn(() => 1_700_000_000_111)
  }
})
vi.mock('./store', () => ({ getSettings: metadata.getSettings, setSettings: metadata.setSettings }))
vi.mock('./auth', () => ({ authStatus: metadata.authStatus }))
vi.mock('./brain/intelligence-index', () => ({ lastIndexedAt: metadata.lastIndexedAt }))

let queueDir: string
beforeEach(() => {
  metadata.getSettings.mockClear()
  metadata.authStatus.mockClear()
  metadata.lastIndexedAt.mockClear()
  queueDir = mkdtempSync(join(tmpdir(), 'operator-default-url-test-'))
  setOperatorQueueDirForTests(queueDir)
})

afterEach(() => {
  setOperatorFetchForTests(null)
  setOperatorQueueDirForTests(null)
  stopOperatorRuntime()
  rmSync(queueDir, { recursive: true, force: true })
})

// Feature 002 (specs/002-windows-intune-delivery, FR-004/FR-011): no Operator ships with Métis. With no Operator
// named in Settings, env or policy, heartbeat, ingest and enrolment make no request at all, and nothing is queued.
describe('no shipped Operator: nothing phones home', () => {
  it('ships no default Operator URL', () => {
    expect(DEFAULT_OPERATOR_URL).toBe('')
  })

  it('sends no heartbeat with an empty Settings URL, even with a credential', async () => {
    const calls: string[] = []
    setOperatorFetchForTests((async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch)

    for (const operatorUrl of ['', '   ']) {
      const r = await operatorHeartbeat({ operatorUrl, operatorIngestSecret: 'shared-secret-for-tests' })
      expect(r.ok).toBe(false)
    }
    expect(calls).toHaveLength(0)
  })

  it('drops usage events instead of queueing them when no Operator is configured', async () => {
    const calls: string[] = []
    setOperatorFetchForTests((async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch)

    await recordOperatorAsk({ operatorUrl: '', operatorIngestSecret: '' }, { id: 'ask-no-operator', mode: 'answer' })
    expect(calls).toHaveLength(0)
    expect(loadQueueState(queueDir).items).toHaveLength(0)
  })

  it('does not enrol when no Operator is configured, even with an embedded token for another URL', async () => {
    const calls: string[] = []
    configureOperatorEnrollment({
      getSettings: () => ({ operatorUrl: '', operatorEnrollState: 'unenrolled' }),
      now: () => 1_800_000_000_000,
      fetch: (async (input: string | URL | Request) => {
        calls.push(String(input))
        return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch,
      deviceId: () => 'device-hash',
      idToken: async () => ({ idToken: 'synthetic-id-token' }),
      signedIn: () => true,
      embeddedToken: () => ({ token: 'METIS-ENR-1.kid0kid0.secretsecret', operatorUrl: 'https://operator.example.test' }),
      currentLicense: () => null,
      applyAutoLicense: async () => ({ ok: false }),
      promote: () => {},
      demote: () => {},
      drop: () => {},
      revoke: () => {},
      noteRevokedChecked: () => {},
      appVersion: () => '2.12.0-test',
      os: () => 'test'
    })
    await enrollmentTick('contract')
    expect(calls).toEqual([])
    configureOperatorEnrollment(null)
  })

  it('still heartbeats to an Operator that Settings names explicitly', async () => {
    const calls: string[] = []
    setOperatorFetchForTests((async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response('{"ok":true,"fundedProviders":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch)

    const r = await operatorHeartbeat({
      operatorUrl: 'https://operator.example.test',
      operatorIngestSecret: 'shared-secret-for-tests'
    })
    expect(r.ok).toBe(true)
    expect(calls).toEqual(['https://operator.example.test/v1/heartbeat'])
    expect(metadata.lastIndexedAt).toHaveBeenCalledWith(metadata.settings)
  })
})

describe('Open Operator uses resolveOperatorBaseUrl', () => {
  const source = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')

  it('opens only a resolved HTTPS base, and nothing when no Operator is configured', () => {
    const start = source.indexOf('ipcMain.handle(IPC.operatorOpen')
    expect(start).toBeGreaterThan(-1)
    const block = source.slice(start, source.indexOf('ipcMain.handle(IPC.licenseActivate', start))
    expect(block).toMatch(/resolveOperatorBaseUrl\(getSettings\(\)\)/)
    expect(block).toMatch(/if \(url\)/)
    expect(block).not.toMatch(/getSettings\(\)\.operatorUrl \|\| process\.env\.METIS_OPERATOR_URL/)
  })
})
