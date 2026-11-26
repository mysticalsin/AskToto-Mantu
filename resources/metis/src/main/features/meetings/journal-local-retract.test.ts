import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, safeStorage } from 'electron'
import type { TranscriptLine } from '@shared/transcript-line'
import { resetSecretKeyCache } from '../../secrets'
import { OWNER_A, makeTempDir, realKeys } from './__fixtures__/live-journal-fixtures'
import { localLine } from './__fixtures__/local-journal-fixtures'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { dropRetractedRecords, readJournal, type JournalRecord } from './journal-reader'
import { mergeJournalIntoDraft } from './journal-merge'
import { createLiveMeetingJournal, liveMeetingJournalId } from './live-meeting-journal'
import { formatTranscript } from './transcript-format'

vi.mock('electron')

// Audit2 A1: an on-device line removed by an echo drop must not come back through crash recovery.
const STARTED_AT = Date.parse('2026-10-21T15:00:00.000Z')
const FRAME = '7:3'
const mockGetPath = app.getPath as ReturnType<typeof vi.fn>

let temp: ReturnType<typeof makeTempDir>
let userData: string

beforeEach(() => {
  temp = makeTempDir('metis-journal-retract-')
  userData = join(temp.path, 'userData')
  mkdirSync(userData, { recursive: true })
  mockGetPath.mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
  resetSecretKeyCache()
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
})
afterEach(() => {
  resetSecretKeyCache()
  temp.remove()
  vi.clearAllMocks()
})

const journal = () =>
  createLiveMeetingJournal({
    userDataPath: () => userData,
    enabled: () => true,
    bindingOf: (startedAt) => (startedAt === STARTED_AT ? { frameOwner: FRAME, ownerKey: OWNER_A } : null),
    authGeneration: () => 1,
    keys: realKeys,
    audit: () => undefined
  })
const entry = (index: number) => ({
  startedAt: STARTED_AT,
  frameOwner: FRAME,
  utteranceId: `local:${STARTED_AT + index * 5_000}`,
  line: localLine(STARTED_AT, index)
})
const draft = (lines: TranscriptLine[]): string =>
  buildDraftTranscriptDocument(
    { title: 'Planning', mode: 'meeting', startedAt: STARTED_AT, lines, recap: '' } as never,
    STARTED_AT,
    'Planning',
    formatTranscript(lines)
  )
const read = async () =>
  readJournal(
    { userDataPath: () => userData, keys: realKeys, readsAllowed: () => true },
    liveMeetingJournalId(STARTED_AT, OWNER_A)
  )

describe('a retracted on-device line in crash recovery', () => {
  it('journal A, B, retract B: a plain draft ending at A has nothing to add', async () => {
    const live = journal()
    expect(await live.appendLocal(entry(1))).toEqual({ status: 'durable', duplicate: false })
    expect(await live.appendLocal(entry(2))).toEqual({ status: 'durable', duplicate: false })
    expect(await live.retractLocal(entry(2))).toEqual({ status: 'durable', duplicate: false })
    await live.dispose()
    const result = await read()
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.records.map((record) => record.line.text)).toEqual([localLine(STARTED_AT, 1).text])
    expect(await mergeJournalIntoDraft(draft([localLine(STARTED_AT, 1)]), STARTED_AT, result.records)).toEqual({
      status: 'nothing-to-add'
    })
  })

  it('without the retraction the same draft would take B back (the test is not vacuous)', async () => {
    const live = journal()
    await live.appendLocal(entry(1))
    await live.appendLocal(entry(2))
    await live.dispose()
    const result = await read()
    if (result.status !== 'ok') throw new Error('journal unreadable')
    expect(await mergeJournalIntoDraft(draft([localLine(STARTED_AT, 1)]), STARTED_AT, result.records)).toMatchObject({
      status: 'merged',
      added: 1
    })
  })

  it('journal-only recovery sees only the lines that were not retracted', async () => {
    const live = journal()
    for (const index of [1, 2, 3]) await live.appendLocal(entry(index))
    await live.retractLocal(entry(2))
    await live.dispose()
    const result = await read()
    if (result.status !== 'ok') throw new Error('journal unreadable')
    expect(result.records.map((record) => record.line.text)).toEqual([
      localLine(STARTED_AT, 1).text,
      localLine(STARTED_AT, 3).text
    ])
  })

  it('a line re-recorded after its retraction survives, and a tombstone never matches a cloud line', () => {
    const a = localLine(STARTED_AT, 1)
    const key = `local:${a.t}:${a.speaker}:${a.text}`
    const records: JournalRecord[] = [
      { revision: 1, identityKey: key, line: a },
      { revision: 2, identityKey: key, line: a, retract: true },
      { revision: 3, identityKey: key, line: a },
      { revision: 4, identityKey: 'cloud:x', line: a, retract: true }
    ]
    expect(dropRetractedRecords(records).map((record) => record.revision)).toEqual([3])
  })
})
