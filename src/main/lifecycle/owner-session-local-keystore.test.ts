import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const qaIdentityDir = join('/synthetic/qa-profile', 'identity')
const qaSaltPath = join(qaIdentityDir, 'owner-key-salt.v1')

const mocks = vi.hoisted(() => ({
  app: { isPackaged: true, getPath: vi.fn(() => '/synthetic/qa-profile') },
  safeStorage: {
    isEncryptionAvailable: vi.fn(),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
    decryptStringAsync: vi.fn()
  },
  macKeyMode: false,
  /** The master key by name; null while its store gives no answer. */
  masterKey: 'own' as string | null,
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn()
}))
vi.mock('electron', () => ({
  app: mocks.app,
  safeStorage: mocks.safeStorage,
  webContents: { fromFrame: () => ({ id: 1 }) }
}))
vi.mock('node:fs/promises', () => ({
  readFile: mocks.readFile,
  writeFile: mocks.writeFile,
  mkdir: mocks.mkdir,
  rename: mocks.rename,
  rm: mocks.rm
}))
vi.mock('../auth', () => ({
  authSessionGeneration: () => 1,
  authTenantId: () => 'tenant-a',
  authStatus: () => ({ signedIn: true, email: 'qa@example.invalid' })
}))
vi.mock('../secrets', () => ({
  isMacKeychainKeyMode: () => mocks.macKeyMode,
  encryptSecret: (plain: string) => {
    if (!mocks.masterKey) throw new Error('no answer')
    return Buffer.from(`${mocks.masterKey}(${plain})`)
  },
  decryptSecret: (sealed: Buffer) => {
    const [, key, plain] = /^(\w+)\((.*)\)$/.exec(sealed.toString()) ?? []
    if (!key || key !== mocks.masterKey) throw new Error('not under this key')
    return plain
  }
}))

import {
  createMainOwnerSessionAuthority,
  deriveOwnerKey,
  keepOwnerKeySalt,
  openEarlierOwnerKey
} from './owner-session-authority'

const SALT = Buffer.alloc(32, 7)
const wrapped = Buffer.from(`dpapi(${SALT.toString('base64')})`)
const disk = new Map<string, Buffer>()
const realPlatform = process.platform
const onPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

function missing(): Error {
  return Object.assign(new Error('missing'), { code: 'ENOENT' })
}

function expectNoPlatformCredentials(): void {
  expect(mocks.safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
  expect(mocks.safeStorage.encryptString).not.toHaveBeenCalled()
  expect(mocks.safeStorage.decryptString).not.toHaveBeenCalled()
  expect(mocks.safeStorage.decryptStringAsync).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', '')
  onPlatform('win32')
  mocks.macKeyMode = false
  mocks.masterKey = 'own'
  mocks.app.isPackaged = true
  mocks.app.getPath.mockReturnValue('/synthetic/qa-profile')
  disk.clear()
  disk.set(qaSaltPath, SALT)
  mocks.readFile.mockImplementation(async (path: string) => {
    const file = disk.get(path)
    if (!file) throw missing()
    return file
  })
  mocks.writeFile.mockImplementation(async (path: string, data: Buffer) => void disk.set(path, Buffer.from(data)))
  mocks.rename.mockImplementation(async (from: string, to: string) => {
    const file = disk.get(from)
    if (!file) throw missing()
    disk.set(to, file)
    disk.delete(from)
  })
  mocks.rm.mockImplementation(async (path: string) => void disk.delete(path))
  mocks.safeStorage.isEncryptionAvailable.mockReturnValue(true)
  mocks.safeStorage.encryptString.mockImplementation((plain: string) => Buffer.from(`dpapi(${plain})`))
  mocks.safeStorage.decryptString.mockImplementation((sealed: Buffer) => sealed.toString().slice(6, -1))
})
afterEach(() => {
  onPlatform(realPlatform)
  vi.unstubAllEnvs()
})

describe('owner-session salt backend selection', () => {
  it('creates a private local salt without platform encryption in a fresh QA profile', async () => {
    vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', '1')
    disk.clear()
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(authority.mint({ processId: 1, routingId: 2 }, 0)).not.toBeNull())
    const [temporaryPath, bytes, mode] = mocks.writeFile.mock.calls[0]
    expect(dirname(temporaryPath)).toBe(qaIdentityDir)
    expect(basename(temporaryPath)).toMatch(/^owner-key-salt\.v1\.tmp-[a-f0-9]+$/)
    expect(bytes).toBeInstanceOf(Buffer)
    expect(bytes).toHaveLength(32)
    expect(mode).toEqual({ mode: 0o600, flush: true })
    expect(mocks.mkdir).toHaveBeenCalledWith(qaIdentityDir, { recursive: true, mode: 0o700 })
    expect(mocks.rename).toHaveBeenCalledWith(temporaryPath, qaSaltPath)
    expectNoPlatformCredentials()
  })

  it('never probes or uses platform credentials when the local keystore is forced', async () => {
    vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', '1')
    mocks.safeStorage.isEncryptionAvailable.mockImplementation(() => {
      throw new Error('platform credential access forbidden')
    })
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(authority.mint({ processId: 1, routingId: 2 }, 0)).not.toBeNull())
    expectNoPlatformCredentials()
    expect(mocks.readFile).toHaveBeenCalledWith(qaSaltPath)
  })

  it('retains wrapped salt use for a packaged Windows app without the local override', async () => {
    disk.set(qaSaltPath, wrapped)
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(authority.mint({ processId: 1, routingId: 2 }, 0)).not.toBeNull())
    expect(mocks.safeStorage.isEncryptionAvailable).toHaveBeenCalledOnce()
    expect(mocks.safeStorage.decryptString).toHaveBeenCalledOnce()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('reads a salt that was stored as it is on Windows, and wraps it', async () => {
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(disk.get(qaSaltPath)).toEqual(wrapped))
    await vi.waitFor(() => expect(authority.currentOwnerKey()).toBe(deriveOwnerKey(SALT, 'qa@example.invalid')))
    expect([...disk.keys()]).toEqual([qaSaltPath])
  })

  it('keeps unpackaged runs independent of platform credentials', async () => {
    mocks.app.isPackaged = false
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(authority.mint({ processId: 1, routingId: 2 }, 0)).not.toBeNull())
    expectNoPlatformCredentials()
  })

  it('fails closed without overwriting an unreadable salt under the local override', async () => {
    vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', '1')
    disk.set(qaSaltPath, Buffer.from('unreadable wrapped salt'))
    const authority = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(async () => true)).toBe('none')
    expect(authority.mint({ processId: 1, routingId: 2 }, 0)).toBeNull()
    expectNoPlatformCredentials()
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.rename).not.toHaveBeenCalled()
  })
})

describe('the salt of the packaged Mac app', () => {
  const underMasterKey = Buffer.from(`ATKAES1\nown(${SALT.toString('base64')})`)
  const fromMetis221 = Buffer.concat([Buffer.from('v10'), Buffer.alloc(48, 9)])
  const ownerKey = deriveOwnerKey(SALT, 'qa@example.invalid')
  const later = vi.fn(async () => false)

  beforeEach(() => {
    onPlatform('darwin')
    mocks.macKeyMode = true
    later.mockImplementation(async () => false)
    mocks.safeStorage.decryptStringAsync.mockResolvedValue({ shouldReEncrypt: false, result: SALT.toString('base64') })
  })

  it.each([
    ['no salt yet', null, 'none'],
    ['a salt stored as it is', SALT, 'none'],
    ['a salt under the master key', underMasterKey, 'none'],
    ['a salt that Métis 2.21 sealed with safeStorage', fromMetis221, 'later']
  ])('makes macOS ask nothing at the start over %s', async (_what, file, outcome) => {
    disk.clear()
    if (file) disk.set(qaSaltPath, file)
    const authority = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(later)).toBe(outcome)
    expect(authority.currentOwnerKey() !== null).toBe(outcome === 'none')
    expectNoPlatformCredentials()
  })

  it('puts a salt that was stored as it is under the master key and finds it at the next start', async () => {
    createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(later)
    expect(disk.get(qaSaltPath)).toEqual(underMasterKey)
    const next = createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(later)
    expect(next.currentOwnerKey()).toBe(ownerKey)
    expect(later).not.toHaveBeenCalled()
  })

  it('opens the salt of Métis 2.21 after a yes, and nobody is asked at the next start', async () => {
    disk.set(qaSaltPath, fromMetis221)
    const authority = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(async () => true)).toBe('opened')
    expect(mocks.safeStorage.decryptStringAsync).toHaveBeenCalledExactlyOnceWith(fromMetis221)
    expect(authority.currentOwnerKey()).toBe(ownerKey)
    expect(disk.get(qaSaltPath)).toEqual(underMasterKey)
    const next = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(later)).toBe('none')
    expect(next.currentOwnerKey()).toBe(ownerKey)
    expect(later).not.toHaveBeenCalled()
  })

  it('leaves the salt of Métis 2.21 untouched when macOS or the person refuses', async () => {
    disk.set(qaSaltPath, fromMetis221)
    mocks.safeStorage.decryptStringAsync.mockRejectedValue(new Error('the person pressed Deny'))
    const authority = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(later)).toBe('later')
    expect(mocks.safeStorage.decryptStringAsync).not.toHaveBeenCalled()
    expect(await openEarlierOwnerKey(async () => true)).toBe('refused')
    expect(authority.currentOwnerKey()).toBeNull()
    expect([...disk]).toEqual([[qaSaltPath, fromMetis221]])
  })
})

describe('the salt and the profile recovery', () => {
  const recoveryFolder = join('/synthetic/qa-profile', '.metis-recovery-abc')
  const aside = join(recoveryFolder, 'owner-key-salt.v1')
  const ownerKey = deriveOwnerKey(SALT, 'qa@example.invalid')
  const under = (key: string): Buffer => Buffer.from(`ATKAES1\n${key}(${SALT.toString('base64')})`)
  const fromMetis221 = Buffer.concat([Buffer.from('v10'), Buffer.alloc(48, 9)])
  const nobody = async (): Promise<boolean> => false
  /** What the recovery does with the master key: it moves into the folder, and the next secret makes a new one. */
  const archive = vi.fn<() => Promise<{ backupDir: string }>>()

  beforeEach(() => {
    onPlatform('darwin')
    mocks.macKeyMode = true
    archive.mockImplementation(async () => {
      mocks.masterKey = 'fresh'
      return { backupDir: recoveryFolder }
    })
  })

  it('stays the same salt, sealed with the key of the new profile', async () => {
    disk.set(qaSaltPath, under('own'))
    const authority = createMainOwnerSessionAuthority(() => 0)
    expect(await keepOwnerKeySalt(archive)).toEqual({ backupDir: recoveryFolder })
    expect(authority.currentOwnerKey()).toBe(ownerKey)
    // The old file lies beside the old key, so the former profile can still be put back whole.
    expect([...disk].sort()).toEqual(
      [
        [aside, under('own')],
        [qaSaltPath, under('fresh')]
      ].sort()
    )
    const next = createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(nobody)
    expect(next.currentOwnerKey()).toBe(ownerKey)
  })

  it.each([
    ['whose key is gone', under('lost')],
    ['of Métis 2.21 that nobody opened', fromMetis221]
  ])('puts a salt %s into the recovery folder and makes a new one', async (_what, file) => {
    disk.set(qaSaltPath, file)
    const authority = createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(nobody)
    expect(authority.currentOwnerKey()).toBeNull()
    await keepOwnerKeySalt(archive)
    expect(disk.get(aside)).toEqual(file)
    const fresh = authority.currentOwnerKey()
    expect(fresh).toMatch(/\w/)
    expect(fresh).not.toBe(ownerKey)
    const next = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(nobody)).toBe('none')
    expect(next.currentOwnerKey()).toBe(fresh)
  })

  it('never leaves a salt behind that only the archived key opens', async () => {
    disk.set(qaSaltPath, under('own'))
    createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(nobody)
    // Not stored as it is first: then the recovery does not begin.
    mocks.writeFile.mockRejectedValueOnce(new Error('disk full'))
    await expect(keepOwnerKeySalt(archive)).rejects.toThrow('disk full')
    expect(archive).not.toHaveBeenCalled()
    expect([...disk]).toEqual([[qaSaltPath, under('own')]])
    // No answer from the key store afterwards: it stays as it is, and the next start seals it.
    archive.mockImplementation(async () => {
      mocks.masterKey = null
      return { backupDir: recoveryFolder }
    })
    await keepOwnerKeySalt(archive)
    expect(disk.get(qaSaltPath)).toEqual(SALT)
    mocks.masterKey = 'fresh'
    const next = createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(nobody)
    expect(next.currentOwnerKey()).toBe(ownerKey)
    expect(disk.get(qaSaltPath)).toEqual(under('fresh'))
  })

  it('wins over the question about the salt of Métis 2.21 that is still on screen', async () => {
    disk.set(qaSaltPath, fromMetis221)
    const authority = createMainOwnerSessionAuthority(() => 0)
    const answer = await openEarlierOwnerKey(async () => {
      await keepOwnerKeySalt(archive)
      return true
    })
    expect(answer).toBe('none')
    expect(mocks.safeStorage.decryptStringAsync).not.toHaveBeenCalled()
    expect(authority.currentOwnerKey()).not.toBe(ownerKey)
    expect(disk.get(aside)).toEqual(fromMetis221)
  })

  it('leaves a salt on Windows alone, which the archived key does not seal', async () => {
    onPlatform('win32')
    mocks.macKeyMode = false
    disk.set(qaSaltPath, wrapped)
    const authority = createMainOwnerSessionAuthority(() => 0)
    await keepOwnerKeySalt(archive)
    expect(authority.currentOwnerKey()).toBe(ownerKey)
    expect([...disk]).toEqual([[qaSaltPath, wrapped]])
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })
})
