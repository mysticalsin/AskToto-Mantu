import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountInfo, AuthenticationResult } from '@azure/msal-node'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

vi.mock('electron')
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
}))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: vi.fn(() => null)
}))

const TENANT = '00000000-0000-4000-8000-000000000001'
const CLOCK = Date.parse('2026-10-18T12:00:00.000Z')
const KICK_MS = 10_000
const REVALIDATE_INTERVAL_MS = 30 * 60 * 1000
const HOOK_MS = 120_000
const requireMsal = createRequire(import.meta.url)
const msal = requireMsal('@azure/msal-node') as typeof import('@azure/msal-node')

describe('auth revalidation timer stop', () => {
  let root: string
  let profile: string
  let auth: typeof import('./auth')
  let electron: typeof import('electron')
  let pendingTimers = 0

  function willQuitListeners(): Array<() => void> {
    const calls = vi.mocked(electron.app.on).mock.calls as unknown as Array<[string, () => void]>
    return calls.filter((call) => call[0] === 'will-quit').map((call) => call[1])
  }

  function stopRevalidation(): void {
    const [stop] = willQuitListeners()
    expect(stop).toEqual(expect.any(Function))
    stop()
  }

  beforeAll(async () => {
    vi.resetModules()
    await import('./auth')
    vi.resetModules()
  }, 300_000)

  beforeEach(async () => {
    vi.resetModules()
    vi.useRealTimers()
    root = mkdtempSync(join(tmpdir(), 'asktoto-auth-revalidation-timer-'))
    profile = join(root, 'profile')
    electron = await import('electron')
    vi.mocked(electron.app.getPath).mockImplementation((name) => (name === 'userData' ? profile : join(profile, name)))
    vi.mocked(electron.app.on).mockClear()
    auth = await import('./auth')
    vi.useFakeTimers()
    vi.setSystemTime(CLOCK)
    pendingTimers = vi.getTimerCount()
  }, HOOK_MS)

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  it('clears the startup kick and the interval on stop', () => {
    auth.authStatus()
    expect(vi.getTimerCount()).toBe(pendingTimers + 2)
    stopRevalidation()
    stopRevalidation()
    expect(vi.getTimerCount()).toBe(pendingTimers)
  })

  it('keeps a single will-quit listener when revalidation restarts', () => {
    expect(willQuitListeners()).toHaveLength(0)
    auth.authStatus()
    auth.authStatus()
    expect(willQuitListeners()).toHaveLength(1)
    stopRevalidation()
    auth.authStatus()
    stopRevalidation()
    auth.authStatus()
    expect(willQuitListeners()).toHaveLength(1)
  })

  it(
    'fires only the new kick after stop and start',
    async () => {
      vi.stubEnv('AZURE_CLIENT_ID', 'synthetic-client')
      vi.stubEnv('AZURE_TENANT_ID', TENANT)
      vi.stubEnv('ASKTOTO_ALLOWED_DOMAIN', 'example.test')
      const account: AccountInfo = {
        username: 'owner-a@example.test',
        homeAccountId: 'owner-a@example.test',
        localAccountId: 'owner-a@example.test',
        environment: 'login.example.test',
        tenantId: TENANT
      }
      const cache = { getAllAccounts: vi.fn(async () => [account]) }
      vi.spyOn(msal.PublicClientApplication.prototype, 'getTokenCache').mockReturnValue(
        cache as unknown as ReturnType<typeof msal.PublicClientApplication.prototype.getTokenCache>
      )
      const silent: MockInstance<typeof msal.PublicClientApplication.prototype.acquireTokenSilent> = vi
        .spyOn(msal.PublicClientApplication.prototype, 'acquireTokenSilent')
        .mockResolvedValue({ accessToken: 'synthetic-token' } as AuthenticationResult)
      const { encryptSecret } = await import('./secrets')
      mkdirSync(profile, { recursive: true })
      writeFileSync(
        join(profile, 'auth-session.bin'),
        encryptSecret(
          JSON.stringify({
            email: 'owner-a@example.test',
            name: 'Synthetic owner',
            domain: 'example.test',
            tid: TENANT,
            at: CLOCK
          })
        )
      )
      writeFileSync(join(profile, 'msal-cache.bin'), 'SYNTHETIC_CACHE_SENTINEL')
      expect(auth.authStatus().email).toBe('owner-a@example.test')
      stopRevalidation()
      auth.authStatus()
      await vi.advanceTimersByTimeAsync(KICK_MS)
      expect(silent).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(REVALIDATE_INTERVAL_MS - KICK_MS)
      expect(silent).toHaveBeenCalledTimes(2)
    },
    HOOK_MS
  )
})
