import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptRevision } from '@shared/contracts/speech/transcript-revision'
import type { Settings } from '@shared/ipc'
import type { ReceiptJournalPort, SaveReceiptRecord } from '../../infra/storage/transcript-receipt-journal'
import type { FileClass } from '../../infra/storage/gateway'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => paths.userData } }))
vi.mock('../../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))
const ingest = vi.hoisted(() => ({ enqueueIngest: vi.fn(async () => undefined) }))
vi.mock('../../brain/ingest', () => ingest)
const graph = vi.hoisted(() => ({ scheduleRebuild: vi.fn(async () => undefined) }))
vi.mock('../../graphify', () => graph)

let root: string
const STARTED_AT = 1_700_000_000_000
const TEST_SPEECH_LIMITS = {
  maxFieldBytes: 64 * 1024,
  maxPayloadBytes: 1024 * 1024,
  maxRecordBytes: 64 * 1024,
  maxRecords: 100,
  maxWords: 10_000
}

function savedDocument(date = new Date(STARTED_AT).toISOString(), revision?: number): string {
  return [
    '---',
    'type: meeting-transcript',
    `date: ${date}`,
    ...(revision === undefined ? [] : [`transcriptRevision: ${revision}`, 'revisionSchema: 1']),
    '---',
    '# Planning',
    ''
  ].join('\n')
}

function journalRecord(folder: string, overrides: Partial<SaveReceiptRecord> = {}): SaveReceiptRecord {
  return {
    receiptId: 'receipt-direct',
    ownerKey: `3:${STARTED_AT}`,
    authGeneration: 3,
    meetingStartedAt: STARTED_AT,
    payloadSha256: 'f'.repeat(64),
    revision: 0,
    stages: {
      draftSealed: false,
      savedWritten: true,
      brainIngestQueued: false,
      draftsUnlinked: false,
      receiptsDeleted: false
    },
    completed: [],
    savedBasename: '2023-11-14_221320-planning.md',
    folderIdSha256: createHash('sha256').update(resolve(folder)).digest('hex'),
    updatedAt: 1,
    ...overrides
  }
}

function allResumableStagesComplete(folder: string, revision: number): SaveReceiptRecord {
  return journalRecord(folder, {
    revision,
    completed: ['draft-cleanup', 'rebuild', 'ingest'],
    stages: {
      draftSealed: true,
      savedWritten: true,
      brainIngestQueued: true,
      draftsUnlinked: true,
      receiptsDeleted: false
    }
  })
}

function memoryJournal(initial: SaveReceiptRecord): { journal: ReceiptJournalPort; records(): SaveReceiptRecord[] } {
  let records = [initial]
  return {
    journal: {
      load: vi.fn(async () => ({ ok: true as const, records })),
      put: vi.fn(async (next) => {
        records = records.map((record) => (record.receiptId === next.receiptId ? next : record))
      }),
      remove: vi.fn(async (receiptId) => {
        records = records.filter((record) => record.receiptId !== receiptId)
      })
    },
    records: () => records
  }
}

const classified = (name: string, fileClass: FileClass): Map<string, FileClass> => new Map([[name, fileClass]])
const version = { mtimeMs: 1, ctimeMs: 1, size: 128 }

beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(join(tmpdir(), 'metis-main-receipts-'))
  paths.userData = join(root, 'userData')
  const speech = await import('./meeting-speech')
  speech.configureMeetingSpeechLimits(TEST_SPEECH_LIMITS)
  ingest.enqueueIngest.mockClear()
  graph.scheduleRebuild.mockClear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

const save = (durablePath: string, settings: Settings) => async (receipt: any) => {
  receipt.normalizedStartedAt = STARTED_AT
  receipt.settings = settings
  receipt.durablePath = durablePath
  for (const stage of ['summary-credit', 'time-saved-credit', 'draft-cleanup', 'audit']) receipt.completed.add(stage)
  return durablePath
}

describe('main transcript save receipts', () => {
  it('journals under userData by basename, and launch recovery resumes rebuild and ingest', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const read = vi.spyOn(storage.storageAt(folder), 'read')
    const saved = join(folder, '2023-11-14_221320-planning.md')
    await writeFile(saved, savedDocument())
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const { createMainTranscriptSaveReceipts } = await import('./main-save-receipts')
    const store = createMainTranscriptSaveReceipts()
    await store.run(`3:${'d'.repeat(64)}`, { startedAt: 1_700_000_000_000, authGeneration: 3 }, save(saved, settings))
    await store.journalIdle()
    const text = await readFile(join(paths.userData, 'transcript-receipts', 'receipts.v1.json'), 'utf8')
    expect(JSON.parse(text).records).toEqual([
      expect.objectContaining({ savedBasename: '2023-11-14_221320-planning.md', revision: 0 })
    ])
    expect(text).not.toContain(root)

    const { recoverOrphanDrafts } = await import('./draft-recovery')
    await recoverOrphanDrafts(settings)
    expect(graph.scheduleRebuild).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledWith('2023-11-14_221320-planning.md', { maxBytes: TEST_SPEECH_LIMITS.maxPayloadBytes })
    // No recorded policy yet, so the current settings' consolidation policy applies.
    expect(ingest.enqueueIngest).toHaveBeenCalledWith(saved, { deferred: true })
    const after = await readFile(join(paths.userData, 'transcript-receipts', 'receipts.v1.json'), 'utf8')
    expect(JSON.parse(after)).toEqual({ schema: 'metis.save-receipts.v1', records: [] })
  })

  it('keeps a receipt without effects when the same basename now belongs to another meeting date', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const saved = join(folder, '2023-11-14_221320-planning.md')
    await writeFile(saved, savedDocument())
    const originalBytes = await readFile(saved)
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const { createMainTranscriptSaveReceipts } = await import('./main-save-receipts')
    const store = createMainTranscriptSaveReceipts()
    await store.run(`3:${'d'.repeat(64)}`, { startedAt: STARTED_AT, authGeneration: 3 }, save(saved, settings))
    await store.journalIdle()

    const replacement = savedDocument(new Date(STARTED_AT + 1_000).toISOString())
    await writeFile(saved, replacement)
    const replacementBytes = await readFile(saved)
    const { recoverOrphanDrafts } = await import('./draft-recovery')
    await recoverOrphanDrafts(settings)

    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
    expect(await readFile(saved)).toEqual(replacementBytes)
    const journal = JSON.parse(await readFile(join(paths.userData, 'transcript-receipts', 'receipts.v1.json'), 'utf8'))
    expect(journal.records).toHaveLength(1)
    expect(journal.records[0]).toMatchObject({ savedBasename: '2023-11-14_221320-planning.md', revision: 0 })

    await writeFile(saved, originalBytes)
    await recoverOrphanDrafts(settings)
    expect(graph.scheduleRebuild).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    await recoverOrphanDrafts(settings)
    expect(graph.scheduleRebuild).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    const afterRecovery = JSON.parse(
      await readFile(join(paths.userData, 'transcript-receipts', 'receipts.v1.json'), 'utf8')
    )
    expect(afterRecovery).toEqual({ schema: 'metis.save-receipts.v1', records: [] })
  })

  it('preserves the pending receipt and real autosave draft when the saved raw type is malformed', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const { stamp } = await import('./transcript-document-format')
    const stampPart = stamp(STARTED_AT)
    const name = stampPart + '-planning.md'
    const saved = join(folder, name)
    const original = savedDocument()
    const originalBytes = Buffer.from(original)
    await writeFile(saved, original)
    const { buildDraftTranscriptDocument } = await import('./draft-transcript-document')
    const draft = buildDraftTranscriptDocument(
      { title: 'Planning', mode: 'meeting', startedAt: STARTED_AT, lines: [], recap: '' } as never,
      STARTED_AT,
      'Planning',
      ''
    )
    const draftPath = join(folder, '.autosave-draft-' + stampPart + '-000.md')
    await writeFile(draftPath, draft)
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const receiptPath = join(paths.userData, 'transcript-receipts', 'receipts.v1.json')
    const { createReceiptJournal } = await import('../../infra/storage/transcript-receipt-journal')
    await createReceiptJournal(receiptPath).put(journalRecord(folder, { savedBasename: name }))
    const receiptBytes = await readFile(receiptPath)
    const { createMainTranscriptSaveReceipts } = await import('./main-save-receipts')
    createMainTranscriptSaveReceipts()
    const { recoverOrphanDrafts } = await import('./draft-recovery')

    const malformed = original.replace('type: meeting-transcript', 'type: [meeting-transcript]')
    await writeFile(saved, malformed)
    const malformedBytes = await readFile(saved)
    const draftBytes = await readFile(draftPath)
    expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 0 })

    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
    expect(await readFile(saved)).toEqual(malformedBytes)
    expect(await readFile(draftPath)).toEqual(draftBytes)
    expect(await readFile(receiptPath)).toEqual(receiptBytes)
    expect(JSON.parse(receiptBytes.toString('utf8')).records[0]).toMatchObject({
      completed: [],
      stages: { draftSealed: false, savedWritten: true, brainIngestQueued: false, draftsUnlinked: false }
    })

    await writeFile(saved, originalBytes)
    expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 0 })
    expect(graph.scheduleRebuild).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledWith(saved, { deferred: true })
    await expect(readFile(draftPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.parse(await readFile(receiptPath, 'utf8'))).toEqual({ schema: 'metis.save-receipts.v1', records: [] })

    await recoverOrphanDrafts(settings)
    expect(graph.scheduleRebuild).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
  })

  it('keeps a receipt without effects when the same meeting file has a different transcript revision', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const saved = join(folder, '2023-11-14_221320-planning.md')
    const revision: TranscriptRevision = {
      schema: 'metis.transcript-revision.v1',
      meetingStartedAt: STARTED_AT,
      revision: 2,
      finalized: false,
      languages: [],
      segments: []
    }
    const binding = await import('./transcript-checkpoint-binding')
    const unbind = binding.bindTranscriptCheckpointStore({
      checkpoint: async () => ({ ok: true, revision: revision.revision }),
      snapshot: (meetingStartedAt) => (meetingStartedAt === STARTED_AT ? revision : null)
    })
    try {
      await writeFile(saved, savedDocument(new Date(STARTED_AT).toISOString(), 2))
      const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
      const { createMainTranscriptSaveReceipts } = await import('./main-save-receipts')
      const store = createMainTranscriptSaveReceipts()
      await store.run(`3:${'d'.repeat(64)}`, { startedAt: STARTED_AT, authGeneration: 3 }, save(saved, settings))
      await store.journalIdle()

      const replacement = savedDocument(new Date(STARTED_AT).toISOString(), 1)
      await writeFile(saved, replacement)
      const replacementBytes = await readFile(saved)
      const { recoverOrphanDrafts } = await import('./draft-recovery')
      await recoverOrphanDrafts(settings)

      expect(graph.scheduleRebuild).not.toHaveBeenCalled()
      expect(ingest.enqueueIngest).not.toHaveBeenCalled()
      expect(await readFile(saved)).toEqual(replacementBytes)
      const journal = JSON.parse(
        await readFile(join(paths.userData, 'transcript-receipts', 'receipts.v1.json'), 'utf8')
      )
      expect(journal.records).toHaveLength(1)
      expect(journal.records[0]).toMatchObject({ savedBasename: '2023-11-14_221320-planning.md', revision: 2 })
    } finally {
      unbind()
    }
  })

  it.each([
    ['meeting date', 2, savedDocument(new Date(STARTED_AT + 1_000).toISOString(), 2)],
    ['transcript revision', 2, savedDocument(new Date(STARTED_AT).toISOString(), 1)]
  ] as const)('revalidates an all-complete receipt when the saved %s changed', async (_label, revision, replacement) => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const saved = join(folder, name)
    const original = savedDocument(new Date(STARTED_AT).toISOString(), revision)
    await writeFile(saved, original)
    const originalBytes = await readFile(saved)
    const gateway = storage.storageAt(folder)
    const read = vi.spyOn(gateway, 'read')
    const state = memoryJournal(allResumableStagesComplete(folder, revision))
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    await writeFile(saved, replacement)
    const replacementBytes = await readFile(saved)
    const refused = await resumeMainJournaledSaves(state.journal, settings)

    expect(refused).toEqual({ finished: 0, kept: 1, dropped: 0, abandoned: 0 })
    expect(state.records()).toHaveLength(1)
    expect(state.records()[0].completed).toEqual(['draft-cleanup', 'rebuild', 'ingest'])
    expect(state.journal.remove).not.toHaveBeenCalled()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
    expect(await readFile(saved)).toEqual(replacementBytes)
    expect(read).toHaveBeenCalledWith(name, { maxBytes: TEST_SPEECH_LIMITS.maxPayloadBytes })

    await writeFile(saved, originalBytes)
    const restored = await resumeMainJournaledSaves(state.journal, settings)
    expect(restored).toEqual({ finished: 1, kept: 0, dropped: 0, abandoned: 4 })
    expect(state.records()).toEqual([])
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(2)

    expect(await resumeMainJournaledSaves(state.journal, settings)).toEqual({
      finished: 0,
      kept: 0,
      dropped: 0,
      abandoned: 0
    })
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps an all-complete receipt when raw checkpoint identity values are bracketed', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const saved = join(folder, name)
    const original = savedDocument(new Date(STARTED_AT).toISOString(), 2)
    await writeFile(saved, original)
    const originalBytes = await readFile(saved)
    const malformed = original
      .replace('transcriptRevision: 2', 'transcriptRevision: [2]')
      .replace('revisionSchema: 1', 'revisionSchema: [1]')
    await writeFile(saved, malformed)
    const malformedBytes = await readFile(saved)
    const gateway = storage.storageAt(folder)
    const read = vi.spyOn(gateway, 'read')
    const state = memoryJournal(allResumableStagesComplete(folder, 2))
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const refused = await resumeMainJournaledSaves(state.journal, settings)
    expect(refused).toEqual({ finished: 0, kept: 1, dropped: 0, abandoned: 0 })
    expect(state.records()).toHaveLength(1)
    expect(state.records()[0].completed).toEqual(['draft-cleanup', 'rebuild', 'ingest'])
    expect(state.journal.remove).not.toHaveBeenCalled()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
    expect(await readFile(saved)).toEqual(malformedBytes)
    expect(read).toHaveBeenCalledOnce()

    await writeFile(saved, originalBytes)
    const restored = await resumeMainJournaledSaves(state.journal, settings)
    expect(restored).toEqual({ finished: 1, kept: 0, dropped: 0, abandoned: 4 })
    expect(state.records()).toEqual([])
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(2)
    expect(await resumeMainJournaledSaves(state.journal, settings)).toEqual({
      finished: 0,
      kept: 0,
      dropped: 0,
      abandoned: 0
    })
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('revalidates after a pending last ingest and retries from the persisted completion marker', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const saved = join(folder, name)
    const original = savedDocument(new Date(STARTED_AT).toISOString(), 2)
    await writeFile(saved, original)
    const originalBytes = await readFile(saved)
    const gateway = storage.storageAt(folder)
    const read = vi.spyOn(gateway, 'read')
    const state = memoryJournal(
      journalRecord(folder, {
        revision: 2,
        deferredIngest: false,
        completed: ['draft-cleanup', 'rebuild'],
        stages: {
          draftSealed: true,
          savedWritten: true,
          brainIngestQueued: false,
          draftsUnlinked: true,
          receiptsDeleted: false
        }
      })
    )
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')
    let releaseIngest!: () => void
    let ingestStarted!: () => void
    const started = new Promise<void>((resolve) => (ingestStarted = resolve))
    const ingestGate = new Promise<void>((resolve) => (releaseIngest = resolve))
    ingest.enqueueIngest.mockImplementationOnce(async () => {
      ingestStarted()
      await ingestGate
    })

    const running = resumeMainJournaledSaves(state.journal, settings)
    await started
    const replacement = savedDocument(new Date(STARTED_AT + 1_000).toISOString(), 2)
    await writeFile(saved, replacement)
    const replacementBytes = await readFile(saved)
    releaseIngest()
    const refused = await running

    expect(refused).toEqual({ finished: 0, kept: 1, dropped: 0, abandoned: 0 })
    expect(state.records()).toHaveLength(1)
    expect(state.records()[0].completed).toEqual(['draft-cleanup', 'rebuild', 'ingest'])
    expect(state.records()[0].stages.brainIngestQueued).toBe(true)
    expect(state.journal.remove).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(await readFile(saved)).toEqual(replacementBytes)
    expect(read).toHaveBeenCalledTimes(2)

    await writeFile(saved, originalBytes)
    const restored = await resumeMainJournaledSaves(state.journal, settings)
    expect(restored).toEqual({ finished: 1, kept: 0, dropped: 0, abandoned: 4 })
    expect(state.records()).toEqual([])
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(3)

    expect(await resumeMainJournaledSaves(state.journal, settings)).toEqual({
      finished: 0,
      kept: 0,
      dropped: 0,
      abandoned: 0
    })
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('keeps the completed ingest marker when raw identity becomes malformed during the last ingest', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const saved = join(folder, name)
    const original = savedDocument(new Date(STARTED_AT).toISOString(), 2)
    await writeFile(saved, original)
    const originalBytes = await readFile(saved)
    const gateway = storage.storageAt(folder)
    const read = vi.spyOn(gateway, 'read')
    const state = memoryJournal(
      journalRecord(folder, {
        revision: 2,
        deferredIngest: false,
        completed: ['draft-cleanup', 'rebuild'],
        stages: {
          draftSealed: true,
          savedWritten: true,
          brainIngestQueued: false,
          draftsUnlinked: true,
          receiptsDeleted: false
        }
      })
    )
    const settings = { meetingsFolder: folder, brainConsolidation: { enabled: true } } as Settings
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')
    let releaseIngest!: () => void
    let ingestStarted!: () => void
    const started = new Promise<void>((resolve) => (ingestStarted = resolve))
    const ingestGate = new Promise<void>((resolve) => (releaseIngest = resolve))
    ingest.enqueueIngest.mockImplementationOnce(async () => {
      ingestStarted()
      await ingestGate
    })

    const running = resumeMainJournaledSaves(state.journal, settings)
    await started
    const malformed = original.replace('type: meeting-transcript', 'type: [meeting-transcript]')
    await writeFile(saved, malformed)
    const malformedBytes = await readFile(saved)
    releaseIngest()
    const refused = await running

    expect(refused).toEqual({ finished: 0, kept: 1, dropped: 0, abandoned: 0 })
    expect(state.records()).toHaveLength(1)
    expect(state.records()[0].completed).toEqual(['draft-cleanup', 'rebuild', 'ingest'])
    expect(state.records()[0].stages.brainIngestQueued).toBe(true)
    expect(state.journal.remove).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(await readFile(saved)).toEqual(malformedBytes)
    expect(read).toHaveBeenCalledTimes(2)

    await writeFile(saved, originalBytes)
    const restored = await resumeMainJournaledSaves(state.journal, settings)
    expect(restored).toEqual({ finished: 1, kept: 0, dropped: 0, abandoned: 4 })
    expect(state.records()).toEqual([])
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(3)
    expect(await resumeMainJournaledSaves(state.journal, settings)).toEqual({
      finished: 0,
      kept: 0,
      dropped: 0,
      abandoned: 0
    })
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(ingest.enqueueIngest).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('does not journal a save outside the meetings folder', async () => {
    const settings = { meetingsFolder: join(root, 'meetings') } as Settings
    const { createMainTranscriptSaveReceipts } = await import('./main-save-receipts')
    const store = createMainTranscriptSaveReceipts()
    const outside = save(join(root, 'elsewhere.md'), settings)
    await store.run(`3:${'e'.repeat(64)}`, { startedAt: 5, authGeneration: 3 }, outside)
    await store.journalIdle()
    await expect(readFile(join(paths.userData, 'transcript-receipts', 'receipts.v1.json'), 'utf8')).rejects.toThrow()
  })

  it.each([
    ['a symlink entry', { status: 'ok', version, isSymlink: true, isRegular: true }],
    ['a nonregular entry', { status: 'ok', version, isSymlink: false, isRegular: false }],
    ['a dataless entry', { status: 'dataless', version }],
    ['an unknown-presence entry', { status: 'unknown', version }],
    ['a timed-out classification', { status: 'timeout' }],
    ['an unavailable classification', { status: 'unavailable', code: 'TEST_UNAVAILABLE' }]
  ] as const)('keeps the receipt without reading %s', async (_label, fileClass) => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    vi.spyOn(gateway, 'classify').mockResolvedValue(classified(name, fileClass as FileClass))
    const read = vi.spyOn(gateway, 'read')
    const state = memoryJournal(journalRecord(folder))
    const settings = { meetingsFolder: folder } as Settings
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(read).not.toHaveBeenCalled()
    expect(state.records()).toHaveLength(1)
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
  })

  it.each([
    ['an unavailable read', { status: 'unavailable', code: 'TEST_READ_UNAVAILABLE' }],
    ['a timed-out read', { status: 'timeout' }],
    ['a dataless read', { status: 'dataless', version }],
    ['an unknown-presence read', { status: 'unknown', version }]
  ] as const)('keeps %s from being treated as a deletion', async (_label, readResult) => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    vi.spyOn(gateway, 'classify').mockResolvedValue(
      classified(name, { status: 'ok', version, isSymlink: false, isRegular: true })
    )
    vi.spyOn(gateway, 'read').mockResolvedValue(readResult as Awaited<ReturnType<typeof gateway.read>>)
    const state = memoryJournal(journalRecord(folder))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(state.records()).toHaveLength(1)
    expect(state.journal.remove).not.toHaveBeenCalled()
  })

  it('keeps a receipt when the bounded read rejects an oversized file', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    vi.spyOn(gateway, 'classify').mockResolvedValue(
      classified(name, { status: 'ok', version, isSymlink: false, isRegular: true })
    )
    vi.spyOn(gateway, 'read').mockResolvedValue({ status: 'unavailable', code: 'SIZE_LIMIT' })
    const state = memoryJournal(journalRecord(folder))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(state.journal.remove).not.toHaveBeenCalled()
  })

  it('drops a receipt only when the bounded read authoritatively reports missing', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    vi.spyOn(gateway, 'classify').mockResolvedValue(
      classified(name, { status: 'ok', version, isSymlink: false, isRegular: true })
    )
    vi.spyOn(gateway, 'read').mockResolvedValue({ status: 'missing' })
    const state = memoryJournal(journalRecord(folder))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 0, dropped: 1 })
    expect(state.journal.remove).toHaveBeenCalledOnce()
    expect(graph.scheduleRebuild).not.toHaveBeenCalled()
    expect(ingest.enqueueIngest).not.toHaveBeenCalled()
  })

  it('keeps an unreadable encrypted envelope instead of running restart effects', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    vi.spyOn(gateway, 'classify').mockResolvedValue(
      classified(name, { status: 'ok', version, isSymlink: false, isRegular: true })
    )
    vi.spyOn(gateway, 'read').mockResolvedValue({ status: 'ok', version, bytes: Buffer.from('synthetic-envelope') })
    const transcripts = await import('../../transcripts')
    const decode = vi
      .spyOn(transcripts, 'decodeSavedMeetingAsync')
      .mockResolvedValue({ ok: false, reason: 'synthetic unreadable envelope' })
    const state = memoryJournal(journalRecord(folder))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(decode).toHaveBeenCalledWith(expect.any(Buffer), false, join(folder, name))
    expect(state.journal.remove).not.toHaveBeenCalled()
  })

  it('keeps unknown checkpoint schemas and folder identity mismatches pending', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    await writeFile(
      join(folder, name),
      savedDocument().replace(
        'type: meeting-transcript',
        'type: meeting-transcript\ntranscriptRevision: 1\nrevisionSchema: 2'
      )
    )
    const state = memoryJournal(journalRecord(folder, { revision: 1 }))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')
    const unknownSchema = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(unknownSchema).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(state.journal.remove).not.toHaveBeenCalled()

    const classify = vi.spyOn(gateway, 'classify')
    const otherFolder = memoryJournal(journalRecord(folder, { folderIdSha256: 'c'.repeat(64) }))
    const mismatch = await resumeMainJournaledSaves(otherFolder.journal, { meetingsFolder: folder } as Settings)
    expect(mismatch).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(classify).not.toHaveBeenCalled()
    expect(otherFolder.journal.remove).not.toHaveBeenCalled()
  })

  it('treats confirmed missing identity as a dropped receipt', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const state = memoryJournal(journalRecord(folder))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 0, dropped: 1 })
    expect(state.journal.remove).toHaveBeenCalledOnce()
  })

  it('does not read saved identity without an explicit trusted byte budget', async () => {
    const storage = await import('../../infra/storage/meetings-storage')
    storage.useStorageForTests()
    const speech = await import('./meeting-speech')
    speech.configureMeetingSpeechLimits(undefined)
    const folder = join(root, 'meetings')
    await mkdir(folder)
    const name = '2023-11-14_221320-planning.md'
    const gateway = storage.storageAt(folder)
    vi.spyOn(gateway, 'classify').mockResolvedValue(
      classified(name, { status: 'ok', version, isSymlink: false, isRegular: true })
    )
    const read = vi.spyOn(gateway, 'read')
    const state = memoryJournal(journalRecord(folder))
    const { resumeMainJournaledSaves } = await import('./main-save-receipts')

    const outcome = await resumeMainJournaledSaves(state.journal, { meetingsFolder: folder } as Settings)
    expect(outcome).toMatchObject({ finished: 0, kept: 1, dropped: 0 })
    expect(read).not.toHaveBeenCalled()
    expect(state.journal.remove).not.toHaveBeenCalled()
  })
})
