import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SecurityRunner } from './infra/process/mac-keychain-key'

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

function makeFakeKeychain() {
  const items = new Map<string, string>()
  const runner: SecurityRunner = (args, input) => {
    const [verb] = args
    if (verb === '-i') {
      const m = /^add-generic-password -s (\S+) -a (\S+) -l \S+ -w ([0-9a-f]{64})\n$/.exec(input ?? '')
      if (!m) throw Object.assign(new Error('bad command'), { status: 1 })
      const id = `${m[1]}|${m[2]}`
      if (!items.has(id)) items.set(id, m[3])
      return ''
    }
    const id = `${args[args.indexOf('-s') + 1]}|${args[args.indexOf('-a') + 1]}`
    if (verb === 'find-generic-password') {
      const v = items.get(id)
      if (v === undefined) throw Object.assign(new Error('not found'), { status: 44 })
      return `${v}\n`
    }
    if (verb === 'delete-generic-password') {
      if (!items.delete(id)) throw Object.assign(new Error('not found'), { status: 44 })
      return ''
    }
    throw new Error(`unexpected security verb ${verb}`)
  }
  return { runner, items }
}

describe('packaged macOS SSO session persistence via login-Keychain master key', () => {
  let root: string
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-auth-mac-persist-'))
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'
    vi.stubEnv('AZURE_CLIENT_ID', 'synthetic-client')
    vi.stubEnv('AZURE_TENANT_ID', TENANT)
    vi.stubEnv('ASKTOTO_ALLOWED_DOMAIN', 'mantu.com')
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    delete process.env.ASKTOTO_MAC_KEYCHAIN_KEY
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  it('persists and reloads auth-session.bin and msal-cache.bin across cold restart without touching safeStorage', async () => {
    const kc = makeFakeKeychain()

    // Cold boot #1: encrypt session and MSAL cache using the macOS login-Keychain master key
    vi.resetModules()
    const electron1 = await import('electron')
    ;(electron1.app as unknown as { isPackaged: boolean }).isPackaged = true
    vi.mocked(electron1.app.getPath).mockImplementation((name) => (name === 'userData' ? root : join(root, name)))
    vi.mocked(electron1.safeStorage.isEncryptionAvailable).mockReturnValue(true)
    const encSpy1 = vi.mocked(electron1.safeStorage.encryptString)
    const decSpy1 = vi.mocked(electron1.safeStorage.decryptString)
    const kcMod1 = await import('./infra/process/mac-keychain-key')
    kcMod1.setSecurityRunnerForTests(kc.runner)

    const secrets1 = await import('./secrets')
    expect(secrets1.usesMasterKeyBackend()).toBe(true)

    const auth1 = await import('./auth')
    writeFileSync(
      join(root, 'auth-session.bin'),
      secrets1.encryptSecret(
        JSON.stringify({
          email: 'tony@mantu.com',
          name: 'Tony',
          domain: 'mantu.com',
          tid: TENANT,
          at: Date.now()
        })
      ),
      { mode: 0o600 }
    )

    const plugin1 = auth1.makeCachePlugin()
    const cachePayload = JSON.stringify({
      Account: { 'tony-acct': { username: 'tony@mantu.com' } },
      RefreshToken: { 'tony-rt': { secret: 'refresh-token-value' } }
    })
    await plugin1.afterCacheAccess({
      cacheHasChanged: true,
      tokenCache: {
        serialize: () => cachePayload,
        deserialize: vi.fn()
      }
    } as never)

    expect(auth1.authStatus()).toMatchObject({ signedIn: true, email: 'tony@mantu.com' })
    expect(encSpy1).not.toHaveBeenCalled()
    expect(decSpy1).not.toHaveBeenCalled()

    // Cold boot #2: simulate quitting and reopening the packaged macOS app
    vi.resetModules()
    const electron2 = await import('electron')
    ;(electron2.app as unknown as { isPackaged: boolean }).isPackaged = true
    vi.mocked(electron2.app.getPath).mockImplementation((name) => (name === 'userData' ? root : join(root, name)))
    vi.mocked(electron2.safeStorage.isEncryptionAvailable).mockReturnValue(true)
    const encSpy2 = vi.mocked(electron2.safeStorage.encryptString)
    const decSpy2 = vi.mocked(electron2.safeStorage.decryptString)
    const kcMod2 = await import('./infra/process/mac-keychain-key')
    kcMod2.setSecurityRunnerForTests(kc.runner)

    const auth2 = await import('./auth')
    expect(auth2.authStatus()).toMatchObject({ signedIn: true, email: 'tony@mantu.com', configured: true })

    const deserialize = vi.fn()
    await auth2.makeCachePlugin().beforeCacheAccess({
      cacheHasChanged: false,
      tokenCache: { serialize: vi.fn(), deserialize }
    } as never)
    expect(deserialize).toHaveBeenCalledWith(cachePayload)
    expect(readFileSync(join(root, 'auth-session.bin')).length).toBeGreaterThan(28)
    expect(encSpy2).not.toHaveBeenCalled()
    expect(decSpy2).not.toHaveBeenCalled()
  })
})
