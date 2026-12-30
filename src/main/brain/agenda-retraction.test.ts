import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrainIndexSchema, MeetingExtractionSchema, type BrainRead } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import {
  AGENDA_MEMORY_FILE,
  enrichAgendaWithMeetingExtraction,
  queryAgendaMemory,
  readAgendaMemory,
  recordAgendaEvents,
  resetAgendaMemoryCacheForTests,
  syncAgendaMemoryIfDue
} from './agenda-memory'
import { agendaEventId } from './agenda-match'
import { brainDir } from './brain-root'
import { runOkfDailyOrganize } from './okf-daily-organizer'
import { retractMeeting } from './retract-meeting'
import { removeMeetingExtraction, slugify, writeIndex, writeMeetingExtraction } from './store'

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

/** A look at the calendar that found this event and nothing else. */
const only = (held: ReturnType<typeof event>) => ({ events: [held], since: 0, until: NOW })

const record = (subject: string) => readAgendaMemory(s).find((r) => r.subject === subject)

const storedText = (): string => readFileSync(join(brainDir(s), AGENDA_MEMORY_FILE), 'utf8')

const askLines = (): string =>
  queryAgendaMemory(s, 'zephyr borealis review', { nowMs: NOW })
    .map((h) => h.line)
    .join('\n')

/** A meeting booked as the calendar event of that title and day. */
async function meeting(file: string, title: string, date: string, topics: string[], kind = 'client'): Promise<void> {
  const x = extraction(file, title, date, topics)
  if (kind === 'recruiting') x.call_type = { ...x.call_type, category: 'recruiting' } as typeof x.call_type
  await writeMeetingExtraction(s, slugify(file), x)
  await enrichAgendaWithMeetingExtraction(s, x, { event: agendaEventId(event(title, date)) })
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
    // The calendar entry stays, unless the meeting is confidential. The name goes with the meeting's own file.
    expect(!!record('Zephyr Review')).toBe(reason !== 'confidential')
    const fileStays = reason === 'confidential' || reason === 'reclassify'
    expect(storedText().includes('zephyr-review')).toBe(fileStays)
    expect(readAgendaMemory(s, { confidential: new Set([A]) }).map((r) => r.subject)).toEqual(['Borealis Review'])
    // A confidential meeting is deleted, by the person or by the automatic clean-up: its event stays hidden.
    await retractMeeting(s, A, { reason: 'delete' })
    expect(!!record('Zephyr Review')).toBe(reason !== 'confidential')
  })

  it('follows the files at every look at the calendar, whoever set or took off the mark', async () => {
    const held = event('Juniper Review', '2026-06-04')
    // Its name holds the clock of another time zone: only what the file says leads to the event.
    const file = '2026-06-05_030000-juniper.md'
    const save = (confidential: boolean): void =>
      writeFileSync(
        join(folder, file),
        `---\ntype: meeting-transcript\ndate: ${new Date(held.startMs).toISOString()}\nconfidential: ${confidential}\n---\n`
      )
    const shownAfterALook = async (): Promise<boolean> => {
      await syncAgendaMemoryIfDue(s, async () => only(held), { force: true, nowMs: NOW })
      return readAgendaMemory(s).some((r) => r.subject === held.subject)
    }
    save(false)
    expect(await shownAfterALook()).toBe(true)
    // Marked by an earlier version, which leaves no note.
    save(true)
    expect(await shownAfterALook()).toBe(false)
    // That version, on another computer, writes the calendar memory back without the notes.
    const path = join(brainDir(s), AGENDA_MEMORY_FILE)
    const { confidential: notes, ...rest } = JSON.parse(readFileSync(path, 'utf8'))
    expect(notes).toHaveLength(1)
    writeFileSync(path, JSON.stringify(rest))
    expect(record(held.subject)).toBeTruthy()
    expect(await shownAfterALook()).toBe(false)
    // Taken off outside Métis, then set again there and the file deleted.
    save(false)
    expect(await shownAfterALook()).toBe(true)
    save(true)
    expect(await shownAfterALook()).toBe(false)
    rmSync(join(folder, file))
    expect(await shownAfterALook()).toBe(false)
    expect(readAgendaMemory(s)).toHaveLength(2)
  })

  it('asks a confidential meeting once, and one from before the oldest event kept never', async () => {
    const reads: string[] = []
    useStorageForTests({
      fs: {
        readdir: (path) => readdir(path),
        readFile: (path) => {
          reads.push(basename(path))
          return readFile(path)
        },
        realpath: (path) => realpath(path),
        stat: (path) => stat(path),
        lstat: async (path) => ({ isSymbolicLink: (await lstat(path)).isSymbolicLink() })
      }
    })
    const [old, recent] = ['2025-06-04_100000-old.md', '2026-06-04_100000-juniper.md']
    for (const file of [old, recent])
      writeFileSync(
        join(folder, file),
        `---\ntype: meeting-transcript\ndate: ${file.slice(0, 10)}T10:00:00.000Z\nconfidential: true\n---\n`
      )
    const look = () =>
      syncAgendaMemoryIfDue(s, async () => only(event('Juniper Review', '2026-06-04')), { force: true, nowMs: NOW })
    await look()
    expect(record('Juniper Review')).toBeUndefined()
    expect(JSON.parse(storedText()).confidential).toHaveLength(1)
    reads.length = 0
    await look()
    expect(reads.filter((file) => file === old || file === recent)).toEqual([])
    expect(record('Juniper Review')).toBeUndefined()
  })

  it('goes by what the file of a meeting says when it is flagged later', async () => {
    const held = event('Juniper Review', '2026-06-04')
    await recordAgendaEvents(s, [held], { nowMs: NOW })
    const save = (file: string, confidential: boolean): void =>
      writeFileSync(
        join(folder, file),
        `---\ntype: meeting-transcript\ndate: ${new Date(held.startMs).toISOString()}\nconfidential: ${confidential}\n---\n`
      )
    // The name of this one holds the clock of another time zone.
    const file = '2026-06-05_030000-juniper.md'
    save(file, true)
    // The flag of this one was taken off again before its turn came.
    save(B, false)
    for (const name of [file, B]) await retractMeeting(s, name, { reason: 'confidential' })
    expect(readAgendaMemory(s).map((r) => r.subject)).toEqual(['Borealis Review', 'Zephyr Review'])
  })

  it('takes the name of a meeting that is gone, and leaves that of a confidential one', async () => {
    const row = { at: 1, ok: true, skipped: 'confidential' as const }
    await writeIndex(s, BrainIndexSchema.parse({ ingested: { [A]: row } }))
    // Both were taken out before: A is confidential, B was deleted by a version that left its name here.
    for (const file of [A, B]) removeMeetingExtraction(s, slugify(file))
    await retractMeeting(s, '2026-06-05_100000-other.md', { reason: 'delete' })
    expect(storedText()).toContain('zephyr-review')
    expect(storedText()).not.toContain('borealis-review')
    expect(askLines()).not.toMatch(/umbrella|harbor/)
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

  it.each([
    'client',
    'recruiting'
  ])('shows the words of no recording while two were booked as one event (%s)', async (kind) => {
    const later = '2026-06-01_110000-zephyr-review.md'
    await meeting(later, 'Zephyr Review', '2026-06-01', ['quartz budget'], kind)
    expect(askLines()).not.toMatch(/umbrella|quartz/)
    expect(record('Zephyr Review')?.linkedMeetingFile).toBeUndefined()
    for (const file of [A, later])
      expect(readAgendaMemory(s, { confidential: new Set([file]) }).map((r) => r.subject)).toEqual(['Borealis Review'])
    // The later one is deleted: read again, the first is the only one.
    await retractMeeting(s, later, { reason: 'delete' })
    removeMeetingExtraction(s, slugify(later))
    await meeting(A, 'Zephyr Review', '2026-06-01', ['umbrella discount'])
    expect(record('Zephyr Review')?.linkedMeetingFile).toBe(A)
    expect(askLines()).toContain('umbrella discount')
  })

  it('counts a recording that was left out, whichever of the two is read first', async () => {
    const later = '2026-06-01_110000-zephyr-review.md'
    const row = { at: 1, ok: true, skipped: 'personal' as const }
    await writeIndex(s, BrainIndexSchema.parse({ ingested: { [later]: row } }))
    const x = { ...MeetingExtractionSchema.parse({ retention_skipped: 'personal' }), source_file: later }
    await enrichAgendaWithMeetingExtraction(s, x, { event: agendaEventId(event('Zephyr Review', '2026-06-01')) })
    expect(askLines()).not.toContain('umbrella')
    await meeting(A, 'Zephyr Review', '2026-06-01', ['umbrella discount'])
    expect(askLines()).not.toContain('umbrella')
    expect(record('Zephyr Review')).toBeDefined()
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
