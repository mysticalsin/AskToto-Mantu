import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

vi.mock('electron')

const sink = vi.hoisted(() => ({ warns: [] as unknown[][] }))
vi.mock('./logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./logger')>()
  return {
    ...actual,
    mainLog: Object.assign(Object.create(actual.mainLog), {
      warn: (...args: unknown[]): void => {
        sink.warns.push(args)
      }
    })
  }
})

const DEV_QA_WARN = '[secrets] using unprotected local file keystore (dev/QA only)'
const PROD_ENV_WARN = '[secrets] ignoring ASKTOTO_LOCAL_KEYSTORE=1 in production build'
const PROD_REFUSED_WARN = '[secrets] refusing raw file keystore in production build: OS credential storage unavailable'
const REFUSED_MESSAGE = 'secrets: raw file keystore is refused in production builds; OS credential storage is required'

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

type Packaged = boolean | 'throw'
type Encryption = boolean | 'throw'

let userData: string

function warnTexts(): string[] {
  return sink.warns.map((call) => String(call[0]))
}

function caught(run: () => void): Error {
  try {
    run()
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
  return new Error('expected a throw')
}

async function boot(opts: {
  packaged?: Packaged
  qa?: boolean
  localKeystore?: boolean
  encryption?: Encryption
  platform?: NodeJS.Platform
  macKeychain?: boolean
  beforeSecrets?: () => Promise<void>
}): Promise<{ secrets: typeof import('./secrets'); electron: typeof import('electron') }> {
  vi.resetModules()
  vi.doMock('./qa-identity', () => ({
    QA_IDENTITY_BUILD: opts.qa === true,
    installQaFaultHook(): void {
      /* tests never raise the QA fault */
    }
  }))
  sink.warns.length = 0
  if (opts.platform) Object.defineProperty(process, 'platform', { configurable: true, value: opts.platform })
  if (opts.localKeystore) process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
  else delete process.env.ASKTOTO_LOCAL_KEYSTORE
  if (opts.macKeychain) process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'
  else delete process.env.ASKTOTO_MAC_KEYCHAIN_KEY
  const electron = await import('electron')
  const app = electron.app as unknown as { getPath: ReturnType<typeof vi.fn> }
  const packaged = opts.packaged ?? false
  if (packaged === 'throw') {
    Object.defineProperty(app, 'isPackaged', {
      configurable: true,
      get(): boolean {
        throw new Error('app unavailable')
      }
    })
  } else {
    Object.defineProperty(app, 'isPackaged', { configurable: true, writable: true, value: packaged })
  }
  app.getPath.mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
  const available = electron.safeStorage.isEncryptionAvailable as ReturnType<typeof vi.fn>
  const encryption = opts.encryption ?? true
  if (encryption === 'throw')
    available.mockImplementation(() => {
      throw new Error('safeStorage down')
    })
  else available.mockReturnValue(encryption)
  if (opts.beforeSecrets) await opts.beforeSecrets()
  const secrets = await import('./secrets')
  return { secrets, electron }
}

describe('D-F1 (a) production refuses the raw file keystore', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-prod-keystore-'))
    sink.warns.length = 0
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    delete process.env.ASKTOTO_MAC_KEYCHAIN_KEY
    vi.doUnmock('./qa-identity')
    vi.doUnmock('node:child_process')
    vi.doUnmock('./cli-installer')
    vi.doUnmock('./features/custom-mcp/secret-store')
    vi.restoreAllMocks()
    rmSync(userData, { recursive: true, force: true })
  })

  it('ignores ASKTOTO_LOCAL_KEYSTORE=1 in a production build and never selects the raw backend', async () => {
    const { secrets, electron } = await boot({ packaged: true, localKeystore: true, encryption: true })
    const available = electron.safeStorage.isEncryptionAvailable as ReturnType<typeof vi.fn>

    expect(secrets.localKeystoreEnabled()).toBe(false)
    expect(secrets.localKeystoreEnabled()).toBe(false)
    expect(warnTexts()).toEqual([PROD_ENV_WARN])
    expect(warnTexts().join('\n')).not.toContain(userData)
    expect(secrets.useFileBackend()).toBe(false)

    sink.warns.length = 0
    secrets.resetSecretKeyCache()
    available.mockReturnValue(false)
    expect(secrets.useFileBackend()).toBe(false)
    expect(warnTexts()).toEqual([PROD_ENV_WARN, PROD_REFUSED_WARN])
    expect(warnTexts().join('\n')).not.toContain(userData)
  })

  it('refuses to create secret-key.bin when production safeStorage is unavailable', async () => {
    const { secrets } = await boot({ packaged: true, encryption: false })
    const error = caught(() => secrets.encryptSecret('synthetic-plaintext'))
    expect(error.name).toBe('FileKeystoreRefusedError')
    expect(error.message).toBe(REFUSED_MESSAGE)
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(false)
    expect(warnTexts()).toEqual([PROD_REFUSED_WARN])
    sink.warns.length = 0
    secrets.resetSecretKeyCache()
    expect(caught(() => secrets.encryptSecret('synthetic-plaintext')).name).toBe('FileKeystoreRefusedError')
    expect(warnTexts()).toEqual([PROD_REFUSED_WARN])
  })

  it('refuses an existing raw 32-byte key in production and leaves the file byte-intact', async () => {
    const raw = randomBytes(32)
    writeFileSync(join(userData, 'secret-key.bin'), raw)
    const { secrets } = await boot({ packaged: true, encryption: false })
    expect(secrets.fileKeyState()).toBe('locked')
    const decryptError = caught(() => secrets.decryptSecret(Buffer.alloc(40)))
    const encryptError = caught(() => secrets.encryptSecret('synthetic-plaintext'))
    expect(decryptError.name).toBe('FileKeystoreRefusedError')
    expect(encryptError.name).toBe('FileKeystoreRefusedError')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(raw)
    expect(warnTexts()).toEqual([PROD_REFUSED_WARN])
  })

  it('refuses a raw fallback when the macOS Keychain master-key command fails', async () => {
    const { secrets } = await boot({
      packaged: true,
      encryption: true,
      platform: 'darwin',
      macKeychain: true,
      beforeSecrets: async () => {
        const keychain = await import('./infra/process/mac-keychain-key')
        keychain.setSecurityRunnerForTests(() => {
          throw Object.assign(new Error('security failed'), { status: 1 })
        })
      }
    })
    const error = caught(() => secrets.encryptSecret('synthetic-plaintext'))
    expect(error.name).toBe('FileKeystoreRefusedError')
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(false)
    expect(warnTexts()).toContain(PROD_REFUSED_WARN)
    expect(warnTexts().join('\n')).not.toContain(userData)
  })

  it('does not rewrite a wrapped key as 32 raw bytes when production safeStorage is down', async () => {
    const originalKey = randomBytes(32)
    const wrapped = Buffer.from(`enc:${originalKey.toString('base64')}`)
    writeFileSync(join(userData, 'secret-key.bin'), wrapped)
    const { secrets } = await boot({ packaged: true, encryption: false })
    const error = caught(() => secrets.prepareFileKeyForWrite())
    expect(error.name).toBe('KeychainKeyRecoveryError')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(wrapped)
    expect(existsSync(`${join(userData, 'secret-key.bin')}.migrate.tmp`)).toBe(false)
  })

  it('still wraps a legacy 32-byte key when production OS credential storage works', async () => {
    const raw = randomBytes(32)
    writeFileSync(join(userData, 'secret-key.bin'), raw)
    const { secrets, electron } = await boot({ packaged: true, encryption: true })
    expect(secrets.fileKeyState()).toBe('available')
    expect(secrets.decryptSecret(secrets.encryptSecret('synthetic-plaintext'))).toBe('synthetic-plaintext')
    const onDisk = readFileSync(join(userData, 'secret-key.bin'))
    expect(onDisk.equals(raw)).toBe(false)
    expect(onDisk.toString('utf8')).toBe(`enc:${raw.toString('base64')}`)
    expect(electron.safeStorage.encryptString).toHaveBeenCalled()
    secrets.resetSecretKeyCache()
    expect(secrets.decryptSecret(secrets.encryptSecret('synthetic-plaintext'))).toBe('synthetic-plaintext')
    expect(warnTexts()).not.toContain(PROD_REFUSED_WARN)
    expect(warnTexts()).not.toContain(DEV_QA_WARN)
  })

  it('keeps the raw file keystore for unpackaged dev and warns once until the cache resets', async () => {
    const { secrets } = await boot({ packaged: false, encryption: true })
    expect(secrets.useFileBackend()).toBe(true)
    expect(secrets.decryptSecret(secrets.encryptSecret('synthetic-plaintext'))).toBe('synthetic-plaintext')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toHaveLength(32)
    secrets.useFileBackend()
    expect(warnTexts()).toEqual([DEV_QA_WARN])
    secrets.resetSecretKeyCache()
    expect(secrets.useFileBackend()).toBe(true)
    expect(warnTexts()).toEqual([DEV_QA_WARN, DEV_QA_WARN])
  })

  it('keeps ASKTOTO_LOCAL_KEYSTORE=1 for a packaged QA-identity build without probing safeStorage', async () => {
    const { secrets, electron } = await boot({ packaged: true, qa: true, localKeystore: true, encryption: true })
    const available = electron.safeStorage.isEncryptionAvailable as ReturnType<typeof vi.fn>
    available.mockClear()
    expect(secrets.localKeystoreEnabled()).toBe(true)
    expect(secrets.useFileBackend()).toBe(true)
    expect(available).not.toHaveBeenCalled()
    expect(electron.safeStorage.encryptString).not.toHaveBeenCalled()
    expect(warnTexts()).toEqual([DEV_QA_WARN])
    expect(secrets.decryptSecret(secrets.encryptSecret('synthetic-plaintext'))).toBe('synthetic-plaintext')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toHaveLength(32)
    expect(warnTexts()).toEqual([DEV_QA_WARN])
  })

  it('classifies FileKeystoreRefusedError as encryption-unavailable', async () => {
    const { secrets } = await boot({ packaged: true, encryption: false })
    expect(typeof secrets.FileKeystoreRefusedError).toBe('function')
    const { classifyCredentialReadError } = await import('./credential-read-denial')
    const error = new secrets.FileKeystoreRefusedError()
    expect(error.message).toBe(REFUSED_MESSAGE)
    expect(classifyCredentialReadError(error)).toBe('encryption-unavailable')
    expect(classifyCredentialReadError(error, 'keychain')).toBe('encryption-unavailable')
  })

  it('does not skip safeStorage for a legacy blob when production ignores the planted env', async () => {
    const { electron } = await boot({ packaged: true, localKeystore: true, encryption: true })
    const decrypt = electron.safeStorage.decryptString as ReturnType<typeof vi.fn>
    decrypt.mockClear()
    const { openSealedCredential } = await import('./sealed-credential')
    const blob = Buffer.from('legacy-os-keystore-blob')
    const opened = openSealedCredential(blob, {
      marker: Buffer.from('ATKAES1'),
      credential: 'provider-api-key',
      scope: 'openai'
    })
    expect(opened).toEqual({ value: 'legacy-os-keystore-blob', legacy: true })
    expect(decrypt).toHaveBeenCalled()
  })

  it.each([
    'win32',
    'linux',
    'darwin'
  ] as const)('refuses a raw key on production %s when OS credential storage is unavailable', async (platform) => {
    const { secrets } = await boot({ packaged: true, encryption: false, platform })
    expect(caught(() => secrets.encryptSecret('synthetic-plaintext')).name).toBe('FileKeystoreRefusedError')
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(false)
  })

  it('fails closed as production when app.isPackaged throws', async () => {
    const { secrets } = await boot({ packaged: 'throw', encryption: false, localKeystore: true })
    expect(secrets.isProductionKeystoreBuild()).toBe(true)
    expect(secrets.localKeystoreEnabled()).toBe(false)
    expect(secrets.useFileBackend()).toBe(false)
    expect(caught(() => secrets.encryptSecret('synthetic-plaintext')).name).toBe('FileKeystoreRefusedError')
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(false)
  })

  it('refuses a raw key when production safeStorage.isEncryptionAvailable throws', async () => {
    const { secrets } = await boot({ packaged: true, encryption: 'throw' })
    expect(secrets.useFileBackend()).toBe(false)
    expect(caught(() => secrets.encryptSecret('synthetic-plaintext')).name).toBe('FileKeystoreRefusedError')
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(false)
    expect(warnTexts()).toContain(PROD_REFUSED_WARN)
  })

  it('leaves a zero-byte key file untouched when production refuses to mint a raw key', async () => {
    writeFileSync(join(userData, 'secret-key.bin'), Buffer.alloc(0))
    const { secrets } = await boot({ packaged: true, encryption: false })
    expect(caught(() => secrets.decryptSecret(Buffer.alloc(40))).name).toBe('ProfileKeyMissingError')
    expect(caught(() => secrets.encryptSecret('synthetic-plaintext')).name).toBe('FileKeystoreRefusedError')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toHaveLength(0)
  })

  it('a QA-identity build still unwraps a wrapped key onto the raw file when safeStorage is down', async () => {
    const originalKey = randomBytes(32)
    const wrapped = Buffer.from(`enc:${originalKey.toString('base64')}`)
    writeFileSync(join(userData, 'secret-key.bin'), wrapped)
    const { secrets } = await boot({ packaged: true, qa: true, encryption: false })
    secrets.prepareFileKeyForWrite()
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(originalKey)
    expect(secrets.decryptSecret(secrets.encryptSecret('synthetic-plaintext'))).toBe('synthetic-plaintext')
    expect(warnTexts()).toContain(DEV_QA_WARN)
  })

  it('a QA-identity build still falls back to the raw file when the Keychain command fails', async () => {
    const { secrets } = await boot({
      packaged: true,
      qa: true,
      encryption: true,
      platform: 'darwin',
      macKeychain: true,
      beforeSecrets: async () => {
        const keychain = await import('./infra/process/mac-keychain-key')
        keychain.setSecurityRunnerForTests(() => {
          throw Object.assign(new Error('security failed'), { status: 1 })
        })
      }
    })
    expect(secrets.decryptSecret(secrets.encryptSecret('synthetic-plaintext'))).toBe('synthetic-plaintext')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toHaveLength(32)
    expect(warnTexts()).toContain(DEV_QA_WARN)
  })

  it('production dust secret reads do not treat the planted env as an empty keychain skip', async () => {
    const calls: string[] = []
    vi.doMock('node:child_process', () => {
      const execFile = ((file: string, _args: unknown, _opts: unknown, cb?: unknown): void => {
        const callback = typeof _opts === 'function' ? _opts : cb
        calls.push(String(file))
        if (typeof callback !== 'function') return
        const done = callback as (error: null, stdout: string, stderr: string) => void
        done(null, 'synthetic-token\n', '')
      }) as unknown as typeof import('node:child_process').execFile
      ;(execFile as unknown as { [promisify.custom]: unknown })[promisify.custom] = async (file: string) => {
        calls.push(String(file))
        return { stdout: 'synthetic-token\n', stderr: '' }
      }
      return { execFile }
    })
    await boot({ packaged: true, localKeystore: true, platform: 'darwin' })
    const { readDustSecret } = await import('./dust-secret-store')
    const read = await readDustSecret('access_token')
    expect(calls.some((file) => file === 'security' || file.endsWith('/security'))).toBe(true)
    expect(read.value).toBe('synthetic-token')
    expect(read.accessDenied).toBe(false)
  })

  it('production sign-in check still reads the OS store when the planted env is set', async () => {
    const calls: string[] = []
    vi.doMock('node:child_process', () => {
      const execFile = ((file: string, _args: unknown, _opts: unknown, cb?: unknown): void => {
        const callback = typeof _opts === 'function' ? _opts : cb
        calls.push(String(file))
        if (typeof callback !== 'function') return
        const done = callback as (error: null, stdout: string, stderr: string) => void
        done(null, 'synthetic-token\n', '')
      }) as unknown as typeof import('node:child_process').execFile
      ;(execFile as unknown as { [promisify.custom]: unknown })[promisify.custom] = async (file: string) => {
        calls.push(String(file))
        return { stdout: 'synthetic-token\n', stderr: '' }
      }
      return { execFile }
    })
    await boot({ packaged: true, localKeystore: true, platform: 'darwin' })
    const { dustCliSignedIn } = await import('./dust-secret-store')
    await expect(dustCliSignedIn()).resolves.toBe(true)
    expect(calls.some((file) => file === 'security' || file.endsWith('/security'))).toBe(true)
  })

  it('production custom MCP bootstrap does not force the file backend from the planted env', async () => {
    let localKeystore: boolean | undefined
    vi.doMock('./features/custom-mcp/secret-store', async () => {
      const actual = await vi.importActual<typeof import('./features/custom-mcp/secret-store')>(
        './features/custom-mcp/secret-store'
      )
      return {
        ...actual,
        createCustomMcpSecretStore(
          deps: Parameters<typeof actual.createCustomMcpSecretStore>[0]
        ): ReturnType<typeof actual.createCustomMcpSecretStore> {
          localKeystore = deps.localKeystore === true
          return actual.createCustomMcpSecretStore(deps)
        }
      }
    })
    await boot({ packaged: true, localKeystore: true, platform: 'win32' })
    const { bootstrapCustomMcp } = await import('./features/custom-mcp/custom-mcp-bootstrap')
    const { createMemoryCustomMcpStore } = await import('./features/custom-mcp/registry')
    const { readCustomMcpPolicy } = await import('./features/custom-mcp/policy')
    bootstrapCustomMcp({
      ipcMain: { handle: vi.fn() },
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null, onRevoked: vi.fn() } as never,
      userDataPath: () => userData,
      stopOwnServers: vi.fn(),
      policy: () => readCustomMcpPolicy(null, null),
      store: createMemoryCustomMcpStore(),
      secrets: { has: () => false, get: () => null, set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1
    })
    expect(localKeystore).toBe(false)
  })
})
