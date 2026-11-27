import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawnMock = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', () => ({ spawn: spawnMock, execFile: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false, getName: () => 'Metis' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))
vi.mock('./cli', () => ({
  resolveBin: vi.fn(async () => null),
  resolveSpawnTarget: (bin: string, args: string[]) => ({ command: bin, args }),
  killWindowsProcessTree: vi.fn()
}))
vi.mock('./managed-node', () => ({
  ensureManagedNode: vi.fn(async () => {
    throw new Error('fixture-stop')
  }),
  resolveManagedNode: vi.fn(() => null),
  vcredistExePath: vi.fn(() => null),
  vcredistQuietArgs: vi.fn(() => [])
}))
vi.mock('./cli-installer', () => ({
  managedCliEntry: vi.fn(() => null),
  installManagedCli: vi.fn()
}))
vi.mock('./dust-secret-store', () => ({
  DUST_KEYCHAIN_SERVICE: 'dust-cli',
  readDustSecret: vi.fn(async () => ({ value: null, accessDenied: false }))
}))

import { runManagedDustChat } from './dust-cli-chat'
import { refreshDustCliSession } from './dustcli'
import {
  localKeystoreExplicitlyForced,
  noteUserDataLocalKeystore,
  resetLocalKeystoreImplicationForTests
} from './secrets'

const REFUSAL = 'Dust CLI is not used while the local keystore is on.'
const ORIGINAL_USERDATA = process.env.ASKTOTO_USERDATA

describe('Dust CLI and the local keystore', () => {
  beforeEach(() => {
    vi.resetModules()
    resetLocalKeystoreImplicationForTests()
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    spawnMock.mockReset()
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter()
      setImmediate(() => child.emit('close', 0))
      return child
    })
  })

  afterEach(() => {
    resetLocalKeystoreImplicationForTests()
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    if (ORIGINAL_USERDATA === undefined) delete process.env.ASKTOTO_USERDATA
    else process.env.ASKTOTO_USERDATA = ORIGINAL_USERDATA
  })

  it('refuses with one line only when the keystore is explicitly forced', async () => {
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    expect(localKeystoreExplicitlyForced()).toBe(true)
    const refused = await refreshDustCliSession()
    expect(refused).toEqual({ ok: false, error: REFUSAL })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('a demo profile path does not refuse Dust when the launcher left the keystore unset', async () => {
    process.env.ASKTOTO_USERDATA = '/tmp/fixture-profile'
    noteUserDataLocalKeystore()
    expect(process.env.ASKTOTO_LOCAL_KEYSTORE).toBe('1')
    expect(localKeystoreExplicitlyForced()).toBe(false)
    const session = await refreshDustCliSession()
    expect(session.error ?? '').not.toContain('local keystore')
  })

  it('chat uses the same one-line refusal, and only when the keystore was forced', async () => {
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    const forced = await runManagedDustChat({ message: 'hello', apiKey: 'k', workspaceId: 'w' })
    expect(forced).toEqual({ ok: false, kind: 'error', error: REFUSAL })
    expect(spawnMock).not.toHaveBeenCalled()
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    process.env.ASKTOTO_USERDATA = '/tmp/fixture-profile'
    noteUserDataLocalKeystore()
    const implied = await runManagedDustChat({ message: 'hello', apiKey: 'k', workspaceId: 'w' })
    expect(implied.ok).toBe(false)
    if (!implied.ok) expect(implied.error).not.toContain('local keystore')
  })
})
