import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema, type BrainRead } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import {
  AGENDA_MEMORY_FILE,
  enrichAgendaWithMeetingExtraction,
  queryAgendaMemory,
  readAgendaMemory,
  recordAgendaEvents,
  resetAgendaMemoryCacheForTests
} from './agenda-memory'
import { brainDir } from './brain-root'
import { runOkfDailyOrganize } from './okf-daily-organizer'
import { retractMeeting } from './retract-meeting'
import { slugify, writeMeetingExtraction } from './store'

vi.mock('electron')

const A = '2026-06-01_100000-zephyr-review.md'
const B = '2026-06-02_100000-borealis-review.md'
const NOW = Date.parse('2026-06-10T12:00:00Z')

let folder: string
let s: Settings

const extraction = (file: string, title: string, date: string, topics: string[]) => {
  const x = MeetingExtractionSchema.parse({ title24: title, topics })
  x.source_file = file
  x.date = date
  return x
}

const event = (subject: string, date: string) => ({
  subject,
  startMs: Date.parse(`${date}T10:00:00Z`),
  endMs: Date.parse(`${date}T10:30:00Z`),
  allDay: false,
  attendees: []
})

const record = (subject: string) => readAgendaMemory(s).find((r) => r.subject === subject)

const askLines = (): string =>
  queryAgendaMemory(s, 'zephyr borealis review', { nowMs: NOW })
    .map((h) => h.line)
    .join('\n')

async function meeting(file: string, title: string, date: string, topics: string[]): Promise<void> {
  const x = extraction(file, title, date, topics)
  await writeMeetingExtraction(s, slugify(file), x)
  await enrichAgendaWithMeetingExtraction(s, x)
}

beforeEach(async () => {
  useStorageForTests()
  resetAgendaMemoryCacheForTests()
  folder = mkdtempSync(join(tmpdir(), 'agenda-retract-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: false } as Settings
  mkdirSync(brainDir(s), { recursive: true })
  await recordAgendaEvents(s, [event('Zephyr Review', '2026-06-01'), event('Borealis Review', '2026-06-02')], {
    nowMs: NOW
  })
  await meeting(A, 'Zephyr Review', '2026-06-01', ['umbrella discount'])
  await meeting(B, 'Borealis Review', '2026-06-02', ['harbor rollout'])
})

afterEach(() => {
  resetAgendaMemoryCacheForTests()
  useStorageForTests()
  rmSync(folder, { recursive: true, force: true })
})

describe('agenda memory follows meeting retraction', () => {
  it.each([
    'delete',
    'policy',
    'confidential',
    'reclassify'
  ] as const)('drops what came from the meeting and keeps the rest (%s)', async (reason) => {
    expect(askLines()).toContain('umbrella discount')
    await retractMeeting(s, A, { reason })
    expect(askLines()).not.toContain('umbrella discount')
    expect(askLines()).toContain('harbor rollout')
    // The calendar entry stays, and keeps its link so a confidential meeting remains hidden.
    expect(record('Zephyr Review')?.linkedMeetingFile).toBe(A)
  })

  it('drops covered text that can no longer be tied to a stored meeting', async () => {
    const gone = '2026-06-04_100000-juniper-review.md'
    await recordAgendaEvents(s, [event('Cobalt Review', '2026-06-03'), event('Juniper Review', '2026-06-04')], {
      nowMs: NOW
    })
    // Left by earlier versions: one with no source at all, one whose meeting was deleted back then.
    await meeting(gone, 'Juniper Review', '2026-06-04', ['orchard pricing'])
    rmSync(join(brainDir(s), 'meetings', `${slugify(gone)}.json`))
    const records = readAgendaMemory(s).map((r) =>
      r.subject === 'Cobalt Review' ? { ...r, coveredSummary: 'glacier budget' } : r
    )
    writeFileSync(join(brainDir(s), AGENDA_MEMORY_FILE), JSON.stringify({ records }))
    resetAgendaMemoryCacheForTests()

    await retractMeeting(s, A, { reason: 'delete' })
    expect(record('Cobalt Review')?.coveredSummary).toBeUndefined()
    expect(record('Juniper Review')?.coveredTopics).toBeUndefined()
    expect(record('Borealis Review')?.coveredTopics).toEqual(['harbor rollout'])
  })

  it('does not carry one meeting text over to the meeting that replaces its link', async () => {
    const later = '2026-06-01_110000-zephyr-review.md'
    await meeting(later, 'Zephyr Review', '2026-06-01', [])
    expect(record('Zephyr Review')?.linkedMeetingFile).toBe(later)
    expect(record('Zephyr Review')?.coveredTopics).toBeUndefined()
    expect(record('Zephyr Review')?.coveredSummary).toBeUndefined()
  })

  it('removes a generated second brain page a person typed into, and keeps a page of their own without blocking', async () => {
    const brain = {
      index: { schema_version: 2, ingested: {}, warnings: [], revision: 1 },
      graph: { nodes: [], edges: [] },
      people: [],
      accounts: [],
      deals: [],
      meetings: [{ source_file: A, title24: 'Zephyr Review', date: '2026-06-01', people: [], topics: [] }].map((m) => ({
        ...m,
        signals: [],
        commitments: []
      }))
    } as unknown as BrainRead
    await runOkfDailyOrganize({ brainDir: brainDir(s), brain, nowMs: NOW })
    const dir = join(brainDir(s), 'Second-Brain', 'meetings')
    const page = join(dir, readdirSync(dir).filter((n) => n !== 'index.md')[0] as string)
    appendFileSync(page, 'my own line\n')
    const mine = join(dir, 'my-note.md')
    appendFileSync(mine, '# mine\n')

    const receipt = await retractMeeting(s, A, { reason: 'delete' })
    expect(receipt.complete).toBe(true)
    expect(existsSync(page)).toBe(false)
    expect(existsSync(mine)).toBe(true)
  })

  it('reports an agenda memory it cannot read, like any other copy', async () => {
    writeFileSync(join(brainDir(s), AGENDA_MEMORY_FILE), '{ damaged')
    resetAgendaMemoryCacheForTests()
    const receipt = await retractMeeting(s, A, { reason: 'delete' })
    expect(receipt.counts.copies_unverifiable).toBe(1)
  })
})
