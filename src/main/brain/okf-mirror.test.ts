import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { BrainRead } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { brainDir } from './brain-root'
import { exciseDeletedMeeting } from './ingest'
import * as mirrorModule from './okf-mirror'
import { buildOkfPayloadFromBrain, readOkfState, runOkfDailyOrganize } from './okf-daily-organizer'
import { startOkfDailyScheduler, stopOkfDailyScheduler, triggerOkfOrganize } from './okf-daily-scheduler'
import { pendingRetractions, retractMeeting } from './retract-meeting'

vi.mock('electron')

const MEETING = '2026-06-01_100000-zephyr-call.md'
const DAY1 = new Date('2026-11-30T09:00:00').getTime()
const DAY2 = new Date('2026-12-01T09:00:00').getTime()

let folder: string
let s: Settings

const settings = (publish: boolean): Settings =>
  ({ meetingsFolder: folder, encryptTranscripts: true, publishBrainPages: publish }) as Settings

function brainWith(meetings: number): BrainRead {
  return {
    index: { schema_version: 2, ingested: {}, warnings: [], revision: 1 },
    graph: { nodes: [], edges: [] },
    people: [],
    accounts: [],
    deals: [],
    meetings: Array.from({ length: meetings }, (_, i) => ({
      source_file: i === 0 ? MEETING : `m${i}.md`,
      title24: i === 0 ? 'Zephyr Kickoff' : `Sync ${i}`,
      date: '2026-06-01',
      people: [],
      topics: [],
      signals: [],
      commitments: []
    }))
  } as unknown as BrainRead
}

const deps = (over: Record<string, unknown> = {}) => ({
  getSettings: () => s,
  requireAuth: () => true,
  brainDir: (x: Settings) => brainDir(x),
  readBrainDashboard: vi.fn(async () => brainWith(1)),
  ...over
})

const mirror = (): string => join(brainDir(s), 'Second-Brain')

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]
  )
}

const mentioning = (needle: string): string[] =>
  filesUnder(mirror()).filter((f) => readFileSync(f, 'utf8').toLowerCase().includes(needle))

/** An in-memory disk whose calls resolve at once, so only an explicit yield lets another task run. */
function fakeDisk(locked = '') {
  const direct: string[] = []
  const files = new Map<string, string>()
  let tick = 0
  let running = true
  const perTick = new Map<number, number>()
  const spin = (): void => {
    tick += 1
    if (running) setImmediate(spin)
  }
  setImmediate(spin)
  const op = <T>(value: T): Promise<T> => {
    perTick.set(tick, (perTick.get(tick) ?? 0) + 1)
    return Promise.resolve(value)
  }
  const missing = (): Promise<never> => Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
  const fs = {
    lstat: (p: string) =>
      files.has(p)
        ? op({ size: files.get(p)!.length, mtimeMs: 1, isFile: () => true, isSymbolicLink: () => false })
        : missing(),
    readFile: (p: string) => (files.has(p) ? op(files.get(p)!) : missing()),
    writeFile: (p: string, data: string) => {
      if (!p.endsWith('.metis-tmp')) direct.push(p)
      if (locked && p.endsWith(locked)) return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
      return op(void files.set(p, data))
    },
    appendFile: (p: string, data: string) => op(void files.set(p, (files.get(p) ?? '') + data)),
    mkdir: () => op(undefined),
    readdir: (p: string) => op([...files.keys()].filter((f) => dirname(f) === p).map((f) => basename(f))),
    rename: (from: string, to: string) => {
      if (locked && to.endsWith(locked)) return Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
      files.set(to, files.get(from)!)
      return op(void files.delete(from))
    },
    unlink: (p: string) => op(void files.delete(p))
  }
  return { fs, files, direct, maxPerTick: () => Math.max(0, ...perTick.values()), stop: () => (running = false) }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'okf-mirror-'))
  s = settings(true)
  useStorageForTests()
  mkdirSync(brainDir(s), { recursive: true })
})

afterEach(() => {
  stopOkfDailyScheduler()
  vi.useRealTimers()
  useStorageForTests()
  rmSync(folder, { recursive: true, force: true })
})

describe('Second-Brain folder follows the publish choice', () => {
  it('writes nothing with encryption on and publishing never turned on, automatic or forced', async () => {
    s = settings(false)
    const d = deps()
    await triggerOkfOrganize(d, { force: false, reason: 'boot' })
    const forced = await triggerOkfOrganize(d, { force: true, reason: 'force-click' })
    expect(forced.ran).toBe(false)
    expect(existsSync(mirror())).toBe(false)
    expect(d.readBrainDashboard.mock.calls.length).toBe(0)
  })

  it.each(['delete', 'confidential'] as const)('removes the generated copy on retraction (%s)', async (reason) => {
    await triggerOkfOrganize(deps(), { force: true, reason: 'force-click' })
    expect(mentioning('zephyr').length > 0).toBe(true)
    writeFileSync(join(mirror(), 'people', 'my-note.md'), '# mine\n')
    // Publishing turned off afterwards: the folder stays, but a retracted meeting still leaves it.
    s = settings(false)
    await retractMeeting(s, MEETING, { reason })
    expect(mentioning('zephyr')).toEqual([])
    expect(existsSync(join(mirror(), 'people', 'my-note.md'))).toBe(true)
    expect(readOkfState(brainDir(s)).lastRunDate).toBe(null)
  })

  it('publishes nothing from a brain read that a retraction overtook', async () => {
    mkdirSync(mirror(), { recursive: true })
    const d = deps({
      readBrainDashboard: vi.fn(async () => {
        const stale = brainWith(1)
        await retractMeeting(s, MEETING, { reason: 'delete' })
        return stale
      })
    })
    await triggerOkfOrganize(d, { force: true, reason: 'force-click' })
    expect(mentioning('zephyr')).toEqual([])
  })

  it('does not republish what was covered in a meeting that is gone', () => {
    const brain = {
      ...brainWith(0),
      agendaHistory: [
        {
          subject: 'Zephyr Review',
          date: '2026-06-01',
          durationMin: 30,
          attendees: [],
          orgs: [],
          linkedMeetingFile: MEETING,
          coveredSummary: 'discount approved',
          coveredTopics: ['discount']
        }
      ]
    } as unknown as BrainRead
    const out = JSON.stringify(buildOkfPayloadFromBrain(brain))
    expect(out.includes('discount')).toBe(false)
  })
})

describe('organizer stays out of the way', () => {
  it('waits while a meeting is being listened to', async () => {
    let listening = true
    const d = deps({ isMeetingActive: () => listening })
    await triggerOkfOrganize(d, { force: false, reason: 'daily-tick' })
    expect(d.readBrainDashboard.mock.calls.length).toBe(0)
    expect(existsSync(mirror())).toBe(false)
    listening = false
    await triggerOkfOrganize(d, { force: false, reason: 'daily-tick' })
    expect(mentioning('zephyr').length > 0).toBe(true)
  })

  it('stops when a meeting starts during the walk and does not count the day as done', async () => {
    let calls = 0
    const d = deps({
      readBrainDashboard: vi.fn(async () => brainWith(200)),
      isMeetingActive: () => ++calls > 4
    })
    const r = await triggerOkfOrganize(d, { force: false, reason: 'daily-tick' })
    expect(r.ran).toBe(false)
    expect(filesUnder(mirror()).length < 100).toBe(true)
    expect(readOkfState(brainDir(s)).lastRunDate).toBe(null)
  })

  it('does nothing in the first minute after start', async () => {
    vi.useFakeTimers()
    const d = deps()
    startOkfDailyScheduler(d)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.readBrainDashboard.mock.calls.length).toBe(0)
  })

  it('yields between small batches over 2000 files', async () => {
    const disk = fakeDisk()
    await runOkfDailyOrganize({ brainDir: brainDir(s), brain: brainWith(2000), nowMs: DAY1, fs: disk.fs })
    disk.stop()
    expect(disk.files.size > 2000).toBe(true)
    expect(disk.maxPerTick() <= 100).toBe(true)
  })

  it('does not rewrite unchanged files on a later day', async () => {
    const dir = brainDir(s)
    await runOkfDailyOrganize({ brainDir: dir, brain: brainWith(3), nowMs: DAY1 })
    const stamps = (): string[] => filesUnder(mirror()).map((f) => `${f}:${statSync(f).mtimeMs}`)
    const before = stamps()
    await new Promise((r) => setTimeout(r, 20))
    const second = await runOkfDailyOrganize({ brainDir: dir, brain: brainWith(3), nowMs: DAY2 })
    expect(second.receipt?.filesWritten).toBe(0)
    expect(stamps()).toEqual(before)
  })

  it('leaves a cloud-only file it cannot recognise unread and unwritten', async () => {
    const page = join(mirror(), 'meetings', 'zephyr-kickoff.md')
    mkdirSync(join(mirror(), 'meetings'), { recursive: true })
    writeFileSync(page, 'cloud placeholder\n')
    useStorageForTests({
      detector: { classify: async (files) => new Map(files.map((f) => [f.path, 'dataless' as const])) }
    })
    await runOkfDailyOrganize({ brainDir: brainDir(s), brain: brainWith(1), nowMs: DAY1 })
    expect(readFileSync(page, 'utf8')).toBe('cloud placeholder\n')
  })
})

const person = (name: string, role = 'lead') => ({ id: name, name, role, meetings: [] })
const withPeople = (...people: unknown[]): BrainRead => ({ ...brainWith(1), people }) as unknown as BrainRead
const organize = (brain: BrainRead, nowMs = DAY1) =>
  runOkfDailyOrganize({ brainDir: brainDir(s), brain, force: true, nowMs })
const page = (rel: string): string => join(mirror(), rel)
const put = (rel: string, text: string): void => {
  mkdirSync(dirname(page(rel)), { recursive: true })
  writeFileSync(page(rel), text)
}
const read = (rel: string): string => readFileSync(page(rel), 'utf8')
const cloudOnly = (): void =>
  useStorageForTests({
    detector: { classify: async (files) => new Map(files.map((f) => [f.path, 'dataless' as const])) }
  })

describe('hand-written files are never lost', () => {
  it('leaves a page a person wrote at one of our names', async () => {
    put('people/jane-doe.md', 'my notes on Jane\n')
    put('meetings/index.md', 'my index\n')
    put('ontology.yaml', 'mine: true\n')
    const r = await organize(withPeople(person('Jane Doe')))
    expect(read('people/jane-doe.md')).toBe('my notes on Jane\n')
    expect(read('meetings/index.md')).toBe('my index\n')
    expect(read('ontology.yaml')).toBe('mine: true\n')
    expect(r.receipt?.filesKept).toBe(3)
  })

  it('treats a name that differs only by case as the same file', async () => {
    put('people/Jane-Doe.md', 'my notes on Jane\n')
    await organize(withPeople(person('Jane Doe')))
    expect(readdirSync(page('people')).sort()).toEqual(['Jane-Doe.md', 'index.md'])
    expect(read('people/Jane-Doe.md')).toBe('my notes on Jane\n')
  })

  it('keeps a generated page a person added notes to, on rewrite and on prune', async () => {
    await organize(withPeople(person('Jane Doe')))
    const edited = `${read('people/jane-doe.md')}\nmet her at the fair\n`
    put('people/jane-doe.md', edited)
    const changed = await organize(withPeople(person('Jane Doe', 'director')), DAY2)
    expect(read('people/jane-doe.md')).toBe(edited)
    expect(changed.receipt?.filesKept).toBe(1)
    await organize(brainWith(1), DAY2)
    expect(read('people/jane-doe.md')).toBe(edited)
  })
})

describe('a purge that leaves something behind is not complete', () => {
  const expectIncomplete = async (): Promise<void> => {
    const receipt = await retractMeeting(s, MEETING, { reason: 'confidential' })
    expect(receipt.complete).toBe(false)
    expect(pendingRetractions(s).map((p) => p.file)).toEqual([MEETING])
  }

  it('reports a generated page edited by hand', async () => {
    await organize(brainWith(1))
    put('meetings/zephyr-kickoff.md', `${read('meetings/zephyr-kickoff.md')}\nmy note\n`)
    await expectIncomplete()
    expect(existsSync(page('meetings/zephyr-kickoff.md'))).toBe(true)
  })

  it('reports a cloud-only page it cannot check', async () => {
    put('meetings/old.md', 'placeholder\n')
    cloudOnly()
    await expectIncomplete()
  })

  it('reports a linked folder, and nothing is written through a linked folder or root', async () => {
    const outside = join(folder, 'outside')
    mkdirSync(outside)
    mkdirSync(mirror())
    symlinkSync(outside, page('people'), 'junction')
    await organize(withPeople(person('Jane Doe')))
    expect(readdirSync(outside)).toEqual([])
    await expectIncomplete()
    rmSync(mirror(), { recursive: true })
    symlinkSync(outside, mirror(), 'junction')
    await organize(withPeople(person('Jane Doe')))
    expect(readdirSync(outside)).toEqual([])
  })
})

describe('no run writes back what is being removed', () => {
  it('a full erase waits for the running organizer and nothing returns', async () => {
    const run = organize(brainWith(500)).catch(() => undefined)
    const release = await mirrorModule.holdOkfRuns()
    rmSync(brainDir(s), { recursive: true, force: true })
    release()
    await run
    expect(existsSync(mirror())).toBe(false)
  })

  it.each(['retract', 'excise'] as const)('a run started after the purge, during a %s, writes nothing', async (how) => {
    await organize(brainWith(1))
    let finished = false
    const gone = (
      how === 'retract' ? retractMeeting(s, MEETING, { reason: 'delete' }) : exciseDeletedMeeting(s, MEETING)
    ).then(() => (finished = true))
    while (existsSync(page('meetings/zephyr-kickoff.md'))) await new Promise((r) => setImmediate(r))
    expect(finished).toBe(false)
    const r = await triggerOkfOrganize(deps(), { force: true, reason: 'force-click' })
    await gone
    expect(r.ran).toBe(false)
    expect(mentioning('zephyr')).toEqual([])
  })
})

it('makes no page from a calendar record whose meeting is gone', () => {
  const brain = {
    ...brainWith(0),
    agendaHistory: [
      {
        subject: 'Zephyr Review',
        date: '2026-06-01',
        durationMin: 30,
        attendees: [{ name: 'Jane Doe' }],
        orgs: [],
        linkedMeetingFile: MEETING
      }
    ]
  } as unknown as BrainRead
  const out = buildOkfPayloadFromBrain(brain)
  expect(out.meetings).toEqual([])
  expect(out.people).toEqual([])
})

describe('one bad file does not spoil the run', () => {
  it('skips a locked page, writes the rest and does not count the day', async () => {
    const disk = fakeDisk('zephyr-kickoff.md.metis-tmp')
    const r = await runOkfDailyOrganize({ brainDir: brainDir(s), brain: brainWith(3), nowMs: DAY1, fs: disk.fs })
    disk.stop()
    expect(r.receipt?.filesSkipped).toBe(1)
    expect([...disk.files.keys()].some((f) => f.endsWith('sync-2.md'))).toBe(true)
    expect(readOkfState(brainDir(s)).lastRunDate).toBe(null)
  })

  it('writes pages through a temp file', async () => {
    const disk = fakeDisk()
    await runOkfDailyOrganize({ brainDir: brainDir(s), brain: brainWith(3), nowMs: DAY1, fs: disk.fs })
    disk.stop()
    expect(disk.direct.filter((f) => f.endsWith('.md'))).toEqual([])
  })

  it.each(['null', '[1]', '"text"', '{"index.md":null}'] as const)('survives a manifest reading %s', async (text) => {
    writeFileSync(join(brainDir(s), 'okf-manifest.json'), text)
    const r = await organize(brainWith(1))
    expect(r.ran).toBe(true)
  })
})
