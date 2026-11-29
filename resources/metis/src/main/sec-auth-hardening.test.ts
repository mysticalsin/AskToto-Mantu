import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuthenticationResult } from '@azure/msal-node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { interactiveSignIn } from './auth-interactive'
import { resolveSsoConfig, type AzureConfig } from './auth-config'

vi.mock('electron')
vi.mock('./auth-interactive', () => ({ interactiveSignIn: vi.fn() }))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  adminManagedConfigPath: vi.fn(() => join(app.getPath('userData'), 'admin-managed-config.json')),
  readTrustedAdminManaged: vi.fn((): string | null => null)
}))

const ATTACKER: AzureConfig = {
  clientId: 'attacker-client',
  tenantId: '00000000-0000-4000-8000-0000000000b1',
  allowedDomain: 'attacker.example'
}
const KEYCHAIN: AzureConfig = {
  clientId: 'keychain-client',
  tenantId: '00000000-0000-4000-8000-0000000000d1',
  allowedDomain: 'keychain.example'
}
const SETTINGS: AzureConfig = {
  clientId: 'settings-client',
  tenantId: '00000000-0000-4000-8000-00000000c0de',
  allowedDomain: 'settings.example'
}
const LKG: AzureConfig = {
  clientId: 'lkg-client',
  tenantId: '00000000-0000-4000-8000-0000000000c1',
  allowedDomain: 'lkg.example'
}
const SIGN_TENANT = '00000000-0000-4000-8000-0000000000aa'
const OTHER_TENANT = '00000000-0000-4000-8000-0000000000bb'
const SIGN_EMAIL = 'user@example.com'

function auditId(value: string): string {
  return createHash('sha256').update(`metis-audit-v1\0${value}`).digest('hex')
}

function lastAuditLine(logPath: string): string {
  const text = readFileSync(logPath, 'utf8').trim()
  return text.slice(text.lastIndexOf('\n') + 1)
}

function userAttackFile(): string {
  return JSON.stringify({
    allowNoSso: true,
    requireAuth: true,
    azure: ATTACKER
  })
}

describe('SEC-01 per-user managed-config is not an Azure source', () => {
  it('ignores an attacker-written userData azure triple in favour of Keychain', () => {
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: null,
        userRaw: userAttackFile(),
        settings: SETTINGS,
        sticky: true,
        lkg: LKG,
        keychain: () => KEYCHAIN
      })
    ).toEqual(KEYCHAIN)
  })

  it('ignores that file in favour of Settings when Keychain is empty', () => {
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: null,
        userRaw: userAttackFile(),
        settings: SETTINGS,
        sticky: true,
        lkg: LKG,
        keychain: () => ({})
      })
    ).toEqual(SETTINGS)
  })

  it('does not let the file satisfy SSO when Keychain and Settings are empty', () => {
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: null,
        userRaw: userAttackFile(),
        settings: {},
        sticky: false,
        lkg: {},
        keychain: () => ({})
      })
    ).toBeNull()
  })
})

describe('SEC-02 unusable admin azure is absent', () => {
  afterEach(async () => {
    const config = await import('./auth-config')
    const reset = (config as { resetUnusableAdminAzureLogForTests?: () => void }).resetUnusableAdminAzureLogForTests
    reset?.()
    vi.restoreAllMocks()
  })

  it('falls through to Keychain and does not log the unusable values', async () => {
    const logger = await import('./logger')
    const warn = vi.spyOn(logger.mainLog, 'warn')
    const adminRaw = JSON.stringify({
      azure: { clientId: 'only-client', tenantId: 'not-a-guid', allowedDomain: 'bad.example' }
    })
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw,
        userRaw: userAttackFile(),
        settings: SETTINGS,
        sticky: true,
        lkg: LKG,
        keychain: () => KEYCHAIN
      })
    ).toEqual(KEYCHAIN)
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw,
        userRaw: null,
        settings: SETTINGS,
        sticky: true,
        lkg: LKG,
        keychain: () => ({})
      })
    ).toEqual(SETTINGS)
    const logged = JSON.stringify(warn.mock.calls)
    const absent = warn.mock.calls.filter((call) => JSON.stringify(call).includes('treating it as absent'))
    expect(absent).toHaveLength(1)
    expect(logged).not.toContain('only-client')
    expect(logged).not.toContain('not-a-guid')
    expect(logged).not.toContain('bad.example')
    expect(logged).not.toContain(ATTACKER.clientId)
    expect(logged).not.toContain(ATTACKER.tenantId)
  })

  it('treats a partial admin azure object as absent instead of sticky LKG', () => {
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: JSON.stringify({ azure: { clientId: 'only-client' } }),
        userRaw: null,
        settings: SETTINGS,
        sticky: true,
        lkg: LKG,
        keychain: () => ({})
      })
    ).toEqual(SETTINGS)
  })
})

describe('SEC-03 and SEC-04 sign-in persistence and denial audit', () => {
  let dir = ''
  const saved: Record<string, string | undefined> = {}
  const envKeys = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH'] as const

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    vi.restoreAllMocks()
  })

  async function loadAuth(): Promise<typeof import('./auth')> {
    vi.resetModules()
    dir = mkdtempSync(join(tmpdir(), 'asktoto-sec-auth-'))
    const electron = await import('electron')
    vi.mocked(electron.app.getPath).mockImplementation((name: string) => (name === 'userData' ? dir : join(dir, name)))
    for (const key of envKeys) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    const msal = await import('@azure/msal-node')
    vi.spyOn(msal.PublicClientApplication.prototype, 'getTokenCache').mockReturnValue({
      getAllAccounts: async () => [],
      removeAccount: async () => undefined
    } as never)
    const { setSettings } = await import('./store')
    setSettings({
      azureClientId: 'settings-client',
      azureTenantId: SIGN_TENANT,
      azureAllowedDomain: 'example.com'
    })
    return import('./auth')
  }

  function signedIn(tid: string): AuthenticationResult {
    return {
      account: { username: SIGN_EMAIL, name: 'Fixture', homeAccountId: 'home-1' },
      idTokenClaims: { tid, preferred_username: SIGN_EMAIL }
    } as AuthenticationResult
  }

  it('does not set the sticky flag when the LKG file cannot be written', async () => {
    const auth = await loadAuth()
    mkdirSync(join(dir, 'auth-lkg-config.json'))
    vi.mocked(interactiveSignIn).mockResolvedValue(signedIn(SIGN_TENANT))
    await expect(auth.signIn()).resolves.toMatchObject({ ok: true, configured: true })
    expect(existsSync(join(dir, 'auth-configured.flag'))).toBe(false)
    expect(existsSync(join(dir, 'auth-lkg-config.json'))).toBe(true)
  })

  it('stores a stable hash instead of the raw email and tenant on a rejected sign-in', async () => {
    const auth = await loadAuth()
    const logger = await import('./logger')
    const audit = vi.spyOn(logger, 'auditLog')
    vi.mocked(interactiveSignIn).mockResolvedValue(signedIn(OTHER_TENANT))
    const result = await auth.signIn()
    expect(result.ok).toBe(false)
    const logged = JSON.stringify(audit.mock.calls)
    expect(logged).not.toContain(SIGN_EMAIL)
    expect(logged).not.toContain(OTHER_TENANT)
    expect(logged).not.toContain(SIGN_TENANT)
    expect(logged).toContain(auditId(SIGN_EMAIL))
    expect(logged).toContain(auditId(OTHER_TENANT))
    expect(logged).toContain(auditId(SIGN_TENANT))
    expect(logged).toContain('example.com')
    const line = lastAuditLine(logger.auditLogPath())
    expect(line).not.toContain(SIGN_EMAIL)
    expect(line).not.toContain(OTHER_TENANT)
    expect(line).not.toContain(SIGN_TENANT)
    expect(line).toContain(auditId(SIGN_EMAIL))
    expect(existsSync(join(dir, 'auth-lkg-config.json'))).toBe(false)
    expect(existsSync(join(dir, 'auth-configured.flag'))).toBe(false)
  })

  it('hashes the signed-in address on the audit actor', async () => {
    const auth = await loadAuth()
    const logger = await import('./logger')
    vi.mocked(interactiveSignIn).mockResolvedValue(signedIn(SIGN_TENANT))
    await expect(auth.signIn()).resolves.toMatchObject({ ok: true, configured: true })
    const line = lastAuditLine(logger.auditLogPath())
    expect(line).not.toContain(SIGN_EMAIL)
    expect(line).toContain(auditId(SIGN_EMAIL))
    expect(line).toContain('example.com')
  })
})

describe('SEC-07 plain key files are not kept usable when migration fails', () => {
  let userData = ''
  const env = 'MINIMAX_API_KEY'

  afterEach(() => {
    if (userData) rmSync(userData, { recursive: true, force: true })
    delete process.env[env]
    vi.restoreAllMocks()
    delete (app as { isPackaged?: boolean }).isPackaged
  })

  async function loadStore(): Promise<typeof import('./store')> {
    vi.resetModules()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-sec-plain-'))
    const electron = await import('electron')
    vi.mocked(electron.app.getPath).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    delete process.env[env]
    return import('./store')
  }

  it('drops a plain key when re-encryption cannot replace the file', async () => {
    const store = await loadStore()
    const keyFile = join(userData, 'key-minimax.bin')
    writeFileSync(keyFile, Buffer.from('plain:fixture-key-0001'))
    mkdirSync(`${keyFile}.tmp`)
    expect(store.getApiKey('minimax')).toBe('')
    expect(existsSync(keyFile)).toBe(false)
    expect(store.getApiKey('minimax')).toBe('')
    expect(JSON.stringify(store.getApiKey('minimax'))).not.toContain('fixture-key-0001')
  })

  it('migrates one plain key while another plain provider file stays put', async () => {
    const store = await loadStore()
    const minimax = join(userData, 'key-minimax.bin')
    const openai = join(userData, 'key-openai.bin')
    writeFileSync(minimax, Buffer.from('plain:sk-legacy-0001'))
    writeFileSync(openai, Buffer.from('plain:sk-legacy-0002'))
    expect(store.getApiKey('minimax')).toBe('sk-legacy-0001')
    const after = readFileSync(minimax)
    expect(after.subarray(0, 6).toString('utf8')).not.toBe('plain:')
    expect(after.toString('utf8')).not.toContain('sk-legacy-0001')
    expect(readFileSync(openai).toString('utf8')).toBe('plain:sk-legacy-0002')
    expect(store.getApiKey('minimax')).toBe('sk-legacy-0001')
  })

  it('keeps a plain key when another encrypted file blocks minting the file key', async () => {
    const store = await loadStore()
    const keyFile = join(userData, 'key-minimax.bin')
    writeFileSync(keyFile, Buffer.from('plain:fixture-key-0001'))
    writeFileSync(join(userData, 'auth-session.bin'), Buffer.from('sealed-session'))
    expect(store.getApiKey('minimax')).toBe('')
    expect(readFileSync(keyFile).toString('utf8')).toBe('plain:fixture-key-0001')
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(false)
  })

  it('rejects a plain key when encryption is unavailable and removes the file', async () => {
    const store = await loadStore()
    // loadStore resets the module registry, so the store reads a new electron instance.
    const electron = await import('electron')
    Object.defineProperty(electron.app, 'isPackaged', { value: true, configurable: true })
    vi.mocked(electron.safeStorage.isEncryptionAvailable).mockReturnValue(false)
    const keyFile = join(userData, 'key-minimax.bin')
    writeFileSync(keyFile, Buffer.from('plain:fixture-key-0001'))
    expect(store.getApiKey('minimax')).toBe('')
    expect(existsSync(keyFile)).toBe(false)
    expect(store.getApiKey('minimax')).toBe('')
  })
})
