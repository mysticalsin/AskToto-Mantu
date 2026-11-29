import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSpeechBackupStateStore,
  freshBackupState,
  SpeechBackupStateUnreadableError,
  speechBackupStatePath,
  type SpeechBackupState
} from './speech-backup-state'

const renameFaults = vi.hoisted(() => ({ queue: [] as NodeJS.ErrnoException[] }))

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return {
    ...actual,
    rename: (from: string, to: string) => {
      const fault = renameFaults.queue.shift()
      if (fault) return Promise.reject(fault)
      return actual.rename(from, to)
    }
  }
})

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'speech-backup-state-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const sample = (overrides: Partial<SpeechBackupState> = {}): SpeechBackupState => ({
  ...freshBackupState(() => '11111111-1111-4111-8111-111111111111'),
  manifestIdentity: 'sha256:abc',
  attempts: 2,
  nextAttemptAt: 1_700_000_000_000,
  lastErrorKind: 'offline',
  consecutiveTamper: 1,
  userDisabled: true,
  ...overrides
})

describe('speech backup state store', () => {
  it('names its file under the given userData directory', () => {
    expect(speechBackupStatePath(root)).toBe(join(root, 'speech-backup-state.json'))
  })

  it('reads a fresh state with a new resume scope when no file exists', async () => {
    const store = createSpeechBackupStateStore(speechBackupStatePath(root), { newScope: () => 'scope-new-1' })
    const state = await store.load()
    expect(state).toEqual({
      schema: 1,
      manifestIdentity: null,
      resumeScope: 'scope-new-1',
      attempts: 0,
      nextAttemptAt: null,
      lastErrorKind: null,
      consecutiveTamper: 0,
      userDisabled: false
    })
  })

  it('round-trips a saved state', async () => {
    const path = speechBackupStatePath(root)
    const store = createSpeechBackupStateStore(path)
    await store.save(sample())
    expect(await createSpeechBackupStateStore(path).load()).toEqual(sample())
  })

  it('writes atomically through a temporary file and leaves no temporary file behind', async () => {
    const path = speechBackupStatePath(root)
    const store = createSpeechBackupStateStore(path)
    await Promise.all([
      store.save(sample({ attempts: 1 })),
      store.save(sample({ attempts: 2 })),
      store.save(sample({ attempts: 3 }))
    ])
    expect(JSON.parse(await readFile(path, 'utf8')).attempts).toBe(3)
    expect(await readdir(root)).toEqual(['speech-backup-state.json'])
  })

  it('does not treat an unparsable file as fresh and never overwrites it', async () => {
    const path = speechBackupStatePath(root)
    await writeFile(path, '{not json')
    const store = createSpeechBackupStateStore(path, { newScope: () => 'scope-new-2' })
    await expect(store.load()).rejects.toBeInstanceOf(SpeechBackupStateUnreadableError)
    await expect(store.save(sample())).rejects.toBeInstanceOf(SpeechBackupStateUnreadableError)
    expect(await readFile(path, 'utf8')).toBe('{not json')
  })

  it('does not treat a non-ENOENT read failure as fresh and never writes (audit2 A2)', async () => {
    // A directory at the file path makes readFile fail with EISDIR, not ENOENT.
    const path = speechBackupStatePath(root)
    await mkdir(path)
    const store = createSpeechBackupStateStore(path)
    await expect(store.load()).rejects.toBeInstanceOf(SpeechBackupStateUnreadableError)
    await expect(store.save(sample())).rejects.toBeInstanceOf(SpeechBackupStateUnreadableError)
    expect(await readdir(root)).toEqual(['speech-backup-state.json'])
  })

  it('rejects unknown keys, a wrong schema number and out-of-range values as corrupt', async () => {
    const path = speechBackupStatePath(root)
    for (const bad of [
      { ...sample(), extra: 1 },
      { ...sample(), schema: 2 },
      { ...sample(), attempts: -1 },
      { ...sample(), lastErrorKind: 'banana' },
      { ...sample(), resumeScope: '' },
      { ...sample(), userDisabled: 'yes' }
    ]) {
      await writeFile(path, JSON.stringify(bad))
      await expect(createSpeechBackupStateStore(path).load()).rejects.toBeInstanceOf(SpeechBackupStateUnreadableError)
    }
  })

  it('refuses to save an invalid state without touching the file', async () => {
    const path = speechBackupStatePath(root)
    const store = createSpeechBackupStateStore(path)
    await store.save(sample())
    await expect(store.save({ ...sample(), attempts: -5 })).rejects.toThrow()
    expect((await store.load()).attempts).toBe(2)
  })

  it('replaces the file after a transient EPERM on rename', async () => {
    const path = speechBackupStatePath(root)
    const fault = new Error('EPERM: operation not permitted, rename') as NodeJS.ErrnoException
    fault.code = 'EPERM'
    renameFaults.queue.push(fault)
    await createSpeechBackupStateStore(path).save(sample({ attempts: 3 }))
    expect(JSON.parse(await readFile(path, 'utf8')).attempts).toBe(3)
  })

  it('keeps no content: the file holds only the schema fields', async () => {
    const path = speechBackupStatePath(root)
    await createSpeechBackupStateStore(path).save(sample())
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8'))).sort()).toEqual([
      'attempts',
      'consecutiveTamper',
      'lastErrorKind',
      'manifestIdentity',
      'nextAttemptAt',
      'resumeScope',
      'schema',
      'userDisabled'
    ])
  })
})
