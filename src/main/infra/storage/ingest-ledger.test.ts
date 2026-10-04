import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { app, safeStorage } from 'electron'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import { BrainIndexSchema } from '@shared/brain'
import { resetSecretKeyCache } from '../../secrets'
import { readSavedFile } from '../../transcripts'
import type { IngestLedgerMode } from './ingest-ledger'

vi.mock('electron')

let faultPath: string | null = null
let readUnavailable = false
const faultPathReads = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (args[0] === faultPath) {
        faultPathReads()
        if (readUnavailable) {
          const error = new Error('synthetic read unavailable') as NodeJS.ErrnoException
          error.code = 'EIO'
          throw error
        }
      }
      return actual.readFile(...args)
    }
  }
})

const store = await import('../../brain/store')
const ledger = await import('./ingest-ledger')

const marker = Buffer.from('ATKENC2\n', 'utf8')

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function readBytes(path: string): Promise<Buffer> {
  const { readFile } = await import('node:fs/promises')
  return readFile(path)
}

function readIndexJson(path: string): unknown {
  return JSON.parse(readSavedFile(path))
}

async function writeBrainIndex(path: string, ingested: Record<string, { at: number; ok: boolean; sourceVersion?: string }>): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(BrainIndexSchema.parse({ ingested })), 'utf8')
}

function foreignKeyIndexBytes(): Buffer {
  const env = {
    v: 2,
    iv: randomBytes(12).toString('base64'),
    tag: randomBytes(16).toString('base64'),
    ct: randomBytes(64).toString('base64'),
    kLocal: 'F:' + randomBytes(72).toString('base64')
  }
  return Buffer.concat([marker, Buffer.from(JSON.stringify(env), 'utf8')])
}

describe('ingest ledger userData rollout', () => {
  let userData: string
  let meetingsFolder: string
  let settings: Settings
  let legacyPath: string

  beforeEach(async () => {
    faultPath = null
    readUnavailable = false
    faultPathReads.mockClear()
    delete process.env.ASKTOTO_LEDGER_USERDATA
    delete process.env.METIS_LEDGER_USERDATA
    delete process.env.ASKTOTO_FEATURE_LEDGER_USERDATA
    resetSecretKeyCache()
    userData = await mkdtemp(join(tmpdir(), 'metis-ledger-userdata-'))
    meetingsFolder = await mkdtemp(join(tmpdir(), 'metis-ledger-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    settings = { meetingsFolder, encryptTranscripts: false, ingestLedgerMode: 'legacy' } as Settings
    await mkdir(store.brainDir(settings), { recursive: true })
    legacyPath = join(store.brainDir(settings), 'index.json')
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    faultPath = null
    readUnavailable = false
    delete process.env.ASKTOTO_LEDGER_USERDATA
    delete process.env.METIS_LEDGER_USERDATA
    delete process.env.ASKTOTO_FEATURE_LEDGER_USERDATA
    resetSecretKeyCache()
    vi.restoreAllMocks()
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    await rm(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('expand writes the userData ledger alongside the legacy ledger while reads still come from legacy', async () => {
    settings.ingestLedgerMode = 'expand'
    const idx = BrainIndexSchema.parse({})
    idx.ingested['legacy-primary.md'] = { at: 1, ok: true, sourceVersion: 'meeting-a:v1' }

    await store.writeIndex(settings, idx)
    const userDataPath = ledger.userDataIngestLedgerPath(settings)

    expect(BrainIndexSchema.parse(readIndexJson(legacyPath)).ingested['legacy-primary.md']?.sourceVersion).toBe('meeting-a:v1')
    expect(BrainIndexSchema.parse(readIndexJson(userDataPath)).ingested['legacy-primary.md']?.sourceVersion).toBe('meeting-a:v1')

    const divergent = BrainIndexSchema.parse({})
    divergent.ingested['userdata-only.md'] = { at: 2, ok: true, sourceVersion: 'meeting-b:v1' }
    await writeFile(userDataPath, JSON.stringify(divergent), 'utf8')

    expect(store.readIndex(settings).ingested['legacy-primary.md']?.sourceVersion).toBe('meeting-a:v1')
    expect(store.readIndex(settings).ingested['userdata-only.md']).toBeUndefined()
  })

  it('switch reads and writes userData without deleting or rewriting the rollback legacy ledger', async () => {
    const legacy = BrainIndexSchema.parse({})
    legacy.ingested['rollback.md'] = { at: 1, ok: true, sourceVersion: 'meeting-a:v1' }
    await writeFile(legacyPath, JSON.stringify(legacy), 'utf8')
    const beforeLegacy = await readBytes(legacyPath)

    settings.ingestLedgerMode = 'switch'
    const current = BrainIndexSchema.parse({})
    current.ingested['current.md'] = { at: 2, ok: true, sourceVersion: 'meeting-a:v2' }
    await mkdir(join(userData, 'brain'), { recursive: true })
    await writeFile(ledger.userDataIngestLedgerPath(settings), JSON.stringify(current), 'utf8')

    expect(store.readIndex(settings).ingested['current.md']?.sourceVersion).toBe('meeting-a:v2')
    expect(store.readIndex(settings).ingested['rollback.md']).toBeUndefined()

    current.ingested['next.md'] = { at: 3, ok: true, sourceVersion: 'meeting-b:v1' }
    await store.writeIndex(settings, current)

    expect(await readBytes(legacyPath)).toEqual(beforeLegacy)
    settings.ingestLedgerMode = 'legacy'
    expect(store.readIndex(settings).ingested['rollback.md']?.sourceVersion).toBe('meeting-a:v1')
  })

  it('switch treats a foreign-key userData ledger as read-only and preserves both ledger files', async () => {
    const legacy = BrainIndexSchema.parse({})
    legacy.ingested['rollback.md'] = { at: 1, ok: true, sourceVersion: 'meeting-a:v1' }
    await writeFile(legacyPath, JSON.stringify(legacy), 'utf8')
    const userDataPath = ledger.userDataIngestLedgerPath(settings)
    await mkdir(join(userData, 'brain'), { recursive: true })
    await writeFile(userDataPath, foreignKeyIndexBytes())
    const beforeLegacy = await readBytes(legacyPath)
    const beforeUserData = await readBytes(userDataPath)

    settings.ingestLedgerMode = 'switch'

    expect(store.indexUnavailable(settings)).toBe('undecryptable')
    await expect(store.writeIndex(settings, BrainIndexSchema.parse({}))).rejects.toMatchObject({ unavailable: 'undecryptable' })
    expect(await readBytes(legacyPath)).toEqual(beforeLegacy)
    expect(await readBytes(userDataPath)).toEqual(beforeUserData)
  })

  it.each(['current', 'legacy-fallback'] as const)(
    'switch caches unchanged undecryptable %s bytes across async and sync reads, then recovers when bytes change',
    async (source) => {
      vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', undefined)
      settings.ingestLedgerMode = 'switch'
      const userDataPath = ledger.userDataIngestLedgerPath(settings)
      await mkdir(dirname(userDataPath), { recursive: true })
      const path = source === 'current' ? userDataPath : legacyPath
      const blocked = Buffer.concat([marker, Buffer.from(JSON.stringify({
        v: 2,
        iv: randomBytes(12).toString('base64'),
        tag: randomBytes(16).toString('base64'),
        ct: randomBytes(64).toString('base64'),
        kLocal: 'S:' + randomBytes(72).toString('base64')
      }))])
      await writeFile(path, blocked)
      const decrypt = vi.spyOn(safeStorage, 'decryptString').mockImplementation(() => { throw new Error('synthetic unavailable keystore') })

      for (let i = 0; i < 3; i++) {
        expect(await store.indexUnavailableAsync(settings)).toBe('undecryptable')
        expect((await store.readIndexAsync(settings)).ingested).toEqual({})
      }
      expect(store.indexUnavailable(settings)).toBe('undecryptable')
      expect(decrypt).toHaveBeenCalledTimes(1)
      expect(await readBytes(path)).toEqual(blocked)
      if (source === 'legacy-fallback') expect(await exists(userDataPath)).toBe(false)

      await writeBrainIndex(path, { recovered: { at: 1, ok: true, sourceVersion: 'changed:v1' } })
      expect(await store.indexUnavailableAsync(settings)).toBeNull()
      expect((await store.readIndexAsync(settings)).ingested.recovered?.sourceVersion).toBe('changed:v1')
      expect(decrypt).toHaveBeenCalledTimes(1)
    }
  )

  it.each(['current', 'legacy-fallback', 'expand-mirror'] as const)(
    'retries an unchanged %s I/O failure after the original retry window despite intervening polls',
    async (source) => {
      settings.ingestLedgerMode = source === 'expand-mirror' ? 'expand' : 'switch'
      const userDataPath = ledger.userDataIngestLedgerPath(settings)
      await writeBrainIndex(legacyPath, { legacy: { at: 1, ok: true } })
      if (source !== 'legacy-fallback') await writeBrainIndex(userDataPath, { local: { at: 2, ok: true } })
      faultPath = source === 'legacy-fallback' ? legacyPath : userDataPath
      readUnavailable = true
      vi.useFakeTimers({ toFake: ['Date'] })
      const failedAt = Date.now()

      expect(await store.indexUnavailableAsync(settings)).toBe('io')
      expect(faultPathReads).toHaveBeenCalledTimes(1)
      readUnavailable = false
      for (const elapsed of [10_000, 20_000, store.INDEX_IO_RETRY_MS - 1]) {
        vi.setSystemTime(failedAt + elapsed)
        expect(await store.indexUnavailableAsync(settings)).toBe('io')
        expect(store.indexUnavailable(settings)).toBe('io')
        expect(faultPathReads).toHaveBeenCalledTimes(1)
      }

      vi.setSystemTime(failedAt + store.INDEX_IO_RETRY_MS + 1)
      expect(await store.indexUnavailableAsync(settings)).toBeNull()
      expect(faultPathReads).toHaveBeenCalledTimes(2)
      const readable = await store.readIndexAsync(settings)
      expect(readable.ingested[source === 'current' ? 'local' : 'legacy']?.ok).toBe(true)
    }
  )

  it('legacy mode never creates a userData ledger', async () => {
    const idx = BrainIndexSchema.parse({})
    idx.ingested['legacy-only.md'] = { at: 1, ok: true, sourceVersion: 'meeting-a:v1' }

    await store.writeIndex(settings, idx)

    expect(await exists(legacyPath)).toBe(true)
    expect(await exists(ledger.userDataIngestLedgerPath(settings))).toBe(false)
  })

  it('selects each caller settings for both read paths and writes despite a conflicting environment selector', async () => {
    process.env.ASKTOTO_LEDGER_USERDATA = 'switch'
    const legacySettings: Settings = { ...settings, ingestLedgerMode: 'legacy' }
    const switchSettings: Settings = { ...settings, ingestLedgerMode: 'switch' }
    const expandSettings: Settings = { ...settings, ingestLedgerMode: 'expand' }
    const legacy = BrainIndexSchema.parse({ ingested: { legacy: { at: 1, ok: true } } })
    await store.writeIndex(legacySettings, legacy)
    const beforeLegacy = await readBytes(legacyPath)
    const userDataPath = ledger.userDataIngestLedgerPath(settings)
    expect(await exists(userDataPath)).toBe(false)

    const switched = BrainIndexSchema.parse({ ingested: { switched: { at: 2, ok: true } } })
    await store.writeIndex(switchSettings, switched)
    expect(await readBytes(legacyPath)).toEqual(beforeLegacy)
    expect(store.readIndex(legacySettings).ingested).toEqual(legacy.ingested)
    expect((await store.readIndexAsync(legacySettings)).ingested).toEqual(legacy.ingested)
    expect(store.readIndex(switchSettings).ingested).toEqual(switched.ingested)
    expect((await store.readIndexAsync(switchSettings)).ingested).toEqual(switched.ingested)

    const expanded = BrainIndexSchema.parse({ ingested: { expanded: { at: 3, ok: true } } })
    await store.writeIndex(expandSettings, expanded)
    expect(BrainIndexSchema.parse(readIndexJson(legacyPath)).ingested).toEqual(expanded.ingested)
    expect(BrainIndexSchema.parse(readIndexJson(userDataPath)).ingested).toEqual(expanded.ingested)
  })

  it('keys the userData ledger by resolved meetings folder', async () => {
    settings.ingestLedgerMode = 'switch'
    const otherMeetingsFolder = await mkdtemp(join(tmpdir(), 'metis-ledger-other-meetings-'))
    const otherSettings = { ...settings, meetingsFolder: otherMeetingsFolder } as Settings
    await mkdir(store.brainDir(otherSettings), { recursive: true })
    try {
      const firstPath = ledger.userDataIngestLedgerPath(settings)
      const secondPath = ledger.userDataIngestLedgerPath(otherSettings)
      expect(firstPath).not.toBe(secondPath)

      await writeBrainIndex(firstPath, { 'first-folder.md': { at: 1, ok: true, sourceVersion: 'same-name:v1' } })
      await writeBrainIndex(secondPath, { 'second-folder.md': { at: 2, ok: true, sourceVersion: 'same-name:v1' } })

      expect(store.readIndex(settings).ingested['first-folder.md']?.ok).toBe(true)
      expect(store.readIndex(settings).ingested['second-folder.md']).toBeUndefined()
      expect(store.readIndex(otherSettings).ingested['second-folder.md']?.ok).toBe(true)
      expect(store.readIndex(otherSettings).ingested['first-folder.md']).toBeUndefined()
    } finally {
      await rm(otherMeetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('switch seeds a missing userData ledger from a readable legacy ledger without rewriting legacy', async () => {
    await writeBrainIndex(legacyPath, { 'legacy-seeded.md': { at: 1, ok: true, sourceVersion: 'meeting-a:v1' } })
    const beforeLegacy = await readBytes(legacyPath)
    const userDataPath = ledger.userDataIngestLedgerPath(settings)
    settings.ingestLedgerMode = 'switch'

    expect((await store.readIndexAsync(settings)).ingested['legacy-seeded.md']?.sourceVersion).toBe('meeting-a:v1')

    expect(await readBytes(legacyPath)).toEqual(beforeLegacy)
    expect(BrainIndexSchema.parse(readIndexJson(userDataPath)).ingested['legacy-seeded.md']?.sourceVersion).toBe('meeting-a:v1')
  })

  it('switch refuses to seed from an unreadable legacy ledger when the userData ledger is missing', async () => {
    await writeFile(legacyPath, foreignKeyIndexBytes())
    settings.ingestLedgerMode = 'switch'

    expect(store.indexUnavailable(settings)).toBe('undecryptable')
    expect(await exists(ledger.userDataIngestLedgerPath(settings))).toBe(false)
  })

  it('switch treats a corrupt legacy fallback as read-only when the userData ledger is missing', async () => {
    await writeFile(legacyPath, '{not-json', 'utf8')
    const beforeLegacy = await readBytes(legacyPath)
    settings.ingestLedgerMode = 'switch'

    expect(store.indexUnavailable(settings)).toBe('corrupt-kept')
    expect(await exists(ledger.userDataIngestLedgerPath(settings))).toBe(false)
    expect(await readBytes(legacyPath)).toEqual(beforeLegacy)
  })

  it('purge clears the userData mirror in expand mode and every userData ledger in erase mode', async () => {
    settings.ingestLedgerMode = 'expand'
    await store.writeIndex(settings, BrainIndexSchema.parse({ ingested: { 'expand.md': { at: 1, ok: true } } }))
    const expandMirror = ledger.userDataIngestLedgerPath(settings)
    expect(await exists(expandMirror)).toBe(true)

    expect(store.purgeBrain(settings, { mode: 'rebuild', preserveCorrections: false }).ok).toBe(true)
    expect(await exists(expandMirror)).toBe(false)

    await mkdir(store.brainDir(settings), { recursive: true })
    settings.ingestLedgerMode = 'switch'
    await store.writeIndex(settings, BrainIndexSchema.parse({ ingested: { 'switch.md': { at: 2, ok: true } } }))
    const switchLedger = ledger.userDataIngestLedgerPath(settings)
    const staleLedger = join(dirname(switchLedger), 'index-0123456789abcdef.json')
    await writeFile(staleLedger, JSON.stringify(BrainIndexSchema.parse({ ingested: { stale: { at: 3, ok: true } } })), 'utf8')
    expect(await exists(switchLedger)).toBe(true)
    expect(await exists(staleLedger)).toBe(true)

    expect(store.purgeBrain(settings, { mode: 'erase' }).ok).toBe(true)
    expect(await exists(switchLedger)).toBe(false)
    expect(await exists(staleLedger)).toBe(false)
  })

  it('full erase removes owned userData ledger quarantine snapshots while rebuild and neighboring files preserve them', async () => {
    settings.ingestLedgerMode = 'switch'
    const current = ledger.userDataIngestLedgerPath(settings)
    const dir = dirname(current)
    await mkdir(dir, { recursive: true })
    const corruptBytes = Buffer.from('{not-json', 'utf8')
    await writeFile(current, corruptBytes)

    expect(store.indexUnavailable(settings)).toBeNull()
    const [quarantined] = (await readdir(dir)).filter((name) => name.startsWith('index.corrupt-auto-'))
    expect(quarantined).toMatch(/^index\.corrupt-auto-.*\.json$/)
    const snapshot = join(dir, quarantined)
    expect(await readBytes(snapshot)).toEqual(corruptBytes)
    expect(store.purgeBrain(settings, { mode: 'rebuild', preserveCorrections: false }).ok).toBe(true)
    expect(await readBytes(snapshot)).toEqual(corruptBytes)

    const staleLedger = join(dir, 'index-0123456789abcdef.json')
    const staleSnapshot = join(dir, 'index.corrupt-auto-2026-10-01T00-00-00-000Z-abcdef.json')
    const sentinels = ['neighbor.json', 'index-not-a-folder-hash.json', 'index.corrupt-auto-neighbor.json']
    await writeBrainIndex(current, { current: { at: 1, ok: true } })
    await writeBrainIndex(staleLedger, { stale: { at: 2, ok: true } })
    await writeFile(staleSnapshot, 'stale owned quarantine')
    for (const name of sentinels) await writeFile(join(dir, name), 'neighbor data')

    expect(store.purgeBrain(settings, { mode: 'erase' }).ok).toBe(true)
    for (const path of [current, staleLedger, snapshot, staleSnapshot]) expect(await exists(path)).toBe(false)
    for (const name of sentinels) expect(await readBytes(join(dir, name))).toEqual(Buffer.from('neighbor data'))
  })

  it('restores rollback truth table: legacy file remains the only 1.9.6 ledger across rollout modes', async () => {
    const cases: Array<{
      mode: IngestLedgerMode
      legacy: 'ready' | 'missing' | 'unreadable'
      rollbackKey: string | null
    }> = [
      { mode: 'legacy', legacy: 'ready', rollbackKey: 'rollback.md' },
      { mode: 'legacy', legacy: 'missing', rollbackKey: null },
      { mode: 'legacy', legacy: 'unreadable', rollbackKey: null },
      { mode: 'expand', legacy: 'ready', rollbackKey: 'rollout-write.md' },
      { mode: 'expand', legacy: 'missing', rollbackKey: 'rollout-write.md' },
      { mode: 'expand', legacy: 'unreadable', rollbackKey: null },
      { mode: 'switch', legacy: 'ready', rollbackKey: 'rollback.md' },
      { mode: 'switch', legacy: 'missing', rollbackKey: null },
      { mode: 'switch', legacy: 'unreadable', rollbackKey: null }
    ]

    for (const row of cases) {
      await rm(store.brainDir(settings), { recursive: true, force: true })
      await rm(ledger.userDataIngestLedgerPath(settings), { force: true })
      await mkdir(store.brainDir(settings), { recursive: true })
      if (row.legacy === 'ready') await writeBrainIndex(legacyPath, { 'rollback.md': { at: 1, ok: true, sourceVersion: `${row.mode}:v1` } })
      if (row.legacy === 'unreadable') await writeFile(legacyPath, foreignKeyIndexBytes())
      settings.ingestLedgerMode = row.mode
      if (row.mode === 'expand' || row.mode === 'switch') {
        const rollout = BrainIndexSchema.parse({ ingested: { 'rollout-write.md': { at: 2, ok: true, sourceVersion: `${row.mode}:v2` } } })
        try {
          await store.writeIndex(settings, rollout)
        } catch (e) {
          expect(row.legacy).toBe('unreadable')
          expect(e).toBeTruthy()
        }
      }

      settings.ingestLedgerMode = 'legacy'
      const rollback = store.indexUnavailable(settings) === null ? store.readIndex(settings) : BrainIndexSchema.parse({})
      expect(row.rollbackKey === null ? Object.keys(rollback.ingested).length === 0 : !!rollback.ingested[row.rollbackKey]).toBe(true)
    }
  })

  it('two device userData ledgers over one shared brain skip the same sourceVersion after legacy seeding', async () => {
    settings.ingestLedgerMode = 'expand'
    await store.writeIndex(settings, BrainIndexSchema.parse({
      ingested: { 'same-meeting.md': { at: 1, ok: true, sourceVersion: 'meeting-123:v1' } }
    }))
    const deviceOnePath = ledger.userDataIngestLedgerPath(settings)
    const deviceOneBytes = await readBytes(deviceOnePath)

    const deviceTwoUserData = await mkdtemp(join(tmpdir(), 'metis-ledger-device-two-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return deviceTwoUserData
      return join(deviceTwoUserData, name)
    })
    settings.ingestLedgerMode = 'switch'
    try {
      expect((await store.readIndexAsync(settings)).ingested['same-meeting.md']?.sourceVersion).toBe('meeting-123:v1')
      const deviceTwoPath = ledger.userDataIngestLedgerPath(settings)
      expect(deviceTwoPath).not.toBe(deviceOnePath)
      expect(BrainIndexSchema.parse(readIndexJson(deviceTwoPath)).ingested['same-meeting.md']?.sourceVersion).toBe('meeting-123:v1')
      expect(await readBytes(deviceOnePath)).toEqual(deviceOneBytes)
    } finally {
      await rm(deviceTwoUserData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
        if (name === 'userData') return userData
        return join(userData, name)
      })
    }
  })

  it('expand refuses to overwrite a foreign-key userData mirror', async () => {
    settings.ingestLedgerMode = 'expand'
    const userDataPath = ledger.userDataIngestLedgerPath(settings)
    await mkdir(dirname(userDataPath), { recursive: true })
    await writeFile(userDataPath, foreignKeyIndexBytes())
    const beforeMirror = await readBytes(userDataPath)

    await expect(store.writeIndex(settings, BrainIndexSchema.parse({}))).rejects.toMatchObject({ unavailable: 'undecryptable' })
    expect(await exists(legacyPath)).toBe(false)
    expect(await readBytes(userDataPath)).toEqual(beforeMirror)
  })
})
