import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import type { SecurityRunner } from './infra/process/mac-keychain-key'

vi.mock('electron')

/** Default is a production package. QA fallback tests set this true before the secrets import. */
const qaBuild = vi.hoisted(() => ({ identity: false }))

function useQaIdentity(): void {
  vi.doMock('./qa-identity', () => ({
    QA_IDENTITY_BUILD: qaBuild.identity,
    installQaFaultHook(): void {
      /* keychain tests never raise the QA fault */
    }
  }))
}

/** An in-memory stand-in for /usr/bin/security. The real Keychain is never touched. */
function fakeKeychain(
  opts: { failEverything?: boolean; failAdd?: boolean; corruptAdd?: boolean; failDelete?: boolean } = {}
) {
  const items = new Map<string, string>()
  const calls: Array<{ args: readonly string[]; input?: string }> = []
  const events: string[] = []
  let onReadAfterAdd: (() => void) | null = null
  const runner: SecurityRunner = (args, input) => {
    calls.push({ args, input })
    if (opts.failEverything) throw Object.assign(new Error('security failed'), { status: 1 })
    const [verb] = args
    if (verb === '-i') {
      const m = /^add-generic-password -s (\S+) -a (\S+) -l \S+ -w ([0-9a-f]{64})\n$/.exec(input ?? '')
      if (!m) throw Object.assign(new Error('bad command'), { status: 1 })
      if (opts.failAdd) throw Object.assign(new Error('add failed'), { status: 1 })
      const id = `${m[1]}|${m[2]}`
      // Like the real `security -i`, a duplicate fails without changing the item and without a non-zero exit.
      if (!items.has(id)) items.set(id, opts.corruptAdd ? '00'.repeat(32) : m[3])
      events.push('add')
      return ''
    }
    const id = `${args[args.indexOf('-s') + 1]}|${args[args.indexOf('-a') + 1]}`
    if (verb === 'find-generic-password') {
      events.push('find')
      onReadAfterAdd?.()
      const v = items.get(id)
      if (v === undefined) throw Object.assign(new Error('not found'), { status: 44 })
      return `${v}\n`
    }
    if (verb === 'delete-generic-password') {
      events.push('delete')
      if (opts.failDelete) throw Object.assign(new Error('delete failed'), { status: 1 })
      if (!items.delete(id)) throw Object.assign(new Error('not found'), { status: 44 })
      return ''
    }
    throw new Error(`unexpected security verb ${verb}`)
  }
  return {
    runner,
    items,
    calls,
    events,
    onRead(fn: () => void) {
      onReadAfterAdd = fn
    }
  }
}

/**
 * Install the fake into the CURRENT module registry. vi.resetModules() gives ./secrets a fresh copy of the
 * keychain module, so the seam must be set on that copy (after the reset, before ./secrets is imported).
 */
async function setSecurityRunnerForTests(fake: SecurityRunner | null): Promise<void> {
  const m = await import('./infra/process/mac-keychain-key')
  m.setSecurityRunnerForTests(fake)
}

const refuseRealKeychain: SecurityRunner = () => {
  throw new Error('test reached the real /usr/bin/security')
}

describe('secrets — macOS master key in the login Keychain', () => {
  let userData: string
  let keyFile: string
  let electron: typeof import('electron')
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  /** vi.resetModules() also resets the electron mock, so userData and isPackaged are re-applied after each one. */
  async function configureElectron(): Promise<void> {
    electron = await import('electron')
    ;(electron.app as unknown as { isPackaged: boolean }).isPackaged = true
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
  }

  beforeEach(async () => {
    qaBuild.identity = false
    vi.resetModules()
    useQaIdentity()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-secrets-kc-test-'))
    keyFile = join(userData, 'secret-key.bin')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    // Packaged darwin sets the keychain flag only. The local keystore is not the default.
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'
    await setSecurityRunnerForTests(refuseRealKeychain)
    await configureElectron()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    delete process.env.ASKTOTO_MAC_KEYCHAIN_KEY
    ;(electron.app as unknown as { isPackaged?: boolean }).isPackaged = undefined
    qaBuild.identity = false
    vi.restoreAllMocks()
    rmSync(userData, { recursive: true, force: true })
  })

  const only = (kc: ReturnType<typeof fakeKeychain>) => [...kc.items.values()][0]

  it('migrates secret-key.bin: the file goes only after the Keychain read-back matched', async () => {
    const key = randomBytes(32)
    writeFileSync(keyFile, key)
    const kc = fakeKeychain()
    let fileWasPresentAtReadBack: boolean | null = null
    kc.onRead(() => {
      if (kc.events.includes('add')) fileWasPresentAtReadBack = existsSync(keyFile)
    })
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret, masterKeyLocation } = await import('./secrets')

    expect(decryptSecret(encryptSecret('hello'))).toBe('hello')

    expect(fileWasPresentAtReadBack).toBe(true)
    expect(only(kc)).toBe(key.toString('hex'))
    expect(existsSync(keyFile)).toBe(false)
    expect(masterKeyLocation()).toBe('keychain')
  })

  it('ciphertext written under the migrated file key still decrypts afterwards', async () => {
    const key = randomBytes(32)
    writeFileSync(keyFile, key)
    await setSecurityRunnerForTests(fakeKeychain({ failEverything: true }).runner)
    let blob: Buffer
    {
      const { encryptSecret } = await import('./secrets')
      blob = encryptSecret('before')
    }
    vi.resetModules()
    useQaIdentity()
    await setSecurityRunnerForTests(fakeKeychain().runner)
    await configureElectron()
    const { decryptSecret } = await import('./secrets')
    expect(decryptSecret(blob)).toBe('before')
    expect(existsSync(keyFile)).toBe(false)
  })

  it('keeps the file and keeps using it when the Keychain write fails', async () => {
    const key = randomBytes(32)
    writeFileSync(keyFile, key)
    const kc = fakeKeychain({ failAdd: true })
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret, masterKeyLocation } = await import('./secrets')

    expect(decryptSecret(encryptSecret('x'))).toBe('x')
    expect(readFileSync(keyFile).equals(key)).toBe(true)
    expect(masterKeyLocation()).toBe('file')
  })

  it('keeps the file when the read-back does not match what was written', async () => {
    const key = randomBytes(32)
    writeFileSync(keyFile, key)
    const kc = fakeKeychain({ corruptAdd: true })
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret } = await import('./secrets')

    expect(decryptSecret(encryptSecret('x'))).toBe('x')
    expect(readFileSync(keyFile).equals(key)).toBe(true)
  })

  it('uses the Keychain key and drops an identical leftover file', async () => {
    const key = randomBytes(32)
    writeFileSync(keyFile, key)
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret } = await import('./secrets')
    encryptSecret('seed') // migrates
    writeFileSync(keyFile, key) // a stale identical copy reappears (restored backup)
    vi.resetModules()
    useQaIdentity()
    await setSecurityRunnerForTests(kc.runner)
    await configureElectron()
    const again = await import('./secrets')
    again.encryptSecret('y')
    expect(existsSync(keyFile)).toBe(false)
  })

  it('never mints a key when the item is missing but encrypted profile files exist', async () => {
    writeFileSync(join(userData, 'key-anthropic.bin'), Buffer.from('ATKAES1\nciphertext'))
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, KeychainKeyRecoveryError } = await import('./secrets')

    expect(() => encryptSecret('x')).toThrow(KeychainKeyRecoveryError)
    expect(kc.items.size).toBe(0)
    expect(existsSync(keyFile)).toBe(false)
    expect(kc.calls.some((c) => c.args[0] === '-i')).toBe(false)
  })

  it('creates a fresh profile key straight into the Keychain, with no file', async () => {
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret, masterKeyLocation } = await import('./secrets')

    expect(decryptSecret(encryptSecret('fresh'))).toBe('fresh')
    expect(kc.items.size).toBe(1)
    expect(existsSync(keyFile)).toBe(false)
    expect(masterKeyLocation()).toBe('keychain')
  })

  it('a decrypt on a keyless profile still creates nothing', async () => {
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { decryptSecret, ProfileKeyMissingError } = await import('./secrets')
    expect(() => decryptSecret(Buffer.alloc(40))).toThrow(ProfileKeyMissingError)
    expect(kc.items.size).toBe(0)
    expect(kc.calls.some((c) => c.args[0] === '-i')).toBe(false)
  })

  it('refuses a raw file fallback in production when `security` fails', async () => {
    const kc = fakeKeychain({ failEverything: true })
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, FileKeystoreRefusedError } = await import('./secrets')

    expect(() => encryptSecret('fallback')).toThrow(FileKeystoreRefusedError)
    expect(existsSync(keyFile)).toBe(false)
    const probes = kc.calls.length
    expect(() => encryptSecret('again')).toThrow(FileKeystoreRefusedError)
    expect(kc.calls.length).toBe(probes)
  })

  it('a QA-identity build keeps the raw file fallback when `security` fails', async () => {
    qaBuild.identity = true
    vi.resetModules()
    useQaIdentity()
    await configureElectron()
    const kc = fakeKeychain({ failEverything: true })
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret, masterKeyLocation, resetSecretKeyCache } = await import('./secrets')
    const { mainLog } = await import('./logger')
    const warn = vi.spyOn(mainLog, 'warn').mockImplementation(() => undefined)

    expect(decryptSecret(encryptSecret('fallback'))).toBe('fallback')
    expect(readFileSync(keyFile)).toHaveLength(32)
    expect(masterKeyLocation()).toBe('file')
    expect(warn.mock.calls.map((call) => String(call[0]))).toContain(
      '[secrets] using unprotected local file keystore (dev/QA only)'
    )
    resetSecretKeyCache()
    qaBuild.identity = false
  })

  it('a production build ignores ASKTOTO_LOCAL_KEYSTORE=1 and keeps the Keychain master key', async () => {
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret, localKeystoreEnabled, masterKeyLocation } = await import('./secrets')

    expect(localKeystoreEnabled()).toBe(false)
    expect(decryptSecret(encryptSecret('kept'))).toBe('kept')
    expect(masterKeyLocation()).toBe('keychain')
    expect(existsSync(keyFile)).toBe(false)
    expect(kc.calls.length).toBeGreaterThan(0)
  })

  it('a QA-identity build honours ASKTOTO_LOCAL_KEYSTORE=1 and never calls security', async () => {
    qaBuild.identity = true
    vi.resetModules()
    useQaIdentity()
    await configureElectron()
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, decryptSecret, masterKeyLocation, fileKeyState } = await import('./secrets')
    const { mainLog } = await import('./logger')
    const warn = vi.spyOn(mainLog, 'warn').mockImplementation(() => undefined)

    expect(decryptSecret(encryptSecret('qa'))).toBe('qa')
    expect(masterKeyLocation()).toBe('file')
    expect(fileKeyState()).toBe('available')
    expect(kc.calls).toHaveLength(0)
    expect(readFileSync(keyFile)).toHaveLength(32)
    expect(warn.mock.calls.map((call) => String(call[0]))).toContain(
      '[secrets] using unprotected local file keystore (dev/QA only)'
    )
    qaBuild.identity = false
  })

  it('does nothing on Windows or Linux, or when unpackaged', async () => {
    for (const setup of [
      () => Object.defineProperty(process, 'platform', { value: 'win32' }),
      () => Object.defineProperty(process, 'platform', { value: 'linux' }),
      () => {
        ;(electron.app as unknown as { isPackaged: boolean }).isPackaged = false
      }
    ]) {
      vi.resetModules()
      useQaIdentity()
      rmSync(userData, { recursive: true, force: true })
      mkdirSync(userData, { recursive: true })
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      const kc = fakeKeychain()
      await setSecurityRunnerForTests(kc.runner)
      await configureElectron()
      setup()
      const { encryptSecret } = await import('./secrets')
      encryptSecret('x')
      expect(kc.calls).toHaveLength(0)
      expect(existsSync(keyFile)).toBe(true)
    }
  })

  it('never puts the key in argv: the add goes on stdin as a `security -i` command', async () => {
    const key = randomBytes(32)
    writeFileSync(keyFile, key)
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret } = await import('./secrets')
    encryptSecret('x')

    const forms = [key.toString('hex'), key.toString('base64'), key.toString('hex').toUpperCase()]
    for (const call of kc.calls) {
      for (const arg of call.args) for (const f of forms) expect(arg).not.toContain(f)
    }
    const add = kc.calls.find((c) => c.args[0] === '-i')
    expect(add?.args).toEqual(['-i'])
    expect(add?.input).toContain(key.toString('hex'))
    expect(add?.input).not.toContain('-U')
  })

  it('uses a QA-specific service and a per-profile account', async () => {
    const m = await import('./infra/process/mac-keychain-key')
    expect(m.masterKeyService(false)).toBe('com.mantu.asktoto.master-key')
    expect(m.masterKeyService(true)).not.toBe(m.masterKeyService(false))
    expect(m.masterKeyAccount('/a')).toMatch(/^[0-9a-f]{32}$/)
    expect(m.masterKeyAccount('/a')).not.toBe(m.masterKeyAccount('/b'))
  })

  it('profile recovery moves the Keychain key into the recovery folder and deletes the item', async () => {
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, archiveMasterKeyForRecovery } = await import('./secrets')
    encryptSecret('seed')
    const stored = only(kc)
    const backup = join(userData, '.metis-recovery-test')
    mkdirSync(backup)

    archiveMasterKeyForRecovery(backup, ['key-anthropic.bin'])

    expect(kc.items.size).toBe(0)
    expect(readFileSync(join(backup, 'secret-key.bin')).toString('hex')).toBe(stored)
    // The in-memory key was dropped: the next write mints a new one, as before.
    encryptSecret('after')
    expect(kc.items.size).toBe(1)
    expect(only(kc)).not.toBe(stored)
  })

  it('profile recovery leaves an unreadable item in place and never overwrites it', async () => {
    const kc = fakeKeychain()
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret } = await import('./secrets')
    encryptSecret('seed')
    const stored = only(kc)
    vi.resetModules()
    useQaIdentity()
    await setSecurityRunnerForTests(fakeKeychain({ failEverything: true }).runner)
    await configureElectron()
    const again = await import('./secrets')
    const backup = join(userData, '.metis-recovery-test')
    mkdirSync(backup)
    again.archiveMasterKeyForRecovery(backup, [])
    expect(readdirSync(backup)).toEqual([])
    expect(only(kc)).toBe(stored)
  })

  it('knows before a recovery whether the key may only have been out of reach at the start', async () => {
    const opts = { failEverything: false }
    const kc = fakeKeychain(opts)
    await setSecurityRunnerForTests(kc.runner)
    const { encryptSecret, resetSecretKeyCache, masterKeyLocation, masterKeyOutOfReach } = await import('./secrets')
    encryptSecret('seed')
    expect(masterKeyOutOfReach()).toBeNull()

    // The next start finds a keychain that gives no answer. Nothing asks it again in that run.
    resetSecretKeyCache()
    opts.failEverything = true
    expect(masterKeyLocation()).toBe('file')
    expect(masterKeyOutOfReach()).toBe('silent')
    opts.failEverything = false
    expect(masterKeyOutOfReach()).toBe('back')
    expect(kc.items.size).toBe(1)

    // It answers and holds no key: that key is gone, and the new profile can keep its own there in the same run.
    kc.items.clear()
    expect(masterKeyOutOfReach()).toBeNull()
    encryptSecret('the new profile')
    expect(kc.items.size).toBe(1)
  })

  describe('a newer secret-key.bin beside a stale Keychain item (rollback, then re-upgrade)', () => {
    const staleArchives = () =>
      readdirSync(userData)
        .filter((n) => n.startsWith('.metis-recovery-stale-'))
        .flatMap((d) => readdirSync(join(userData, d)).map((f) => join(userData, d, f)))

    async function seed(kc: ReturnType<typeof fakeKeychain>) {
      const stale = randomBytes(32)
      const fileKey = randomBytes(32)
      kc.items.set(
        `com.mantu.asktoto.master-key|${(await import('./infra/process/mac-keychain-key')).masterKeyAccount(userData)}`,
        stale.toString('hex')
      )
      writeFileSync(keyFile, fileKey)
      return { stale, fileKey }
    }

    it('the file wins: stale item archived, item replaced by the file key, file removed after read-back', async () => {
      const kc = fakeKeychain()
      const { stale, fileKey } = await seed(kc)
      await setSecurityRunnerForTests(kc.runner)
      const { encryptSecret, decryptSecret, masterKeyLocation } = await import('./secrets')

      const blob = encryptSecret('newer data')
      expect(decryptSecret(blob)).toBe('newer data')
      const archived = staleArchives()
      expect(archived).toHaveLength(1)
      expect(readFileSync(archived[0]).equals(stale)).toBe(true)
      expect(only(kc)).toBe(fileKey.toString('hex'))
      expect(existsSync(keyFile)).toBe(false)
      expect(masterKeyLocation()).toBe('keychain')
      // The archive precedes the delete, which precedes the add.
      expect(kc.events.indexOf('delete')).toBeLessThan(kc.events.indexOf('add'))
    })

    it('keeps using the file and leaves the item untouched when the archive cannot be written', async () => {
      const kc = fakeKeychain()
      const { stale, fileKey } = await seed(kc)
      vi.spyOn(Date, 'now').mockReturnValue(1234)
      writeFileSync(join(userData, '.metis-recovery-stale-1234'), 'in the way')
      await setSecurityRunnerForTests(kc.runner)
      const { encryptSecret, decryptSecret, masterKeyLocation } = await import('./secrets')

      expect(decryptSecret(encryptSecret('x'))).toBe('x')
      expect(masterKeyLocation()).toBe('file')
      expect(kc.events).not.toContain('delete')
      expect(only(kc)).toBe(stale.toString('hex'))
      expect(readFileSync(keyFile).equals(fileKey)).toBe(true)
    })

    it('keeps the file and uses it when the stale item cannot be deleted', async () => {
      const kc = fakeKeychain({ failDelete: true })
      const { stale, fileKey } = await seed(kc)
      await setSecurityRunnerForTests(kc.runner)
      const { encryptSecret, decryptSecret, masterKeyLocation } = await import('./secrets')

      expect(decryptSecret(encryptSecret('x'))).toBe('x')
      expect(masterKeyLocation()).toBe('file')
      expect(only(kc)).toBe(stale.toString('hex'))
      expect(readFileSync(keyFile).equals(fileKey)).toBe(true)
      expect(kc.events).not.toContain('add')
    })

    it('identical item and file behave as before: file dropped, nothing archived', async () => {
      const kc = fakeKeychain()
      const same = randomBytes(32)
      const { masterKeyAccount } = await import('./infra/process/mac-keychain-key')
      kc.items.set(`com.mantu.asktoto.master-key|${masterKeyAccount(userData)}`, same.toString('hex'))
      writeFileSync(keyFile, same)
      await setSecurityRunnerForTests(kc.runner)
      const { encryptSecret } = await import('./secrets')
      encryptSecret('x')
      expect(existsSync(keyFile)).toBe(false)
      expect(staleArchives()).toHaveLength(0)
      expect(kc.events).not.toContain('delete')
    })
  })
})
