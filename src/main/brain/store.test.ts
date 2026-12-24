import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import { BrainIndexSchema, type PersonEntity, type AccountEntity } from '@shared/brain'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import type { StorageFs } from '../infra/storage/gateway'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')

/**
 * M2-0003 — unit coverage for the read/replace invariant primitives in store.ts that
 * mqa-175-brain-index-poison.test.ts (an integration-shaped suite) does not exercise directly: the pure
 * classifier, the I/O-vs-decode distinction, the io retry window, a failed set-aside rename, and the
 * once-per-classification log/audit contract.
 *
 * `node:fs` is partially mocked so a fault can be injected on demand for exactly the primary
 * `.brain/index.json` path, following the pattern in store-durability.test.ts. Every other path (the
 * temp fixture directory itself, entity files, etc.) passes straight through to the real implementation.
 */
let failReadOnce: NodeJS.ErrnoException | null = null
let failReadPersistent: NodeJS.ErrnoException | null = null
let failRenameOnce: NodeJS.ErrnoException | null = null
const renameSyncSpy = vi.fn()
/** Q05 / D8-9: lets a test change what the gateway reports for a path between two classify calls. */
let afterClassify: ((classes: Map<string, unknown>, call: number) => Map<string, unknown>) | null = null
let classifyCalls = 0

function mkErr(code: string, message = code): NodeJS.ErrnoException {
  const e = new Error(message) as NodeJS.ErrnoException
  e.code = code
  return e
}

function isPrimaryIndexPath(p: unknown): boolean {
  return typeof p === 'string' && p.replace(/\\/g, '/').endsWith('/.brain/index.json')
}

vi.mock('../infra/storage/meetings-storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../infra/storage/meetings-storage')>()
  return {
    ...actual,
    classifyAll: async (...args: Parameters<typeof actual.classifyAll>) => {
      const classes = await actual.classifyAll(...args)
      classifyCalls += 1
      return (afterClassify ? afterClassify(classes, classifyCalls) : classes) as typeof classes
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (isPrimaryIndexPath(args[0])) {
        if (failReadOnce) {
          const err = failReadOnce
          failReadOnce = null
          throw err
        }
        if (failReadPersistent) throw failReadPersistent
      }
      return actual.readFileSync(...args)
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      renameSyncSpy(...args)
      if (isPrimaryIndexPath(args[0]) && failRenameOnce) {
        const err = failRenameOnce
        failRenameOnce = null
        throw err
      }
      return actual.renameSync(...args)
    }
  }
})

// Imported AFTER the mock factory (vi.mock is hoisted above this regardless of source order).
const store = await import('./store')
const logger = await import('../logger')
// `vi.mock('node:fs', ...)` above replaces EVERY import of the module in this file, including a plain
// `readFileSync` import — so verifying "the primary index.json's bytes are truly unchanged" while a fault
// is injected for that exact path needs the real, unwrapped implementation, not another binding of the
// same mock.
const realFs = await vi.importActual<typeof import('node:fs')>('node:fs')

const ENC_MARKER_V2 = Buffer.from('ATKENC2\n', 'utf8')

/** Same FOREIGN-F shape as mqa-175-brain-index-poison.test.ts's fixture — a v2 envelope whose `kLocal`
 *  is not a key any process holds. A pure decode failure, needs no fs mocking. */
function foreignKeyIndexBytes(): Buffer {
  const env = {
    v: 2,
    iv: randomBytes(12).toString('base64'),
    tag: randomBytes(16).toString('base64'),
    ct: randomBytes(64).toString('base64'),
    kLocal: 'F:' + randomBytes(72).toString('base64')
  }
  return Buffer.concat([ENC_MARKER_V2, Buffer.from(JSON.stringify(env), 'utf8')])
}

describe('classifyIndexBytes — pure classification, no filesystem writes', () => {
  it('0 bytes -> absent; a healthy plaintext index -> ready; unparseable JSON -> corrupt', () => {
    expect(store.classifyIndexBytes(Buffer.alloc(0))).toEqual({ kind: 'absent' })

    const healthy = BrainIndexSchema.parse({})
    expect(store.classifyIndexBytes(Buffer.from(JSON.stringify(healthy), 'utf8'))).toEqual({
      kind: 'ready',
      index: healthy
    })

    expect(store.classifyIndexBytes(Buffer.from('{"ingested": tru', 'utf8'))).toEqual({ kind: 'corrupt' })
  })

  it('a foreign-key envelope classifies as unavailable/undecryptable', () => {
    const load = store.classifyIndexBytes(foreignKeyIndexBytes())
    expect(load).toMatchObject({ kind: 'unavailable', cause: 'undecryptable' })
  })

  it('a newer schema_version classifies as unavailable/unsupported, never corrupt', () => {
    const bytes = Buffer.from(JSON.stringify({ schema_version: 99, ingested: 'new-shape' }), 'utf8')
    expect(store.classifyIndexBytes(bytes)).toEqual({ kind: 'unavailable', cause: 'unsupported' })
  })
})

describe('the read/replace invariant — I/O faults, retry, and quarantine limits', () => {
  let folder: string
  let s: Settings
  let primary: string

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-store-m2-0003-'))
    s = { meetingsFolder: folder } as Settings
    mkdirSync(join(folder, '.brain'), { recursive: true })
    primary = join(store.brainDir(s), 'index.json')
    failReadOnce = null
    failReadPersistent = null
    failRenameOnce = null
    renameSyncSpy.mockClear()
    afterClassify = null
    classifyCalls = 0
  })
  afterEach(async () => {
    vi.useRealTimers()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await settleBrainWritesForTests()
    failReadOnce = null
    failReadPersistent = null
    failRenameOnce = null
    vi.restoreAllMocks()
    realFs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('an I/O error reading index.json (stat succeeds, read fails) is read-only, not "absent": writeIndex rejects \'io\', bytes unchanged', async () => {
    const healthy = BrainIndexSchema.parse({})
    healthy.ingested['a.md'] = { at: 1, ok: true }
    writeFileSync(primary, JSON.stringify(healthy), 'utf8')
    const before = realFs.readFileSync(primary)

    failReadPersistent = mkErr('ETIMEDOUT')

    expect(store.readIndex(s).ingested).toEqual({}) // never the swallowed-into-absent behaviour
    expect(store.indexUnavailable(s)).toBe('io')
    expect(realFs.readFileSync(primary)).toEqual(before)

    await expect(store.writeIndex(s, store.readIndex(s))).rejects.toBeInstanceOf(store.BrainIndexUnavailableError)
    await expect(store.writeIndex(s, store.readIndex(s))).rejects.toMatchObject({ unavailable: 'io' })
    expect(realFs.readFileSync(primary)).toEqual(before)
  })

  it('an I/O failure is retried after INDEX_IO_RETRY_MS, and the original ledger is then served', async () => {
    vi.useFakeTimers()
    const healthy = BrainIndexSchema.parse({})
    healthy.ingested['healed.md'] = { at: 1, ok: true }
    writeFileSync(primary, JSON.stringify(healthy), 'utf8')

    failReadPersistent = mkErr('ETIMEDOUT')
    expect(store.indexUnavailable(s)).toBe('io')
    expect(store.indexUnavailable(s)).toBe('io') // still within the retry window: no recovery yet

    vi.setSystemTime(Date.now() + store.INDEX_IO_RETRY_MS + 1)
    failReadPersistent = null // the transient condition (e.g. OneDrive hydrating) has cleared

    expect(store.readIndex(s).ingested['healed.md']?.ok).toBe(true)
    expect(store.indexUnavailable(s)).toBeNull()
  })

  // 'unknown' is every file while the check itself fails: its helper program is blocked or missing.
  it.each(['unknown', 'dataless'] as const)('serves an index whose place on this device is %s', async (presence) => {
    writeFileSync(primary, JSON.stringify({ ingested: { 'a.md': { at: 1, ok: true } } }), 'utf8')
    useStorageForTests({
      detector: { classify: async (files) => new Map(files.map((file) => [file.path, presence])) }
    })
    try {
      expect(await store.indexUnavailableAsync(s)).toBeNull()
      expect(Object.keys((await store.readIndexAsync(s)).ingested)).toEqual(['a.md'])
    } finally {
      useStorageForTests()
    }
  })

  it.each([
    'while they wait',
    'after they went on'
  ])('fetches a cloud-only index once for all who look, and has it when it arrives %s', async (when) => {
    writeFileSync(primary, JSON.stringify({ ingested: { 'a.md': { at: 1, ok: true } } }), 'utf8')
    let reads = 0
    let arrive = (): void => {}
    const arrived = new Promise<void>((resolve) => (arrive = resolve))
    const fs: StorageFs = {
      readdir: (p) => Promise.resolve(realFs.readdirSync(p)),
      realpath: (p) => Promise.resolve(realFs.realpathSync(p)),
      stat: (p) => Promise.resolve(realFs.statSync(p)),
      lstat: (p) => Promise.resolve({ isSymbolicLink: realFs.lstatSync(p).isSymbolicLink() }),
      readFile: async (p) => {
        reads += 1
        await arrived
        return realFs.readFileSync(p)
      }
    }
    useStorageForTests({
      detector: { classify: async (files) => new Map(files.map((file) => [file.path, 'dataless'])) },
      fs
    })
    try {
      const looks = Promise.all([1, 2, 3].map(() => store.indexUnavailableAsync(s)))
      await vi.waitFor(() => expect(reads).toBe(1))
      if (when === 'while they wait') arrive()
      expect(await looks).toEqual(when === 'while they wait' ? [null, null, null] : ['io', 'io', 'io'])
      arrive()
      await vi.waitFor(async () => expect(await store.indexUnavailableAsync(s)).toBeNull())
      expect(reads).toBe(1)
      await store.writeIndex(s, store.readIndex(s)) // is refused while the index is unavailable
    } finally {
      useStorageForTests()
    }
  }, 20_000)

  it("a failed set-aside rename (EPERM) leaves the invalid index in place as 'corrupt-kept', without spinning on every read", () => {
    const bad = Buffer.from('{"ingested": tru', 'utf8')
    writeFileSync(primary, bad)
    failRenameOnce = mkErr('EPERM')

    for (let i = 0; i < 3; i++) {
      expect(store.readIndex(s).ingested).toEqual({})
    }
    expect(store.indexUnavailable(s)).toBe('corrupt-kept')
    expect(existsSync(primary)).toBe(true)
    expect(realFs.readFileSync(primary)).toEqual(bad)
    // One rename ATTEMPT for the whole run (it failed and was cached) — not one per readIndex call.
    expect(renameSyncSpy).toHaveBeenCalledTimes(1)
  })

  it('corrupt-index quarantine skips when the file changed since classification (D8-9)', async () => {
    const root = realFs.realpathSync.native(realFs.mkdtempSync(join(tmpdir(), 'asktoto-store-d8-9-')))
    try {
      const s2 = { meetingsFolder: root } as Settings
      mkdirSync(join(root, '.brain'), { recursive: true })
      useStorageForTests()
      const index = join(store.brainDir(s2), 'index.json')
      const bytes = Buffer.from('{"ingested": tru', 'utf8')
      writeFileSync(index, bytes)
      const rel = join('.brain', 'index.json')
      // The poll classified torn bytes, then another device replaced the file before the rename ran.
      afterClassify = (classes, call) => {
        if (call < 2) return classes
        const entry = classes.get(rel) as { version: { size: number } }
        return new Map(classes).set(rel, { ...entry, version: { ...entry.version, size: entry.version.size + 1 } })
      }

      expect((await store.readIndexAsync(s2)).ingested).toEqual({})
      expect(renameSyncSpy).not.toHaveBeenCalled()
      expect(realFs.readFileSync(index)).toEqual(bytes)

      // Unchanged since classification: the same read quarantines it exactly as before.
      afterClassify = null
      await store.readIndexAsync(s2)
      expect(renameSyncSpy).toHaveBeenCalledTimes(1)
      expect(existsSync(index)).toBe(false)
    } finally {
      await settleBrainWritesForTests()
      realFs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('unavailability is logged and audited once per classification, not once per poll', () => {
    const warnSpy = vi.spyOn(logger.mainLog, 'warn').mockImplementation(() => undefined as unknown as void)
    const auditSpy = vi.spyOn(logger, 'auditLog').mockImplementation(() => {})
    writeFileSync(primary, foreignKeyIndexBytes())

    for (let i = 0; i < 10; i++) store.readIndex(s)

    const auditCalls = auditSpy.mock.calls.filter((c) => c[0] === 'brain.index.unavailable')
    expect(auditCalls).toHaveLength(1)
    expect(auditCalls[0][1]).toEqual({ cause: 'undecryptable' })
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('writes the unavailable main-log warning asynchronously, not on the readIndex stack', async () => {
    const warnSpy = vi.spyOn(logger.mainLog, 'warn').mockImplementation(() => undefined as unknown as void)
    vi.spyOn(logger, 'auditLog').mockImplementation(() => {})
    writeFileSync(primary, foreignKeyIndexBytes())

    store.readIndex(s)
    expect(warnSpy).not.toHaveBeenCalled()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })

  it('indexUnavailableMessage has content-free, non-empty copy for every IndexUnavailableCause', () => {
    for (const cause of ['io', 'undecryptable', 'unsupported', 'corrupt-kept'] as const) {
      const msg = store.indexUnavailableMessage(cause)
      expect(msg.length).toBeGreaterThan(20)
      expect(msg).not.toContain(folder) // never leaks a filesystem path
      expect(msg).not.toContain('.json')
    }
  })

  // The snapshot-cap case (a 6th invalid index left read-only instead of set aside) is covered by
  // mqa-175-brain-index-poison.test.ts's "at 5 auto snapshots a sixth invalid index is left in
  // place and read-only ('corrupt-kept')", which also asserts writeIndex rejects and that none of
  // the capped snapshots' names change — no need to duplicate it here.
})

describe('loadEntityDisplayNames — gateway-backed (M2-0031)', () => {
  let folder: string
  let s: Settings

  const person = (name: string): PersonEntity => ({
    schema_version: 2,
    id: '',
    aliases: [],
    name,
    role: null,
    account: null,
    meetings: [],
    quotes: [],
    stance_trail: [],
    commitments: []
  })
  const account = (name: string): AccountEntity => ({
    schema_version: 2,
    id: '',
    aliases: [],
    name,
    sector: 'other',
    sector_confidence: 'INFERRED',
    strategic: false,
    people: [],
    deals: [],
    meetings: [],
    win_reasons: [],
    loss_reasons: []
  })

  beforeEach(async () => {
    // realpathSync.native: the gateway resolves the root via fs.realpath before reading under it, and on
    // some platforms (Windows CI's short 8.3-style RUNNER~1 temp path) a bare mkdtempSync path never
    // matches that resolved root.
    folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'asktoto-store-names-')))
    s = { meetingsFolder: folder } as Settings
    useStorageForTests()
    await store.writePerson(s, 'ada-lovelace', person('Ada Lovelace'))
    await store.writeAccount(s, 'acme', account('Acme Corp'))
  })

  afterEach(() => {
    vi.useRealTimers()
    realFs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('merges person and account names into one deduped list', async () => {
    const result = await store.loadEntityDisplayNames(s)
    expect(result.names.slice().sort()).toEqual(['Acme Corp', 'Ada Lovelace'])
  })

  it('stops loading entity files once 500 names are collected (D8-6)', async () => {
    const dir = join(folder, '.brain', 'entities', 'person')
    mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 560; i += 1) {
      const slug = `person-${String(i).padStart(4, '0')}`
      realFs.writeFileSync(join(dir, `${slug}.json`), JSON.stringify(person(`Person ${i}`)))
    }
    let entityReads = 0
    const fs: StorageFs = {
      readdir: (p) => Promise.resolve(realFs.readdirSync(p)),
      realpath: (p) => Promise.resolve(realFs.realpathSync(p)),
      stat: (p) => Promise.resolve(realFs.statSync(p)),
      lstat: (p) => Promise.resolve({ isSymbolicLink: realFs.lstatSync(p).isSymbolicLink() }),
      readFile: (p) => {
        if (p.includes('person-')) entityReads += 1
        return Promise.resolve(realFs.readFileSync(p))
      }
    }
    useStorageForTests({ fs })

    const result = await store.loadEntityDisplayNames(s)

    expect(result.names).toHaveLength(500)
    expect(entityReads).toBeLessThan(560)
    expect(entityReads).toBeLessThanOrEqual(500 + 16)
  })

  it(
    'a kernel-blocked entity read (a cloud-only file, or a FIFO in the ST-1 QA harness) is classified ' +
      'and skipped, never awaited on the main thread',
    async () => {
      const stuckPath = join(folder, '.brain', 'entities', 'person', 'ada-lovelace.json')
      const stuck = new Promise<Buffer>(() => {
        /* models open()+read() blocking forever on a cloud-only/FIFO file — never settles */
      })
      // Sync (via the unmocked realFs), each wrapped in Promise.resolve: a real fs/promises call here would
      // settle through the actual libuv poll phase, which a bulk vi.advanceTimersByTimeAsync (below) is not
      // guaranteed to turn — the healthy account read must resolve on its own microtask tick, independent of
      // how the fake clock schedules its yields, or this test would race the very stall it proves is fixed.
      const fs: StorageFs = {
        readdir: (p) => Promise.resolve(realFs.readdirSync(p)),
        realpath: (p) => Promise.resolve(realFs.realpathSync(p)),
        stat: (p) => Promise.resolve(realFs.statSync(p)),
        lstat: (p) => Promise.resolve({ isSymbolicLink: realFs.lstatSync(p).isSymbolicLink() }),
        readFile: (p) => (p === stuckPath ? stuck : Promise.resolve(realFs.readFileSync(p)))
      }
      useStorageForTests({ fs })

      vi.useFakeTimers()
      const resultPromise = store.loadEntityDisplayNames(s)
      await vi.advanceTimersByTimeAsync(5_000) // the gateway's own content-read deadline (CONTENT_DEADLINE_MS)
      const result = await resultPromise

      // The stuck person entity is dropped (classified 'timeout', never counted as a name); the healthy
      // account still resolves. Before M2-0031 this same shape (readPerson/readJson, sync readFileSync)
      // would have hung this test — and the real IPC handler, and the whole main process — forever.
      expect(result.names).toEqual(['Acme Corp'])
    }
  )
})
