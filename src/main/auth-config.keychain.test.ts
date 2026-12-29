import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'

const execFileNoShellOutput = vi.hoisted(() => vi.fn())
const execFileSyncNoShellOutput = vi.hoisted(() => vi.fn())

vi.mock('electron')
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn(), log: vi.fn() }
}))
vi.mock('./infra/process/exec-file', () => ({ execFileNoShellOutput, execFileSyncNoShellOutput }))
vi.mock('./win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./win-security')>()
  return {
    ...actual,
    adminManagedConfigPath: vi.fn(() => join(app.getPath('userData'), 'admin-managed-config.json')),
    readTrustedAdminManaged: vi.fn((): string | null => null)
  }
})

const CLIENT = '00000000-0000-4000-8000-000000000001'
const TENANT = '00000000-0000-4000-8000-000000000002'
const DOMAIN = 'example.com'
const ENV_CLIENT = '00000000-0000-4000-8000-000000000003'
const ENV_TENANT = '00000000-0000-4000-8000-000000000004'
const MANAGED_CLIENT = '00000000-0000-4000-8000-000000000005'
const MANAGED_TENANT = '00000000-0000-4000-8000-000000000006'
const SETTINGS_CLIENT = '00000000-0000-4000-8000-000000000007'
const SETTINGS_TENANT = '00000000-0000-4000-8000-000000000008'
const LKG_CLIENT = '00000000-0000-4000-8000-000000000009'
const LKG_TENANT = '00000000-0000-4000-8000-00000000000a'
const SECRET = '00000000-0000-4000-8000-00000000000b'
const AZURE_ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

describe('Keychain Entra config (FR-1)', () => {
  const REAL_PLATFORM = process.platform
  let ud: string
  let savedEnv: Record<string, string | undefined>
  let savedKeystore: string | undefined
  let calls: string[]

  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    ud = mkdtempSync(join(tmpdir(), 'asktoto-keychain-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? ud : join(ud, name)
    )
    savedEnv = {}
    for (const key of AZURE_ENV) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    savedKeystore = process.env.ASKTOTO_LOCAL_KEYSTORE
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    calls = []
    execFileNoShellOutput.mockReset()
    execFileSyncNoShellOutput.mockReset()
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      calls.push(service)
      return null
    })
    const logger = await import('./logger')
    vi.mocked(logger.auditLog).mockClear()
    for (const method of ['warn', 'info', 'error', 'debug', 'log'] as const) {
      vi.mocked(logger.mainLog[method]).mockClear()
    }
  })

  afterEach(async () => {
    rmSync(ud, { recursive: true, force: true })
    for (const key of AZURE_ENV) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    if (savedKeystore === undefined) delete process.env.ASKTOTO_LOCAL_KEYSTORE
    else process.env.ASKTOTO_LOCAL_KEYSTORE = savedKeystore
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(() => null)
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
    vi.restoreAllMocks()
  })

  function azure(clientId: string, tenantId: string, allowedDomain: string): string {
    return JSON.stringify({ azure: { clientId, tenantId, allowedDomain } })
  }

  async function read() {
    const { readConfig, authStatus } = await import('./auth')
    return { readConfig, authStatus }
  }

  async function logs(): Promise<string> {
    const logger = await import('./logger')
    const main = ['warn', 'info', 'error', 'debug', 'log'].map((method) =>
      JSON.stringify(vi.mocked(logger.mainLog[method as 'info']).mock.calls)
    )
    return `${JSON.stringify(vi.mocked(logger.auditLog).mock.calls)}\n${main.join('\n')}`
  }

  function expectNoSecrets(text: string): void {
    for (const secret of [CLIENT, TENANT, DOMAIN, SECRET, ENV_CLIENT, MANAGED_CLIENT, SETTINGS_CLIENT]) {
      expect(text).not.toContain(secret)
    }
  }

  it('resolves an injected reader and does not log or return the ids on the status', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      calls.push(service)
      if (service === 'METIS_AZURE_CLIENT_ID') return `${CLIENT}\n`
      if (service === 'METIS_AZURE_TENANT_ID') return ` ${TENANT} `
      if (service === 'METIS_ALLOWED_DOMAIN') return `@${DOMAIN}\n`
      return null
    })
    const { readConfig, authStatus } = await read()
    expect(readConfig()).toEqual({ clientId: CLIENT, tenantId: TENANT, allowedDomain: DOMAIN })
    expect(calls).toEqual(['METIS_AZURE_CLIENT_ID', 'METIS_AZURE_TENANT_ID', 'METIS_ALLOWED_DOMAIN'])
    const status = authStatus()
    expect(status.domain).toBe(DOMAIN)
    expect(JSON.stringify(status)).not.toContain(CLIENT)
    expect(JSON.stringify(status)).not.toContain(TENANT)
    expectNoSecrets(await logs())
  })

  it('ranks env above managed above Keychain above Settings above sticky LKG', async () => {
    const keychain = await import('./auth-keychain')
    const { setSettings } = await import('./store')
    const { readTrustedAdminManaged } = await import('./win-security')
    keychain.setKeychainReaderForTests((service) => {
      calls.push(service)
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return TENANT
      return 'keychain.example'
    })
    vi.mocked(readTrustedAdminManaged).mockReturnValue(azure(MANAGED_CLIENT, MANAGED_TENANT, 'managed.example'))
    setSettings({
      azureClientId: SETTINGS_CLIENT,
      azureTenantId: SETTINGS_TENANT,
      azureAllowedDomain: 'settings.example'
    })
    writeFileSync(
      join(ud, 'auth-lkg-config.json'),
      JSON.stringify({ clientId: LKG_CLIENT, tenantId: LKG_TENANT, allowedDomain: 'lkg.example' })
    )
    writeFileSync(join(ud, 'auth-configured.flag'), '1')
    process.env.AZURE_CLIENT_ID = ENV_CLIENT
    process.env.AZURE_TENANT_ID = ENV_TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'env.example'
    const { readConfig } = await read()

    expect(readConfig()).toMatchObject({ clientId: ENV_CLIENT, allowedDomain: 'env.example' })
    expect(calls).toEqual([])

    delete process.env.AZURE_CLIENT_ID
    delete process.env.AZURE_TENANT_ID
    delete process.env.ASKTOTO_ALLOWED_DOMAIN
    expect(readConfig()).toMatchObject({ clientId: MANAGED_CLIENT, allowedDomain: 'managed.example' })
    expect(calls).toEqual([])

    vi.mocked(readTrustedAdminManaged).mockReturnValue(null)
    expect(readConfig()).toEqual({ clientId: CLIENT, tenantId: TENANT, allowedDomain: 'keychain.example' })
    const afterKeychain = calls.length
    expect(afterKeychain).toBe(3)
    expect(readConfig()?.clientId).toBe(CLIENT)
    expect(calls).toHaveLength(afterKeychain)

    keychain.setKeychainReaderForTests(() => null)
    expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT, allowedDomain: 'settings.example' })

    setSettings({ azureClientId: '', azureTenantId: '', azureAllowedDomain: '' })
    expect(readConfig()).toMatchObject({ clientId: LKG_CLIENT, allowedDomain: 'lkg.example' })
  })

  it('a shipped app asks the Keychain whatever the local keystore variable says', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(
      (service) =>
        ({ METIS_AZURE_CLIENT_ID: CLIENT, METIS_AZURE_TENANT_ID: TENANT, METIS_ALLOWED_DOMAIN: DOMAIN })[service] ??
        null
    )
    const { readConfig } = await read()
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    ;(app as { isPackaged?: boolean }).isPackaged = true
    try {
      expect(readConfig()).toMatchObject({ clientId: CLIENT, tenantId: TENANT, allowedDomain: DOMAIN })
    } finally {
      delete (app as { isPackaged?: boolean }).isPackaged
    }
  })

  it('does not call the reader when the local keystore is forced or the platform is not macOS', async () => {
    const keychain = await import('./auth-keychain')
    const reader = vi.fn(() => CLIENT)
    keychain.setKeychainReaderForTests(reader)
    const { readConfig } = await read()
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    expect(readConfig()).toBeNull()
    expect(reader).not.toHaveBeenCalled()

    process.env.ASKTOTO_LOCAL_KEYSTORE = 'true'
    expect(readConfig()?.clientId).toBe(CLIENT)
    expect(reader).toHaveBeenCalled()

    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    reader.mockClear()
    for (const platform of ['win32', 'linux'] as const) {
      const previous = process.platform
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      try {
        keychain.setKeychainReaderForTests(reader)
        expect(readConfig()).toBeNull()
        expect(reader).not.toHaveBeenCalled()
      } finally {
        Object.defineProperty(process, 'platform', { value: previous, configurable: true })
      }
    }
  })

  it('falls through when the reader throws, returns blank, or the value is not a usable config', async () => {
    const keychain = await import('./auth-keychain')
    const { setSettings } = await import('./store')
    setSettings({
      azureClientId: SETTINGS_CLIENT,
      azureTenantId: SETTINGS_TENANT,
      azureAllowedDomain: 'settings.example'
    })
    const { readConfig } = await read()
    keychain.setKeychainReaderForTests(() => {
      throw new Error(SECRET)
    })
    expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })
    expectNoSecrets(await logs())

    keychain.setKeychainReaderForTests(() => '  \n')
    expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })

    keychain.setKeychainReaderForTests((service) => {
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return 'not-a-tenant'
      return DOMAIN
    })
    expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })

    keychain.setKeychainReaderForTests((service) => (service === 'METIS_ALLOWED_DOMAIN' ? null : CLIENT))
    expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })

    keychain.setKeychainReaderForTests(() => 'x'.repeat(254))
    expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })
  })

  it('uses /usr/bin/security once, discards a failed stdout, and a throw falls through', async () => {
    const keychain = await import('./auth-keychain')
    const { setSettings } = await import('./store')
    setSettings({
      azureClientId: SETTINGS_CLIENT,
      azureTenantId: SETTINGS_TENANT,
      azureAllowedDomain: 'settings.example'
    })
    keychain.setKeychainReaderForTests(null)
    execFileSyncNoShellOutput.mockReturnValue({ ok: false, stdout: SECRET })
    const previousType = process.type
    const previousPlatform = process.platform
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true })
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      const { readConfig } = await read()
      expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })
      expect(execFileSyncNoShellOutput).toHaveBeenCalledTimes(3)
      for (const call of execFileSyncNoShellOutput.mock.calls) {
        expect(call[0]).toBe('/usr/bin/security')
        expect(call[2]).toEqual({ shell: false, timeout: 2_000, windowsHide: true })
        const args = call[1] as string[]
        expect(args[0]).toBe('find-generic-password')
        expect(args[1]).toBe('-s')
        expect(args[3]).toBe('-w')
        expect(JSON.stringify(call)).not.toContain(SECRET)
      }
      expect(execFileSyncNoShellOutput.mock.calls.map((call) => (call[1] as string[])[2])).toEqual([
        'METIS_AZURE_CLIENT_ID',
        'METIS_AZURE_TENANT_ID',
        'METIS_ALLOWED_DOMAIN'
      ])
      expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })
      expect(execFileSyncNoShellOutput).toHaveBeenCalledTimes(3)
      expectNoSecrets(await logs())

      execFileSyncNoShellOutput.mockImplementation(() => {
        throw new Error(SECRET)
      })
      keychain.setKeychainReaderForTests(null)
      expect(readConfig()).toMatchObject({ clientId: SETTINGS_CLIENT })
      expectNoSecrets(await logs())
    } finally {
      Object.defineProperty(process, 'type', { value: previousType, configurable: true })
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
  })

  it('does not spawn security from a test worker, and does spawn in the Electron main process', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(null)
    execFileSyncNoShellOutput.mockReturnValue({ ok: false, stdout: SECRET })
    expect(keychain.readKeychainAzure()).toEqual({})
    expect(execFileSyncNoShellOutput).not.toHaveBeenCalled()
    expect(execFileNoShellOutput).not.toHaveBeenCalled()

    const previousType = process.type
    const previousPlatform = process.platform
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true })
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      keychain.setKeychainReaderForTests(null)
      keychain.readKeychainAzure()
      expect(execFileSyncNoShellOutput).toHaveBeenCalledTimes(3)
      for (const call of execFileSyncNoShellOutput.mock.calls) {
        expect(call[0]).toBe('/usr/bin/security')
        expect(call[2]).toEqual({ shell: false, timeout: 2_000, windowsHide: true })
        const args = call[1] as string[]
        expect(args[0]).toBe('find-generic-password')
        expect(args[1]).toBe('-s')
        expect(args[3]).toBe('-w')
        expect(JSON.stringify(call)).not.toContain(SECRET)
      }
      const names = execFileSyncNoShellOutput.mock.calls.map((call) => (call[1] as string[])[2])
      expect(names).toEqual(['METIS_AZURE_CLIENT_ID', 'METIS_AZURE_TENANT_ID', 'METIS_ALLOWED_DOMAIN'])
      expect(execFileNoShellOutput).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'type', { value: previousType, configurable: true })
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
    const { readConfig } = await read()
    expect(readConfig()).toBeNull()
    expectNoSecrets(await logs())
  })

  it('returns Keychain on the first readConfig when the main process reads synchronously', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(null)
    const stdout = new Map<string, string>([
      ['METIS_AZURE_CLIENT_ID', CLIENT],
      ['METIS_AZURE_TENANT_ID', TENANT],
      ['METIS_ALLOWED_DOMAIN', '@keychain.example']
    ])
    execFileSyncNoShellOutput.mockImplementation((_file: string, args: readonly string[]) => ({
      ok: true,
      stdout: stdout.get(String(args[2])) ?? ''
    }))
    const { setSettings } = await import('./store')
    setSettings({
      azureClientId: SETTINGS_CLIENT,
      azureTenantId: SETTINGS_TENANT,
      azureAllowedDomain: 'settings.example'
    })
    const previousType = process.type
    const previousPlatform = process.platform
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true })
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      const { readConfig } = await read()
      expect(readConfig()).toEqual({
        clientId: CLIENT,
        tenantId: TENANT,
        allowedDomain: 'keychain.example'
      })
      expect(execFileSyncNoShellOutput).toHaveBeenCalledTimes(3)
      expect(readConfig()).toEqual({
        clientId: CLIENT,
        tenantId: TENANT,
        allowedDomain: 'keychain.example'
      })
      expect(execFileSyncNoShellOutput).toHaveBeenCalledTimes(3)
      expectNoSecrets(await logs())
    } finally {
      Object.defineProperty(process, 'type', { value: previousType, configurable: true })
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
  })

  it('ignores a partial env and a broken managed file, then uses Keychain', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      calls.push(service)
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return TENANT
      return DOMAIN
    })
    process.env.AZURE_CLIENT_ID = ENV_CLIENT
    writeFileSync(join(ud, 'managed-config.json'), '{not-json')
    const { readConfig } = await read()
    expect(readConfig()).toEqual({ clientId: CLIENT, tenantId: TENANT, allowedDomain: DOMAIN })
    expect(calls).toEqual(['METIS_AZURE_CLIENT_ID', 'METIS_AZURE_TENANT_ID', 'METIS_ALLOWED_DOMAIN'])
  })

  it('does not start a Keychain read when the local keystore is forced', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(null)
    execFileSyncNoShellOutput.mockReturnValue({ ok: true, stdout: SECRET })
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    const previousType = process.type
    const previousPlatform = process.platform
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true })
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      const { readConfig } = await read()
      expect(readConfig()).toBeNull()
      expect(execFileSyncNoShellOutput).not.toHaveBeenCalled()
      expect(execFileNoShellOutput).not.toHaveBeenCalled()
      expectNoSecrets(await logs())
    } finally {
      Object.defineProperty(process, 'type', { value: previousType, configurable: true })
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
  })

  it('does not call security on Windows or Linux, even in the Electron main process', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(null)
    execFileSyncNoShellOutput.mockReturnValue({ ok: true, stdout: CLIENT })
    const previousType = process.type
    const previousPlatform = process.platform
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true })
    try {
      for (const platform of ['win32', 'linux'] as const) {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true })
        keychain.setKeychainReaderForTests(null)
        execFileSyncNoShellOutput.mockClear()
        expect(keychain.readKeychainAzure()).toEqual({})
        expect(execFileSyncNoShellOutput).not.toHaveBeenCalled()
      }
    } finally {
      Object.defineProperty(process, 'type', { value: previousType, configurable: true })
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
  })

  it('a user managed file loses to an admin file and cannot beat Keychain', async () => {
    const { readTrustedAdminManaged } = await import('./win-security')
    writeFileSync(join(ud, 'managed-config.json'), azure(CLIENT, TENANT, 'user.example'))
    vi.mocked(readTrustedAdminManaged).mockReturnValue(azure(MANAGED_CLIENT, MANAGED_TENANT, 'admin.example'))
    const { readConfig } = await read()
    expect(readConfig()).toMatchObject({ clientId: MANAGED_CLIENT, allowedDomain: 'admin.example' })
    expect(calls).toEqual([])
    vi.mocked(readTrustedAdminManaged).mockReturnValue(null)
    expect(readConfig()).toBeNull()
    expect(calls).toEqual(['METIS_AZURE_CLIENT_ID', 'METIS_AZURE_TENANT_ID', 'METIS_ALLOWED_DOMAIN'])
  })

  it('redacts ids from an error without eating short or dotted lookalikes', async () => {
    const { redactSecretConfig } = await import('./auth-keychain')
    const dotted = 'client.id.example'
    expect(
      redactSecretConfig(`clientXidXexample ${dotted} ${TENANT.toUpperCase()}`, {
        clientId: dotted,
        tenantId: TENANT
      })
    ).toBe('clientXidXexample [redacted] [redacted]')
    expect(redactSecretConfig('a short id stays', { clientId: 'a', tenantId: 'short' })).toBe('a short id stays')
  })

  it('trims the newline security -w prints and still beats Settings', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(null)
    const stdout = new Map<string, string>([
      ['METIS_AZURE_CLIENT_ID', `${CLIENT}\n`],
      ['METIS_AZURE_TENANT_ID', `${TENANT}\n`],
      ['METIS_ALLOWED_DOMAIN', '@keychain.example\n']
    ])
    execFileSyncNoShellOutput.mockImplementation((_file: string, args: readonly string[]) => ({
      ok: true,
      stdout: stdout.get(String(args[2])) ?? ''
    }))
    const { setSettings } = await import('./store')
    setSettings({
      azureClientId: SETTINGS_CLIENT,
      azureTenantId: SETTINGS_TENANT,
      azureAllowedDomain: 'settings.example'
    })
    const previousType = process.type
    const previousPlatform = process.platform
    Object.defineProperty(process, 'type', { value: 'browser', configurable: true })
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      const { readConfig } = await read()
      expect(readConfig()).toEqual({
        clientId: CLIENT,
        tenantId: TENANT,
        allowedDomain: 'keychain.example'
      })
    } finally {
      Object.defineProperty(process, 'type', { value: previousType, configurable: true })
      Object.defineProperty(process, 'platform', { value: previousPlatform, configurable: true })
    }
  })
})

describe('execFileSyncNoShellOutput', () => {
  it('returns empty stdout when the tool fails, times out, or is missing', async () => {
    const actual = await vi.importActual<typeof import('./infra/process/exec-file')>('./infra/process/exec-file')
    const run = actual.execFileSyncNoShellOutput
    expect(typeof run).toBe('function')
    const options = { shell: false as const, timeout: 2_000, windowsHide: true as const }
    expect(run(process.execPath, ['-e', 'process.exit(1)'], options)).toEqual({ ok: false, stdout: '' })
    const leaked: string[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      leaked.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      expect(
        run(process.execPath, ['-e', "process.stderr.write('metis-sso-keychain-fixture\\n'); process.exit(1)"], options)
      ).toEqual({
        ok: false,
        stdout: ''
      })
      expect(leaked.join('')).not.toContain('metis-sso-keychain-fixture')
    } finally {
      process.stderr.write = write
    }
    expect(run('/no/such/metis-sso-keychain-tool', [], options)).toEqual({ ok: false, stdout: '' })
    expect(run(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { ...options, timeout: 200 })).toEqual({
      ok: false,
      stdout: ''
    })
    const echoed = run(process.execPath, ['-e', "process.stdout.write('fixture-token\\n')"], options)
    expect(echoed).toEqual({ ok: true, stdout: 'fixture-token\n' })
  })
})

describe('FR-2 — env and Keychain sign-in do not write auth-lkg-config.json', () => {
  const REAL_PLATFORM = process.platform
  const CLIENT = '00000000-0000-4000-8000-000000000001'
  const TENANT = '00000000-0000-4000-8000-000000000002'
  const MANAGED_CLIENT = '00000000-0000-4000-8000-000000000003'
  const SETTINGS_CLIENT = '00000000-0000-4000-8000-000000000004'
  const AZURE_ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']
  let ud: string
  let saved: Record<string, string | undefined>
  let savedKeystore: string | undefined

  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    vi.resetModules()
    ud = mkdtempSync(join(tmpdir(), 'asktoto-auth-lkg-source-'))
    const readProfilePath = (name: string): string => (name === 'userData' ? ud : join(ud, name))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation(readProfilePath)
    const win = await import('./win-security')
    vi.mocked(win.readTrustedAdminManaged).mockReset()
    vi.mocked(win.readTrustedAdminManaged).mockReturnValue(null)
    saved = {}
    for (const key of AZURE_ENV) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    savedKeystore = process.env.ASKTOTO_LOCAL_KEYSTORE
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
  })

  afterEach(async () => {
    rmSync(ud, { recursive: true, force: true })
    for (const key of AZURE_ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    if (savedKeystore === undefined) delete process.env.ASKTOTO_LOCAL_KEYSTORE
    else process.env.ASKTOTO_LOCAL_KEYSTORE = savedKeystore
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests(() => null)
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
    vi.restoreAllMocks()
  })

  async function signInWith(tid: string) {
    const electron = await import('electron')
    const readProfilePath = (name: string): string => (name === 'userData' ? ud : join(ud, name))
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation(readProfilePath)
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation(readProfilePath)
    const requireFixture = createRequire(import.meta.url)
    const msal = requireFixture('@azure/msal-node') as typeof import('@azure/msal-node')
    let resolveLoopback: ((answer: { kind: 'code'; code: string; clientInfo: string | null }) => void) | null = null
    vi.doMock('./loopback-form-post', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./loopback-form-post')>()
      return {
        ...actual,
        listenLoopback: vi.fn(async () => ({
          redirectUri: 'http://localhost:43123',
          answer: new Promise<{ kind: 'code'; code: string; clientInfo: string | null }>((resolve) => {
            resolveLoopback = resolve
          }),
          close: () => {}
        }))
      }
    })
    vi.spyOn(msal.CryptoProvider.prototype, 'generatePkceCodes').mockResolvedValue({
      verifier: 'verifier',
      challenge: 'challenge'
    })
    vi.spyOn(msal.PublicClientApplication.prototype, 'getAuthCodeUrl').mockImplementation(async () => {
      return 'https://login.example.test/authorize'
    })
    vi.spyOn(msal.PublicClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
      account: { username: 'user@example.com', name: 'Fixture' },
      idTokenClaims: { tid }
    } as Awaited<ReturnType<typeof msal.PublicClientApplication.prototype.acquireTokenByCode>>)
    vi.spyOn(electron.shell, 'openExternal').mockImplementation(async () => {
      resolveLoopback?.({ kind: 'code', code: 'auth-code', clientInfo: null })
    })
    const logger = await import('./logger')
    const audit = vi.spyOn(logger, 'auditLog')
    const auth = await import('./auth')
    const { setSettings } = await import('./store')
    return { auth, audit, setSettings }
  }

  it('keeps the sticky flag and skips the plaintext LKG file after an env sign-in', async () => {
    process.env.AZURE_CLIENT_ID = CLIENT
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'example.com'
    const { auth, audit } = await signInWith(TENANT)
    expect(await auth.signIn()).toMatchObject({ ok: true, email: 'user@example.com' })
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
    expect(existsSync(join(ud, 'auth-configured.flag'))).toBe(true)
    expect(auth.readConfig()).toMatchObject({ clientId: CLIENT, tenantId: TENANT })
    expect(JSON.stringify(audit.mock.calls)).not.toContain(CLIENT)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(TENANT)
  })

  it('keeps the sticky flag and skips the plaintext LKG file after a Keychain sign-in', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return TENANT
      if (service === 'METIS_ALLOWED_DOMAIN') return 'example.com'
      return null
    })
    const { auth, audit } = await signInWith(TENANT)
    expect(await auth.signIn()).toMatchObject({ ok: true, email: 'user@example.com' })
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
    expect(existsSync(join(ud, 'auth-configured.flag'))).toBe(true)
    expect(auth.readConfig()).toEqual({ clientId: CLIENT, tenantId: TENANT, allowedDomain: 'example.com' })
    expect(auth.authStatus().configured).toBe(true)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(CLIENT)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(TENANT)
  })

  it('still writes auth-lkg-config.json after an admin-managed sign-in', async () => {
    const { readTrustedAdminManaged } = await import('./win-security')
    vi.mocked(readTrustedAdminManaged).mockReturnValue(
      JSON.stringify({ azure: { clientId: MANAGED_CLIENT, tenantId: TENANT, allowedDomain: 'example.com' } })
    )
    writeFileSync(
      join(ud, 'managed-config.json'),
      JSON.stringify({ azure: { clientId: CLIENT, tenantId: TENANT, allowedDomain: 'user.example' } })
    )
    const { auth } = await signInWith(TENANT)
    expect(await auth.signIn()).toMatchObject({ ok: true, email: 'user@example.com' })
    expect(existsSync(join(ud, 'auth-configured.flag'))).toBe(true)
    expect(JSON.parse(readFileSync(join(ud, 'auth-lkg-config.json'), 'utf8'))).toEqual({
      clientId: MANAGED_CLIENT,
      tenantId: TENANT,
      allowedDomain: 'example.com'
    })
  })

  it('signs in from Keychain while Settings are filled and does not write the LKG file', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return TENANT
      if (service === 'METIS_ALLOWED_DOMAIN') return 'example.com'
      return null
    })
    const { auth, setSettings } = await signInWith(TENANT)
    setSettings({ azureClientId: SETTINGS_CLIENT, azureTenantId: TENANT, azureAllowedDomain: 'example.com' })
    expect(await auth.signIn()).toMatchObject({ ok: true, email: 'user@example.com' })
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
    expect(existsSync(join(ud, 'auth-configured.flag'))).toBe(true)
    expect(auth.readConfig()).toEqual({ clientId: CLIENT, tenantId: TENANT, allowedDomain: 'example.com' })
  })

  it('does not put an env tenant into the denial audit or the renderer error', async () => {
    const other = '00000000-0000-4000-8000-00000000000c'
    process.env.AZURE_CLIENT_ID = CLIENT
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'example.com'
    const { auth, audit } = await signInWith(other)
    const result = await auth.signIn()
    expect(result).toMatchObject({ ok: false, configured: true })
    expect(JSON.stringify(result)).not.toContain(CLIENT)
    expect(JSON.stringify(result)).not.toContain(TENANT)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(CLIENT)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(TENANT)
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
  })

  it('does not put a Keychain tenant into the denial audit or the renderer error', async () => {
    const other = '00000000-0000-4000-8000-00000000000c'
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return TENANT
      if (service === 'METIS_ALLOWED_DOMAIN') return 'example.com'
      return null
    })
    const { auth, audit } = await signInWith(other)
    const result = await auth.signIn()
    expect(result).toMatchObject({ ok: false, configured: true })
    expect(JSON.stringify(result)).not.toContain(CLIENT)
    expect(JSON.stringify(result)).not.toContain(TENANT)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(CLIENT)
    expect(JSON.stringify(audit.mock.calls)).not.toContain(TENANT)
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
    expect(existsSync(join(ud, 'auth-configured.flag'))).toBe(false)
  })

  it('strips Keychain ids from a sign-in exception before it reaches the renderer', async () => {
    const keychain = await import('./auth-keychain')
    keychain.setKeychainReaderForTests((service) => {
      if (service === 'METIS_AZURE_CLIENT_ID') return CLIENT
      if (service === 'METIS_AZURE_TENANT_ID') return TENANT
      if (service === 'METIS_ALLOWED_DOMAIN') return 'example.com'
      return null
    })
    const { auth, audit } = await signInWith(TENANT)
    const requireFixture = createRequire(import.meta.url)
    const msal = requireFixture('@azure/msal-node') as typeof import('@azure/msal-node')
    vi.spyOn(msal.PublicClientApplication.prototype, 'acquireTokenByCode').mockRejectedValue(
      new Error(`authority failed for ${TENANT.toUpperCase()} client ${CLIENT}`)
    )
    const result = await auth.signIn()
    expect(result.ok).toBe(false)
    const shown = JSON.stringify(result).toLowerCase()
    expect(shown).not.toContain(CLIENT)
    expect(shown).not.toContain(TENANT)
    const logged = JSON.stringify(audit.mock.calls).toLowerCase()
    expect(logged).not.toContain(CLIENT)
    expect(logged).not.toContain(TENANT)
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
  })

  it('does not store a raw email or tenant in an admin-managed denial audit', async () => {
    const other = '00000000-0000-4000-8000-00000000000c'
    const { readTrustedAdminManaged } = await import('./win-security')
    vi.mocked(readTrustedAdminManaged).mockReturnValue(
      JSON.stringify({ azure: { clientId: MANAGED_CLIENT, tenantId: TENANT, allowedDomain: 'example.com' } })
    )
    writeFileSync(
      join(ud, 'managed-config.json'),
      JSON.stringify({ azure: { clientId: CLIENT, tenantId: other, allowedDomain: 'user.example' } })
    )
    const { auth, audit } = await signInWith(other)
    const result = await auth.signIn()
    expect(result).toMatchObject({ ok: false, error: 'That account is outside your organization.' })
    const logged = JSON.stringify(audit.mock.calls)
    expect(logged).not.toContain(TENANT)
    expect(logged).not.toContain(other)
    expect(logged).not.toContain('user@example.com')
    expect(existsSync(join(ud, 'auth-lkg-config.json'))).toBe(false)
  })

  it('still writes auth-lkg-config.json after a Settings sign-in', async () => {
    const { auth, setSettings } = await signInWith(TENANT)
    setSettings({ azureClientId: SETTINGS_CLIENT, azureTenantId: TENANT, azureAllowedDomain: 'example.com' })
    expect(await auth.signIn()).toMatchObject({ ok: true, email: 'user@example.com' })
    expect(JSON.parse(readFileSync(join(ud, 'auth-lkg-config.json'), 'utf8'))).toMatchObject({
      clientId: SETTINGS_CLIENT
    })
  })
})
