// A walk through the packaged app, one verdict and one picture per row, as a person would use it: first start,
// Listen with played speech, Stop, summary, history, settings, a quit in the middle, a folder that refuses writes.
//
//   node scripts/qa/windows-walk.mjs <Metis.exe of the shim package> --out walk-report
//
// Runs on the weak-PC proof copy (same build plus weak-pc/shim.cjs, which answers native dialogs for this walk).
// The call side is a recording handed to the page, because a hosted runner has no sound device. The AI is a local
// stand-in. Every name is invented; the pictures are published with the build.
// On a Mac, for work on this script: give the Electron binary, and `--pre <arg>` for each argument before the app's.
import { execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect, overlayTarget } from './lib/cdp.mjs'
import { allowNoSsoOnRunner } from './lib/managed-config.mjs'
import { makeCertificate, startMock, trustOnRunner } from './lib/stream-mock.mjs'
import { startApp, throwawayEnv } from './lib/windows-host.mjs'
import { listProcesses, ownedProcesses } from './owned-processes.mjs'
import { normaliseWords, wavFromClips } from './weak-pc/speech.mjs'

const WINDOWS = process.platform === 'win32'
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
/** The step has 12 minutes: rows not begun by then are reported as not run, and the report is still written. */
const BUDGET_MS = 10.5 * 60_000
const ROW_MS = 150_000

const USER = 'Alex Morgan'
const RENAMED = 'Zoé Lambert'
// What the app writes on a line when it has no name for a voice.
const NO_NAME = /^(speaker( \d+)?|unknown speaker.*|overlapping speakers|speaker separation .*)$/i
const SUMMARY_MARK = 'The walk stand-in summary'
const RECAP = `## Summary\n\n${SUMMARY_MARK}: the team agreed the plan for the week.\n\n## Action items\n\n- [ ] Send the plan | Owner: ${USER} | Due: Friday`

export const ROWS = {
  start: 'First start and onboarding',
  listen: 'Listen with played audio',
  lines: 'Live lines',
  stop: 'Stop',
  summary: 'Summary (stand-in AI)',
  names: 'Names',
  rename: 'Rename a speaker',
  search: 'History search with accents',
  export: 'Export',
  second: 'Second meeting right after the first',
  delete: 'Delete one meeting',
  settings: 'Every settings page',
  models: 'AI models page',
  quit: 'Quit in the middle of a meeting and start again',
  unwritable: 'Unwritable meetings folder'
}

const SETTINGS_PAGES = [
  'Meetings',
  'Language',
  'Privacy',
  'Account',
  'Advanced',
  'Appearance',
  'Live assistance',
  'AI Models',
  'Speech & dictation',
  'Connections',
  'Intelligence',
  'Shortcuts',
  'About'
]

/** What the stand-in AI says. The knowledge-base request wants JSON, the live nudge two lines, the rest a recap. */
export function aiReply(body) {
  const text = JSON.stringify(body.messages ?? [])
  if (text.includes('ingestion step')) {
    return JSON.stringify({
      title24: 'Weekly plan',
      topics: ['plan'],
      sentiment: 'good',
      account: null,
      people: [],
      deal: null,
      signals: [],
      missed_signals: [],
      commitments: [],
      numeric_facts: [],
      feedback: [],
      call_type: { category: 'internal', confidence: 0.9 }
    })
  }
  if (text.includes('NUDGE')) return 'NUDGE: agree an owner\nSAY THIS: who takes the next step?'
  return RECAP
}

export function summaryMarkdown(rows) {
  const cell = (value) =>
    String(value)
      .replace(/[\r\n]+/g, ' ')
      .replaceAll('|', '/')
  const failed = rows.filter((row) => !row.pass).length
  return [
    `### Walk of the packaged app: ${failed ? `${failed} of ${rows.length} rows FAIL` : `all ${rows.length} rows PASS`}`,
    '',
    '| Row | Verdict | Seconds | What was seen |',
    '|---|---|---|---|',
    ...rows.map(
      (row) => `| ${cell(row.name)} | ${row.pass ? 'PASS' : 'FAIL'} | ${row.seconds} | ${cell(row.detail)} |`
    ),
    ''
  ].join('\n')
}

/** Every row of the walk: one that was not reached yet counts as failed, so a walk that was cut off never reads as a pass. */
export function everyRow(rows) {
  const done = new Set(rows.map((row) => row.id))
  const open = Object.entries(ROWS).filter(([id]) => !done.has(id))
  return [
    ...rows,
    ...open.map(([id, name]) => ({ id, name, pass: false, seconds: 0, detail: 'not reached', pictures: [] }))
  ]
}

function check(condition, problem) {
  if (!condition) throw new Error(problem)
}

async function waitFor(probe, timeoutMs, problem) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await probe().catch(() => null)
    if (value) return value
    check(Date.now() < end, problem)
    await sleep(300)
  }
}

async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

/** Off Windows (work on this script only): the child is ours, and its helpers are found by the profile they name. */
function startHere(exe, { profile, args, env }) {
  const child = spawn(exe, args, { stdio: 'ignore', env: { ...throwawayEnv(profile), ...env } })
  let exited = false
  child.once('exit', () => (exited = true))
  return {
    pid: child.pid,
    exited: () => exited,
    async stop() {
      child.kill('SIGTERM')
      for (let i = 0; i < 24 && !exited; i++) await sleep(250)
      if (!exited) child.kill('SIGKILL')
    }
  }
}

function leftRunning(exe, profile) {
  if (WINDOWS) {
    const table = listProcesses('win32', { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })
    return ownedProcesses(table, { mainPid: null, installRoot: dirname(exe), platform: 'win32' }).length
  }
  return execFileSync('/bin/ps', ['-axo', 'command'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${profile}`)).length
}

/** Waits until nothing of the app is left. A process list that cannot be read is not an empty one. */
export async function nothingLeft(count, timeoutMs = 15_000) {
  let left = null
  await waitFor(async () => (left = count()) === 0, timeoutMs, 'late').catch(() => {})
  check(left !== null, 'the processes could not be listed after Quit')
  check(left === 0, `${left} processes of the app still running after Quit`)
}

/** The same refusal the app's own tests use: nobody may add a file or a folder. */
function refuseWrites(folder, refuse) {
  if (!WINDOWS) return chmodSync(folder, refuse ? 0o500 : 0o700)
  const icacls = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe')
  const change = refuse ? ['/deny', '*S-1-1-0:(WD,AD)'] : ['/remove:d', '*S-1-1-0']
  execFileSync(icacls, [folder, ...change], { stdio: 'ignore', timeout: 30_000 })
}

/** Whether this run can write there all the same: a shell that hands on backup rights gets past the refusal. */
function canWrite(folder) {
  const probe = join(folder, 'probe.tmp')
  try {
    writeFileSync(probe, '')
    rmSync(probe)
    return true
  } catch {
    return false
  }
}

function readPcm(repoRoot, id) {
  const bytes = readFileSync(join(repoRoot, 'test-fixtures', 'asr-bench', 'pcm', `${id}.f32`))
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4))
}

function referenceWords(repoRoot, id) {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'test-fixtures', 'asr-bench', 'manifest.json'), 'utf8'))
  return new Set(normaliseWords(manifest.clips.find((clip) => clip.id === id).reference).filter((w) => w.length > 3))
}

const heardOf = (text, reference) => new Set(normaliseWords(text).filter((word) => reference.has(word))).size

// What a person can press, and the name they would call it by.
const PRESSABLE =
  'button,[role=button],[role=tab],[role=switch],[role=menuitem],[role=option],[role=radio],a,input,textarea,summary,label'
const NAME = `(e) => (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.title || '').trim()`
const shown = (label) =>
  `[...document.querySelectorAll('${PRESSABLE}')].filter((e) => e.getClientRects().length && !e.disabled && (${NAME})(e).toLowerCase().startsWith(${JSON.stringify(label.toLowerCase())}))`
const SCREEN = 'document.body.innerText'
const TRANSCRIPT = `document.body.innerText.split('TRANSCRIPT')[1]?.split('Capture screen')[0] ?? ''`

export async function walk({ exe, out, pre = [], repoRoot = process.cwd(), env = process.env }) {
  const began = Date.now()
  mkdirSync(out, { recursive: true })
  // Spaces on purpose: a Windows user name often has one.
  const base = mkdtempSync(join(tmpdir(), 'metis walk '))
  const profile = join(base, 'user data')
  const answers = join(base, 'dialog answers')
  const moved = join(base, 'another folder')
  for (const folder of [profile, answers, moved]) mkdirSync(folder)
  const wavPath = join(base, 'microphone.wav')
  writeFileSync(wavPath, wavFromClips(['fr-fr-clean', 'en-us-clean'].map((id) => readPcm(repoRoot, id))))
  // The other side of the call starts after ten seconds, so both sides are heard apart at first.
  const callSide = wavFromClips([readPcm(repoRoot, 'en-uk-dates')], { leadSeconds: 10 }).toString('base64')
  const mine = new Set([...referenceWords(repoRoot, 'fr-fr-clean'), ...referenceWords(repoRoot, 'en-us-clean')])
  // Without the words both sides say: the microphone alone must not count as the other side.
  const theirs = new Set([...referenceWords(repoRoot, 'en-uk-dates')].filter((word) => !mine.has(word)))

  const rows = []
  const write = () => {
    const all = everyRow(rows)
    writeFileSync(
      join(out, 'walk.json'),
      `${JSON.stringify({ schema: 1, commit: env.GITHUB_SHA ?? null, platform: process.platform, rows: all }, null, 2)}\n`
    )
    writeFileSync(join(out, 'walk.md'), summaryMarkdown(all))
  }

  let app = null
  let page = null
  let debugPort = 0
  let mock = null
  let removeConfig = () => {}
  let untrust = () => {}
  let certificate = null

  const answer = (value) => writeFileSync(join(answers, 'dialog.json'), JSON.stringify(value))
  /** The app can replace its page (as onboarding ends): a silent DevTools socket is opened again, once. */
  const evaluate = (expression) =>
    page.evaluate(expression).catch(async (error) => {
      if (!/DevTools timeout/.test(error.message)) throw error
      console.log('[walk] the page stopped answering DevTools; attaching again')
      await attach(15_000)
      return page.evaluate(expression)
    })
  const screen = () => evaluate(SCREEN)
  const api = (call) => evaluate(`window.toto.${call}`)
  const sees = (label) => evaluate(`${shown(label)}.length > 0`)

  async function press(label, { nth = 0, timeoutMs = 15_000 } = {}) {
    const point = await waitFor(
      () =>
        evaluate(
          `(() => { const el = ${shown(label)}[${nth}]; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
        ),
      timeoutMs,
      `there was no "${label}" to press`
    )
    const [x, y] = point
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
    await sleep(600)
  }

  /** Replace what the focused field holds. */
  async function typeOver(selector, text) {
    await evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`
    )
    await page.send('Input.insertText', { text })
  }

  async function key(name, code, text) {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', {
        type,
        key: name,
        code: name,
        windowsVirtualKeyCode: code,
        text: type === 'keyDown' ? text : undefined
      })
    }
  }

  async function open() {
    const port = await freePort()
    const args = [
      ...pre,
      `--remote-debugging-port=${port}`,
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wavPath}`,
      // The audio service must be able to read the recording, and a runner has no speakers.
      '--disable-features=AudioServiceSandbox',
      '--disable-audio-output',
      '--mute-audio'
    ]
    const launch = { profile, args, env: { METIS_QA_WALK: answers, NODE_EXTRA_CA_CERTS: certificate.certPath } }
    app = WINDOWS ? startApp(exe, launch) : startHere(exe, launch)
    debugPort = port
    await attach()
  }

  async function attach(timeoutMs) {
    page?.close()
    page = await connect(await overlayTarget(debugPort, timeoutMs))
    await page.until('!!window.toto && document.querySelector("#root")?.childElementCount > 0', 90_000)
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
    await page.evaluate(`(() => {
      const bytes = Uint8Array.from(atob('${callSide}'), (c) => c.charCodeAt(0))
      navigator.mediaDevices.getDisplayMedia = async () => {
        const audio = new AudioContext(), out = audio.createMediaStreamDestination(), source = audio.createBufferSource()
        source.buffer = await audio.decodeAudioData(bytes.buffer.slice(0))
        source.connect(out); source.start(); await audio.resume()
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2
        canvas.getContext('2d').fillRect(0, 0, 2, 2)
        return new MediaStream([...canvas.captureStream(1).getVideoTracks(), ...out.stream.getAudioTracks()])
      }
    })()`)
  }

  async function close() {
    page?.close()
    page = null
    await app?.stop()
    app = null
  }

  /** Back to the bar, whatever the last row left on the screen. */
  async function home() {
    if (!app || app.exited() || !page) {
      await close()
      await open()
    }
    for (const label of ['Stop meeting', 'Close settings', 'Close review', 'Close summary', 'Back']) {
      if (await sees(label)) await press(label)
    }
  }

  const meetings = () => api('recallList()')
  const read = (file) => api(`recallRead(${JSON.stringify(file)})`)
  const folder = async () => (await api('getSettings()')).resolvedMeetingsFolder
  const transcripts = (where) =>
    existsSync(where) ? readdirSync(where).filter((name) => /^\d{4}-.*\.md$/.test(name)) : []

  async function startListening() {
    if (await sees('New meeting')) await press('New meeting')
    await press('Start listening', { timeoutMs: 30_000 })
    await waitFor(() => sees('Stop meeting'), 30_000, 'the meeting did not start: no "Stop meeting" button')
  }

  /** A press can miss while a notice still moves the bar. It is repeated, as a person would, and counted. */
  async function showLive() {
    if (await sees('Hide the live transcript')) return 0
    for (let presses = 1; presses <= 3; presses++) {
      if (await sees('Show the live transcript')) await press('Show the live transcript')
      if (await waitFor(() => sees('Hide the live transcript'), 5_000, 'late').catch(() => false)) return presses
    }
    throw new Error('the live transcript did not open after three presses')
  }

  /** Waits until both figures are reached, and gives the text on screen. */
  async function hear(wantMine, wantTheirs, timeoutMs) {
    let text = ''
    await waitFor(
      async () => {
        text = await evaluate(TRANSCRIPT)
        return heardOf(text, mine) >= wantMine && heardOf(text, theirs) >= wantTheirs
      },
      timeoutMs,
      'late'
    ).catch(() => {})
    return { text, mine: heardOf(text, mine), theirs: heardOf(text, theirs) }
  }

  async function openHistory() {
    await press('History')
    await waitFor(() => sees('Search past meetings'), 15_000, 'History did not open')
  }

  let shotNumber = 0
  async function picture(name) {
    await evaluate('1')
    const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }, 30_000)
    const file = `${String(++shotNumber).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.jpg`
    writeFileSync(join(out, file), Buffer.from(data, 'base64'))
    return file
  }

  /** "Advanced" opens and closes the second row of settings tabs, so it is pressed only while that row is shut. */
  async function openAdvanced() {
    if (!(await sees('AI Models'))) await press('Advanced')
  }

  /** One row: its own failure is its verdict, and never stops the next one. */
  async function row(id, run) {
    const startedAt = Date.now()
    const result = { id, name: ROWS[id], pass: false, seconds: 0, detail: '', pictures: [] }
    let timer
    try {
      const left = BUDGET_MS - (Date.now() - began)
      check(left > 0, 'not run: the walk was out of time')
      const allowed = Math.min(ROW_MS, Math.max(20_000, left))
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => {
          // The abandoned row must not go on pressing things under the next one.
          close().catch(() => {})
          reject(new Error(`still not done after ${Math.round(allowed / 1000)} s`))
        }, allowed)
      })
      result.detail = await Promise.race([run(result), limit])
      result.pass = true
    } catch (error) {
      result.detail = String(error?.message ?? error).slice(0, 400)
    }
    clearTimeout(timer)
    result.seconds = Math.round((Date.now() - startedAt) / 100) / 10
    try {
      if (page && !app.exited()) result.pictures.push(await picture(id))
    } catch (error) {
      result.detail += ` (no picture: ${error.message})`
    }
    rows.push(result)
    write()
    console.log(`[walk] ${result.pass ? 'PASS' : 'FAIL'} ${result.name} (${result.seconds} s): ${result.detail}`)
  }

  try {
    certificate = makeCertificate(base)
    if (WINDOWS) {
      untrust = trustOnRunner(certificate, env)
      removeConfig = allowNoSsoOnRunner(env)
    }
    mock = await startMock({ ...certificate, tokensPerSecond: 200, tokens: 2000, reply: aiReply })
    answer({})

    await row('start', async () => {
      await open()
      const done = () => api('getSettings().then((s) => s.onboardingDone)')
      let steps = 0
      for (; steps < 40 && !(await done()); steps++) {
        // Fill what the step asks for, then its main button; where that is still off, its first choice.
        await evaluate(`(() => {
          const name = document.querySelector('input[placeholder="Type your name"]')
          if (name && name.value !== ${JSON.stringify(USER)}) { name.focus(); name.select(); return 1 }
        })()`).then((focused) => focused && page.send('Input.insertText', { text: USER }))
        await evaluate(`document.querySelectorAll('input[type=checkbox]').forEach((box) => box.checked || box.click())`)
        const next = await evaluate(`(() => {
          const all = [...document.querySelectorAll('button,[role=radio]')].filter((e) => e.getClientRects().length)
          const go = all.find((e) => /^(Get started|Continue|Next|Finish|Done)/.test((${NAME})(e)) && !e.disabled)
          if (go) return (${NAME})(go)
          const other = all.find((e) => !e.disabled && !/Minimize|Windowed|Quit|music|Back|Continue|Type your|Open|Test|Connect|How to|Set up|Check again/.test((${NAME})(e)))
          return other ? (${NAME})(other) : null
        })()`)
        if (next) await press(next.split('\n')[0]).catch(() => {})
        await sleep(400)
      }
      check(await done(), `onboarding was not finished after ${steps} steps`)
      const name = await api('getSettings().then((s) => s.profile.name)')
      check(name === USER, `the typed name was not kept: "${name}"`)
      // The stand-in AI is set up as a person would in Settings; a restart makes the running app take it up.
      await api(
        `setSettings({ overlayLayout: 'bar', autoHideOverlay: false, provider: 'custom', customBaseUrl: '${mock.url}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
      )
      await close()
      await open()
      await waitFor(() => sees('Start listening'), 60_000, 'no "Start listening" button after a restart')
      return `onboarding finished in ${steps} steps, name kept, bar shown after a restart`
    })
    if (!rows[0].pass) {
      // The other rows are still worth walking.
      await home().catch(() => {})
      await api(
        `setSettings({ onboardingDone: true, overlayLayout: 'bar', autoHideOverlay: false, recordingConsent: true, profile: { name: '${USER}', role: '', company: '', resume: '', jobDescription: '', notes: '' }, provider: 'custom', customBaseUrl: '${mock.url}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
      ).catch(() => {})
      await close().catch(() => {})
    }

    let live = null
    let startedAt = 0
    // Meeting files already there before the first meeting; a draft of it may be written while it runs.
    let earlier = []
    await row('listen', async () => {
      await home()
      earlier = transcripts(await folder())
      await startListening()
      startedAt = Date.now()
      const presses = await showLive()
      const pressed = presses > 1 ? `, live transcript open after ${presses} presses` : ''
      return `meeting started with the played recording, "Stop meeting" shown${pressed}`
    })

    await row('lines', async () => {
      const first = await hear(3, 0, 90_000)
      check(first.mine >= 3, `no line from the microphone after 90 s; on screen: "${first.text.slice(0, 160)}"`)
      const firstAfter = Math.round((Date.now() - startedAt) / 1000)
      live = await hear(20, 8, Math.max(10_000, 35_000 - (Date.now() - startedAt)))
      check(live.theirs >= 4, `the other side of the call did not show (${live.theirs} of its words)`)
      return `first words ${firstAfter} s after Start or sooner; ${live.mine} words of my side and ${live.theirs} of the other side on screen`
    })

    let meeting = null
    await row('stop', async () => {
      const where = await folder()
      await press('Stop meeting')
      await waitFor(
        async () => transcripts(where).some((file) => !earlier.includes(file)),
        90_000,
        'no meeting file on disk 90 s after Stop'
      )
      await waitFor(
        async () => /Saved to your meetings folder/.test(await screen()),
        30_000,
        'the screen never said saved'
      )
      meeting = (await meetings())[0]
      return `file on disk and "Saved to your meetings folder" on screen`
    })

    let saved = null
    await row('summary', async () => {
      check(meeting, 'no saved meeting to summarise')
      await waitFor(async () => (await screen()).includes(SUMMARY_MARK), 90_000, 'the summary never showed on screen')
      saved = await waitFor(
        async () => {
          const now = await read(meeting.file)
          return now.recapStatus === 'complete' && now.recap?.includes(SUMMARY_MARK) ? now : null
        },
        30_000,
        'the saved meeting never held the complete summary'
      )
      return `summary on screen and in the saved file (${saved.lines.length} lines)`
    })

    await row('names', async () => {
      check(meeting, 'no saved meeting to look at')
      saved = await read(meeting.file)
      check(
        live && live.text.toLowerCase().includes(USER.toLowerCase()),
        'the live lines of my side did not carry my name'
      )
      // Nobody says a name in the recordings, so any name on a line was made up.
      const invented = [
        ...new Set(saved.lines.map((line) => line.name).filter((name) => name && name !== USER && !NO_NAME.test(name)))
      ]
      check(!invented.length, `a speaker was given a name nobody said: ${invented.join(', ')}`)
      return `my lines carry "${USER}", nobody else was given a name`
    })

    await row('rename', async () => {
      await home()
      await openHistory()
      meeting = (await meetings())[0]
      check(meeting, 'no saved meeting to open')
      await press(meeting.title.slice(0, 20))
      await press('Show Transcript')
      const other = await waitFor(
        () =>
          evaluate(
            `[...document.querySelectorAll('[aria-label^="Rename speaker "]')].map((e) => e.getAttribute('aria-label')).find((l) => l !== 'Rename speaker You' && !/separation/i.test(l)) ?? null`
          ),
        10_000,
        'the transcript offers no other speaker to rename'
      )
      await press(other)
      await typeOver(`input[aria-label^="New name for "]`, RENAMED)
      await key('Enter', 13, '\r')
      await waitFor(
        async () => (await read(meeting.file)).lines.some((line) => line.name === RENAMED),
        15_000,
        'the new name was not saved in the meeting'
      )
      await waitFor(async () => (await screen()).includes(RENAMED), 10_000, 'the new name is not on screen')
      return `"${other.replace('Rename speaker ', '')}" renamed to "${RENAMED}" on screen and in the file`
    })

    await row('search', async () => {
      await home()
      await openHistory()
      meeting = (await meetings())[0]
      check(meeting, 'no saved meeting to search')
      const text = (await read(meeting.file)).lines.map((line) => line.text).join(' ')
      const word = text.split(/[^\p{L}]+/u).find((w) => w.length > 4 && w.normalize('NFD') !== w)
      check(word, 'no word with an accent was heard, so there is nothing to search for')
      const plain = word.normalize('NFD').replace(/\p{Mn}/gu, '')
      await press('Search past meetings')
      const search = async (query) => {
        await evaluate(`document.activeElement.select?.()`)
        await page.send('Input.insertText', { text: query })
      }
      const found = async () => (await screen()).toLowerCase().includes(word.toLowerCase())
      for (const query of [plain, word]) {
        // The answer to the query before stays on screen until the next one arrives, so it has to go first.
        await search('zzqxzzqx')
        await waitFor(async () => !(await found()), 20_000, 'a search for nothing still showed the meeting')
        await search(query)
        await waitFor(found, 20_000, `searching "${query}" did not show the meeting that says "${word}"`)
      }
      return `"${plain}" and "${word}" both find the meeting`
    })

    await row('export', async () => {
      await home()
      await openHistory()
      const file = join(moved, 'exported meeting.md')
      answer({ press: ['Export'], save: file })
      await press('Export meeting copy')
      await waitFor(async () => existsSync(file), 30_000, 'no exported file on disk')
      const text = readFileSync(file, 'utf8')
      check(heardOf(text, mine) >= 5, 'the exported file does not hold the transcript')
      await waitFor(async () => /Exported to/.test(await screen()), 10_000, 'the screen did not say where it went')
      return `${text.length} characters written to a folder with a space in its name`
    })
    answer({})

    await row('second', async () => {
      await home()
      const had = (await meetings()).length
      for (let round = 0; round < 2; round++) {
        await startListening().catch(async (error) => {
          const why = await api('lastMeetingStartDenial()').catch(() => null)
          throw new Error(`meeting ${round + 1} of the pair: ${error.message}${why ? ` (${JSON.stringify(why)})` : ''}`)
        })
        await showLive()
        const got = await hear(5, 0, 40_000)
        check(got.mine >= 5, `meeting ${round + 1} of the pair heard nothing`)
        await press('Stop meeting')
        // No pause on purpose: the next Start comes while the first summary is still being written.
        await waitFor(() => sees('Start listening'), 30_000, 'no "Start listening" after Stop')
      }
      let state = []
      await waitFor(
        async () => {
          const list = await meetings()
          state = await Promise.all(list.slice(0, list.length - had).map((m) => read(m.file)))
          return state.length >= 2 && state.every((m) => m.recapStatus === 'complete' && m.lines.length)
        },
        60_000,
        'late'
      ).catch(() => {
        const seen = state.map((m) => `${m.lines.length} lines, summary ${m.recapStatus ?? 'none'}`).join('; ')
        throw new Error(`two meetings one after the other: ${state.length} saved (${seen || 'nothing'})`)
      })
      return 'both meetings saved with lines and a complete summary'
    })

    await row('delete', async () => {
      await home()
      await openHistory()
      const where = await folder()
      const before = transcripts(where)
      check(before.length, 'no meeting to delete')
      answer({ press: ['Delete'] })
      await press('Delete meeting')
      await waitFor(
        async () => transcripts(where).length === before.length - 1,
        20_000,
        'no meeting file left the folder'
      )
      check((await meetings()).length === before.length - 1, 'History still lists the deleted meeting')
      return `${before.length} meetings before, ${before.length - 1} after, on disk and in History`
    })
    answer({})

    await row('settings', async (result) => {
      await home()
      await press('Settings')
      const problems = []
      let walked = 0
      for (const name of SETTINGS_PAGES) {
        try {
          if (name === 'Advanced') {
            await openAdvanced()
            continue
          }
          await press(name, { timeoutMs: 8_000 })
          const state = await evaluate(
            `(() => { const tab = [...document.querySelectorAll('[role=tab]')].find((t) => t.innerText.trim() === ${JSON.stringify(name)}); return { selected: tab?.getAttribute('aria-selected'), panel: document.getElementById('settings-panel')?.innerText.trim() ?? '', text: document.body.innerText } })()`
          )
          check(state.selected === 'true', 'its tab is not selected')
          check(state.panel.length > 40, `its page is empty: "${state.panel}"`)
          check(!/Something went wrong/i.test(state.text), 'it shows "Something went wrong"')
          walked++
          result.pictures.push(await picture(`settings ${name}`))
        } catch (error) {
          problems.push(`${name}: ${error.message}`)
        }
      }
      check(!problems.length, problems.join('; '))
      return `${walked} pages opened, each with its tab selected and no error text`
    })

    await row('models', async (result) => {
      await home()
      await press('Settings')
      await openAdvanced()
      await press('AI Models')
      let text = await screen()
      check(/OpenAI-compatible[\s\S]{0,200}In use/.test(text), 'the connected provider is not shown "In use"')
      result.pictures.push(await picture('models ai'))
      await press('Speech & dictation')
      await sleep(1500)
      text = await screen()
      check(/(Parakeet|Whisper)[\s\S]{0,200}In use/.test(text), 'no speech model is shown "In use"')
      return 'the connected AI and the speech model in use are both shown'
    })

    await row('quit', async (result) => {
      await home()
      const had = (await meetings()).map((m) => m.file)
      await startListening()
      await showLive()
      const got = await hear(10, 0, 45_000)
      check(got.mine >= 10, 'the meeting to quit heard too little')
      result.pictures.push(await picture('quit before'))
      answer({ press: ['Quit', 'Quit Métis', 'Quit anyway', 'Stop and quit'] })
      await evaluate('setTimeout(() => window.toto.quit(), 500), 1')
      // Let go of DevTools first, so that nothing of this script holds the app open.
      page.close()
      page = null
      const askedAt = Date.now()
      await waitFor(async () => app.exited(), 40_000, 'late').catch(async () => {
        await close()
        throw new Error('the app was still running 40 s after Quit, and was ended by force')
      })
      const quitSeconds = Math.round((Date.now() - askedAt) / 1000)
      await nothingLeft(() => leftRunning(exe, profile))
      await close()
      answer({})
      await open()
      await waitFor(() => sees('Start listening'), 60_000, 'no "Start listening" after starting again')
      let lines = ''
      await waitFor(
        async () => {
          const fresh = (await meetings()).find((m) => !had.includes(m.file))
          if (!fresh) return false
          lines = (await read(fresh.file)).lines.map((line) => line.text).join(' ')
          return lines.length > 0
        },
        45_000,
        'the meeting that was quit is not in History after starting again'
      )
      await openHistory()
      const kept = heardOf(lines, mine)
      check(kept >= got.mine * 0.8, `only ${kept} of the ${got.mine} words shown before Quit were kept`)
      return `app and helpers ended ${quitSeconds} s after Quit, started again, ${kept} words kept of ${got.mine} shown before Quit`
    })
    answer({})

    await row('unwritable', async (result) => {
      await home()
      const where = await folder()
      mkdirSync(where, { recursive: true })
      refuseWrites(where, true)
      try {
        check(!canWrite(where), 'this run may write into a folder that refuses it, so the row would prove nothing')
        await startListening()
        await showLive()
        check((await hear(5, 0, 45_000)).mine >= 5, 'the meeting heard nothing')
        await press('Stop meeting')
        await waitFor(
          async () => /Couldn't save the transcript/.test(await screen()),
          45_000,
          'the screen did not say the transcript could not be saved'
        )
        result.pictures.push(await picture('unwritable refused'))
        answer({ press: ['Choose', 'Use this folder', 'Select'], open: moved })
        await press('Choose another folder')
        await waitFor(async () => transcripts(moved).length > 0, 30_000, 'nothing was written to the other folder')
        await waitFor(
          async () => !/Couldn't save the transcript/.test(await screen()),
          15_000,
          'the warning stayed after the meeting was saved'
        )
        return 'the refusal was said on screen, and "Choose another folder" saved the meeting there'
      } finally {
        refuseWrites(where, false)
      }
    })
  } catch (error) {
    for (const id of Object.keys(ROWS)) {
      if (!rows.some((r) => r.id === id)) {
        rows.push({ id, name: ROWS[id], pass: false, seconds: 0, detail: `not run: ${error.message}`, pictures: [] })
      }
    }
  } finally {
    write()
    for (const step of [close, () => mock?.close(), untrust, removeConfig]) {
      try {
        await step()
      } catch (error) {
        console.error(`[walk] clean-up failed: ${error.message}`)
      }
    }
    try {
      rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    } catch (error) {
      console.error(`[walk] clean-up failed: ${error.message}`)
    }
  }
  return rows
}

async function main(argv) {
  const exe = argv[0] ? resolve(argv[0]) : null
  const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null
  const pre = argv.flatMap((arg, i) => (argv[i - 1] === '--pre' ? [arg] : []))
  if (!exe || !out) throw new Error('usage: windows-walk.mjs <Metis.exe> --out <folder> [--pre <arg>]...')
  const rows = await walk({ exe, out: resolve(out), pre })
  const markdown = summaryMarkdown(rows)
  console.log(markdown)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  // Exit at once: a stray pipe or socket must not hold the step open.
  process.exit(rows.every((row) => row.pass) ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
