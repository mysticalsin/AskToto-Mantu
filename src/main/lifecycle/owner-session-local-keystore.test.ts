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
  openEarlierOwnerKey,
  renewOwnerKeySalt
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

  it('keeps the key of a first start when Windows holds the new file for a moment', async () => {
    disk.clear()
    for (const code of ['EBUSY', 'EPERM']) {
      mocks.rename.mockImplementationOnce(async () => {
        throw Object.assign(new Error('held by a virus scanner'), { code })
      })
    }
    const slowMachine = { timeout: 15_000 }
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(authority.currentOwnerKey()).not.toBeNull(), slowMachine)
    expect(mocks.rename).toHaveBeenCalledTimes(3)
    // The next start has the same key, so it finds what this one saved.
    const next = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(next.currentOwnerKey()).toBe(authority.currentOwnerKey()), slowMachine)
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
  const fromMetis221 = Buffer.concat([Buffer.from('v10'), Buffer.alloc(48, 9)])
  const oldOwner = deriveOwnerKey(SALT, 'qa@example.invalid')
  const nobody = async (): Promise<boolean> => false
  /** What the recovery does: the whole profile goes into its folder, the master key too, and the next one is new. */
  const recover = async (): Promise<void> => {
    disk.clear()
    mocks.masterKey = 'fresh'
    await renewOwnerKeySalt()
  }

  beforeEach(() => {
    onPlatform('darwin')
    mocks.macKeyMode = true
  })

  it.each([
    ['that was open', Buffer.from(`ATKAES1\nown(${SALT.toString('base64')})`)],
    ['whose key is gone', Buffer.from(`ATKAES1\nlost(${SALT.toString('base64')})`)],
    ['of Métis 2.21 that nobody opened', fromMetis221]
  ])('makes a new one for the new profile after one %s, and finds it at the next start', async (_what, file) => {
    disk.set(qaSaltPath, file)
    const authority = createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(nobody)
    await recover()
    const owner = authority.currentOwnerKey()
    expect(owner).toMatch(/\w/)
    expect(owner).not.toBe(oldOwner)
    expect(disk.get(qaSaltPath)?.toString()).toMatch(/^ATKAES1\nfresh\(/)
    const next = createMainOwnerSessionAuthority(() => 0)
    expect(await openEarlierOwnerKey(nobody)).toBe('none')
    expect(next.currentOwnerKey()).toBe(owner)
  })

  it.each(['of Métis', 'of macOS'])('keeps the new one when the question %s was still open', async (whose) => {
    disk.set(qaSaltPath, fromMetis221)
    const authority = createMainOwnerSessionAuthority(() => 0)
    mocks.safeStorage.decryptStringAsync.mockImplementation(async () => {
      if (whose === 'of macOS') await recover()
      return { shouldReEncrypt: false, result: SALT.toString('base64') }
    })
    const answer = await openEarlierOwnerKey(async () => {
      if (whose === 'of Métis') await recover()
      return true
    })
    expect(answer).toBe('none')
    expect(authority.currentOwnerKey()).not.toBe(oldOwner)
    const next = createMainOwnerSessionAuthority(() => 0)
    await openEarlierOwnerKey(nobody)
    expect(next.currentOwnerKey()).toBe(authority.currentOwnerKey())
  })

  it('does the same on Windows', async () => {
    onPlatform('win32')
    mocks.macKeyMode = false
    disk.set(qaSaltPath, wrapped)
    const authority = createMainOwnerSessionAuthority(() => 0)
    await vi.waitFor(() => expect(authority.currentOwnerKey()).toBe(oldOwner))
    await recover()
    const owner = authority.currentOwnerKey()
    expect(owner).toMatch(/\w/)
    expect(owner).not.toBe(oldOwner)
    expect(disk.get(qaSaltPath)?.toString()).toMatch(/^dpapi\(/)
  })
})
