// The packaged Windows app on a weak PC: 2 processors, 4 GB of committed memory, real speech into the microphone.
// Reports W1 to W7. The run fails on hard faults (see hardFaults) and on a figure over its limit (see overLimit).
//
//   node scripts/qa/measure-weak-pc.mjs <Metis.exe of the shim package> --out report.json
//
// The package is a second copy of the build with weak-pc/shim.cjs added (weak-pc/inject.mjs); same builder
// configuration, same fuses. The one launch switch that differs from a user's start lets Chromium's audio service
// read the recording (AudioServiceSandbox off for this run only).
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect, overlayTarget } from './lib/cdp.mjs'
import { crashCounter } from './lib/crash-count.mjs'
import { allowNoSsoOnRunner } from './lib/managed-config.mjs'
import { busiest, sampleWindows } from './lib/windows-host.mjs'
import profiler from './weak-pc/profile.cjs'
import { sampleIdleWindow } from './measure-packaged.mjs'
import { SURFACE_PROBE, refuseWrongScreen, setLayout } from './measure-windows.mjs'
import { probeLimits, startInJob } from './weak-pc/job.mjs'
import { loadSpeech, normaliseWords, scoreTranscript } from './weak-pc/speech.mjs'

export const LIMITS = { affinity: 0b11, memoryBytes: 4 * 1024 ** 3 }
// What the app is told: cores, GB of memory, GB free.
const WEAK_PC = '2,4,1.5'
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// The last number is the limit: a figure above it fails the build. Where it is higher than the target, runs of
// December 2026 came near the target or over it; the limit is above all of them, so it stops an app that got slower.
const ROWS = [
  ['W1', 'Live speech: decode time / speech time', '<= 0.5', 0.5],
  ['W2', 'First right words after Start (s)', '<= 6', 7],
  ['W3', 'Words lost, in missing passages of 10 or more', '0', 0],
  ['W4', 'Memory of the whole app while listening, peak (GB)', '<= 1.5', 1.5],
  ['W5', 'CPU while idle, bar / hidden (% of one core)', '<= 6 / 1', 10],
  ['W6', 'Longest freeze of the screen (ms)', '<= 200', 1000],
  ['W7', 'Start to usable bar (s)', '<= 6', 6]
]

/** The figures over their limit, and those that could not be measured. Lost words (W3) are a hard fault already. */
export function overLimit(metrics) {
  return ROWS.filter(([key]) => key !== 'W3').flatMap(([key, , , limit]) => {
    const { value, notMeasured = 'not reached' } = metrics[key] ?? {}
    if (value === undefined) return [`${key} was not measured: ${notMeasured}`]
    const worst = Math.max(...String(value).split(' / ').map(Number))
    return worst <= limit ? [] : [`${key} is ${value}, over its limit of ${limit}`]
  })
}

/** What a new weak PC downloads: TinyASR for English and French (src/shared/tinyasr-packs.ts). */
export const TINYASR_FILES = {
  'en-es-it-pt.tzf.gz': 32_201_841,
  'fr-de.tzf.gz': 32_274_593,
  'silero_vad.onnx.gz': 1_936_861,
  'tinylid.bin.gz': 3_877_996
}

/** The folders of the profile the app downloads speech models into. */
export const SPEECH_FOLDERS = ['tinyasr', 'whisper-sherpa', 'cohere-sherpa', 'speech-packs']

/** A weak PC gets TinyASR, runs it, and downloads no second speech model. `bytes`: what each folder holds; `files`:
 *  the size of each file of tinyasr/tinyasr-v1. */
export function speechModelProblem({ asrEngine, ran, bytes, files }) {
  if (asrEngine !== 'tinyasr') return `a new weak PC did not get TinyASR but ${asrEngine}`
  if (ran !== 'tinyasr') return `the meeting did not run on TinyASR alone: ${ran}`
  const wrong = Object.entries(TINYASR_FILES).filter(([name, size]) => files[name] !== size)
  if (wrong.length) return `TinyASR files missing or of another size: ${wrong.map(([name]) => name).join(', ')}`
  const extra = Object.keys(files).filter((name) => name.endsWith('.gz') && !(name in TINYASR_FILES))
  if (extra.length) return `TinyASR files a weak PC has no use for: ${extra.join(', ')}`
  // A marker file is a few bytes; no speech model is under a megabyte.
  const second = SPEECH_FOLDERS.filter((folder) => folder !== 'tinyasr' && bytes[folder] > 1_000_000)
  return second.length ? `a second speech model was downloaded: ${second.join(', ')}` : null
}

export function hardFaults({ started, crashed, crashes, limits, savedText, wordsLost, model }) {
  if (!started) return ['the app did not start']
  const faults = []
  if (model) faults.push(model)
  if (crashed) faults.push(`crash: ${crashed}`)
  if (crashes) faults.push(`crashes on the way: ${crashes}`)
  if (limits) faults.push(`the weak-PC limits did not reach the app: ${limits}`)
  if (!savedText?.trim()) faults.push('no text was saved from the microphone')
  else if (wordsLost > 0) faults.push(`${wordsLost} words lost`)
  return faults
}

export function limitsProblem({ affinity, tiers, priority }, mask) {
  if (!affinity.length || affinity.some((seen) => (seen & mask) !== seen)) {
    return `processor affinity seen: ${affinity.join(', ') || 'none'}`
  }
  if (!tiers.includes('ultra-low-end')) return `device tier seen by the windows: ${tiers.join(', ') || 'none'}`
  if (priority !== 'Normal') return `priority of the app: ${priority || 'not read'}`
  return null
}

/** A shorter miss does not fail the job, so the figure must still show it: 0 alone reads as every word kept. */
export const wordsFigure = ({ wordsLost, longestMissedRun, wer }) =>
  `${wordsLost} (longest miss: ${longestMissedRun} words, word error rate ${wer})`

/** The fake sound card plays one recording into the microphone and as computer sound, so every sentence is heard
 *  twice. Only the microphone lines are scored; the other side's are information. */
export function scoreSaved(reference, lines) {
  const side = (own) =>
    lines
      .filter((line) => (line.speaker === 'you') === own)
      .map((line) => line.text)
      .join(' ')
  const savedText = side(true)
  const otherText = side(false)
  return {
    savedText,
    score: scoreTranscript(reference, savedText),
    other: { text: otherText, score: scoreTranscript(reference, otherText) }
  }
}

/** Your own bubbles of the live transcript, preview included, without their name labels. The whole panel's text
 *  also holds the other side's copy and a line of explanation that has "on" and "the" in it. */
export const OWN_TRANSCRIPT = `[...document.querySelectorAll('div.justify-end > div > span.uppercase:first-child')].map((label) => label.parentElement.textContent.slice(label.textContent.length)).join(' ')`

/** W2: 5 of the recording's first 6 words are on screen. */
export function openingShown(reference, shown) {
  const heard = normaliseWords(shown)
  return (
    normaliseWords(reference)
      .slice(0, 6)
      .filter((word) => heard.includes(word)).length >= 5
  )
}

/** W1 from the shim's decode rows: engine time per second of speech. Both sides play the recording at once, so a
 *  second of it is two seconds of speech. A preview decodes the same sound again: it adds time and no speech. */
export function decodeMetric(rows, speechSeconds) {
  const windows = rows.filter((row) => row.kind === 'decode')
  if (!windows.length) return { notMeasured: 'no speech window reached a speech helper' }
  const busy = windows.reduce((sum, row) => sum + row.busyMs, 0) / 1000
  const round = (value) => Math.round(value * 100) / 100
  return {
    value: round(busy / (2 * speechSeconds)),
    says:
      'engine seconds per second of speech, both sides counted, previews included; ' +
      `busy ${round(busy / speechSeconds)} of the clock while both sides talk, must stay under 1 or words pile up; ` +
      'earlier runs showed that second figure here'
  }
}

/** The decode rows of the meeting, and those of the second listen a full installer does once the meeting is saved. What
 *  ended before Start is neither: the app can time its speech engine then. */
export function decodesOfMeeting(rows, startedAt, savedAt = Infinity) {
  const since = rows.filter((row) => row.kind === 'decode' && row.endedAt > startedAt)
  return { live: since.filter((row) => row.endedAt <= savedAt), later: since.filter((row) => row.endedAt > savedAt) }
}

/** The engines as the speech helper got them, since the setting only says which one was asked for, and their time. */
export function decodeSummary(rows) {
  const busy = rows.reduce((sum, row) => sum + row.busyMs, 0)
  return {
    engine: [...new Set(rows.map((row) => row.engine))].join(' and ') || 'none',
    windows: rows.length,
    busySeconds: Math.round(busy / 100) / 10
  }
}

/** How each engine a weak PC can get says that its model is there. */
const OWN_MODEL_STATE = {
  whisper: 'window.toto.whisperTierState()',
  tinyasr: `window.toto.speechModels().then(({ cards }) => { const card = cards.find((c) => c.id === 'tinyasr-v1'); return { ready: ['ready', 'selected', 'in-use'].includes(card?.state), error: card?.error } })`
}

/** A meeting that starts before the PC's own speech model is there runs on the one a full installer carries, with other
 *  figures. So the measurement waits for the model a person's PC has from its second minute on. */
export async function waitForOwnModel(page, app, limitMs = 180_000, engine = 'whisper') {
  const from = Date.now()
  let state = null
  while (!state?.ready && !app.exited() && Date.now() - from < limitMs) {
    if (state) await sleep(500)
    state = (await page.evaluate(OWN_MODEL_STATE[engine]).catch(() => null)) ?? {}
  }
  const seconds = Math.round((Date.now() - from) / 100) / 10
  return { ready: !!state?.ready, seconds, ...(state?.error ? { error: state.error } : {}) }
}

/** W4: the peak sample's memory, summed for each kind of process. */
export function memoryByKind(processes) {
  const bytes = {}
  for (const { kind, rssBytes } of processes) bytes[kind] = (bytes[kind] ?? 0) + (rssBytes ?? 0)
  return Object.entries(bytes)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, sum]) => `${kind} ${Math.round(sum / 1024 ** 2)}`)
    .join(', ')
}

/** What the profiled processes were at during a freeze: their blocks that overlap it, the longest first. */
export function namesOfFreeze(profiles, endedAt, ms) {
  const CLOCKS_MS = 50 // the page and the processes read the clock in their own way
  const names = profiles.flatMap(({ entry, from, stalls }) =>
    stalls
      .filter(
        ({ atMs, ms: held }) => from + atMs < endedAt + CLOCKS_MS && from + atMs + held > endedAt - ms - CLOCKS_MS
      )
      .map(({ ms: held, stack }) => ({ held, says: `${entry} ${held} ms in ${stack.slice(-3).join(' > ')}` }))
  )
  const longest = names.sort((a, b) => b.held - a.held).slice(0, 3)
  return longest.map(({ says }) => says).join('; ') || 'no profiled process was at work for so long'
}

export function summaryMarkdown({ faults, metrics, notes = [] }) {
  const cell = (value) =>
    String(value)
      .replace(/[\r\n]+/g, ' ')
      .replaceAll('|', '/')
  return [
    `### Weak PC proof (2 processors, 4 GB): ${faults.length ? `FAIL: ${cell(faults.join('; '))}` : 'PASS'}`,
    '',
    '| # | Measure | Value | Target | Build fails above |',
    '|---|---|---|---|---|',
    ...ROWS.map(([key, name, target, limit]) => {
      const metric = metrics[key] ?? { notMeasured: 'not reached' }
      const figure =
        metric.value === undefined
          ? `not measured: ${metric.notMeasured}`
          : `${metric.value}${metric.says ? ` (${metric.says})` : ''}`
      return `| ${key} | ${name} | ${cell(figure)} | ${target} | ${limit} |`
    }),
    '',
    ...notes.map((note) => `- ${cell(note)}`),
    ''
  ].join('\n')
}

async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

function folderBytes(path) {
  if (!existsSync(path)) return 0
  const info = lstatSync(path)
  if (!info.isDirectory()) return info.size
  return readdirSync(path).reduce((sum, name) => sum + folderBytes(join(path, name)), 0)
}

function fileSizes(folder) {
  if (!existsSync(folder)) return {}
  return Object.fromEntries(readdirSync(folder).map((name) => [name, folderBytes(join(folder, name))]))
}

const BAR = `[...document.querySelectorAll('button')].find((b) => /^Start listening/.test(b.getAttribute('aria-label') || b.title || b.textContent.trim()))`
const byLabel = (label) => `document.querySelector('[aria-label="${label}"]')`
const TRANSCRIPT = `document.body.innerText.split('TRANSCRIPT')[1]?.split('Capture screen')[0] ?? ''`

/** A real mouse click, so capture is started by a user gesture. */
async function click(page, expression) {
  const point = await page.evaluate(
    `(() => { const el = ${expression}; if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
  )
  if (!point) return false
  const [x, y] = point
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
  return true
}

// Longest gap between frames, and longest wait for a cheap call into the main process, each with the time it ended.
const FREEZE_PROBE = `(() => {
  const w = (window.__freeze = { frame: 0, call: 0, on: true })
  const seen = (kind, ms, at) => { if (ms > w[kind]) { w[kind] = ms; w[kind + 'At'] = performance.timeOrigin + at } }
  let last = performance.now()
  const tick = (t) => { if (!w.on) return; seen('frame', t - last, t); last = t; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  ;(async () => {
    while (w.on) {
      const t = performance.now()
      await window.toto.getSettings()
      seen('call', performance.now() - t, performance.now())
      await new Promise((r) => setTimeout(r, 100))
    }
  })()
})()`

export async function measureWeakPc({ exe, repoRoot = process.cwd(), env = process.env }) {
  const profile = mkdtempSync(join(tmpdir(), 'metis-weak-'))
  const shimLog = join(profile, 'weak-pc.jsonl')
  const auditLog = join(profile, 'logs', 'audit.log')
  const speech = loadSpeech(repoRoot)
  const wavPath = join(profile, 'speech.wav')
  writeFileSync(wavPath, speech.wav)
  const crashes = crashCounter({ exe, profile })

  const metrics = {}
  const notes = []
  const facts = { started: false, crashed: null, limits: 'not checked', savedText: null, wordsLost: 0 }
  const details = { limits: LIMITS, pretendedHardware: WEAK_PC, speechSeconds: Math.round(speech.speechSeconds) }
  const note = (text) => {
    notes.push(text)
    console.log(`[weak-pc] ${text}`)
  }
  note('A CPU profiler ran inside the app (one sample every 5 ms), so load and memory read a little too high.')

  /** Start in the job object, hand over the connected bar, then stop. A main process that died on its own is a crash. */
  const session = async (name, extraArgs, use) => {
    const port = await freePort()
    const app = await startInJob(exe, {
      profile,
      args: [`--remote-debugging-port=${port}`, ...extraArgs],
      env: { METIS_QA_WEAK_PC: WEAK_PC, METIS_QA_WEAK_PC_LOG: shimLog, METIS_QA_PHASE: name },
      limits: LIMITS
    })
    let page = null
    try {
      page = await connect(await overlayTarget(port))
      await page.until('!!window.toto && document.querySelector("#root")?.childElementCount > 0', 90_000)
      return await use(page, app)
    } finally {
      // The figures of this session are taken: now every process may stop for a moment and say what it was doing.
      if (page && !app.exited()) {
        writeFileSync(`${shimLog}.ask`, name)
        await sleep(5000)
      }
      if (app.exited()) facts.crashed = `the main process exited during ${name} (code ${app.seen().exitCode})`
      page?.close()
      const running = !app.exited()
      if ((await app.stop()) === 'killed' && running) crashes.endedByCheck()
      const { peakBytes } = app.seen()
      if (peakBytes) details.peakCommittedBytes = Math.max(details.peakCommittedBytes ?? 0, peakBytes)
    }
  }

  const listen = async (page, app) => {
    facts.started = true
    await page.until(`!!${BAR}`, 90_000)
    metrics.W7 = { value: (Date.now() - app.seen().startedMs) / 1000 }
    const probe = probeLimits(exe, app.pid)
    const mainSawShim = existsSync(shimLog) && readFileSync(shimLog, 'utf8').includes('"kind":"hardware"')
    facts.limits = mainSawShim ? limitsProblem(probe, LIMITS.affinity) : 'the shim did not run in the app'
    details.probe = probe
    details.asrEngine = await page.evaluate('window.toto.getSettings().then((s) => s.asrEngine)')
    // TinyASR is what the app gives a weak PC, Whisper for a language TinyASR was not measured on. With another
    // engine no model of its own would come.
    if (details.asrEngine in OWN_MODEL_STATE) {
      const own = (details.ownModel = await waitForOwnModel(page, app, undefined, details.asrEngine))
      if (!own.ready)
        note(`the PC's own speech model was not there at Start, ${own.seconds} s waited ${own.error ?? ''}`)
    }
    await sleep(5000)
    const downloads = () => SPEECH_FOLDERS.reduce((sum, folder) => sum + folderBytes(join(profile, folder)), 0)
    details.speechBytesDownloadedAtStart = downloads()

    await page.evaluate(FREEZE_PROBE)
    const startedAt = (details.startedAt = Date.now())
    if (!(await click(page, BAR))) throw new Error('the Start listening button could not be clicked')
    // A slow start shows the button late, and a notice can still move it: pressed until the transcript is open.
    details.transcriptPresses = 0
    let pressAt = startedAt + 1200
    const openTranscript = async () => {
      if (Date.now() < pressAt || (await page.evaluate(`!!${byLabel('Hide the live transcript')}`))) return
      pressAt = Date.now() + 3000
      if (await click(page, byLabel('Show the live transcript'))) details.transcriptPresses++
    }

    let memory = 0
    let byKind = ''
    let sampledAt = 0
    while (Date.now() - startedAt < (speech.fileSeconds + 8) * 1000 && !app.exited()) {
      await openTranscript().catch(() => {})
      const shownOwn = await page.evaluate(OWN_TRANSCRIPT).catch(() => '')
      if (!metrics.W2 && openingShown(speech.reference, shownOwn)) {
        metrics.W2 = { value: (Date.now() - startedAt) / 1000, says: 'your own lines, the preview line counts' }
      }
      if (Date.now() - sampledAt > 10_000) {
        sampledAt = Date.now()
        try {
          const sample = sampleWindows({ mainPid: app.pid, installRoot: dirname(exe) })
          const total = sample.processes.reduce((sum, p) => sum + (p.rssBytes ?? 0), 0)
          if (total > memory) {
            memory = total
            byKind = memoryByKind(sample.processes)
            details.memoryMbByProcess = sample.processes
              .map((p) => `${p.kind} ${Math.round((p.rssBytes ?? 0) / 1024 ** 2)}`)
              .sort()
          }
          // The speech is a fixed test text. It shows what a person saw at that moment.
          const shown = await page.evaluate(`(${TRANSCRIPT}).trim() || 'no transcript: ' + document.body.innerText`)
          details.liveView = [
            ...(details.liveView ?? []),
            {
              atSeconds: Math.round((Date.now() - startedAt) / 1000),
              text: String(shown).replace(/\s+/g, ' ').slice(0, 160)
            }
          ]
        } catch (error) {
          note(`a memory sample failed: ${error.message}`)
        }
      }
      await sleep(500)
    }
    metrics.W2 ??= { notMeasured: 'the opening words never showed on your own lines of the live transcript' }
    metrics.W4 = memory
      ? { value: Math.round((memory / 1024 ** 3) * 100) / 100, says: `by kind of process, MB: ${byKind}` }
      : { notMeasured: 'no memory sample' }

    const stoppedAt = Date.now()
    if (!(await click(page, byLabel('Stop meeting')))) throw new Error('there was no Stop meeting button')
    let saved = []
    while (Date.now() - stoppedAt < 180_000 && !saved.length && !app.exited()) {
      saved = await page.evaluate('window.toto.recallList()').catch(() => [])
      if (!saved.length) await sleep(1000)
    }
    if (saved.length) {
      details.savedAt = Date.now()
      details.savedAfterStopSeconds = (details.savedAt - stoppedAt) / 1000
      // Let the last windows be written before reading back.
      await sleep(5000)
      const meeting = await page.evaluate(`window.toto.recallRead(${JSON.stringify(saved[0].file)})`)
      // The speech is a fixed test text, so the report may hold it: a later run can be scored again from these.
      details.savedLines = (meeting.lines ?? []).map(({ speaker, text }) => ({ speaker, text }))
    }
    const freeze = await page.evaluate('((window.__freeze.on = false), window.__freeze)')
    const longest = freeze.frame > freeze.call ? 'frame' : 'call'
    metrics.W6 = { value: Math.round(freeze[longest]) }
    details.freezeMs = {
      frame: Math.round(freeze.frame),
      mainCall: Math.round(freeze.call),
      endedAt: Math.round(freeze[`${longest}At`]),
      secondsAfterStart: Math.round((freeze[`${longest}At`] - startedAt) / 100) / 10
    }
    details.speechBytesDownloadedAtStop = downloads()
    details.speechFolderBytes = Object.fromEntries(
      SPEECH_FOLDERS.map((folder) => [folder, folderBytes(join(profile, folder))])
    )
    details.tinyAsrFiles = fileSizes(join(profile, 'tinyasr', 'tinyasr-v1'))
  }

  /** The busiest functions of the page over ten seconds. */
  const pageProfile = async (page) => {
    await page.send('Profiler.enable')
    await page.send('Profiler.start')
    await sleep(10_000)
    const { profile: recorded } = await page.send('Profiler.stop')
    const { busyPercent, top } = profiler.analyse(recorded)
    return { busyPercent, top }
  }

  const idle = async (page, app) => {
    const figure = async (layout) => {
      const samples = []
      await setLayout(page, layout)
      await sleep(20_000)
      const sampled = await sampleIdleWindow({
        deps: {
          now: () => Date.now(),
          sleep,
          sample: (pid) => {
            samples.push(sampleWindows({ mainPid: pid, installRoot: dirname(exe) }))
            return samples[samples.length - 1]
          }
        },
        child: app,
        windowMs: 30_000,
        intervalMs: 5_000
      })
      details.idleBusiest = {
        ...details.idleBusiest,
        [layout]: { ...busiest(samples), page: await pageProfile(page).catch((error) => error.message) }
      }
      return refuseWrongScreen(sampled, await page.evaluate(SURFACE_PROBE), layout).idleCpuPercent
    }
    const bar = await figure('bar')
    const hidden = await figure('hide')
    details.idleCpu = { bar, hidden }
    metrics.W5 =
      bar.value === undefined || hidden.value === undefined
        ? { notMeasured: bar.notMeasured ?? hidden.notMeasured }
        : { value: `${bar.value} / ${hidden.value}` }
  }

  let removeConfig = () => {}
  const phase = async (name, run) => {
    try {
      await run()
    } catch (error) {
      note(`${name} failed: ${String(error?.message ?? error).slice(0, 400)}`)
    }
  }
  try {
    // Without it the sign-in wall stands where the bar should be.
    removeConfig = allowNoSsoOnRunner(env)
    await phase('first start', () => session('the first start', [], (page) => setLayout(page, 'bar')))
    await phase('listening', () =>
      session(
        'listening',
        [
          '--use-fake-device-for-media-stream',
          `--use-file-for-fake-audio-capture=${wavPath}%noloop`,
          '--disable-features=AudioServiceSandbox'
        ],
        listen
      )
    )
    await phase('idle', () => session('the idle windows', [], idle))

    const rows = existsSync(shimLog)
      ? readFileSync(shimLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []
    details.profiles = rows.filter((row) => row.kind === 'profile').slice(0, 80)
    details.decodeRows = rows.filter((row) => row.kind === 'decode')
    const { live, later } = decodesOfMeeting(rows, details.startedAt, details.savedAt)
    details.decode = decodeSummary(live)
    details.secondListen = decodeSummary(later)
    metrics.W1 = decodeMetric(live, speech.speechSeconds)
    if (details.speechFolderBytes) {
      facts.model = speechModelProblem({
        asrEngine: details.asrEngine,
        ran: details.decode.engine,
        bytes: details.speechFolderBytes,
        files: details.tinyAsrFiles
      })
    }
    if (details.freezeMs) {
      const { endedAt, secondsAfterStart } = details.freezeMs
      const names = namesOfFreeze(details.profiles, endedAt, metrics.W6.value)
      metrics.W6.says = `it ended ${secondsAfterStart} s after Start; ${names}`
    }

    const { savedText, score, other } = scoreSaved(speech.reference, details.savedLines ?? [])
    facts.savedText = savedText
    facts.wordsLost = score.wordsLost
    details.score = score
    details.savedText = savedText
    details.otherSide = other
    metrics.W3 = savedText.trim()
      ? { value: wordsFigure(score), says: 'your own lines only' }
      : { notMeasured: 'no text was saved from the microphone' }

    const audit = existsSync(auditLog) ? readFileSync(auditLog, 'utf8') : ''
    const fatal = audit.split('\n').find((line) => line.includes('"app.crash"') && /"fatal"\s*:\s*true/.test(line))
    if (fatal) facts.crashed ??= `the app logged a fatal crash: ${fatal.slice(0, 200)}`

    let found
    try {
      found = crashes.count()
    } catch (error) {
      found = { pass: false, detail: `could not be counted: ${String(error.message).slice(0, 300)}` }
    }
    note(`crashes: ${found.detail}`)
    if (!found.pass) facts.crashes = found.detail
  } finally {
    try {
      removeConfig()
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    } catch (error) {
      console.error(`[weak-pc] clean-up failed: ${error.message}`)
    }
  }
  if (details.score) {
    note(
      `word error rate ${details.score.wer} on your own lines, engine ${details.decode.engine} (chosen: ${details.asrEngine})`
    )
    note(
      `the other side (the same recording, as computer sound), for information: ` +
        `${normaliseWords(details.otherSide.text).length} words saved, word error rate ${details.otherSide.score.wer}`
    )
  }
  if (details.secondListen?.windows) {
    const { engine, windows, busySeconds } = details.secondListen
    note(`after the meeting it was heard once more, engine ${engine}: ${windows} windows, ${busySeconds} s, not in W1`)
  }
  note(
    `speech model downloaded by the app: ${details.speechBytesDownloadedAtStart ?? '?'} bytes at Start, ` +
      `${details.speechBytesDownloadedAtStop ?? '?'} at Stop`
  )
  return { faults: [...hardFaults(facts), ...(facts.started ? overLimit(metrics) : [])], metrics, notes, details }
}

async function main(argv) {
  const exe = argv[0] ? resolve(argv[0]) : null
  const out = argv[argv.indexOf('--out') + 1]
  if (!exe || !argv.includes('--out') || !out) throw new Error('usage: measure-weak-pc.mjs <Metis.exe> --out <report>')
  const report = await measureWeakPc({ exe })
  mkdirSync(dirname(resolve(out)), { recursive: true })
  writeFileSync(out, `${JSON.stringify({ schema: 1, commit: process.env.GITHUB_SHA ?? null, ...report }, null, 2)}\n`)
  const markdown = summaryMarkdown(report)
  console.log(markdown)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  // Exit at once: a stray pipe or socket must not hold the step open.
  process.exit(report.faults.length ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
