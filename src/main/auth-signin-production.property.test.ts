import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuthenticationResult } from '@azure/msal-node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { interactiveSignIn } from './auth-interactive'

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
vi.mock('./auth-interactive', () => ({ interactiveSignIn: vi.fn() }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) }
})

const GUID = '00000000-0000-4000-8000-00000000c0de'
const ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH'] as const
const TRIPLE = { clientId: 'client-id', tenantId: GUID, allowedDomain: 'example.com' }
type SignInSource = 'env' | 'keychain' | 'managed' | 'settings'

function result(username: string, tid: string): AuthenticationResult {
  return {
    account: { username, name: 'Fixture', homeAccountId: 'home-1' },
    idTokenClaims: { tid, preferred_username: username }
  } as AuthenticationResult
}

describe('INV-36 signIn production gate', () => {
  let dir = ''
  const saved: Record<string, string | undefined> = {}

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    vi.restoreAllMocks()
  })

  async function loadAuth(): Promise<typeof import('./auth')> {
    vi.resetModules()
    dir = mkdtempSync(join(tmpdir(), 'asktoto-inv-d-signin-'))
    const electron = await import('electron')
    vi.mocked(electron.app.getPath).mockImplementation((name: string) => (name === 'userData' ? dir : join(dir, name)))
    for (const key of ENV) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    process.env.AZURE_CLIENT_ID = 'client-id'
    process.env.AZURE_TENANT_ID = GUID
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'example.com'
    const fs = await import('node:fs')
    const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs')
    vi.mocked(fs.writeFileSync).mockImplementation(actualFs.writeFileSync)
    const msal = await import('@azure/msal-node')
    vi.spyOn(msal.PublicClientApplication.prototype, 'getTokenCache').mockReturnValue({
      getAllAccounts: async () => [],
      removeAccount: async () => undefined
    } as never)
    return import('./auth')
  }

  it('INV-36 signIn rejects a domain suffix without the @ anchor and purges tokens', async () => {
    const auth = await loadAuth()
    writeFileSync(join(dir, 'msal-cache.bin'), Buffer.from('synthetic-cache'))
    vi.mocked(interactiveSignIn).mockResolvedValue(result('user@evil.example.com', GUID))
    await expect(auth.signIn()).resolves.toMatchObject({
      ok: false,
      configured: true,
      error: 'Use your @example.com account.'
    })
    expect(existsSync(join(dir, 'msal-cache.bin'))).toBe(false)
    expect(existsSync(join(dir, 'auth-session.bin'))).toBe(false)
    expect(existsSync(join(dir, 'auth-lkg-config.json'))).toBe(false)
    expect(existsSync(join(dir, 'auth-configured.flag'))).toBe(false)
  })

  it('INV-36 LKG is written iff source is managed or Settings; sticky on every success', async () => {
    const sources: SignInSource[] = ['env', 'keychain', 'managed', 'settings']
    const previousPlatform = process.platform
    try {
      for (const source of sources) {
        const auth = await loadAuth()
        delete process.env.ASKTOTO_LOCAL_KEYSTORE
        const keychain = await import('./auth-keychain')
        keychain.setKeychainReaderForTests(null)
        if (source !== 'env') {
          delete process.env.AZURE_CLIENT_ID
          delete process.env.AZURE_TENANT_ID
          delete process.env.ASKTOTO_ALLOWED_DOMAIN
        }
        if (source === 'keychain') {
          Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
          keychain.setKeychainReaderForTests((service) => {
            if (service === 'METIS_AZURE_CLIENT_ID') return TRIPLE.clientId
            if (service === 'METIS_AZURE_TENANT_ID') return TRIPLE.tenantId
            if (service === 'METIS_ALLOWED_DOMAIN') return TRIPLE.allowedDomain
            return null
          })
        }
        if (source === 'managed') {
          const win = await import('./win-security')
          vi.mocked(win.readTrustedAdminManaged).mockReturnValue(JSON.stringify({ azure: TRIPLE }))
        }
        if (source === 'settings') {
          const { setSettings } = await import('./store')
          setSettings({
            azureClientId: TRIPLE.clientId,
            azureTenantId: TRIPLE.tenantId,
            azureAllowedDomain: TRIPLE.allowedDomain
          })
        }
        const fs = await import('node:fs')
        vi.mocked(fs.writeFileSync).mockClear()
        vi.mocked(interactiveSignIn).mockResolvedValue(result('user@example.com', GUID))
        await expect(auth.signIn(), source).resolves.toMatchObject({ ok: true, email: 'user@example.com' })
        const paths = vi.mocked(fs.writeFileSync).mock.calls.map((call) => String(call[0]))
        const lkg = paths.findIndex((path) => path.endsWith('auth-lkg-config.json'))
        const sticky = paths.findIndex((path) => path.endsWith('auth-configured.flag'))
        const writesLkg = source === 'managed' || source === 'settings'
        expect(existsSync(join(dir, 'auth-lkg-config.json')), source).toBe(writesLkg)
        expect(existsSync(join(dir, 'auth-configured.flag')), source).toBe(true)
        expect(sticky, source).toBeGreaterThan(-1)
        expect(lkg, source).toBe(writesLkg ? sticky - 1 : -1)
        if (writesLkg) expect(sticky, source).toBeGreaterThan(lkg)
      }
    } finally {
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
  })

  it('INV-36 signIn purges tokens when tid is not a string', async () => {
    const auth = await loadAuth()
    writeFileSync(join(dir, 'msal-cache.bin'), Buffer.from('synthetic-cache'))
    const bad = result('user@example.com', GUID)
    ;(bad.idTokenClaims as { tid: unknown }).tid = 1
    vi.mocked(interactiveSignIn).mockResolvedValue(bad)
    await expect(auth.signIn()).resolves.toMatchObject({
      ok: false,
      configured: true,
      error: 'That account is outside your organization.'
    })
    expect(existsSync(join(dir, 'msal-cache.bin'))).toBe(false)
    expect(existsSync(join(dir, 'auth-session.bin'))).toBe(false)
    expect(existsSync(join(dir, 'auth-configured.flag'))).toBe(false)
  })

  it('INV-36 signIn purges tokens when the account name is not a string', async () => {
    const auth = await loadAuth()
    writeFileSync(join(dir, 'msal-cache.bin'), Buffer.from('synthetic-cache'))
    const bad = result('user@example.com', GUID)
    ;(bad.account as { username: unknown }).username = 1
    vi.mocked(interactiveSignIn).mockResolvedValue(bad)
    await expect(auth.signIn()).resolves.toMatchObject({
      ok: false,
      configured: true,
      error: 'Use your @example.com account.'
    })
    expect(existsSync(join(dir, 'msal-cache.bin'))).toBe(false)
    expect(existsSync(join(dir, 'auth-session.bin'))).toBe(false)
    expect(existsSync(join(dir, 'auth-configured.flag'))).toBe(false)
  })
})
