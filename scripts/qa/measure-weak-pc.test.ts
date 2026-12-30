// The weak-PC proof on Windows: scoring, limits, the test-only shim and the verdict rule, on any host.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tinyAsrFilesFor } from '../../src/shared/tinyasr-packs'

// The specifier is built at run time, so this file type-checks before the modules exist.
const load = async (name: string): Promise<any> => import(/* @vite-ignore */ `./${name}`)
const ROOT = resolve(__dirname, '../..')
const dirs: string[] = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'metis-weak-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const SENTENCE =
  'the team will meet on monday morning to review the plan for the week please bring the latest notes ' +
  'and the list of open questions we will decide what to finish first and what can wait until friday'

describe('scoring the saved text', () => {
  it('counts a few misheard words as errors, not as lost speech', async () => {
    const { scoreTranscript } = await load('weak-pc/speech.mjs')
    const score = scoreTranscript(SENTENCE, SENTENCE.replace('monday', 'sunday').replace('latest', 'late test'))
    expect(score.wer).toBeGreaterThan(0)
    expect(score.wordsLost).toBe(0)
  })

  it('counts a dropped passage as lost words', async () => {
    const { scoreTranscript } = await load('weak-pc/speech.mjs')
    const words = SENTENCE.split(' ')
    const score = scoreTranscript(SENTENCE, [...words.slice(0, 10), ...words.slice(25)].join(' '))
    expect(score.wordsLost).toBe(15)
  })

  it('shows a miss too short to fail the job next to the zero', async () => {
    const { scoreTranscript } = await load('weak-pc/speech.mjs')
    const { wordsFigure } = await load('measure-weak-pc.mjs')
    const score = scoreTranscript(SENTENCE, SENTENCE.split(' ').slice(9).join(' '))
    expect(score.wordsLost).toBe(0)
    expect(wordsFigure(score)).toMatch(/^0 \(longest miss: 9 words, word error rate 0\.\d+\)$/)
  })

  it('ignores case, accents and punctuation', async () => {
    const { scoreTranscript } = await load('weak-pc/speech.mjs')
    expect(scoreTranscript('Notre équipe, se réunit.', 'notre equipe se reunit').wer).toBe(0)
  })
})

// The fake sound card feeds one recording to both sides, so the saved meeting holds every sentence twice.
const [FIRST, SECOND] = [SENTENCE.split(' ').slice(0, 18).join(' '), SENTENCE.split(' ').slice(18).join(' ')]
const BOTH_SIDES = [
  { speaker: 'you', text: FIRST },
  { speaker: 'them', text: FIRST },
  { speaker: 'them', text: SECOND },
  { speaker: 'you', text: SECOND }
]

describe('a recording both sides hear', () => {
  it('scores your own lines and reports the other side as information', async () => {
    const { scoreTranscript } = await load('weak-pc/speech.mjs')
    const { scoreSaved } = await load('measure-weak-pc.mjs')
    // Every line together reads the second copy as errors although no word is lost.
    expect(scoreTranscript(SENTENCE, BOTH_SIDES.map((line) => line.text).join(' ')).wer).toBeGreaterThan(0.5)
    const { savedText, score, other } = scoreSaved(SENTENCE, BOTH_SIDES)
    expect(savedText).toBe(SENTENCE)
    expect(score).toMatchObject({ wer: 0, wordsLost: 0 })
    expect(other).toMatchObject({ text: SENTENCE, score: { wer: 0 } })
  })

  it('does not let the other side stand in for words your own lines lost', async () => {
    const { scoreSaved } = await load('measure-weak-pc.mjs')
    const { score } = scoreSaved(SENTENCE, BOTH_SIDES.slice(0, 3))
    expect(score.wordsLost).toBe(SENTENCE.split(' ').length - 18)
  })

  it('times the first words from your own bubbles, preview included, and nothing else', async () => {
    const { OWN_TRANSCRIPT, openingShown } = await load('measure-weak-pc.mjs')
    // The panel's line of explanation has "on" and "the": three real words must not pass as five.
    expect(openingShown(SENTENCE, 'team will meet')).toBe(false)
    expect(openingShown(SENTENCE, 'the team will meet on')).toBe(true)
    // The probe reads what follows the name label in each of your own bubbles.
    const bubble = (name: string, said: string) => ({
      textContent: name,
      parentElement: { textContent: name + said }
    })
    const asked: string[] = []
    const document = { querySelectorAll: (query: string) => (asked.push(query), [bubble('You', 'the team will')]) }
    expect(new Function('document', `return ${OWN_TRANSCRIPT}`)(document)).toBe('the team will')
    expect(asked).toEqual(['div.justify-end > div > span.uppercase:first-child'])
  })

  it('reports the engine cost per second of sound, and the busy share while both sides talk', async () => {
    const { decodeMetric, summaryMarkdown } = await load('measure-weak-pc.mjs')
    const row = { kind: 'decode', audioMs: 10_000, busyMs: 3_000 }
    const metric = decodeMetric([{ kind: 'hardware' }, row, row], 10)
    expect(metric.value).toBe(0.3)
    expect(metric.says).toContain('busy 0.6 of the clock while both sides talk')
    expect(summaryMarkdown({ faults: [], metrics: { W1: metric } })).toContain(
      '| W1 | Live speech: decode time / speech time | 0.3 (engine seconds per second of speech'
    )
    // Previews decode the same ten seconds again and again: 40 s of sound at 0.4, for 20 s of speech on two sides.
    const previews = [2, 4, 6, 8, 10, 10].map((s) => ({ kind: 'decode', audioMs: s * 1000, busyMs: s * 400 }))
    expect(decodeMetric(previews, 10).value).toBe(0.8)
    expect(decodeMetric([], 10)).toEqual({ notMeasured: 'no speech window reached a speech helper' })
  })

  it('names the engines that decoded in the meeting, and the second listen after it apart', async () => {
    const { decodesOfMeeting, decodeSummary } = await load('measure-weak-pc.mjs')
    const row = (engine: string, endedAt: number) => ({ kind: 'decode', engine, busyMs: 1500, endedAt })
    const rows = [
      { kind: 'hardware' },
      row('cohere', 90),
      row('whisper', 150),
      row('whisper', 200),
      row('parakeet', 260)
    ]
    const { live, later } = decodesOfMeeting(rows, 100, 200)
    expect(decodeSummary(live)).toEqual({ engine: 'whisper', windows: 2, busySeconds: 3 })
    expect(decodeSummary(later)).toEqual({ engine: 'parakeet', windows: 1, busySeconds: 1.5 })
    const neverSaved = decodesOfMeeting(rows, 100)
    expect(decodeSummary(neverSaved.live).engine).toBe('whisper and parakeet')
    expect(decodeSummary(neverSaved.later)).toEqual({ engine: 'none', windows: 0, busySeconds: 0 })
  })

  it('waits for the speech model of the PC before Start, and says so when it does not come', async () => {
    const { waitForOwnModel } = await load('measure-weak-pc.mjs')
    const page = (...states: unknown[]) => ({
      evaluate: async (expression: string) => {
        expect(expression).toBe('window.toto.whisperTierState()')
        const next = states.length > 1 ? states.shift() : states[0]
        if (next instanceof Error) throw next
        return next
      }
    })
    const app = (exited = false) => ({ exited: () => exited })
    const loading = { ready: false, status: 'downloading' }
    expect(await waitForOwnModel(page(new Error('no answer yet'), loading, { ready: true }), app())).toMatchObject({
      ready: true
    })
    const failed = { ready: false, status: 'error', error: 'the disk is full' }
    expect(await waitForOwnModel(page(failed), app(), 5)).toMatchObject({ ready: false, error: 'the disk is full' })
    const gone = await waitForOwnModel(page(loading), app(true))
    expect(gone.ready).toBe(false)
    expect(gone.seconds).toBeLessThan(5)
    const source = readFileSync(join(ROOT, 'scripts/qa/measure-weak-pc.mjs'), 'utf8')
    const waits = source.indexOf('await waitForOwnModel(page, app, undefined, details.asrEngine)')
    expect(waits).toBeGreaterThan(0)
    expect(waits).toBeLessThan(source.indexOf('await click(page, BAR)'))
  })

  it('waits for the TinyASR card of a PC that got TinyASR', async () => {
    const { waitForOwnModel } = await load('measure-weak-pc.mjs')
    const states = ['downloading', 'selected']
    const speechModels = async () => ({
      cards: [{ id: 'tinyasr-v1', state: states.length > 1 ? states.shift() : states[0] }]
    })
    const page = {
      evaluate: (expression: string) => new Function('window', `return ${expression}`)({ toto: { speechModels } })
    }
    expect(await waitForOwnModel(page, { exited: () => false }, 5_000, 'tinyasr')).toMatchObject({ ready: true })
    expect(states).toEqual(['selected'])
  })

  it('expects the files a new English computer downloads', async () => {
    const { TINYASR_FILES } = await load('measure-weak-pc.mjs')
    const files = tinyAsrFilesFor('auto', 'en-US')
    expect(TINYASR_FILES).toEqual(Object.fromEntries(files.map((file) => [file.filename, file.bytes])))
    expect(files.reduce((sum, file) => sum + file.bytes, 0)).toBe(70_291_291)
  })

  it('fails a weak PC that did not get, run and keep to TinyASR', async () => {
    const { speechModelProblem, TINYASR_FILES, hardFaults } = await load('measure-weak-pc.mjs')
    const good = { asrEngine: 'tinyasr', ran: 'tinyasr', bytes: { tinyasr: 70_291_291 }, files: TINYASR_FILES }
    expect(speechModelProblem(good)).toBeNull()
    expect(speechModelProblem({ ...good, asrEngine: 'whisper' })).toMatch(/did not get TinyASR/)
    expect(speechModelProblem({ ...good, ran: 'tinyasr and whisper' })).toMatch(/TinyASR alone/)
    expect(speechModelProblem({ ...good, files: { ...TINYASR_FILES, 'fr-de.tzf.gz': 1 } })).toMatch(/fr-de/)
    expect(speechModelProblem({ ...good, files: { ...TINYASR_FILES, 'ja.tzf.gz': 9 } })).toMatch(/ja\.tzf\.gz/)
    const second = { ...good, bytes: { ...good.bytes, 'whisper-sherpa': 161_000_000 } }
    expect(speechModelProblem(second)).toMatch(/second speech model.*whisper-sherpa/)
    const ran = { started: true, crashed: null, limits: null, savedText: 'words', wordsLost: 0 }
    expect(hardFaults({ ...ran, model: speechModelProblem(second) })).toHaveLength(1)
  })

  it('sums the memory of each kind of process', async () => {
    const { memoryByKind } = await load('measure-weak-pc.mjs')
    const row = (kind: string, mb: number) => ({ kind, rssBytes: mb * 1024 ** 2 })
    expect(memoryByKind([row('main', 100), row('utility', 500), row('main', 30)])).toBe('utility 500, main 130')
  })
})

describe('the microphone file', () => {
  it('is 16-bit mono PCM with the silence asked for', async () => {
    const { wavFromClips } = await load('weak-pc/speech.mjs')
    const wav = wavFromClips([new Float32Array(16000).fill(0.5), new Float32Array(16000).fill(-1)], {
      leadSeconds: 0.5,
      gapSeconds: 1
    })
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(24)).toBe(16000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.readUInt32LE(40)).toBe((8000 + 16000 + 16000 + 16000) * 2)
    expect(wav.readInt16LE(44 + 8000 * 2)).toBe(Math.round(0.5 * 32767))
  })
})

const SHIM = resolve(__dirname, 'weak-pc/shim.cjs')
const run = (code: string, env: Record<string, string>) =>
  JSON.parse(execFileSync(process.execPath, ['-e', code], { env: { ...process.env, ...env }, encoding: 'utf8' }))
const HARDWARE = `require(${JSON.stringify(SHIM)}); const os = require('node:os');
process.stdout.write(JSON.stringify({ cpus: os.cpus().length, gib: os.totalmem() / 1024 ** 3, free: os.freemem() / 1024 ** 3 }))`

describe('the test-only shim', () => {
  it('shows the app a 2-core, 4 GB PC only when asked', () => {
    const seen = run(HARDWARE, { METIS_QA_WEAK_PC: '2,4,1.5' })
    expect(seen).toMatchObject({ cpus: 2, gib: 4 })
    expect(seen.free).toBeLessThanOrEqual(1.5)
    expect(run(HARDWARE, { METIS_QA_WEAK_PC: '' }).gib).not.toBe(4)
  })

  it('times each speech window a helper decodes', () => {
    const log = join(temp(), 'shim.jsonl')
    const code = `const { EventEmitter } = require('node:events')
const port = new EventEmitter(); port.postMessage = () => {}; process.parentPort = port
require(${JSON.stringify(SHIM)})
port.on('message', (e) => setTimeout(() => port.postMessage({ type: 'result', id: e.data.id, text: 'x' }), 30))
port.emit('message', { data: { type: 'warmup', id: 1 } })
port.emit('message', { data: { type: 'transcribe', id: 2, files: { kind: 'whisper' }, pcm: new ArrayBuffer(16000 * 4 * 2) } })
port.emit('message', { data: { type: 'transcribe', id: 3, files: {}, pcm: new ArrayBuffer(16000 * 4) } })
port.emit('message', { data: { type: 'transcribe', id: 4, pcm: new ArrayBuffer(16000 * 2) } })
port.emit('message', { data: { type: 'transcribe', id: 5, files: { kind: 'tinyasr' }, pcm: new ArrayBuffer(16000) } })
setTimeout(() => process.stdout.write('1'), 200)`
    run(code, { METIS_QA_WEAK_PC: '2,4,1.5', METIS_QA_WEAK_PC_LOG: log })
    const rows = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    // The rows are written without waiting for each other, so they land in any order.
    const windows = rows.filter((row) => row.kind === 'decode').sort((a, b) => b.audioMs - a.audioMs)
    expect(windows.map((row) => [row.audioMs, row.engine])).toEqual([
      [2000, 'whisper'],
      [1000, 'parakeet'],
      [500, 'whisper'],
      [250, 'tinyasr']
    ])
    expect(windows[0].busyMs).toBeGreaterThanOrEqual(20)
    for (const row of windows) expect(Math.abs(Date.now() - row.endedAt)).toBeLessThan(60_000)
  })

  it('goes into the built entries once, on a hosted runner only', async () => {
    const { injectShim } = await load('weak-pc/inject.mjs')
    const out = temp()
    mkdirSync(join(out, 'chunks'))
    writeFileSync(join(out, 'index.js'), '"use strict";const a=1;')
    writeFileSync(join(out, 'chunks', 'x.js'), '"use strict";')
    const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }
    expect(() => injectShim(out, {})).toThrow(/hosted/)
    expect(injectShim(out, hosted)).toEqual(['index.js'])
    expect(injectShim(out, hosted)).toEqual([])
    const text = readFileSync(join(out, 'index.js'), 'utf8')
    expect(text.startsWith('"use strict";require("./qa-weak-pc-shim.cjs");const a=1;')).toBe(true)
    expect(readFileSync(join(out, 'chunks', 'x.js'), 'utf8')).toBe('"use strict";')
  })

  it('is in no source the shipped app is built from', () => {
    const files = execFileSync('git', ['ls-files', 'src', 'electron.vite.config.*'], { cwd: ROOT, encoding: 'utf8' })
    const hits = files
      .split('\n')
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => readFileSync(join(ROOT, file), 'utf8').includes('METIS_QA_WEAK_PC'))
    expect(hits).toEqual([])
  })
})

describe('what keeps a process busy', () => {
  const call = (id: number, functionName: string, children: number[] = [], url = '') => ({
    id,
    children,
    callFrame: { functionName, url, lineNumber: 6 }
  })
  // One second: 100 ms idle, 600 ms blocked in one call, 300 ms idle with one short piece of work.
  const recorded = {
    nodes: [
      call(1, '(root)', [2, 3]),
      call(2, '(idle)'),
      call(3, 'onStart', [4], 'file:///app/out/main/index.js'),
      call(4, 'spawnSync')
    ],
    samples: [2, 4, 4, 2, 3, 2, 2],
    timeDeltas: [0, 100_000, 300_000, 300_000, 100_000, 50_000, 150_000]
  }

  it('names the blocked call with its path, and leaves idle time out', async () => {
    const { analyse } = (await load('weak-pc/profile.cjs')).default
    const figures = analyse(recorded)
    expect(figures).toMatchObject({ seconds: 1, busyPercent: 65 })
    expect(figures.top[0]).toBe('60 % spawnSync')
    expect(figures.stalls).toEqual([{ atMs: 100, ms: 600, stack: ['onStart index.js:7', 'spawnSync'] }])
  })

  it('reads the profiler only when asked: its own work must be in no figure', { timeout: 30_000 }, () => {
    const ask = JSON.stringify(join(temp(), 'ask'))
    const code = `const rows = []
require(${JSON.stringify(resolve(__dirname, 'weak-pc/profile.cjs'))}).watch((row) => rows.push(row), 'entry.js', ${ask})
for (const end = Date.now() + 400; Date.now() < end; );
setTimeout(() => {
  const before = rows.length
  require('node:fs').writeFileSync(${ask}, '')
  setInterval(() => {
    if (!rows.length) return
    process.stdout.write(JSON.stringify({ before, row: rows[0] }))
    process.exit(0)
  }, 50)
}, 1500)`
    const { before, row } = run(code, {})
    expect(before).toBe(0)
    expect(row.stalls[0].ms).toBeGreaterThan(300)
    expect(Math.abs(Date.now() - row.from)).toBeLessThan(30_000)
  })

  it('names what ran during the longest freeze, and nothing that ran before or after it', async () => {
    const { namesOfFreeze } = await load('measure-weak-pc.mjs')
    const at = (entry: string, atMs: number, ms: number) => ({
      entry,
      from: 1_000,
      stalls: [{ atMs, ms, stack: ['a', 'b', 'c', 'd'] }]
    })
    const profiles = [
      at('index.js', 100, 700),
      at('speech.js', 4_900, 1_100),
      at('index.js', 5_100, 300),
      at('late.js', 9_000, 400)
    ]
    expect(namesOfFreeze(profiles, 6_600, 594)).toBe('speech.js 1100 ms in b > c > d; index.js 300 ms in b > c > d')
    expect(namesOfFreeze(profiles, 20_000, 594)).toBe('no profiled process was at work for so long')
  })

  it('names a helper by the script it runs, never by its command line', async () => {
    const { helperName } = await load('lib/windows-host.mjs')
    const shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile'
    const inline = Buffer.from('Add-Type @"\npublic static class FgWin {', 'utf16le').toString('base64')
    expect(helperName(`${shell} -File "C:\\Users\\someone\\win-ax\\metis-keywatch.ps1" watch`)).toBe(
      'metis-keywatch.ps1'
    )
    expect(helperName(`${shell} -EncodedCommand ${inline}`)).toBe('FgWin')
    expect(helperName(`${shell} -Command "Get-Process"`)).toBe('powershell.exe')
    expect(helperName('')).toBe('unnamed')
  })

  it('ranks the processes of the tree and counts the ones that came later', async () => {
    const { busiest } = await load('lib/windows-host.mjs')
    const row = (pid: number, kind: string, cpuSeconds: number) => ({ pid, kind, cpuSeconds, rssBytes: 1024 ** 2 })
    const samples = [
      { wallMs: 0, processes: [row(1, 'main', 5), row(2, 'gpu', 1)] },
      { wallMs: 10_000, processes: [row(1, 'main', 5.5), row(2, 'gpu', 7), row(3, 'other', 0.1)] }
    ]
    expect(busiest(samples)).toEqual({
      startedDuringWindow: 1,
      processes: [
        { kind: 'gpu', percentOfOneCore: 60, memoryMb: 1 },
        { kind: 'main', percentOfOneCore: 5, memoryMb: 1 },
        { kind: 'other', percentOfOneCore: 1, memoryMb: 1 }
      ]
    })
  })

  it('keeps a process that ended, and tells two owners of one process id apart', async () => {
    const { busiest } = await load('lib/windows-host.mjs')
    const row = (pid: number, startedMs: number, kind: string, cpuSeconds: number) => ({
      pid,
      startedMs,
      kind,
      cpuSeconds,
      rssBytes: 1024 ** 2
    })
    const samples = [
      { wallMs: 0, processes: [row(1, 10, 'main', 5), row(2, 20, 'asr', 40)] },
      { wallMs: 5_000, processes: [row(1, 10, 'main', 5), row(2, 20, 'asr', 44)] },
      { wallMs: 10_000, processes: [row(1, 10, 'main', 5), row(2, 900, 'other', 1)] }
    ]
    expect(busiest(samples)).toEqual({
      startedDuringWindow: 1,
      processes: [
        { kind: 'asr', percentOfOneCore: 40, memoryMb: 1 },
        { kind: 'other', percentOfOneCore: 10, memoryMb: 1 },
        { kind: 'main', percentOfOneCore: 0, memoryMb: 1 }
      ]
    })
  })
})

describe('the walk', () => {
  it('counts a row it never reached as failed', async () => {
    const { ROWS, everyRow, summaryMarkdown } = await load('windows-walk.mjs')
    const total = Object.keys(ROWS).length
    const rows = everyRow([{ id: 'quit', name: ROWS.quit, pass: true, seconds: 1, detail: 'ended', pictures: [] }])
    expect(rows).toHaveLength(total)
    expect(summaryMarkdown(rows)).toContain(`${total - 1} of ${total} rows FAIL`)
  })

  it('takes a process list it cannot read for a failure, not for "nothing left"', async () => {
    const { nothingLeft } = await load('windows-walk.mjs')
    const unreadable = () => {
      throw new Error('ETIMEDOUT')
    }
    await expect(nothingLeft(unreadable, 10)).rejects.toThrow('could not be listed')
    await expect(nothingLeft(() => 3, 10)).rejects.toThrow('3 processes')
    await expect(nothingLeft(() => 0, 10)).resolves.toBeUndefined()
  })
})

describe('the job object', () => {
  it('starts the app inside 2 processors and 4 GB and reads what the launcher says', async () => {
    const { launcherScript, parseLauncher } = await load('weak-pc/job.mjs')
    const script = launcherScript("C:\\it's\\Metis.exe", ['--a=b c'], { affinity: 3, memoryBytes: 4 * 1024 ** 3 })
    expect(script).toContain("'C:\\it''s\\Metis.exe'")
    expect(script).toContain('4294967296')
    expect(script).toContain('0x10 -bor 0x200')
    expect(script.indexOf('::Apply(')).toBeLessThan(script.indexOf('Process]::Start('))
    expect(parseLauncher('PID 41\r\nSTARTED 1000\r\nPEAK 5\r\nEXIT 0\r\n')).toEqual({
      pid: 41,
      startedMs: 1000,
      peakBytes: 5,
      exitCode: 0
    })
    expect(parseLauncher('')).toEqual({ pid: null, startedMs: null, peakBytes: null, exitCode: null })
  })
})

describe('what fails the job', () => {
  const good = { started: true, crashed: null, limits: null, savedText: 'words', wordsLost: 0 }

  it('passes a slow but complete run', async () => {
    const { hardFaults } = await load('measure-weak-pc.mjs')
    expect(hardFaults(good)).toEqual([])
  })

  it.each([
    [{ started: false }, /did not start/],
    [{ crashed: 'the main process exited' }, /crash/],
    [{ crashes: '1 crash dumps' }, /on the way: 1 crash dumps/],
    [{ limits: 'affinity 15' }, /limits/],
    [{ savedText: '' }, /no text/],
    [{ savedText: null }, /no text/],
    [{ wordsLost: 12 }, /12 words lost/]
  ])('fails on %o', async (change, message) => {
    const { hardFaults } = await load('measure-weak-pc.mjs')
    expect(hardFaults({ ...good, ...change }).join('; ')).toMatch(message)
  })

  it('fails on a figure over its limit and on one that is missing, not on one between target and limit', async () => {
    const { overLimit } = await load('measure-weak-pc.mjs')
    const value = (v: number | string) => ({ value: v })
    const met = { W1: value(0.35), W2: value(4), W4: value(1.3), W5: value('4.3 / 6.6'), W6: value(594), W7: value(3) }
    expect(overLimit(met)).toEqual([])
    expect(overLimit({ ...met, W5: value('4.3 / 11'), W6: value(1571) })).toEqual([
      'W5 is 4.3 / 11, over its limit of 10',
      'W6 is 1571, over its limit of 1000'
    ])
    expect(overLimit({ ...met, W2: { notMeasured: 'no words' }, W7: undefined })).toEqual([
      'W2 was not measured: no words',
      'W7 was not measured: not reached'
    ])
  })

  it('refuses limits that did not reach the app', async () => {
    const { limitsProblem } = await load('measure-weak-pc.mjs')
    const probe = { affinity: [3, 3], tiers: ['ultra-low-end'], priority: 'Normal' }
    expect(limitsProblem(probe, 3)).toBeNull()
    expect(limitsProblem({ ...probe, affinity: [3, 15] }, 3)).toMatch(/affinity/)
    expect(limitsProblem({ ...probe, tiers: [] }, 3)).toMatch(/tier/)
    expect(limitsProblem({ affinity: [], tiers: [] }, 3)).toMatch(/affinity/)
    expect(limitsProblem({ ...probe, priority: 'BelowNormal' }, 3)).toBe('priority of the app: BelowNormal')
    expect(limitsProblem({ ...probe, priority: '' }, 3)).toMatch(/priority/)
  })

  it('reports W1 to W7 as a table, with targets and limits', async () => {
    const { summaryMarkdown } = await load('measure-weak-pc.mjs')
    const text = summaryMarkdown({ faults: [], metrics: { W1: { value: 0.9 }, W2: { notMeasured: 'no | text' } } })
    for (const key of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7']) expect(text).toContain(`| ${key} `)
    expect(text).toContain('| W1 | Live speech: decode time / speech time | 0.9 | <= 0.5 | 0.5 |')
    expect(text).toContain('no / text')
  })
})

describe('the Windows package job', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/build.yml'), 'utf8')

  it('packages the shim copy after the installers are uploaded and keeps it out of the artifacts', () => {
    const upload = yml.indexOf('name: metis-windows\n')
    const inject = yml.indexOf('node scripts/qa/weak-pc/inject.mjs out/main')
    expect(upload).toBeGreaterThan(0)
    expect(inject).toBeGreaterThan(upload)
    expect(yml).toContain('node scripts/check-electron-fuses.mjs release-weakpc/win-unpacked')
    expect(yml).toContain('node scripts/qa/measure-weak-pc.mjs release-weakpc/win-unpacked/Metis.exe')
    expect(yml).not.toMatch(/^\s+release-weakpc\/\*/m)
  })

  it('waits for every platform of its run; only a run started by hand can leave the Mac out', () => {
    const job = yml.slice(yml.indexOf('\n  build-windows:'))
    expect(job.slice(0, job.indexOf('steps:'))).toContain('needs: [static-checks, quality, security]')
    const fanIn = yml.slice(yml.indexOf('\n  quality:'))
    expect(fanIn.slice(0, fanIn.indexOf('steps:'))).toContain('needs: [quality-ubuntu, quality-windows, quality-macos]')
    const macTest = yml.slice(yml.indexOf('\n  quality-macos-test:'))
    expect(macTest.slice(0, macTest.indexOf('steps:'))).toContain(
      "!(github.event_name == 'workflow_dispatch' && inputs.without_mac)"
    )
    // A Mac that was left out must not leave out the packages as well: each job asks for the results it needs by name.
    for (const name of ['build-macos', 'build-windows', 'build-windows-appx', 'build-windows-weak-pc']) {
      const packaging = yml.slice(yml.indexOf(`\n  ${name}:\n`))
      const condition = packaging.slice(packaging.indexOf('    if: '), packaging.indexOf('    steps:'))
      expect(condition, name).toContain('!cancelled()')
      for (const need of ['static-checks', 'quality', 'security'])
        expect(condition, name).toContain(`needs.${need}.result == 'success'`)
    }
    // The other two Mac jobs ask the same input, and only behind a start by hand.
    expect(yml).toMatch(/workflow_dispatch' && !inputs\.without_mac\)/)
    expect(yml.match(/!inputs\.without_mac/g)).toHaveLength(2)
  })
})
