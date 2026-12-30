// The part every walk of the packaged app shares: start it, press what a person presses, hear the played call, one
// verdict and one picture per row, and clean up. Used by windows-walk.mjs and windows-long-use.mjs.
//
// The call side is a recording handed to the page, because a hosted runner has no sound device. The AI is a local
// stand-in. Every name is invented; the pictures are published with the build.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { connect, overlayTarget } from './cdp.mjs'
import { crashCounter } from './crash-count.mjs'
import { allowNoSsoOnRunner } from './managed-config.mjs'
import { makeCertificate, startMock, trustOnRunner } from './stream-mock.mjs'
import { startApp, throwawayEnv } from './windows-host.mjs'
import { listProcesses, ownedProcesses } from '../owned-processes.mjs'
import { normaliseWords, wavFromClips } from '../weak-pc/speech.mjs'

export const WINDOWS = process.platform === 'win32'
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export function check(condition, problem) {
  if (!condition) throw new Error(problem)
}

export async function waitFor(probe, timeoutMs, problem) {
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

/** Off Windows (work on these scripts only): the child is ours, and its helpers are found by the profile they name. */
function startHere(exe, { profile, args, env }) {
  const child = spawn(exe, args, { stdio: 'ignore', env: { ...throwawayEnv(profile), ...env } })
  let exited = false
  let code = null
  child.once('exit', (status) => {
    exited = true
    code = status
  })
  return {
    pid: child.pid,
    exited: () => exited,
    code: () => code,
    async stop() {
      child.kill('SIGTERM')
      for (let i = 0; i < 24 && !exited; i++) await sleep(250)
      if (!exited) child.kill('SIGKILL')
    }
  }
}

export function leftRunning(exe, profile) {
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

/** Every row of a walk: one that was not reached yet counts as failed, so a walk that was cut off never reads as a pass. */
export function everyRowOf(names, rows) {
  const done = new Set(rows.map((row) => row.id))
  const open = Object.entries(names).filter(([id]) => !done.has(id))
  return [
    ...rows,
    ...open.map(([id, name]) => ({ id, name, pass: false, seconds: 0, detail: 'not reached', pictures: [] }))
  ]
}

function readPcm(repoRoot, id) {
  const bytes = readFileSync(join(repoRoot, 'test-fixtures', 'asr-bench', 'pcm', `${id}.f32`))
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4))
}

function referenceWords(repoRoot, id) {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'test-fixtures', 'asr-bench', 'manifest.json'), 'utf8'))
  return new Set(normaliseWords(manifest.clips.find((clip) => clip.id === id).reference).filter((w) => w.length > 3))
}

export const heardOf = (text, reference) => new Set(normaliseWords(text).filter((word) => reference.has(word))).size

// What a person can press, and the name they would call it by.
const PRESSABLE =
  'button,[role=button],[role=tab],[role=switch],[role=menuitem],[role=option],[role=radio],a,input,textarea,summary,label'
export const NAME = `(e) => (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.title || '').trim()`
export const shown = (label) =>
  `[...document.querySelectorAll('${PRESSABLE}')].filter((e) => e.getClientRects().length && !e.disabled && (${NAME})(e).toLowerCase().startsWith(${JSON.stringify(label.toLowerCase())}))`
/**
 * What the page runs to find a button, and to note whether it has moved by the time the next click arrives: the bar moves
 * down as lines come in.
 */
export const aimAt = (label, nth = 0) => `(() => {
  const find = () => ${shown(label)}[${nth}]
  const el = find()
  if (!el) return null
  window.__moved = null
  addEventListener('click', ({ clientX, clientY }) => {
    const now = (el.isConnected ? el : find())?.getBoundingClientRect()
    window.__moved = !!now && (clientX < now.left || clientX > now.right || clientY < now.top || clientY > now.bottom)
  }, { capture: true, once: true })
  el.scrollIntoView({ block: 'center' })
  const r = el.getBoundingClientRect()
  return [r.x + r.width / 2, r.y + r.height / 2]
})()`

/** Where a button is now, as a text. It only looks: no scrolling, and no note about the next click. */
export const placeOf = (label, nth = 0) => `(() => {
  const r = ${shown(label)}[${nth}]?.getBoundingClientRect()
  return r ? Math.round(r.x) + ',' + Math.round(r.y) : null
})()`

/**
 * Looks until two looks in a row give the same place. Text that comes in moves a button in steps. After 40 looks the
 * press goes ahead and says what it meets.
 */
export async function untilStill(look, wait) {
  let place
  for (let looks = 0; looks < 40; looks++) {
    const now = await look()
    if (now === place) return
    place = now
    await wait()
  }
}

/**
 * Presses, and presses again when the button had moved away before the click arrived. As a person would, it first waits
 * until the button stands still: a summary being written pushes the buttons under it down for seconds. Gives how often
 * it had moved. When the button still stood there, the press is never repeated: if the app does nothing then, or
 * something lies over the button, that is the app's fault and must show.
 */
export async function pressWhereItIs(label, pressOnce, moved, standsStill) {
  for (let misses = 0; misses < 3; misses++) {
    await pressOnce()
    if ((await moved()) !== true) return misses
    await standsStill()
  }
  throw new Error(`"${label}" had moved away before each of three presses`)
}

const SCREEN = 'document.body.innerText'
export const TRANSCRIPT = `document.body.innerText.split('TRANSCRIPT')[1]?.split('Capture screen')[0] ?? ''`

/**
 * One walk of one app. `what` names it in messages, `names` are its rows, `report` the file name of the report and
 * `markdown` turns the rows into it.
 */
export function walkSession({
  exe,
  out,
  pre = [],
  repoRoot = process.cwd(),
  env = process.env,
  what,
  names,
  budgetMs,
  rowMs,
  report,
  markdown
}) {
  const began = Date.now()
  mkdirSync(out, { recursive: true })
  // Spaces on purpose: a Windows user name often has one.
  const base = mkdtempSync(join(tmpdir(), `metis ${what} `))
  const profile = join(base, 'user data')
  const answers = join(base, 'dialog answers')
  const moved = join(base, 'another folder')
  for (const folder of [profile, answers, moved]) mkdirSync(folder)
  const wavPath = join(base, 'microphone.wav')
  writeFileSync(wavPath, wavFromClips(['fr-fr-clean', 'en-us-clean'].map((id) => readPcm(repoRoot, id))))
  // The other side of the call starts after ten seconds, so both sides are heard apart at first.
  const callSide = wavFromClips([readPcm(repoRoot, 'en-uk-dates'), readPcm(repoRoot, 'en-au-clean')], { leadSeconds: 10, gapSeconds: 2 }).toString('base64')
  const importPath = join(base, 'recording to import.wav')
  writeFileSync(
    importPath,
    wavFromClips(['en-us-clean', 'en-uk-clean', 'en-au-clean'].map((id) => readPcm(repoRoot, id)), { gapSeconds: 2 })
  )
  const mine = new Set([...referenceWords(repoRoot, 'fr-fr-clean'), ...referenceWords(repoRoot, 'en-us-clean')])
  // Without the words both sides say: the microphone alone must not count as the other side.
  const theirs = new Set([...referenceWords(repoRoot, 'en-uk-dates')].filter((word) => !mine.has(word)))

  const crashes = crashCounter({ exe, profile, since: began })
  const rows = []
  const write = () => {
    const all = everyRowOf(names, rows)
    writeFileSync(
      join(out, `${report}.json`),
      `${JSON.stringify({ schema: 1, commit: env.GITHUB_SHA ?? null, platform: process.platform, rows: all }, null, 2)}\n`
    )
    writeFileSync(join(out, `${report}.md`), markdown(all))
  }

  let app = null
  let page = null
  let debugPort = 0
  let certificate = null

  const answer = (value) => writeFileSync(join(answers, 'dialog.json'), JSON.stringify(value))
  /** The app can replace its page (as onboarding ends): a silent DevTools socket is opened again, once. */
  const evaluate = (expression) =>
    page.evaluate(expression).catch(async (error) => {
      if (!/DevTools timeout/.test(error.message)) throw error
      console.log(`[${what}] the page stopped answering DevTools; attaching again`)
      await attach(15_000)
      return page.evaluate(expression)
    })
  const send = (...args) => page.send(...args)
  const screen = () => evaluate(SCREEN)
  const api = (call) => evaluate(`window.toto.${call}`)
  const sees = (label) => evaluate(`${shown(label)}.length > 0`)

  /** Where on the page a person would press it, once it is there. */
  async function point(label, { nth = 0, timeoutMs = 15_000 } = {}) {
    return waitFor(() => evaluate(aimAt(label, nth)), timeoutMs, `there was no "${label}" to press`)
  }

  async function click([x, y], target = page) {
    await target.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    for (const type of ['mousePressed', 'mouseReleased']) {
      await target.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
  }

  /** How often a button of the current row had moved away before the click arrived. */
  let misses = 0

  async function press(label, options) {
    misses += await pressWhereItIs(
      label,
      async () => click(await point(label, options)),
      // A press can end the page, which then has no answer.
      () => evaluate('window.__moved').catch(() => null),
      () =>
        untilStill(
          () => evaluate(placeOf(label, options?.nth)).catch(() => null),
          () => sleep(500)
        )
    )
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

  /** The switches and environment of every start. */
  async function launchOptions() {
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
    return {
      port,
      launch: { profile, args, env: { METIS_QA_WALK: answers, NODE_EXTRA_CA_CERTS: certificate.certPath } }
    }
  }

  const start = (launch) => (WINDOWS ? startApp(exe, launch) : startHere(exe, launch))

  /** `early` runs as soon as DevTools reaches the page, before the app is ready, to time the start. */
  async function open(early) {
    const { port, launch } = await launchOptions()
    app = start(launch)
    debugPort = port
    await attach(undefined, early)
  }

  async function attach(timeoutMs, early) {
    page?.close()
    page = await connect(await overlayTarget(debugPort, timeoutMs))
    if (early) await page.evaluate(early).catch(() => {})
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

  /** Let go of DevTools, so that nothing of this script holds the app open. */
  function letGo() {
    page?.close()
    page = null
  }

  async function close() {
    letGo()
    const running = !!app && !app.exited()
    await app?.stop()
    if (running) crashes.endedByCheck()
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
  /** A picture of the bar's window, or of another window when its DevTools page is given. */
  async function picture(name, target) {
    if (!target) await evaluate('1')
    const { data } = await (target ?? page).send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }, 30_000)
    const file = `${String(++shotNumber).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.jpg`
    writeFileSync(join(out, file), Buffer.from(data, 'base64'))
    return file
  }

  /** One row: its own failure is its verdict, and never stops the next one. */
  async function row(id, run, limitMs = rowMs) {
    const startedAt = Date.now()
    const result = { id, name: names[id], pass: false, seconds: 0, detail: '', pictures: [] }
    misses = 0
    let timer
    try {
      const left = budgetMs - (Date.now() - began)
      check(left > 0, `not run: the ${what} was out of time`)
      const allowed = Math.min(limitMs, Math.max(20_000, left))
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => {
          // The abandoned row must not go on pressing things under the next one.
          close().catch(() => {})
          // Cut short by the walk's own budget is not the app's fault.
          const after = `after ${Math.round(allowed / 1000)} s`
          reject(
            new Error(
              allowed < limitMs ? `not run to the end: the ${what} ran out of time ${after}` : `still not done ${after}`
            )
          )
        }, allowed)
      })
      result.detail = await Promise.race([run(result), limit])
      result.pass = true
    } catch (error) {
      result.detail = String(error?.message ?? error).slice(0, 400)
    }
    clearTimeout(timer)
    if (misses) result.detail += ` (a button had moved before the click came, and was pressed again: ${misses})`
    result.seconds = Math.round((Date.now() - startedAt) / 100) / 10
    try {
      if (page && !app.exited()) result.pictures.push(await picture(id))
    } catch (error) {
      result.detail += ` (no picture: ${error.message})`
    }
    rows.push(result)
    write()
    console.log(`[${what}] ${result.pass ? 'PASS' : 'FAIL'} ${result.name} (${result.seconds} s): ${result.detail}`)
  }

  /** The last row of every walk, whatever became of the others. */
  function crashRow() {
    let found
    try {
      found = crashes.count()
    } catch (error) {
      found = { pass: false, detail: `could not be counted: ${String(error.message).slice(0, 300)}` }
    }
    rows.push({ id: 'crashes', name: names.crashes, seconds: 0, pictures: [], ...found })
    console.log(`[${what}] ${found.pass ? 'PASS' : 'FAIL'} ${names.crashes}: ${found.detail}`)
  }

  /** The certificate and stand-in AI around `body(url)`, then the report and the clean-up, whatever happened. */
  async function walkThrough(reply, body) {
    let mock = null
    let removeConfig = () => {}
    let untrust = () => {}
    try {
      certificate = makeCertificate(base)
      if (WINDOWS) {
        untrust = trustOnRunner(certificate, env)
        removeConfig = allowNoSsoOnRunner(env)
      }
      mock = await startMock({ ...certificate, tokensPerSecond: 200, tokens: 2000, reply })
      answer({})
      await body(mock.url)
    } catch (error) {
      for (const id of Object.keys(names)) {
        if (id !== 'crashes' && !rows.some((r) => r.id === id)) {
          rows.push({ id, name: names[id], pass: false, seconds: 0, detail: `not run: ${error.message}`, pictures: [] })
        }
      }
    } finally {
      const cleanUp = async (step) => {
        try {
          await step()
        } catch (error) {
          console.error(`[${what}] clean-up failed: ${error.message}`)
        }
      }
      // Closed first, so that the count sees everything the app wrote.
      await cleanUp(close)
      crashRow()
      write()
      for (const step of [() => mock?.close(), untrust, removeConfig]) await cleanUp(step)
      try {
        rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
      } catch (error) {
        console.error(`[${what}] clean-up failed: ${error.message}`)
      }
    }
    return rows
  }

  return {
    base,
    importPath,
    profile,
    answers,
    moved,
    mine,
    theirs,
    rows,
    answer,
    evaluate,
    send,
    screen,
    api,
    sees,
    point,
    click,
    press,
    typeOver,
    key,
    open,
    attach,
    launchOptions,
    start,
    letGo,
    close,
    endedByCheck: crashes.endedByCheck,
    home,
    meetings,
    read,
    folder,
    transcripts,
    startListening,
    showLive,
    hear,
    openHistory,
    picture,
    row,
    walkThrough,
    exited: () => !app || app.exited(),
    pid: () => app?.pid,
    port: () => debugPort,
    page: () => page
  }
}
