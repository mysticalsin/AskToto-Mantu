// The weak-PC proof on Windows: scoring, limits, the test-only shim and the verdict rule, on any host.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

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
port.emit('message', { data: { type: 'transcribe', id: 2, pcm: new ArrayBuffer(16000 * 4 * 2) } })
setTimeout(() => process.stdout.write('1'), 100)`
    run(code, { METIS_QA_WEAK_PC: '2,4,1.5', METIS_QA_WEAK_PC_LOG: log })
    const rows = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const windows = rows.filter((row) => row.kind === 'decode')
    expect(windows).toHaveLength(1)
    expect(windows[0].audioMs).toBe(2000)
    expect(windows[0].busyMs).toBeGreaterThanOrEqual(20)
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
    [{ limits: 'affinity 15' }, /limits/],
    [{ savedText: '' }, /no text/],
    [{ savedText: null }, /no text/],
    [{ wordsLost: 12 }, /12 words lost/]
  ])('fails on %o', async (change, message) => {
    const { hardFaults } = await load('measure-weak-pc.mjs')
    expect(hardFaults({ ...good, ...change }).join('; ')).toMatch(message)
  })

  it('refuses limits that did not reach the app', async () => {
    const { limitsProblem } = await load('measure-weak-pc.mjs')
    const probe = { affinity: [3, 3], tiers: ['ultra-low-end'] }
    expect(limitsProblem(probe, 3)).toBeNull()
    expect(limitsProblem({ ...probe, affinity: [3, 15] }, 3)).toMatch(/affinity/)
    expect(limitsProblem({ ...probe, tiers: [] }, 3)).toMatch(/tier/)
    expect(limitsProblem({ affinity: [], tiers: [] }, 3)).toMatch(/affinity/)
  })

  it('reports W1 to W7 as a table, speeds with their targets', async () => {
    const { summaryMarkdown } = await load('measure-weak-pc.mjs')
    const text = summaryMarkdown({ faults: [], metrics: { W1: { value: 0.9 }, W2: { notMeasured: 'no | text' } } })
    for (const key of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7']) expect(text).toContain(`| ${key} `)
    expect(text).toContain('<= 0.5')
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
})
