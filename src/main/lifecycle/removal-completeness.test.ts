import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountEntitySchema, MeetingExtractionSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { installSpeechReadPolicy } from '../brain/__fixtures__/speech-read-policy'
import { AGENDA_MEMORY_FILE, readAgendaMemory, resetAgendaMemoryCacheForTests } from '../brain/agenda-memory'
import { brainDir } from '../brain/brain-root'
import { exciseDeletedMeeting, ingestExtraction, resumeBackfillIfPending, updateIndex } from '../brain/ingest'
import { publishAll, removeWiki, wikiDir } from '../brain/publish'
import { removePublishedFiles, resumeRemovals } from '../brain/published-removal'
import { startReorganize } from '../brain/foundation/maintain'
import { retractMeeting } from '../brain/retract-meeting'
import { readMeetingExtraction, slugify, writeAccount, writeMeetingExtraction } from '../brain/store'
import { createDatalessDetector } from '../infra/storage/dataless'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { forgetHeldWrite, heldNamesIn } from '../infra/storage/held-writes'
import { removePublishedCopies, untilSaved } from './settings-set-effects'

const live = vi.hoisted(() => ({ settings: {} as unknown, graphPurged: 0 }))

// On GitHub's Windows machine the program is really there: the default cloud check here stays on PowerShell.
vi.mock('../infra/process/win-helper', () => ({ winHelperSpec: () => null, refuseWinHelper: vi.fn() }))

vi.mock('electron', async () => ({
  ...(await import('../../../__mocks__/electron')),
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) }
}))
vi.mock('../store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store')>()),
  getSettings: () => live.settings
}))
vi.mock('../graphify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../graphify')>()),
  purgeGraphArtifacts: () => {
    live.graphPurged += 1
    return false
  }
}))

const FILE = '2026-06-01_100000-zephyr-review.md'

let folder: string
let s: Settings
let restoreReadPolicy: () => void

const put = (path: string, body: string): string => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
  return path
}
const meetingMd = (confidential = false): string =>
  `---\ntype: meeting-transcript\ndate: 2026-06-01\n${confidential ? 'confidential: true\n' : ''}---\n\nbody\n`
const card = (): string => join(wikiDir(s), 'meetings', `${slugify(FILE)}.md`)
const account = (): string => join(wikiDir(s), 'accounts', 'acme.md')
const marker = (): string => join(app.getPath('userData'), 'publish-removal-pending')
/** The marker is on disk, as a quit leaves it for the next start. */
const marked = (): Promise<void> => vi.waitFor(() => expect(existsSync(marker())).toBe(true), { timeout: 15_000 })

async function seed(): Promise<void> {
  put(join(folder, FILE), meetingMd())
  const x = MeetingExtractionSchema.parse({ title24: 'Zephyr Review', topics: ['umbrella discount'] })
  x.source_file = FILE
  x.date = '2026-06-01'
  await writeMeetingExtraction(s, slugify(FILE), x)
  await writeAccount(
    s,
    'acme',
    AccountEntitySchema.parse({
      id: 'acme',
      name: 'Acme',
      aliases: [],
      meetings: [{ file: FILE, date: '2026-06-01', title: 'Zephyr Review' }]
    })
  )
}

/** The real cloud check over a stand-in probe: 'dataless' for paths holding `name`. Returns each probe's size. */
const cloudOnly = (name: string): number[] => {
  const probes: number[] = []
  const probe = async (paths: readonly string[]) => {
    probes.push(paths.length)
    return paths.map((p) => (p.includes(name) ? ('dataless' as const) : ('local' as const)))
  }
  useStorageForTests({ detector: createDatalessDetector(probe) })
  return probes
}
const on = (): Settings => ({ meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: true }) as Settings
const off = (): Settings => ({ ...on(), publishBrainPages: false })

beforeEach(() => {
  restoreReadPolicy = installSpeechReadPolicy()
  useStorageForTests()
  resetAgendaMemoryCacheForTests()
  folder = mkdtempSync(join(tmpdir(), 'removal-complete-'))
  s = on()
  live.settings = s
  live.graphPurged = 0
  // The marker of an unfinished turn-off outlives a case in the shared userData folder.
  forgetHeldWrite(marker())
  rmSync(marker(), { force: true })
  mkdirSync(app.getPath('userData'), { recursive: true })
  mkdirSync(brainDir(s), { recursive: true })
})

afterEach(() => {
  resetAgendaMemoryCacheForTests()
  useStorageForTests()
  rmSync(folder, { recursive: true, force: true })
  restoreReadPolicy()
})

describe('pages a person owns under wiki/', () => {
  it('turning publishing off removes the generated pages only', async () => {
    await seed()
    await publishAll(s)
    const note = put(join(wikiDir(s), 'people', 'my-note.md'), '# mine\n')
    const readme = join(wikiDir(s), 'README.md')
    writeFileSync(readme, `${readFileSync(readme, 'utf8')}\nmy own line\n`)
    const renamed = put(join(wikiDir(s), 'accounts', 'acme-LAPTOP.md'), readFileSync(account(), 'utf8'))

    live.settings = off()
    expect(await removePublishedCopies(off())).toEqual({ ok: true })
    expect(existsSync(card())).toBe(false)
    expect(existsSync(account())).toBe(false)
    expect(existsSync(join(wikiDir(s), 'index.md'))).toBe(false)
    expect(existsSync(note)).toBe(true)
    expect(existsSync(readme)).toBe(true)
    expect(existsSync(renamed)).toBe(true)
  })

  it('publishing never replaces a page a person wrote', async () => {
    await seed()
    const mine = put(account(), '# my Acme notes\n')
    await publishAll(s)
    expect(readFileSync(mine, 'utf8')).toBe('# my Acme notes\n')
  })

  it.each(['delete', 'confidential'] as const)('copies of a page leave with their meeting (%s)', async (reason) => {
    await seed()
    await publishAll(s)
    const copies = [
      put(join(wikiDir(s), 'meetings', `${slugify(FILE)}-LAPTOP.md`), readFileSync(card(), 'utf8')),
      put(join(wikiDir(s), 'index-LAPTOP.md'), readFileSync(join(wikiDir(s), 'index.md'), 'utf8'))
    ]
    const note = put(join(wikiDir(s), 'meetings', 'my-note.md'), '# mine\n')
    if (reason === 'delete') rmSync(join(folder, FILE))
    else writeFileSync(join(folder, FILE), meetingMd(true))

    expect((await retractMeeting(s, FILE, { reason })).complete).toBe(true)
    for (const copy of copies) expect(existsSync(copy)).toBe(false)
    expect(existsSync(note)).toBe(true)
  })
})

describe('a renamed copy and an unrelated meeting', () => {
  it('stays when the deleted meeting is not one it cites', async () => {
    await seed()
    await publishAll(s)
    const copy = put(join(wikiDir(s), 'accounts', 'acme-LAPTOP.md'), readFileSync(account(), 'utf8'))

    await retractMeeting(s, '2026-07-01_100000-borealis-review.md', { reason: 'delete' })
    expect(existsSync(copy)).toBe(true)
  })
})

describe('a publisher holding settings from before the change', () => {
  it('writes nothing once publishing is off', async () => {
    await seed()
    live.settings = off()
    await publishAll(s)
    expect(existsSync(card())).toBe(false)
    expect(existsSync(account())).toBe(false)
  })
})

describe('what a removal takes with it', () => {
  it('a confidential meeting keeps no stored extraction', async () => {
    await seed()
    writeFileSync(join(folder, FILE), meetingMd(true))
    await retractMeeting(s, FILE, { reason: 'confidential' })
    expect(readMeetingExtraction(s, slugify(FILE))).toBeNull()
  })

  it('an agenda memory that cannot be scrubbed leaves the retraction unfinished', async () => {
    await seed()
    writeFileSync(join(brainDir(s), AGENDA_MEMORY_FILE), '{ damaged')
    expect((await retractMeeting(s, FILE, { reason: 'delete' })).complete).toBe(false)
  })

  it('conflict and temp copies of the agenda memory go too', async () => {
    await seed()
    const copies = [
      put(join(brainDir(s), 'agenda-memory-LAPTOP.json'), '{"schema_version":1,"records":[]}'),
      put(join(brainDir(s), `${AGENDA_MEMORY_FILE}.0a1b2c3d4e5f.tmp`), '{"schema_version":1,"rec'),
      // What a rebuild leaves beside the folder when the app is stopped in the middle of it.
      put(`${brainDir(s)}.agenda-memory-preserve.json`, '{"schema_version":1,"records":[]}')
    ]
    const other = put(join(brainDir(s), 'agenda-memory-mine.json'), '["my list"]')
    await retractMeeting(s, FILE, { reason: 'delete' })
    for (const copy of copies) expect(existsSync(copy)).toBe(false)
    expect(existsSync(other)).toBe(true)
  })

  it('an agenda memory copy that is not on this device stays and leaves the retraction unfinished', async () => {
    await seed()
    const copy = put(join(brainDir(s), 'agenda-memory-LAPTOP.json'), '{"schema_version":1,"records":[]}')
    cloudOnly('agenda-memory-LAPTOP')
    expect((await retractMeeting(s, FILE, { reason: 'delete' })).complete).toBe(false)
    expect(existsSync(copy)).toBe(true)
  })

  it('checks the published pages once per folder, not once per page', async () => {
    await seed()
    await publishAll(s)
    for (let i = 0; i < 5; i++) put(join(wikiDir(s), 'people', `note-${i}.md`), `# note ${i}\n`)
    const probes = cloudOnly('no such name')
    live.settings = off()
    await removeWiki(off())
    // The root, people, accounts, deals and meetings.
    expect(probes.length <= 5).toBe(true)
  })

  it('turning publishing off also drops the graph built from the pages', async () => {
    live.settings = off()
    await removePublishedCopies(off())
    expect(live.graphPurged).toBe(1)
  })

  it('refuses to store when the transcript is there but cannot be read', async () => {
    const unreadable = join(folder, 'a-folder.md')
    mkdirSync(unreadable)
    const x = MeetingExtractionSchema.parse({ title24: 'Zephyr Review' })
    await expect(ingestExtraction(off(), x, meetingMd(), unreadable)).rejects.toThrow()
    expect(readMeetingExtraction(s, slugify('a-folder.md'))).toBeNull()
  })
})

describe('at the next start', () => {
  it('finishes a removal that could not be completed', async () => {
    await seed()
    await publishAll(s)
    // A folder where the organizer's temporary file belongs cannot be unlinked, on any platform.
    const held = join(brainDir(s), 'Second-Brain', '.okf-input.tmp.json')
    put(join(held, 'held'), 'x')
    live.settings = off()
    expect((await removePublishedCopies(off())).ok).toBe(false)
    rmSync(held, { recursive: true })
    const late = put(card(), `---\ngenerated_by: "asktoto/1.0.0"\n---\n\nOriginal meeting: [${FILE}](../../${FILE})\n`)

    await resumeBackfillIfPending()
    expect(existsSync(late)).toBe(false)
  })

  it('removes the pages when the app was quit while "publishing off" was being saved', async () => {
    await seed()
    await publishAll(s)
    live.settings = off()
    void untilSaved(on(), { settings: off(), saved: new Promise(() => undefined) }, () => undefined)
    // A quit writes everything that waits here.
    expect(heldNamesIn(app.getPath('userData'))).toContain('publish-removal-pending')
    await marked()

    await resumeBackfillIfPending()
    expect(existsSync(card())).toBe(false)
    expect(existsSync(account())).toBe(false)
  })

  it('keeps the pages when "publishing off" could not be saved, and the windows are told', async () => {
    await seed()
    await publishAll(s)
    const told = vi.fn()
    const failed = { settings: off(), saved: Promise.reject<Settings>(new Error('disk full')) }
    await expect(untilSaved(on(), failed, told)).rejects.toThrow('disk full')
    expect(told).toHaveBeenCalledOnce()
    await marked()

    await resumeBackfillIfPending()
    expect(existsSync(card())).toBe(true)
    expect(existsSync(marker())).toBe(false)
  })

  it('removes the record pages Reorganize wrote when publishing is turned off', async () => {
    await seed()
    expect((await startReorganize(on())).ok).toBe(true)
    const records = join(brainDir(s), 'organizations')
    const written = (): string[] => readdirSync(records).filter((name) => name !== 'index.md')
    expect(written().length).toBeGreaterThan(0)
    expect((await removePublishedFiles(off())).ok).toBe(true)
    expect(written()).toEqual([])
  })

  it('keeps the marker of a removal that begins while the app is starting', async () => {
    put(marker(), '')
    live.settings = off() // changed after the start had read "on"
    await resumeRemovals(on(), exciseDeletedMeeting, updateIndex)
    expect(existsSync(marker())).toBe(true)
  })

  it('leaves pages alone when no removal was started here', async () => {
    await seed()
    await publishAll(s)
    live.settings = off()
    await resumeBackfillIfPending()
    expect(existsSync(card())).toBe(true)
  })

  it('drops covered text left by a meeting deleted earlier', async () => {
    writeFileSync(
      join(brainDir(s), AGENDA_MEMORY_FILE),
      JSON.stringify({
        records: [
          {
            id: 'a1',
            subject: 'Cobalt Review',
            startMs: Date.parse('2026-06-03T10:00:00Z'),
            endMs: Date.parse('2026-06-03T10:30:00Z'),
            attendees: [],
            coveredSummary: 'glacier budget'
          }
        ]
      })
    )
    live.settings = off()
    await resumeBackfillIfPending()
    resetAgendaMemoryCacheForTests()
    expect(readAgendaMemory(s)[0]?.coveredSummary).toBeUndefined()
  })
})
