import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => tmpdir()), getVersion: vi.fn(() => '1.0.0') } }))

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { AliasMapUnavailableError, aliasMapForRemoval, loadAliasMap } from './alias-map-load'
import { readAliasMap } from './corrections'
import { writeJson } from './store'

const reads: string[] = []
let silent: string | null = null
const listed: string[] = []
/** A file that may not be read here, and which question about it says so. */
let closed: { call: 'stat' | 'readFile'; name: string } | null = null
const refuse = (call: 'stat' | 'readFile', path: string): void => {
  if (refusedOnce?.call === call && path.endsWith(refusedOnce.path)) {
    refusedOnce = null
    throw Object.assign(new Error('not allowed'), { code: 'EPERM' })
  }
  if (closed?.call === call && path.endsWith(closed.name))
    throw Object.assign(new Error('not allowed'), { code: 'EACCES' })
}
/** Refused the next time it is asked for this only, as Windows does with a file that is being replaced. */
let refusedOnce: { call: 'stat' | 'readFile'; path: string } | null = null
/** A question about a file that never ends. */
let hanging: { call: 'lstat' | 'readFile'; name: string } | null = null
let waiting = false
const hang = async (call: 'lstat' | 'readFile', path: string): Promise<void> => {
  if (hanging?.call !== call || !path.endsWith(hanging.name)) return
  waiting = true
  await new Promise(() => {})
}
const looked: string[] = []
const finished: string[] = []
/** A folder that gives no listing. */
let silentFolder: string | null = null
/** Holds every file read back until it resolves, as a slow disk does. */
let slow: Promise<void> | null = null
const storage = {
  readdir: async (path: string) => {
    listed.push(path)
    if (silentFolder && path.endsWith(silentFolder)) throw Object.assign(new Error('no answer'), { code: 'EIO' })
    return readdir(path)
  },
  readFile: async (path: string): Promise<Buffer> => {
    reads.push(path)
    await slow
    await hang('readFile', path)
    refuse('readFile', path)
    if (silent && path.endsWith(silent)) throw Object.assign(new Error('no answer'), { code: 'EIO' })
    const bytes = await readFile(path)
    finished.push(path)
    return bytes
  },
  realpath: (path: string) => realpath(path),
  stat: async (path: string) => {
    refuse('stat', path)
    return stat(path)
  },
  lstat: async (path: string) => {
    await hang('lstat', path)
    const stats = await lstat(path)
    looked.push(path)
    return { isSymbolicLink: stats.isSymbolicLink(), stats }
  }
}

let folder: string
let s: Settings

const file = (rel: string, value: unknown): void =>
  writeFileSync(join(folder, '.brain', rel), typeof value === 'string' ? value : JSON.stringify(value))
const entity = (kind: string, id: string, name: string, aliases: string[] = []): void =>
  file(join('entities', kind, `${id}.json`), { id, name, aliases })
const tombstone = (kind: string, id: string, into: string): void =>
  file(join('entities', kind, `${id}.json`), { schema_version: 1, id, merged_into: into })

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'metis-alias-'))
  s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  for (const kind of ['person', 'account', 'deal'])
    mkdirSync(join(folder, '.brain', 'entities', kind), { recursive: true })
  reads.length = 0
  listed.length = 0
  looked.length = 0
  finished.length = 0
  waiting = false
  silent = null
  closed = null
  refusedOnce = null
  hanging = null
  silentFolder = null
  slow = null
  useStorageForTests({ fs: storage })

  entity('person', 'zoe-martin', 'Zo\u00eb Martin', ['Z. Martin'])
  entity('person', 'alex-doe', 'Alex Doe', ['Zoe Martin'])
  entity('account', 'northwind', 'Northwind', ['Acme'])
  entity('account', 'acme', 'Acme')
  tombstone('account', 'first', 'second')
  tombstone('account', 'second', 'northwind')
  tombstone('account', 'loop-a', 'loop-b')
  tombstone('account', 'loop-b', 'loop-a')
  entity('deal', 'renewal', 'Renewal')
  file(join('entities', 'deal', 'broken.json'), '{ not json')
  const rename = (seq: number, newName: string) => ({
    seq,
    at: `2026-01-0${seq + 1}T00:00:00.000Z`,
    kind: 'entity_rename',
    payload: { kind: 'account', id: 'northwind', newName },
    snapshot: { oldName: 'Northwind' }
  })
  file('corrections.json', [rename(0, 'Northwind Group')])
  file('corrections-laptop.json', [rename(1, 'Northwind SA')])
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

describe('loadAliasMap', () => {
  it('gives exactly the map readAliasMap gives, keys in the same order', async () => {
    const loaded = [...(await loadAliasMap(s))]
    expect(loaded.length).toBeGreaterThan(5)
    expect(loaded).toEqual([...readAliasMap(s)])
  })

  it('reads once for two callers, hands each a copy, and then only reads what changed', async () => {
    const [a, b] = await Promise.all([loadAliasMap(s), loadAliasMap(s)])
    expect(reads.filter((p) => p.endsWith('acme.json'))).toHaveLength(1)
    a.clear()
    expect(b.size).toBeGreaterThan(0)

    reads.length = 0
    // A store write moves the write counter, so the next caller builds again.
    await writeJson(s, join('entities', 'account', 'acme.json'), { id: 'acme', name: 'Acme Holding', aliases: [] })
    expect((await loadAliasMap(s)).has('acme-holding')).toBe(true)
    expect(reads.filter((p) => p.includes('entities') && !p.endsWith('broken.json'))).toEqual([
      expect.stringContaining('acme.json')
    ])
  })

  it('fails when a file does not answer, rather than leaving its record out', async () => {
    silent = 'northwind.json'
    await expect(loadAliasMap(s)).rejects.toBeInstanceOf(AliasMapUnavailableError)
  })

  // Asking again gives the same refusal, so waiting for it would stop every write and removal for good.
  it.each([
    'stat',
    'readFile'
  ] as const)('gives the map of the other records when one may not be read (%s), and calls it complete', async (call) => {
    closed = { call, name: 'renewal.json' }
    const map = await loadAliasMap(s)
    expect(map.has('alex-doe')).toBe(true)
    expect(map.has('renewal')).toBe(false)
    expect((await aliasMapForRemoval(s)).complete).toBe(true)
  })

  it('gives a removal the names it can read, marked incomplete, while a file does not answer', async () => {
    silent = 'renewal.json'
    const { map, complete } = await aliasMapForRemoval(s)
    expect(complete).toBe(false)
    expect([...map.keys()]).toEqual(expect.arrayContaining(['alex-doe', 'northwind']))
  })

  it.each(['stat', 'readFile'] as const)('has the names of a record that is refused once at %s', async (call) => {
    refusedOnce = { call, path: 'renewal.json' }
    expect((await loadAliasMap(s)).has('renewal')).toBe(true)
  })

  it('gives a removal every rename of the journal although a record runs out of time', async () => {
    hanging = { call: 'readFile', name: 'alex-doe.json' }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const names = aliasMapForRemoval(s)
    await vi.waitFor(() => {
      expect(waiting).toBe(true)
      expect(finished.filter((path) => basename(path).startsWith('corrections'))).toHaveLength(2)
    })
    await new Promise((done) => setImmediate(done)) // what was read reaches the loader before its time is over
    await vi.advanceTimersByTimeAsync(5_000) // the time one read is given
    const { map, complete } = await names
    expect(complete).toBe(false)
    expect(map.get('northwind-group')?.id).toBe('northwind')
    expect(map.get('northwind-sa')?.id).toBe('northwind')
  })

  it('has every record although a copy of the journal gives no answer', async () => {
    hanging = { call: 'lstat', name: 'corrections-laptop.json' }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const names = aliasMapForRemoval(s)
    const records = ['person', 'account', 'deal'].flatMap((kind) =>
      readdirSync(join(folder, '.brain', 'entities', kind))
    )
    await vi.waitFor(() => {
      expect(waiting).toBe(true)
      expect(looked).toHaveLength(records.length + 1) // and the journal itself
    })
    await new Promise((done) => setImmediate(done)) // what was seen reaches the loader before the time is over
    await vi.advanceTimersByTimeAsync(2_000) // the time one look is given
    const { map, complete } = await names
    expect(complete).toBe(false)
    expect([...map.keys()]).toEqual(expect.arrayContaining(['alex-doe', 'northwind', 'renewal']))
  })

  it('does not keep a map with a silent record: the next call has every name', async () => {
    silent = 'renewal.json'
    await expect(loadAliasMap(s)).rejects.toBeInstanceOf(AliasMapUnavailableError)
    const partial = await aliasMapForRemoval(s)
    expect(partial.complete).toBe(false)
    expect(partial.map.has('alex-doe')).toBe(true)
    // What the disk did not give is not fetched by stopping the app for a second reader.
    expect(partial.map.has('renewal')).toBe(false)
    silent = null
    expect((await loadAliasMap(s)).has('renewal')).toBe(true)
  })

  it('calls the map incomplete when a folder gives no listing, not when the folder is not there', async () => {
    silentFolder = join('entities', 'person')
    const partial = await aliasMapForRemoval(s)
    expect(partial.complete).toBe(false)
    expect(partial.map.has('northwind')).toBe(true)
    expect(partial.map.has('alex-doe')).toBe(false)

    silentFolder = null
    rmSync(join(folder, '.brain', 'entities', 'deal'), { recursive: true })
    const whole = await aliasMapForRemoval(s)
    expect(whole.complete).toBe(true)
    expect(whole.map.has('alex-doe')).toBe(true)
  })

  // Each further read of a stalled disk would only run out of time as well.
  it('reads no further record once one has run out of time', async () => {
    for (let i = 0; i < 30; i++) entity('person', `extra-${i}`, `Extra ${i}`)
    slow = new Promise<void>(() => {})
    useStorageForTests({ fs: storage, poolSize: 64 }) // room for every read the loader starts at once
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let built: Awaited<ReturnType<typeof aliasMapForRemoval>> | undefined
    void aliasMapForRemoval(s).then((names) => (built = names))
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0))
    await vi.advanceTimersByTimeAsync(5_000) // the time one read is given
    expect(built?.complete).toBe(false)
    expect(reads.length).toBeLessThan(30)
  })

  it('lets a later caller wait for a slow build instead of starting a second one', async () => {
    let answer = (): void => {}
    slow = new Promise<void>((resolve) => (answer = resolve))
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const first = loadAliasMap(s)
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0))
    clock.mockReturnValue(start + 60_000)
    const second = loadAliasMap(s)
    answer()
    expect([...(await second)]).toEqual([...(await first)])
    expect(listed.filter((p) => p.endsWith('person'))).toHaveLength(1)
  })

  it('downloads an entity file that is only in the cloud and knows its names', async () => {
    entity('account', 'cloudco', 'Cloudco', ['Skyline'])
    useStorageForTests({
      fs: storage,
      detector: {
        classify: async (files) =>
          new Map(
            files.map((f) => [f.path, f.path.endsWith('cloudco.json') ? ('dataless' as const) : ('local' as const)])
          )
      }
    })
    expect((await loadAliasMap(s)).has('skyline')).toBe(true)
  })
})
