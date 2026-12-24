/**
 * The cleanup of old keyword guesses must never take what a person entered, including after a quit halfway through.
 * Invented companies only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { getSettings, setSettings } from '../store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'
import { extractMeetingDeterministically } from './deterministic-extraction'
import { exciseDeletedMeeting, updateIndex, ingestExtraction } from './ingest'
import { runBrainRepairs } from './brain-repairs'
import { renameEntity } from './corrections'
import { readDealDecisionsFile, writeDealDecisionsFile } from './deal-decisions'
import { writeMarks } from './human-marks'
import { resumePendingRetractions } from './retract-meeting'
import { listEntities, readAccount, readDeal } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')
const probe = vi.hoisted(() => ({ quit: false, reads: 0 }))
vi.mock('./store', async (original) => {
  const store = await original<typeof import('./store')>()
  return {
    ...store,
    // Stands for the app being closed after the removal was recorded and before anything was rewritten.
    listMeetingExtractions: (...args: Parameters<typeof store.listMeetingExtractions>) => {
      if (probe.quit) throw new Error('quit')
      return store.listMeetingExtractions(...args)
    },
    readMeetingExtraction: (...args: Parameters<typeof store.readMeetingExtraction>) => {
      probe.reads += 1
      return store.readMeetingExtraction(...args)
    }
  }
})

const FILE = '2026-11-28_140000-northwind.md'
const note = (title: string): string =>
  [
    '---',
    'type: meeting-transcript',
    'mode: "sales"',
    'date: 2026-11-28T14:00:00.000Z',
    `title: "${title}"`,
    'attendees:',
    '  - Robin Vale <robin@northwindtrading.example>',
    '---',
    '',
    '## Overview',
    'Reviewed the renewal proposal with Northwind.',
    '',
    '## Decisions',
    '- Proceed to proposal stage',
    ''
  ].join('\n')

describe('cleanup of old guesses', () => {
  let userData = ''
  let meetingsFolder = ''
  let restorePolicy = (): void => {}

  beforeEach(() => {
    restorePolicy = installSpeechReadPolicy()
    useStorageForTests()
    probe.quit = false
    userData = mkdtempSync(join(tmpdir(), 'metis-cleanup-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'metis-cleanup-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    setSettings({ meetingsFolder })
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    restorePolicy()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  /** What an older version did: the keyword guess was merged and the meeting recorded as read. */
  const storeOldFallback = async (file = FILE, title = 'Northwind renewal'): Promise<void> => {
    const path = join(meetingsFolder, file)
    writeFileSync(path, note(title), 'utf8')
    await ingestExtraction(getSettings(), extractMeetingDeterministically(note(title), path), note(title), path)
  }
  const onlyDeal = (): string => {
    const [id] = listEntities(getSettings(), 'deal')
    expect(id).toBeDefined()
    return id!
  }

  it('keeps a typed company name when the app is closed in the middle', async () => {
    const s = getSettings()
    await storeOldFallback()
    await renameEntity(s, { kind: 'account', id: 'northwindtrading', newName: 'Northwind Trading' })
    probe.quit = true
    await runBrainRepairs(s, { pauseMs: 0 })
    probe.quit = false
    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)
    expect(readAccount(s, 'northwindtrading')?.name).toBe('Northwind Trading')
  })

  it('leaves a deal with a marked outcome as it is', async () => {
    const s = getSettings()
    await storeOldFallback()
    const id = onlyDeal()
    const before = readDeal(s, id)
    await writeMarks(s, { v: 1, dealOutcomes: { [id]: { outcome: 'won', at: '2026-12-01' } }, commitmentStatus: {} })
    await runBrainRepairs(s, { pauseMs: 0 })
    expect(readDeal(s, id)).toEqual(before)
  })

  it('leaves a deal with a typed decision, and the decision, as they are', async () => {
    const s = getSettings()
    await storeOldFallback()
    const id = onlyDeal()
    const before = readDeal(s, id)
    const decisions = { [id]: { result: 'won', reason: 'Price', evidence: [FILE] } }
    await writeDealDecisionsFile(s, { v: 1, decisions })
    await runBrainRepairs(s, { pauseMs: 0 })
    expect(readDeal(s, id)).toEqual(before)
    expect((await readDealDecisionsFile(s)).decisions).toEqual(decisions)
  })

  it('reads each stored extraction once per batch', async () => {
    for (const n of [1, 2, 3]) await storeOldFallback(`2026-11-2${n}_140000-northwind.md`, `Northwind call ${n}`)
    probe.reads = 0
    await runBrainRepairs(getSettings(), { pauseMs: 0 })
    expect(probe.reads).toBe(3)
  })
})
