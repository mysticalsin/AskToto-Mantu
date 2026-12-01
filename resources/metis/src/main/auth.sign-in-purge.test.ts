import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountInfo } from '@azure/msal-node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: vi.fn((): string | null => null)
}))

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const OTHER_TENANT = '00000000-0000-4000-8000-000000000001'
const ME = 'user@example.com'
const acct = (username: string, homeAccountId = `home-${username}`): AccountInfo => ({ username, homeAccountId }) as AccountInfo

describe('signIn keeps the shared token cache to validated accounts', () => {
  let ud: string
  const saved: Record<string, string | undefined> = {}
  const ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

  beforeEach(async () => {
    vi.resetModules()
    ud = mkdtempSync(join(tmpdir(), 'asktoto-auth-purge-'))
    const { app } = await import('electron')
    vi.mocked(app.getPath).mockImplementation((n: string) => (n === 'userData' ? ud : join(ud, n)))
    for (const k of ENV) saved[k] = process.env[k]
    process.env.AZURE_CLIENT_ID = 'client-id'
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'example.com'
    delete process.env.ASKTOTO_REQUIRE_AUTH
  })
  afterEach(() => {
    rmSync(ud, { recursive: true, force: true })
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    vi.restoreAllMocks()
  })

  async function writeSession(): Promise<void> {
    const { encryptSecret } = await import('./secrets')
    const session = { email: ME, domain: 'example.com', tid: TENANT, at: Date.now() }
    writeFileSync(join(ud, 'auth-session.bin'), encryptSecret(JSON.stringify(session)), { mode: 0o600 })
  }

  /** The real signIn() against a synthetic MSAL result; the cache holds `cached`, removals are recorded. */
  async function drive(tid: string, signedIn: AccountInfo, cached: AccountInfo[]) {
    const msal = createRequire(import.meta.url)('@azure/msal-node') as typeof import('@azure/msal-node')
    let callbackUrl = ''
    let state = ''
    vi.spyOn(msal.CryptoProvider.prototype, 'generatePkceCodes').mockResolvedValue({ verifier: 'v', challenge: 'c' })
    vi.spyOn(msal.PublicClientApplication.prototype, 'getAuthCodeUrl').mockImplementation(async (o) => {
      callbackUrl = o.redirectUri || ''
      state = o.state || ''
      return 'https://login.example.test/authorize'
    })
    vi.spyOn(msal.PublicClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
      account: signedIn,
      idTokenClaims: { tid }
    } as Awaited<ReturnType<typeof msal.PublicClientApplication.prototype.acquireTokenByCode>>)
    const removed: string[] = []
    vi.spyOn(msal.PublicClientApplication.prototype, 'getTokenCache').mockReturnValue({
      getAllAccounts: async () => cached.filter((a) => !removed.includes(a.username)),
      removeAccount: async (a: AccountInfo) => void removed.push(a.username)
    } as never)
    const { shell } = await import('electron')
    vi.spyOn(shell, 'openExternal').mockImplementation(async () => {
      const r = await fetch(`${callbackUrl}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `code=auth-code&state=${state}`
      })
      await r.text()
    })
    const auth = await import('./auth')
    return { auth, removed }
  }

  it('a validated sign-in removes every other cached account (a stale one an earlier attempt left) and keeps its own', async () => {
    const t = await drive(TENANT, acct(ME), [acct('stale@example.com'), acct(ME), acct('other@example.com')])
    expect(await t.auth.signIn()).toMatchObject({ ok: true, email: ME })
    expect(t.removed.sort()).toEqual(['other@example.com', 'stale@example.com'])
  })

  it('a rejected sign-in with a validated session on disk (not loaded yet) removes only the rejected account', async () => {
    await writeSession()
    const cachePath = join(ud, 'msal-cache.bin')
    writeFileSync(cachePath, Buffer.from('synthetic-cache-of-the-signed-in-user'))
    const t = await drive(OTHER_TENANT, acct('intruder@example.com'), [acct(ME), acct('intruder@example.com')])
    expect(await t.auth.signIn()).toMatchObject({ ok: false })
    expect(t.removed).toEqual(['intruder@example.com'])
    expect(existsSync(cachePath)).toBe(true)
  })

  it('a rejected sign-in with no session wipes the cache', async () => {
    const cachePath = join(ud, 'msal-cache.bin')
    writeFileSync(cachePath, Buffer.from('synthetic-cache'))
    const t = await drive(OTHER_TENANT, acct('intruder@example.com'), [acct('intruder@example.com')])
    expect(await t.auth.signIn()).toMatchObject({ ok: false })
    expect(t.removed).toEqual([])
    expect(existsSync(cachePath)).toBe(false)
  })
})
