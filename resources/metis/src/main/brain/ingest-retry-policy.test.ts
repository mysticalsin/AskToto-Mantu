import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { MeetingExtractionSchema } from '@shared/brain'
import type { StreamHandle, StreamHandlers, StreamOptions } from '../llm/shared'
import type { BackfillStartOptions } from './ingest'
import { MAX_INGEST_ATTEMPTS } from '../infra/scheduler/policy'
import { resetSecretKeyCache } from '../secrets'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import {
  brainBackfillProgress,
  reconcileMeetingsInBackground,
  requestBackfill,
  requestBackfillRun,
  resumeBackfillIfPending,
  startBackfill
} from './ingest'
import * as ingestModule from './ingest'
import * as storeModule from './store'
import { whenIngestWorkSettles } from '../test-helpers/settle-brain-writes'
import { catchUpIntelligenceIndexIfNeeded, settleIntelligenceIndexForTests } from './intelligence-index'
import { runConsolidationIfDue } from './consolidate'
import { brainDir, readIndex, writeIndex, writeMeetingExtraction } from './store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('electron')
// These scenarios drive the extraction walk through a keyed provider; the key policy has its own tests.
vi.mock('../company-key-policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  personalKeyAllowed: () => true
}))

const createStreamMock = vi.hoisted(() => vi.fn())
const auditLogMock = vi.hoisted(() => vi.fn())
const unreadablePaths = vi.hoisted(() => new Set<string>())
const unreadableOpenMock = vi.hoisted(() => vi.fn())

vi.mock('../llm', () => ({ createStream: createStreamMock }))
vi.mock('../logger', async (orig) => ({ ...(await orig()), auditLog: auditLogMock }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    // Keep the gateway's real bounded reader; inject only the intended hydration failure.
    open: async (...args: Parameters<typeof actual.open>) => {
      if (unreadablePaths.has(String(args[0]))) {
        unreadableOpenMock(args[0])
        const error = new Error('synthetic cloud placeholder timeout') as NodeJS.ErrnoException
        error.code = 'ETIMEDOUT'
        throw error
      }
      return actual.open(...args)
    }
  }
})
const userTrigger: BackfillStartOptions = { trigger: 'user' }

function respondJson(markerCalls: string[], json = '{}') {
  return (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    const prompt = JSON.stringify(opts.req)
    const marker = ['eligible', 'backedoff', 'exhausted', 'unreadable', 'unacked'].find((word) => prompt.includes(word))
    if (marker) markerCalls.push(marker)
    queueMicrotask(() => {
      opts.handlers.onDelta(json)
      opts.handlers.onDone({})
    })
    return { abort: () => undefined }
  }
}

function respondError(message: string, markerCalls: string[]) {
  return (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    const prompt = JSON.stringify(opts.req)
    const marker = ['eligible', 'backedoff', 'exhausted', 'unreadable', 'unacked'].find((word) => prompt.includes(word))
    if (marker) markerCalls.push(marker)
    queueMicrotask(() => opts.handlers.onError(message))
    return { abort: () => undefined }
  }
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function foreignKeyIndexBytes(): Buffer {
  const marker = Buffer.from('ATKENC2\n', 'utf8')
  const env = {
    v: 2,
    iv: randomBytes(12).toString('base64'),
    tag: randomBytes(16).toString('base64'),
    ct: randomBytes(64).toString('base64'),
    kLocal: 'F:' + randomBytes(72).toString('base64')
  }
  return Buffer.concat([marker, Buffer.from(JSON.stringify(env), 'utf8')])
}

describe('M2-0033 retry policy across backfill callers', () => {
  let userData: string
  let meetingsFolder: string
  let modelMarkers: string[]
  let restoreSpeechReadPolicy: () => void = () => {}

  const waitForIdle = async (
    ingest?: typeof import('./ingest'),
    intelligenceIndex?: Pick<typeof import('./intelligence-index'), 'settleIntelligenceIndexForTests'>,
    store?: typeof import('./store')
  ): Promise<void> => {
    const idle = ingest ?? ingestModule
    const intel = intelligenceIndex ?? { settleIntelligenceIndexForTests }
    await vi.waitFor(
      () => {
        expect(idle.brainBackfillProgress().running).toBe(false)
      },
      { timeout: 10_000 }
    )
    await whenIngestWorkSettles(idle, store ?? storeModule)
    await intel.settleIntelligenceIndexForTests()
  }

  const drainActiveGraph = async (): Promise<void> => {
    await whenIngestWorkSettles(activeIngest, activeStore)
    await activeIntelligence.settleIntelligenceIndexForTests()
  }

  const configureSettings = () => {
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    resetSecretKeyCache()
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({ meetingsFolder })
    setApiKey('anthropic', 'fake-anthropic-key')
  }

  const seedFiles = () => {
    writeFileSync(join(meetingsFolder, 'eligible.md'), '---\ndate: 2026-01-01\n---\neligible transcript body', 'utf8')
    writeFileSync(join(meetingsFolder, 'backedoff.md'), '---\ndate: 2026-01-02\n---\nbackedoff transcript body', 'utf8')
    writeFileSync(join(meetingsFolder, 'exhausted.md'), '---\ndate: 2026-01-03\n---\nexhausted transcript body', 'utf8')
    writeFileSync(
      join(meetingsFolder, 'unreadable.md'),
      '---\ndate: 2026-01-04\n---\nunreadable transcript body',
      'utf8'
    )
    writeFileSync(join(meetingsFolder, 'unacked.md'), '---\ndate: 2026-01-05\n---\nunacked transcript body', 'utf8')
  }

  const sourceVersion = (name: string): string => {
    const st = statSync(join(meetingsFolder, name))
    return `${Math.round(st.mtimeMs)}:${st.size}`
  }

  const sourceReceipts = (name: string) => ({
    sourceDigest: createHash('sha256')
      .update(readFileSync(join(meetingsFolder, name)))
      .digest('hex'),
    sourceRootId: createHash('sha256').update(realpathSync(meetingsFolder), 'utf8').digest('hex')
  })

  const seedLedger = async () => {
    const now = Date.now()
    await writeMeetingExtraction(
      getSettings(),
      'unacked-md',
      MeetingExtractionSchema.parse({
        title24: 'Unacked synthetic extraction',
        ...sourceReceipts('unacked.md')
      })
    )
    await writeIndex(getSettings(), {
      ...readIndex(getSettings()),
      backfillRequested: true,
      ingested: {
        'backedoff.md': {
          at: now,
          ok: false,
          error: 'synthetic backed off',
          attempts: 2,
          retryAfter: now + 60 * 60_000,
          sourceVersion: sourceVersion('backedoff.md')
        },
        'exhausted.md': {
          at: now,
          ok: false,
          error: 'synthetic exhausted',
          attempts: MAX_INGEST_ATTEMPTS,
          exhausted: true,
          retryAfter: now - 1,
          sourceVersion: sourceVersion('exhausted.md')
        },
        'unreadable.md': {
          at: now,
          ok: false,
          error: 'synthetic unreadable',
          attempts: 1,
          unreadable: { changedAtMs: Math.round(statSync(join(meetingsFolder, 'unreadable.md')).ctimeMs) },
          sourceVersion: sourceVersion('unreadable.md')
        }
      }
    } as never)
  }

  const relaunch = async () => {
    try {
      await waitForIdle(activeIngest, activeIntelligence, activeStore)
    } finally {
      try {
        await drainActiveGraph()
      } finally {
        restoreSpeechReadPolicy()
        restoreSpeechReadPolicy = () => {}
      }
    }
    vi.resetModules()
    const speechReadPolicy = await import('./__fixtures__/speech-read-policy')
    restoreSpeechReadPolicy = speechReadPolicy.installSpeechReadPolicy()
    const electron = await import('electron')
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    resetSecretKeyCache()
    ;(await import('../infra/storage/meetings-storage')).useStorageForTests()
    const store = await import('./store')
    const ingest = await import('./ingest')
    const consolidate = await import('./consolidate')
    const intelligence = await import('./intelligence-index')
    activeIngest = ingest
    activeIntelligence = intelligence
    activeStore = store
    const maintenance = await import('../infra/scheduler/maintenance')
    maintenance.resetMaintenanceGateForTests()
    maintenance.startMaintenanceGate({
      uptimeMs: () => 121_000,
      schedule: (_run: () => void, _ms: number) => undefined,
      interactiveActive: () => false
    })
    maintenance.settlePriorExit('clean')
    ingest.resumeBackfillIfPending()
    ingest.reconcileMeetingsInBackground()
    await consolidate.runConsolidationIfDue()
    ingest.requestBackfill()
    await intelligence.catchUpIntelligenceIndexIfNeeded()
    await waitForIdle(ingest, intelligence, store)
    return { ingest, store }
  }

  let activeIngest: typeof import('./ingest') = ingestModule
  let activeIntelligence: Pick<typeof import('./intelligence-index'), 'settleIntelligenceIndexForTests'> = {
    settleIntelligenceIndexForTests
  }
  let activeStore: typeof import('./store') = storeModule

  beforeEach(async () => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    activeIngest = ingestModule
    activeIntelligence = { settleIntelligenceIndexForTests }
    activeStore = storeModule
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'metis-m2-0033-retry-ud-'))
    meetingsFolder = realpathSync.native(mkdtempSync(join(tmpdir(), 'metis-m2-0033-retry-meetings-')))
    modelMarkers = []
    unreadablePaths.clear()
    unreadableOpenMock.mockClear()
    configureSettings()
    seedFiles()
    createStreamMock.mockReset()
    createStreamMock.mockImplementation(respondJson(modelMarkers))
    auditLogMock.mockReset()
    await seedLedger()
  })

  afterEach(async () => {
    try {
      await waitForIdle(activeIngest, activeIntelligence, activeStore)
    } finally {
      try {
        await drainActiveGraph()
      } finally {
        restoreSpeechReadPolicy()
        restoreSpeechReadPolicy = () => {}
        rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
      }
    }
  })

  it('EX-1: three relaunches leave exhausted, backed-off and unreadable records byte-for-byte as seeded and never call a model for them', async () => {
    const seeded = {
      backedoff: readIndex(getSettings()).ingested['backedoff.md'],
      exhausted: readIndex(getSettings()).ingested['exhausted.md'],
      unreadable: readIndex(getSettings()).ingested['unreadable.md']
    }

    for (let i = 0; i < 3; i++) await relaunch()

    const idx = readIndex(getSettings())
    expect(idx.ingested['backedoff.md']).toEqual(seeded.backedoff)
    expect(idx.ingested['exhausted.md']).toEqual(seeded.exhausted)
    expect(idx.ingested['unreadable.md']).toEqual(seeded.unreadable)
    expect(modelMarkers).not.toContain('backedoff')
    expect(modelMarkers).not.toContain('exhausted')
    expect(modelMarkers).not.toContain('unreadable')
  })

  it('EX-1: an eligible source is extracted exactly once across three relaunches', async () => {
    for (let i = 0; i < 3; i++) await relaunch()
    expect(modelMarkers.filter((marker) => marker === 'eligible')).toHaveLength(1)
    expect(readIndex(getSettings()).ingested['eligible.md']?.ok).toBe(true)
  })

  it('EX-1: a completed-but-unacknowledged extraction is merged without any model call and is not repeated', async () => {
    const unackedCallsBefore = modelMarkers.filter((marker) => marker === 'unacked').length
    for (let i = 0; i < 3; i++) await relaunch()
    expect(modelMarkers.filter((marker) => marker === 'unacked').length - unackedCallsBefore).toBe(0)
    const indexed = readIndex(getSettings()).ingested['unacked.md']
    expect(indexed?.ok).toBe(true)
    const expectedReceipts = sourceReceipts('unacked.md')
    expect(indexed?.sourceDigest).toBe(expectedReceipts.sourceDigest)
    expect(indexed?.sourceRootId).toBe(expectedReceipts.sourceRootId)
    const persisted = storeModule.readMeetingExtraction(getSettings(), 'unacked-md')
    expect(persisted?.sourceDigest).toBe(expectedReceipts.sourceDigest)
    expect(persisted?.sourceRootId).toBe(expectedReceipts.sourceRootId)
  })

  it('EX-1: each automatic scan audits scheduler.job with heldExhausted, heldBackedOff and heldUnreadable counts and no file names', async () => {
    await relaunch()
    const scans = auditLogMock.mock.calls.filter(([event]) => event === 'scheduler.job').map(([, payload]) => payload)
    expect(scans).toContainEqual(
      expect.objectContaining({
        kind: 'backfill',
        trigger: 'automatic',
        outcome: 'scanned',
        heldExhausted: expect.any(Number),
        heldBackedOff: expect.any(Number),
        heldUnreadable: expect.any(Number)
      })
    )
    expect(JSON.stringify(scans)).not.toMatch(/backedoff\.md|exhausted\.md|unreadable\.md|eligible\.md|unacked\.md/)
  })

  it("EX-3: an explicit Retry (requestBackfillRun({ force: true, trigger: 'user' })) revives an exhausted source; one more failure lands at attempts 1, not 7", async () => {
    createStreamMock.mockReset()
    createStreamMock.mockImplementation(respondError('synthetic model failure', modelMarkers))
    const { completion } = await requestBackfillRun({ force: true, ...userTrigger })
    await completion
    await waitForIdle()
    const record = readIndex(getSettings()).ingested['exhausted.md']
    expect(record?.attempts).toBe(1)
    expect(record?.exhausted).toBeFalsy()
  })

  it('EX-3: an automatic call (the dashboard-open path) leaves an exhausted source untouched; an explicit Retry still revives it', async () => {
    const seeded = readIndex(getSettings()).ingested['exhausted.md']

    requestBackfill()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['exhausted.md']).toEqual(seeded)
    expect(modelMarkers).not.toContain('exhausted')

    modelMarkers = []
    createStreamMock.mockReset()
    createStreamMock.mockImplementation(respondError('synthetic model failure', modelMarkers))
    const { completion } = await requestBackfillRun({ force: true, ...userTrigger })
    await completion
    await waitForIdle()

    const retried = readIndex(getSettings()).ingested['exhausted.md']
    expect(modelMarkers).toContain('exhausted')
    expect(retried?.attempts).toBe(1)
    expect(retried?.exhausted).toBeFalsy()
  })

  it('EX-3: a transcript that cannot be read spends no attempt, is held by automatic scans while its ctime is unchanged, and is retried after the file changes', async () => {
    const file = join(meetingsFolder, 'unreadable.md')
    await writeIndex(getSettings(), {
      ...readIndex(getSettings()),
      ingested: {}
    } as never)
    unreadablePaths.add(file)
    expect((await startBackfill(undefined, { force: true })).queued).toBe(5)
    await waitForIdle()
    const failed = readIndex(getSettings()).ingested['unreadable.md']
    expect(unreadableOpenMock).toHaveBeenCalledExactlyOnceWith(file)
    expect(failed?.error).toContain('ETIMEDOUT')
    expect(failed?.attempts).toBe(0)
    expect(failed?.retryAfter).toBeUndefined()
    expect(failed?.exhausted).toBeUndefined()
    expect(failed?.unreadable?.changedAtMs).toBe(Math.round(statSync(file).ctimeMs))

    createStreamMock.mockClear()
    expect((await startBackfill()).queued).toBe(0)
    expect(createStreamMock).not.toHaveBeenCalled()
    expect(unreadableOpenMock).toHaveBeenCalledTimes(1)

    unreadablePaths.delete(file)
    writeFileSync(file, '---\ndate: 2026-01-04\n---\nunreadable transcript body hydrated', 'utf8')
    expect((await startBackfill()).queued).toBe(1)
    await waitForIdle()
    expect(readIndex(getSettings()).ingested['unreadable.md']?.ok).toBe(true)
  })

  it('EX-3: with a foreign-key index.json, reconcile, resume, consolidation and the catch-up start no model call, write nothing under .brain, and audit ledger_unavailable once per kind', async () => {
    const s = getSettings()
    const dir = brainDir(s)
    mkdirSync(dir, { recursive: true })
    const primary = join(dir, 'index.json')
    writeFileSync(primary, foreignKeyIndexBytes())
    const beforeIndex = sha256(readFileSync(primary))
    const beforeListing = existsSync(dir) ? readdirSync(dir).sort() : []

    resumeBackfillIfPending()
    reconcileMeetingsInBackground()
    await runConsolidationIfDue()
    await catchUpIntelligenceIndexIfNeeded()
    await waitForIdle()

    expect(createStreamMock).not.toHaveBeenCalled()
    expect(sha256(readFileSync(primary))).toBe(beforeIndex)
    expect(readdirSync(dir).sort()).toEqual(beforeListing)
    expect(auditLogMock.mock.calls).toEqual(
      expect.arrayContaining([
        ['scheduler.job', { kind: 'backfill', outcome: 'deferred', deferredReason: 'ledger_unavailable' }],
        ['scheduler.job', { kind: 'intelligence-index', outcome: 'deferred', deferredReason: 'ledger_unavailable' }]
      ])
    )
    const deferred = auditLogMock.mock.calls.filter(
      (call): call is [string, { kind: string; outcome: string }] =>
        call[0] === 'scheduler.job' && call[1]?.outcome === 'deferred'
    )
    expect(deferred.filter(([, payload]) => payload.kind === 'backfill')).toHaveLength(1)
    expect(deferred.filter(([, payload]) => payload.kind === 'intelligence-index')).toHaveLength(1)
  })
})
