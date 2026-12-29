// Long use: the generated meetings and the shim's encryption held against the app's own writer, readers and decoder,
// and the verdict rules of the driver. On any host.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { getPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { safeStorage } from 'electron'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let testSettings: Settings
vi.mock('electron')
vi.mock('../../src/main/store', () => ({ getSettings: () => testSettings }))

import { canonicalSourceRootId } from '../../src/main/brain/inputs'
import { composeSavedMeeting } from '../../src/main/features/meetings/compose-saved-meeting'
import { readLegacyTranscript } from '../../src/main/features/meetings/legacy-transcript'
import { readMeetingFields } from '../../src/main/features/meetings/meeting-document'
import { slug, stamp } from '../../src/main/features/meetings/transcript-document-format'
import { clearHistoryReadCache, listMeetings, searchMeetings } from '../../src/main/history-read'
import { useStorageForTests } from '../../src/main/infra/storage/meetings-storage'
import { decodeSavedResult, isEncryptedFile } from '../../src/main/transcripts'

// The specifier is built at run time, so this file type-checks without declarations for the scripts.
const load = async (name: string): Promise<any> => import(/* @vite-ignore */ `./${name}`)
const { encryptFiles, nameHelpers, takeOrder } = createRequire(__filename)('./weak-pc/shim.cjs')

const COUNT = 60
let meetings: any[]
let folder: string

beforeAll(async () => {
  meetings = (await load('lib/many-meetings.mjs')).manyMeetings({ count: COUNT, seed: 3 })
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'metis-long-use-'))
  testSettings = { meetingsFolder: folder, encryptTranscripts: false, profile: {} } as Settings
  for (const meeting of meetings) writeFileSync(join(folder, meeting.name), meeting.markdown)
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const linesOf = (markdown: string) => readLegacyTranscript(markdown, Date.parse(readMeetingFields(markdown).date!))

/** Every meeting is a row with its own title, and its rare word finds it alone. */
async function expectHistory(): Promise<void> {
  clearHistoryReadCache()
  const rows = await listMeetings()
  expect(rows.filter((row) => row.locked || row.unavailable || row.notDownloaded)).toEqual([])
  expect(rows.map((row) => row.title).sort()).toEqual(meetings.map((meeting) => meeting.title).sort())
  for (const meeting of [meetings[0], meetings[19], meetings[COUNT - 1]]) {
    const row = rows.find((one) => one.title === meeting.title)!
    expect(row.date).toBe(readMeetingFields(meeting.markdown).date)
    expect(row.participants.length).toBeGreaterThan(1)
    const found = await searchMeetings(meeting.rareWord)
    expect(found.total).toBe(1)
    expect(found.hits[0]!.title).toBe(meeting.title)
    expect(found.hits[0]!.snippet).toContain(meeting.rareWord)
  }
}

describe('the generated meetings', () => {
  it('are the same on every run, and another seed gives others', async () => {
    const { manyMeetings } = await load('lib/many-meetings.mjs')
    expect(manyMeetings({ count: COUNT, seed: 3 })).toEqual(meetings)
    expect(manyMeetings({ count: COUNT, seed: 4 })[0].markdown).not.toBe(meetings[0].markdown)
  })

  it('make every twentieth an hour of 400 lines, and say each rare word in one meeting only', () => {
    expect(new Set(meetings.map((meeting) => meeting.name)).size).toBe(COUNT)
    meetings.forEach((meeting, i) => {
      const lines = linesOf(meeting.markdown)
      expect(lines).toHaveLength(Number(readMeetingFields(meeting.markdown).lines))
      if (i % 20 === 19) expect([meeting.minutes, lines.length]).toEqual([60, 400])
      else expect(lines.length >= 40 && lines.length <= 380 && meeting.minutes <= 55).toBe(true)
      expect(meetings.filter((other) => other.markdown.includes(meeting.rareWord))).toEqual([meeting])
    })
  })

  it('are byte for byte what the app writes with encryption off, under the name it gives them', async () => {
    for (const meeting of meetings) {
      const fields = readMeetingFields(meeting.markdown)
      const startedAt = Date.parse(fields.date!)
      const written = await composeSavedMeeting(testSettings, {
        title: 'words from the call',
        mode: 'meeting',
        startedAt,
        lines: linesOf(meeting.markdown).map(({ lang: _lang, ...line }) => line),
        recap: meeting.markdown.split('## Notes & follow-ups\n\n')[1].split('\n\n## Full transcript')[0],
        recapStatus: 'complete',
        durationMs: Number(fields.duration_ms)
      })
      expect(written.document).toBe(meeting.markdown)
      expect(`${stamp(startedAt)}-${slug(written.title)}.md`).toBe(meeting.name)
    }
  })

  it('are read by History: title, date, people and search', expectHistory)
})

describe("the shim's encryption", () => {
  it("gives files the app's own decoder reads, under names without the title", async () => {
    const paths = meetings.map((meeting) => join(folder, meeting.name))
    expect(await encryptFiles(paths, safeStorage)).toEqual({ count: COUNT })
    const names = readdirSync(folder).sort()
    expect(names).toHaveLength(COUNT)
    for (const name of names) expect(name).toMatch(/^\d{4}-\d{2}-\d{2}_\d{6}-[0-9a-f]{12}\.md$/)
    for (const meeting of meetings) {
      const path = join(folder, names.find((name) => name.startsWith(meeting.name.slice(0, 17)))!)
      expect(isEncryptedFile(path)).toBe(true)
      expect(decodeSavedResult(readFileSync(path))).toMatchObject({ ok: true, text: meeting.markdown })
    }
    await expectHistory()
  })

  it('keeps a name that already carries no title, which is how the driver knows its files', async () => {
    const path = join(folder, '2026-01-05_100000-0123456789ab.md')
    writeFileSync(path, meetings[0].markdown)
    expect(await encryptFiles([path], safeStorage)).toEqual({ count: 1 })
    expect(decodeSavedResult(readFileSync(path))).toMatchObject({ ok: true, text: meetings[0].markdown })
    rmSync(path)
  })
})

describe('what the shim does once a second in the running app', () => {
  const app = {
    getAppMetrics: () => [
      { type: 'Utility', pid: 7, name: 'speech' },
      { type: 'Tab', pid: 8 }
    ]
  }
  const given = (name: string): any => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  let dir: string
  let path: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metis-order-'))
    path = join(dir, '2026-01-05_110000-0123456789ab.md')
    writeFileSync(path, meetings[0].markdown)
    writeFileSync(join(dir, 'encrypt.json'), JSON.stringify({ files: [path] }))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('never waits for the disk, whose pauses the report would charge to the app', async () => {
    const fs = createRequire(__filename)('node:fs')
    // Some systems carry a name without its function.
    const names = Object.keys(fs).filter((name) => name.endsWith('Sync') && typeof fs[name] === 'function')
    const calls = names.map((name) => vi.spyOn(fs, name))
    let waited: string[]
    try {
      await takeOrder(dir, safeStorage)
      await nameHelpers(dir, app)
      waited = names.filter((_name, i) => calls[i]!.mock.calls.length > 0)
    } finally {
      for (const call of calls) call.mockRestore()
    }
    expect(waited).toEqual([])
    expect(given('encrypt.done.json')).toEqual({ count: 1 })
    expect(existsSync(join(dir, 'encrypt.json'))).toBe(false)
    expect(isEncryptedFile(path)).toBe(true)
    expect(given('processes.json')).toEqual({ 7: 'speech' })
  })

  it('leaves alone what is not a whole order, and does not hide that its answer could not be saved', async () => {
    writeFileSync(join(dir, 'encrypt.json'), '{"files":[')
    await takeOrder(dir, safeStorage)
    expect(readdirSync(dir).sort()).toEqual(['2026-01-05_110000-0123456789ab.md', 'encrypt.json'])
    writeFileSync(join(dir, 'encrypt.json'), '{"files":[]}')
    mkdirSync(join(dir, 'encrypt.done.json.tmp'))
    await expect(takeOrder(dir, safeStorage)).rejects.toThrow()
  })
})

describe('the verdict rules', () => {
  const driver = () => load('windows-long-use.mjs')

  it('do not count a row that was not reached as passed', async () => {
    const { ROWS, everyRow } = await driver()
    const rows = everyRow([{ id: 'fill', name: ROWS.fill, pass: true, seconds: 1, detail: '', pictures: [] }])
    expect(rows.map((row: any) => row.id)).toEqual(Object.keys(ROWS))
    expect(rows.filter((row: any) => row.pass).map((row: any) => row.id)).toEqual(['fill'])
  })

  it('fail a figure over five times its target or over its own limit, and a figure that is missing', async () => {
    const { overLimit } = await driver()
    const figure = (value: number | null, target?: number, limit?: number) => ({ value, target, limit })
    expect(overLimit([figure(5, 1), figure(6, 1, 6), figure(900)])).toEqual([])
    const over = [figure(5.01, 1), figure(7, 1, 6), figure(Number.NaN, 1), figure(undefined as never, 1)]
    expect(overLimit(over)).toEqual(over)
  })

  it('write every figure with its bounds, and say how many rows fail', async () => {
    const { figureText, summaryMarkdown } = await driver()
    expect(figureText({ what: 'first rows', value: 1.5, unit: 's', target: 1 })).toBe(
      'first rows 1.5 s (target 1, limit 5)'
    )
    expect(figureText({ what: 'memory', value: 900, unit: 'MB' })).toBe('memory 900 MB')
    expect(figureText({ what: 'freeze', value: 9, unit: 'ms', where: 'the main process', limit: 5 })).toBe(
      'freeze 9 ms (the main process, limit 5)'
    )
    const row = { name: 'A: x', pass: true, seconds: 2, detail: 'one|two\nthree', figures: [] }
    expect(summaryMarkdown([row])).toContain('all 1 rows PASS')
    const report = summaryMarkdown([row, { ...row, pass: false }])
    expect(report).toContain('1 of 2 rows FAIL')
    expect(report).toContain('one/two three')
  })
})

describe('the rules that keep a row honest', () => {
  const driver = () => load('windows-long-use.mjs')

  // On a hosted Windows runner the temp folder has a short 8.3 name, which only the native realpath opens.
  it('give the meetings folder the id the app gives it', async () => {
    const { sourceRootIdOf } = await driver()
    expect(sourceRootIdOf(folder)).toBe(await canonicalSourceRootId(folder))
  })

  it('name the longest stop, the window or the main process, and when it ended', async () => {
    const { FROZEN, MAIN_FROZEN, freezeProbe } = await driver()
    const from = Date.UTC(2026, 0, 5, 10)
    vi.useFakeTimers({ now: from })
    try {
      let draw = (_at: number): void => {}
      let answer = (): void => {}
      const page = { ask: () => new Promise<void>((done) => (answer = done)) }
      const run = (code: string): any =>
        new Function('window', 'performance', 'requestAnimationFrame', `return ${code}`)(
          page,
          { now: () => Date.now() - from },
          (next: typeof draw) => (draw = next)
        )
      const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
      const frame = () => draw(Date.now() - from)
      expect(run(FROZEN)).toBeNull()

      run(freezeProbe('window.ask()'))
      await pass(300)
      frame()
      await pass(100)
      answer()
      await pass(0)
      const first = { ms: 400, where: 'the main process, until 2026-01-05T10:00:00.400Z' }
      expect(run(FROZEN)).toEqual(first)
      // The next question comes 100 ms later. A shorter wait changes neither the length nor the time.
      await pass(150)
      answer()
      frame()
      await pass(0)
      expect(run(FROZEN)).toEqual(first)

      await pass(100 + 30_000)
      const waiting = { ms: 30_000, where: 'the main process, still not answering' }
      expect(run(FROZEN)).toEqual(waiting)
      // Behind another window the page draws no frames: only the main process counts.
      frame()
      expect(run(FROZEN)).toEqual({ ms: 30_100, where: 'between two frames, until 2026-01-05T10:00:30.650Z' })
      expect(run(MAIN_FROZEN)).toEqual(waiting)
    } finally {
      vi.useRealTimers()
    }
  })

  it('accept a dashboard page only for what it read from the store, never for an empty state', async () => {
    const { pageProofs } = await driver()
    const titles = meetings.map((meeting) => meeting.title)
    const proofs = pageProofs(titles) as Record<string, string>
    const filled = {
      today: 'Met last:\nClient Larkspur 19',
      deals: 'Deals\nLarkspur 10 phase 0',
      accounts: 'Accounts\nClient Larkspur 3',
      meetings: `Meetings\n${titles[7]}`,
      coaching: '1900 indexed calls not analysed yet.',
      graph: 'GOING COLD\nClient Larkspur 20',
      stats: '1900\nMeetings read'
    }
    const topicAlone = titles[7].replace(/ \d+$/, '')
    for (const [page, text] of Object.entries(filled)) {
      const proof = new RegExp(proofs[page]!, 'i')
      expect(proof.test(text), page).toBe(true)
      const empty = `Deals appear here after Métis extracts them. 0 Meetings read. 0 of 0 calls. ${topicAlone}`
      expect(proof.test(empty), page).toBe(false)
    }
  })

  it('compare only the processes that live through both samples', async () => {
    const { lasting } = await driver()
    const main = { pid: 1, startedMs: 10 }
    const helper = { pid: 2, startedMs: 20 }
    // A probe of a second or two, and another process that got its id.
    expect(lasting([main, helper], [main, { pid: 2, startedMs: 30 }, { pid: 3, startedMs: 40 }])).toEqual([main])
  })

  it('say which processes the memory moved in', async () => {
    const { changedMemory } = await driver()
    const third = [
      ['main', 500],
      ['renderer', 300],
      ['utility a', 40]
    ]
    const last = [
      ['main', 900],
      ['renderer', 320],
      ['utility b', 60]
    ]
    expect(changedMemory(third, last)).toBe('main 500 to 900, utility b 0 to 60')
  })

  it('name every utility process and every PowerShell helper', async () => {
    const { namedKind } = await load('lib/windows-host.mjs')
    expect(namedKind('utility', 'Metis.exe --type=utility --utility-sub-type=audio.mojom.AudioService')).toBe(
      'utility audio.mojom.AudioService'
    )
    expect(namedKind('utility', 'Metis.exe --type=utility')).toBe('utility unnamed')
    const shell = 'C:\\Windows\\powershell.exe -NoProfile -NonInteractive'
    expect(namedKind('other', `${shell} -Command "Get-CimInstance Win32_Process | ConvertTo-Json"`)).toBe(
      'other powershell Get-CimInstance Win32_Process'
    )
    expect(namedKind('other', `${shell} -File C:\\app\\metis-keywatch.ps1`)).toBe('other metis-keywatch.ps1')
    expect(namedKind('other', `${shell} -Command "1"`)).toBe('other powershell inline command')
    expect(namedKind('gpu', '')).toBe('gpu')
  })

  it('keep the exit code of a process, so a second copy that crashed is not a hand-over', async () => {
    const { startApp } = await load('lib/windows-host.mjs')
    const app = startApp(process.execPath, { profile: folder, args: ['-e', 'process.exit(3)'] })
    await vi.waitFor(() => expect(app.exited()).toBe(true), { timeout: 10_000 })
    expect(app.code()).toBe(3)
  })

  it('start the app at the priority a click gives it, not at the lower one of a GitHub step', async () => {
    const { startApp } = await load('lib/windows-host.mjs')
    const said = join(folder, 'priority.txt')
    const tell = `require('fs').writeFileSync(${JSON.stringify(said)}, String(require('os').getPriority()))`
    const app = startApp(process.execPath, { profile: folder, args: ['-e', tell] })
    await vi.waitFor(() => expect(app.exited()).toBe(true), { timeout: 10_000 })
    expect(Number(readFileSync(said, 'utf8'))).toBe(process.platform === 'win32' ? 0 : getPriority())
  })

  it('call a row the time did not reach not run, never a pass or a failure', async () => {
    const { ROWS, everyRow, summaryMarkdown } = await driver()
    const report = summaryMarkdown(
      everyRow([{ id: 'fill', name: ROWS.fill, pass: true, seconds: 1, detail: '', pictures: [] }])
    )
    expect(report).toContain(`${Object.keys(ROWS).length - 1} of ${Object.keys(ROWS).length} rows NOT RUN`)
    expect(report).not.toContain('FAIL')
  })

  it('run the rows that lose data before the long one', async () => {
    const { ROWS } = await driver()
    const ids = Object.keys(ROWS)
    expect(ids.at(-1)).toBe('twelve')
    for (const id of ['power', 'window', 'helper', 'aiaway', 'moved']) {
      expect(ids.indexOf(id)).toBeGreaterThan(ids.indexOf('memory'))
    }
  })
})

describe("what a row does about the machine's disk", () => {
  const driver = () => load('windows-long-use.mjs')
  const refusal = (code: string) => Object.assign(new Error(code), { code })

  it('tries a refused rename again for 15 seconds, and no other failure', async () => {
    const { renameWhenFree } = await driver()
    const waits: number[] = []
    const wait = async (ms: number) => void waits.push(ms)
    const refusing = (times: number, code: string) =>
      vi.fn(() => {
        if (times-- > 0) throw refusal(code)
      })
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      const rename = refusing(2, code)
      await renameWhenFree('a', 'b', { rename, wait })
      expect(rename).toHaveBeenCalledTimes(3)
    }
    waits.length = 0
    await expect(renameWhenFree('a', 'b', { rename: refusing(1000, 'EPERM'), wait })).rejects.toThrow('EPERM')
    expect(waits).toEqual(Array<number>(60).fill(250))
    const gone = refusing(1000, 'ENOENT')
    await expect(renameWhenFree('a', 'b', { rename: gone, wait })).rejects.toThrow('ENOENT')
    expect(gone).toHaveBeenCalledTimes(1)
  })

  it('counts the stops the app wrote down during the row only, also across a new log file', async () => {
    const { logMark, logSince, stallFigure } = await driver()
    const dir = mkdtempSync(join(tmpdir(), 'metis-stalls-'))
    const log = join(dir, 'main.log')
    const lag = (ms: number) => `[warn]  [stall-monitor] main thread lag ${ms}ms undefined\n`
    try {
      const none = logMark(log)
      expect(stallFigure(logSince(log, none))).toEqual({ what: 'the app says it stopped', value: 0, unit: 'times' })
      writeFileSync(log, `10:00 ${lag(9000)}`)
      const mark = logMark(log)
      // The monitor's own line for the same stop is not a second one.
      appendFileSync(log, `[warn]  [main-stall-monitor] main-thread stall detected {}\n${lag(1200)}`)
      appendFileSync(log, '[error] [stall-monitor] main thread stall 6000ms undefined\n')
      const twice = { what: 'the app says it stopped', value: 2, unit: 'times, longest 6000 ms' }
      expect(stallFigure(logSince(log, mark))).toEqual(twice)
      renameSync(log, join(dir, 'main.old.log'))
      writeFileSync(log, `10:05 ${lag(1500)}`)
      expect(stallFigure(logSince(log, mark))).toEqual({ ...twice, value: 3 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
