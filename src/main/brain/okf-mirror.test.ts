import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chmodSync,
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
import { recordingMark } from './agenda-covered'
import { brainDir } from './brain-root'
import { forgetPersonWithReceipt } from '../ipc/brain-governance-live'
import { exciseDeletedMeeting } from './ingest'
import * as mirrorModule from './okf-mirror'
import { buildOkfPayloadFromBrain, readOkfState, runOkfDailyOrganize } from './okf-daily-organizer'
import { startOkfDailyScheduler, stopOkfDailyScheduler, triggerOkfOrganize } from './okf-daily-scheduler'
import { MeetingExtractionSchema } from '@shared/brain'
import { runRetentionSweep } from './retention-sweep'
import { pendingRetractions, retractMeeting } from './retract-meeting'
import { purgeBrain, slugify, writeMeetingExtraction } from './store'

vi.mock('electron')

// A file or folder the app is refused: POSIX takes permission bits; Windows ignores them when it deletes or reads,
// so there everyone is denied the right itself. Each returns the way to give it back.
function refuse(path: string, posixMode: number, windowsRights: string): () => void {
  if (process.platform === 'win32') {
    const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe')
    const icacls = (...args: string[]): void => {
      execFileSync(exe, args, { stdio: 'pipe', windowsHide: true, timeout: 8000 })
    }
    icacls(path, '/deny', `*S-1-1-0:${windowsRights}`)
    return () => icacls(path, '/remove:d', '*S-1-1-0')
  }
  const before = statSync(path).mode
  chmodSync(path, posixMode)
  return () => chmodSync(path, before)
}
const refuseRemovalIn = (dir: string): (() => void) => refuse(dir, 0o500, '(OI)(CI)(D,DC)')
const refuseReading = (file: string): (() => void) => refuse(file, 0o000, '(RD)')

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
          recordings: [recordingMark(MEETING)],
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

const NOTICE =
  'Written by Métis. Changes here are replaced. To keep a page, delete its managed_by line. Put your own notes in a page of your own.'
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
/** Cloud-only: the files whose path holds `only`. By default the second brain, never the other published copies. */
const cloudOnly = (only = 'Second-Brain'): void =>
  useStorageForTests({
    detector: {
      classify: async (files) =>
        new Map(files.map((f) => [f.path, f.path.includes(only) ? ('dataless' as const) : ('local' as const)]))
    }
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

  it('says on each page that it is replaced, and replaces it even after someone typed in it', async () => {
    await organize(withPeople(person('Jane Doe')))
    expect(read('people/jane-doe.md')).toContain(NOTICE)
    put('people/jane-doe.md', `${read('people/jane-doe.md')}\ntyped here\n`)
    await organize(withPeople(person('Jane Doe', 'director')), DAY2)
    expect(read('people/jane-doe.md')).toContain('director')
    expect(read('people/jane-doe.md')).not.toContain('typed here')
  })

  it('removes a page with our marker whatever the manifest recorded about it', async () => {
    await organize(brainWith(1))
    put('meetings/zephyr-kickoff.md', `${read('meetings/zephyr-kickoff.md')}\nmore\n`)
    const receipt = await retractMeeting(s, MEETING, { reason: 'delete' })
    expect(receipt.complete).toBe(true)
    expect(mentioning('zephyr')).toEqual([])
  })

  it('leaves a page whose marker line was removed: never rewritten, pruned or purged', async () => {
    await organize(withPeople(person('Jane Doe')))
    const mine = read('people/jane-doe.md').replace('managed_by: metis-okf\n', '')
    put('people/jane-doe.md', mine)
    await organize(withPeople(person('Jane Doe', 'director')), DAY2)
    await organize(brainWith(1), DAY2)
    await retractMeeting(s, MEETING, { reason: 'delete' })
    expect(read('people/jane-doe.md')).toBe(mine)
  })
})

describe('only what a retry can fix keeps a removal open', () => {
  const retract = () => retractMeeting(s, MEETING, { reason: 'confidential' })
  const untouched = (receipt: { counts: unknown }): number =>
    (receipt.counts as { second_brain_untouched?: number }).second_brain_untouched ?? 0
  const expectClosed = async (): Promise<void> => {
    const receipt = await retract()
    expect(receipt.complete).toBe(true)
    expect(untouched(receipt)).toBeGreaterThan(0)
    expect(pendingRetractions(s)).toEqual([])
  }

  it("reports a person's page without blocking", async () => {
    put('people/mine.md', 'my notes\n')
    await expectClosed()
    expect(read('people/mine.md')).toBe('my notes\n')
  })

  it('reports a cloud-only file under a name we never generate without blocking', async () => {
    put('meetings/old notes.md', 'placeholder\n')
    cloudOnly()
    await expectClosed()
    expect(existsSync(page('meetings/old notes.md'))).toBe(true)
  })

  it('keeps a cloud-only page the manifest lists and keeps the removal open until it can be read', async () => {
    await organize(brainWith(1))
    cloudOnly()
    expect((await retract()).complete).toBe(false)
    expect(existsSync(page('meetings/zephyr-kickoff.md'))).toBe(true)
    expect(pendingRetractions(s).map((p) => p.file)).toEqual([MEETING])
    useStorageForTests()
    expect((await retract()).complete).toBe(true)
    expect(mentioning('zephyr')).toEqual([])
  })

  it('reports a linked folder without blocking, writes nothing through it and still counts the day', async () => {
    const outside = join(folder, 'outside')
    mkdirSync(outside)
    mkdirSync(mirror())
    symlinkSync(outside, page('people'), 'junction')
    await organize(withPeople(person('Jane Doe')))
    expect(readdirSync(outside)).toEqual([])
    expect(readOkfState(brainDir(s)).lastRunDate).toBe('2026-11-30')
    await expectClosed()
    rmSync(mirror(), { recursive: true })
    symlinkSync(outside, mirror(), 'junction')
    await organize(withPeople(person('Jane Doe')))
    expect(readdirSync(outside)).toEqual([])
  })

  it('stays open while one of our own pages cannot be removed', async () => {
    await organize(brainWith(1))
    const giveBack = refuseRemovalIn(page('meetings'))
    try {
      expect((await retract()).complete).toBe(false)
      expect(pendingRetractions(s).map((p) => p.file)).toEqual([MEETING])
    } finally {
      giveBack()
    }
  })

  it("lets retention finish past a person's page, and keeps a locked page of ours for the next sweep", async () => {
    const expired = () =>
      writeMeetingExtraction(
        s,
        slugify(MEETING),
        MeetingExtractionSchema.parse({ title24: 'Zephyr', date: '2000-01-01', source_file: MEETING })
      )
    const sweep = () => runRetentionSweep(s, { updateIndex: async () => {} } as never)
    put('people/mine.md', 'my notes\n')
    await expired()
    expect((await sweep()).incomplete).toBe(0)
    await organize(brainWith(1))
    await expired()
    const giveBack = refuseRemovalIn(page('meetings'))
    try {
      expect((await sweep()).incomplete).toBe(1)
    } finally {
      giveBack()
    }
  })
})

describe('rebuild, delete all and forget', () => {
  it('a rebuild keeps the Second-Brain folder and its manifest; delete all removes them', async () => {
    await organize(brainWith(1))
    put('people/mine.md', 'my notes\n')
    writeFileSync(join(brainDir(s), 'index.json'), '{}')
    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    expect(readdirSync(brainDir(s)).sort()).toEqual(['Second-Brain', 'okf-manifest.json'])
    expect(read('people/mine.md')).toBe('my notes\n')
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(brainDir(s))).toBe(false)
  })

  it('a rebuild still removes an empty store', () => {
    writeFileSync(join(brainDir(s), 'index.json'), '{}')
    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    expect(existsSync(brainDir(s))).toBe(false)
  })

  it('forgetting a person who is already gone still removes our pages', async () => {
    await organize(withPeople(person('Jane Doe')))
    put('people/mine.md', 'my notes\n')
    const r = await forgetPersonWithReceipt(s, 'Jane Doe')
    expect(r).toMatchObject({ ok: true, found: false })
    expect(existsSync(page('people/jane-doe.md'))).toBe(false)
    expect(read('people/mine.md')).toBe('my notes\n')
  })
})

describe('no run writes back what is being removed', () => {
  it('gives up waiting for a run that does not stop, and says so', async () => {
    const lib = mirrorModule as unknown as {
      trackOkfRun: (work: Promise<unknown>) => Promise<unknown>
      holdOkfRuns: (limitMs: number) => Promise<(() => void) & { timedOut?: boolean }>
    }
    let finish: () => void = () => {}
    void lib.trackOkfRun(new Promise<void>((resolve) => (finish = resolve)))
    const keepAlive = setTimeout(() => finish(), 2_000)
    const release = await lib.holdOkfRuns(20)
    try {
      expect(release.timedOut).toBe(true)
    } finally {
      release()
      finish()
      clearTimeout(keepAlive)
    }
  })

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
        recordings: [recordingMark(MEETING)]
      }
    ]
  } as unknown as BrainRead
  const out = buildOkfPayloadFromBrain(brain)
  expect(out.meetings).toEqual([])
  expect(out.people).toEqual([])
})

it('makes one page of a meeting that the calendar holds too', () => {
  const brain = brainWith(1)
  brain.meetings![0].date = new Date(2026, 5, 1, 14, 2, 11).toISOString()
  const event = { subject: 'Zephyr Kickoff', date: '2026-06-01', durationMin: 30, attendees: [], orgs: [] }
  const out = buildOkfPayloadFromBrain({ ...brain, agendaHistory: [event] } as unknown as BrainRead)
  expect(out.meetings.map((m) => m.title)).toEqual(['Zephyr Kickoff'])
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

type Verdict = 'local' | 'dataless' | 'unknown'
/** A cloud check with one answer for every file; `delayMs(call, files)` makes it slower than the gateway waits. */
const checkAnswers = (verdict: Verdict, delayMs: (call: number, files: number) => number = () => 0): number[] => {
  const batches: number[] = []
  useStorageForTests({
    detector: {
      classify: async (files) => {
        const wait = delayMs(batches.push(files.length), files.length)
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        return new Map(files.map((f) => [f.path, verdict]))
      }
    }
  })
  return batches
}

describe('a page that cannot be read or checked is never replaced or removed', () => {
  const retract = () => retractMeeting(s, MEETING, { reason: 'delete' })
  const jane = 'people/jane-doe.md'
  const janeWithoutMarker = async (): Promise<string> => {
    await organize(withPeople(person('Jane Doe')))
    const mine = `${read(jane).replace('managed_by: metis-okf\n', '')}\nmy own words\n`
    put(jane, mine)
    return mine
  }
  const director = () => organize(withPeople(person('Jane Doe', 'director')), DAY2)

  it.each([
    'unknown',
    'slow'
  ] as const)('keeps a page whose marker was removed when the cloud check is %s', async (how) => {
    const mine = await janeWithoutMarker()
    if (how === 'unknown') checkAnswers('unknown')
    else checkAnswers('local', () => 2_300)
    await director()
    expect(read(jane)).toBe(mine)
    expect((await retract()).complete).toBe(false)
    expect(read(jane)).toBe(mine)
    expect(pendingRetractions(s).map((p) => p.file)).toEqual([MEETING])
  }, 40_000)

  it('asks again after a slow cloud check and then reads the page', async () => {
    const contact = (role: string) => person('Contact One', role)
    await organize(withPeople(person('Jane Doe'), contact('lead')))
    const mine = read(jane).replace('managed_by: metis-okf\n', '')
    put(jane, mine)
    checkAnswers('local', (call) => (call === 1 ? 2_300 : 0))
    await organize(withPeople(person('Jane Doe', 'director'), contact('director')), DAY2)
    expect(read(jane)).toBe(mine)
    expect(read('people/contact-one.md')).toContain('director')
  }, 20_000)

  it('checks a large folder in small batches', async () => {
    const people = (role: string) => Array.from({ length: 250 }, (_, i) => person(`Contact ${i}`, role))
    await organize(withPeople(...people('lead')))
    const batches = checkAnswers('local')
    const r = await organize(withPeople(...people('director')), DAY2)
    expect((r.receipt?.filesWritten ?? 0) >= 250).toBe(true)
    expect(Math.max(...batches) <= 100).toBe(true)
  }, 20_000)

  it('keeps a cloud-only listed page whose size changed, and keeps the removal open', async () => {
    const mine = await janeWithoutMarker()
    cloudOnly()
    await director()
    expect(read(jane)).toBe(mine)
    expect((await retract()).complete).toBe(false)
    expect(read(jane)).toBe(mine)
  })

  it('retries a removal once the cloud check answers again', async () => {
    await organize(brainWith(1))
    checkAnswers('unknown')
    expect((await retract()).complete).toBe(false)
    expect(existsSync(page('meetings/zephyr-kickoff.md'))).toBe(true)
    useStorageForTests()
    expect((await retract()).complete).toBe(true)
    expect(mentioning('zephyr')).toEqual([])
  })

  it('counts an unchecked page of an earlier version and says how many were left', async () => {
    put('meetings/old-sync.md', '---\nmanaged_by: metis-okf\n---\nzephyr\n')
    cloudOnly('old-sync') // the pages this run writes are on this device
    await organize(brainWith(1))
    expect(readOkfState(brainDir(s)).lastRunDate).toBe('2026-11-30')
    const forgot = await forgetPersonWithReceipt(s, 'Jane Doe')
    expect(forgot.ok).toBe(false)
    expect(JSON.stringify(forgot)).toContain('1 page was left untouched')
    expect((await retract()).complete).toBe(false)
    expect(existsSync(page('meetings/old-sync.md'))).toBe(true)
  })

  it('counts a page of an earlier version that cannot be opened', async () => {
    put('meetings/old-sync.md', '---\nmanaged_by: metis-okf\n---\nzephyr\n')
    const giveBack = refuseReading(page('meetings/old-sync.md'))
    try {
      expect((await retract()).complete).toBe(false)
      expect(existsSync(page('meetings/old-sync.md'))).toBe(true)
    } finally {
      giveBack()
    }
  })
})

describe('copies of our pages', () => {
  const copies = [
    'people/jane-doe (my copy).md',
    'people/jane-doe-LAPTOP.md',
    'people/jane-doe (conflicted copy 2026-06-01).md',
    'people/Jane.md'
  ]

  it('the daily clean-up leaves renamed and conflict copies, and a deleted meeting removes them', async () => {
    await organize(withPeople(person('Jane Doe')))
    const text = `${read('people/jane-doe.md')}\ntyped by hand\n`
    for (const copy of copies) put(copy, text)
    put('people/former-contact.md', text)
    const r = await organize(brainWith(1), DAY2)
    expect(existsSync(page('people/jane-doe.md'))).toBe(false)
    expect(existsSync(page('people/former-contact.md'))).toBe(false)
    for (const copy of copies) expect(read(copy)).toBe(text)
    expect(r.receipt?.filesKept).toBe(copies.length)
    expect((await retractMeeting(s, MEETING, { reason: 'confidential' })).complete).toBe(true)
    for (const copy of copies) expect(existsSync(page(copy))).toBe(false)
  })
})

describe('the daily run during a rebuild', () => {
  const rebuilding = (pending: boolean) => async (): Promise<BrainRead> => {
    const brain = brainWith(pending ? 0 : 1)
    return { ...brain, index: { ...brain.index, replayPending: pending } }
  }
  const daily = (over: Record<string, unknown>) =>
    triggerOkfOrganize(deps(over), { force: false, reason: 'daily-tick' })

  it('does nothing and leaves the day open until the replay is over', async () => {
    mkdirSync(mirror(), { recursive: true })
    expect((await daily({ readBrainDashboard: rebuilding(true) })).ran).toBe(false)
    expect(filesUnder(mirror())).toEqual([])
    expect(readOkfState(brainDir(s)).lastRunDate).toBe(null)
    expect((await daily({ readBrainDashboard: rebuilding(false) })).ran).toBe(true)
    expect(mentioning('zephyr').length > 0).toBe(true)
  })

  it('reads the brain once for two ticks at the same moment', async () => {
    const d = deps()
    const tick = () => triggerOkfOrganize(d, { force: false, reason: 'daily-tick' })
    await Promise.all([tick(), tick()])
    expect(d.readBrainDashboard.mock.calls.length).toBe(1)
  })
})
