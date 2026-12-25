// Long use, breakdowns and speed with 2,000 meetings, on the packaged app: one verdict, one figure and one picture
// per row. A row passes only when the thing really worked. Each comment at a row says what the app's own code means
// to do there; where the app does something else the row fails, and that is a finding.
//
//   node scripts/qa/windows-long-use.mjs <Metis.exe of the shim package> --out long-use-report [--rows helper,power]
//
// Runs on the weak-PC proof copy, like the walk. Times are taken inside the page, from the input event to the first
// painted frame that holds the wanted thing, so the DevTools round trip does not count.
// On a Mac, for work on this script: give the Electron binary, and `--pre <arg>` for each argument before the app's.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { connect as connectTcp, createServer } from 'node:net'
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { classifyProcess } from './census/lib.mjs'
import { connect } from './lib/cdp.mjs'
import { manyKnowledgeItems, manyMeetings } from './lib/many-meetings.mjs'
import { TRANSCRIPT, WINDOWS, check, everyRowOf, sleep, waitFor, walkSession } from './lib/walk-session.mjs'
import { namedKind, sampleWindows } from './lib/windows-host.mjs'
import { keyIsSaved } from './measure-windows.mjs'
import { normaliseWords } from './weak-pc/speech.mjs'
import { SUMMARY_MARK, aiReply } from './windows-walk.mjs'

/** The step has 30 minutes: rows not begun by then are reported as not run, and the report is still written. */
const BUDGET_MS = 28.5 * 60_000
const ROW_MS = 150_000
const MEETINGS = 2000
const IN_A_ROW = 12
/** A hosted machine is not a person's PC: a figure fails its row at five times what we want. */
const HARD = 5
const USER = 'Alex Morgan'
/** The start of the stand-in's answer to the question about a past meeting; no meeting and no screen holds it. */
const ANSWER_WORD = 'Quorvane'
const QUESTION_MARK = 'Quick check'
/** How many of the newest words on screen are left out when saved words are compared with shown ones. */
const SETTLING = 6
const DAMAGED = 'settings.json.damaged-'

export const ROWS = {
  fill: 'A: 2,000 saved meetings',
  start: 'A: start to a usable bar',
  history: 'A: open History',
  search: 'A: search a rare word',
  open: 'A: open a meeting of one hour',
  dashboard: 'A: Mantu Intelligence, each page',
  typing: 'A: typing during a meeting',
  answer: 'A: a question about a past meeting',
  memory: 'A: memory of the whole app',
  power: 'C: everything ended by force (power cut)',
  window: 'C: window ended by force',
  helper: 'C: speech helper ended by force',
  aiaway: 'C: AI away at Stop',
  moved: 'C: meetings folder moved away',
  network: 'C: network gone for 30 s',
  settings: 'C: settings file cut in half',
  second: 'C: second copy started',
  twelve: 'B: twelve meetings in a row'
}

export const everyRow = (rows) => everyRowOf(ROWS, rows)

/** The figures over their hard limit: five times the target, or the limit given. A figure with neither is reported. */
export function overLimit(figures) {
  return figures.filter((figure) => {
    const limit = figure.limit ?? (figure.target === undefined ? undefined : figure.target * HARD)
    return limit !== undefined && !(figure.value <= limit)
  })
}

export function figureText({ what, value, unit, target, limit }) {
  const bounds = [
    target === undefined ? null : `target ${target}`,
    limit === undefined && target === undefined ? null : `limit ${limit ?? target * HARD}`
  ].filter(Boolean)
  return `${what} ${value} ${unit}${bounds.length ? ` (${bounds.join(', ')})` : ''}`
}

export function summaryMarkdown(rows) {
  const cell = (value) =>
    String(value)
      .replace(/[\r\n]+/g, ' ')
      .replaceAll('|', '/')
  // A row the time did not reach says so: it is neither a pass nor the app's fault.
  const verdict = (row) => (row.pass ? 'PASS' : /^not (run|reached)/.test(row.detail) ? 'NOT RUN' : 'FAIL')
  const count = (wanted) => rows.filter((row) => verdict(row) === wanted).length
  const bad = [
    count('FAIL') ? `${count('FAIL')} of ${rows.length} rows FAIL` : null,
    count('NOT RUN') ? `${count('NOT RUN')} of ${rows.length} rows NOT RUN` : null
  ].filter(Boolean)
  return [
    `### Long use of the packaged app: ${bad.join(', ') || `all ${rows.length} rows PASS`}`,
    '',
    '| Row | Verdict | Figures | Seconds | What was seen |',
    '|---|---|---|---|---|',
    ...rows.map(
      (row) =>
        `| ${cell(row.name)} | ${verdict(row)} | ${cell((row.figures ?? []).map(figureText).join('; '))} | ${row.seconds} | ${cell(row.detail)} |`
    ),
    ''
  ].join('\n')
}

/** Windows refuses to rename a folder while a file in it is open, which lasts a moment. */
export async function renameWhenFree(from, to, { rename = renameSync, wait = sleep } = {}) {
  for (let left = 15_000 / 250; ; left--) {
    try {
      return rename(from, to)
    } catch (error) {
      if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
    }
    await wait(250)
  }
}

/** Up to `length` bytes of a file from `start`; none when it is not there. */
function bytesFrom(file, start, length = Infinity) {
  let fd
  try {
    fd = openSync(file, 'r')
    const bytes = Buffer.alloc(Math.min(length, Math.max(0, fstatSync(fd).size - start)))
    return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, start))
  } catch {
    return Buffer.alloc(0)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Where a log stands. Its first bytes, which hold a time, tell it from the file that takes its place. */
export function logMark(file) {
  let size = 0
  try {
    size = statSync(file).size
  } catch {
    // Not there yet.
  }
  return { size, head: bytesFrom(file, 0, Math.min(size, 64)) }
}

/** What was added after the mark, also when the app has put the file aside as *.old.log since (logger.ts). */
export function logSince(file, mark) {
  const marked = (path) => bytesFrom(path, 0, mark.head.length).equals(mark.head)
  if (marked(file)) return bytesFrom(file, mark.size).toString('utf8')
  const old = file.replace(/\.log$/, '.old.log')
  const rest = marked(old) ? bytesFrom(old, mark.size).toString('utf8') : ''
  return rest + bytesFrom(file, 0).toString('utf8')
}

/**
 * The stops of a second or more that the app wrote down itself (lifecycle/next-wave-wiring.ts), so that a slow disk of
 * the test machine can be told from a fault of the app. Reported, with no limit.
 */
export function stallFigure(text) {
  const stops = [...text.matchAll(/\[stall-monitor\] main thread (?:lag|stall) (\d+)ms/g)].map((found) =>
    Number(found[1])
  )
  const unit = stops.length ? `times, longest ${Math.max(...stops)} ms` : 'times'
  return { what: 'the app says it stopped', value: stops.length, unit }
}

// Defines window.__measure: from the next input event of one type to the first frame painted after `seen` is true.
const MEASURE = `window.__measure = (type, seen, timeoutMs) => new Promise((done) => {
  let from = null, waiting = false
  const finish = (ms) => { observer.disconnect(); removeEventListener(type, began, true); clearTimeout(timer); done(ms) }
  const look = () => {
    if (from === null || waiting) return
    waiting = true
    requestAnimationFrame(() => {
      waiting = false
      if (seen()) requestAnimationFrame(() => finish(performance.now() - from))
    })
  }
  const began = (event) => { if (from === null) { from = event.timeStamp; look() } }
  const observer = new MutationObserver(look)
  addEventListener(type, began, true)
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  const timer = setTimeout(() => finish(null), timeoutMs)
})`

// FREEZE_PROBE of measure-weak-pc.mjs, started again before each row: the longest gap between frames, and the longest
// wait for a cheap call into the main process (`call`).
export const freezeProbe = (call) => `(() => {
  if (window.__freeze) window.__freeze.on = false
  const w = (window.__freeze = { frame: 0, call: 0, since: null, on: true })
  let last = performance.now()
  const tick = (t) => { if (!w.on) return; if (t - last > 250) (w.gaps ??= []).push([Math.round(performance.timeOrigin + last), Math.round(t - last)]); w.frame = Math.max(w.frame, t - last); last = t; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  ;(async () => {
    while (w.on) {
      w.since = performance.now()
      await ${call}
      w.call = Math.max(w.call, performance.now() - w.since)
      w.since = null
      await new Promise((r) => setTimeout(r, 100))
    }
  })()
})()`
const PROBE = freezeProbe('window.toto.getSettings()')
// A call still waiting counts for as long as it has waited: a main process that never answers is the worst freeze.
export const FROZEN =
  'window.__freeze ? Math.round(Math.max(window.__freeze.frame, window.__freeze.call, window.__freeze.since === null ? 0 : performance.now() - window.__freeze.since)) : null'

// The main process alone, for a page behind another window: it draws no frames there, and that is no freeze.
export const MAIN_FROZEN =
  'window.__freeze ? Math.round(Math.max(window.__freeze.call, window.__freeze.since === null ? 0 : performance.now() - window.__freeze.since)) : null'

// When the bar became usable, on the computer's clock. `late` says it was there before anyone could look.
const USABLE = `window.__usable ??= new Promise((done) => {
  const bar = () => [...document.querySelectorAll('button')].some((b) => /^Start listening/.test(b.getAttribute('aria-label') || b.title || b.textContent.trim()) && b.getClientRects().length)
  const late = bar()
  const look = () => {
    if (!bar()) return
    observer.disconnect()
    requestAnimationFrame(() => done({ at: performance.timeOrigin + performance.now(), late }))
  }
  const observer = new MutationObserver(look)
  observer.observe(document, { subtree: true, childList: true, attributes: true })
  look()
})`

// The element's place once it has stood still for ten frames, on the page's own clock, so the wait costs what it
// costs a person and no DevTools round trips.
const still = (element) => `new Promise((done) => {
  let before = '', same = 0
  const look = () => {
    const el = ${element}
    const r = el && el.getBoundingClientRect()
    const at = r ? [r.x + r.width / 2, r.y + r.height / 2] : null
    same = at && String(at) === before ? same + 1 : 0
    before = String(at)
    if (same >= 10) done(at)
    else requestAnimationFrame(look)
  }
  if (${element}) (${element}).scrollIntoView({ block: 'center' })
  look()
})`

/** The id the app gives the meetings folder (brain/inputs.ts): the native realpath also opens Windows short names. */
export const sourceRootIdOf = (folder) => createHash('sha256').update(realpathSync.native(folder)).digest('hex')

/**
 * What each dashboard page can only show once it has read the generated store, as a pattern for its text. An empty
 * state, a heading or a page that read nothing matches none of them.
 */
export function pageProofs(titles) {
  const topics = [...new Set(titles.map((title) => title.replace(/ \d+$/, '')))]
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return {
    today: 'Client Larkspur \\d+',
    deals: 'Larkspur \\d+ phase [01]',
    accounts: 'Client Larkspur \\d+',
    // A title with its number: the topic alone is also a topic of the knowledge store.
    meetings: `(${topics.map(literal).join('|')}) \\d+`,
    coaching: '\\d{4} indexed calls',
    graph: 'Client Larkspur \\d+',
    stats: '\\d{4}\\s+Meetings read'
  }
}

/** The processes of both samples: a helper that lives a second or two is no sign of a leak. */
export const lasting = (first, second) =>
  second.filter((entry) => first.some((one) => one.pid === entry.pid && one.startedMs === entry.startedMs))

/** The kinds whose memory changed by 50 MB or more between two lists of [kind, MB]. */
export function changedMemory(before, after) {
  const total = (list, kind) => list.reduce((sum, [name, mb]) => sum + (name === kind ? mb : 0), 0)
  return [...new Set([...before, ...after].map(([kind]) => kind))]
    .filter((kind) => Math.abs(total(after, kind) - total(before, kind)) >= 50)
    .map((kind) => `${kind} ${total(before, kind)} to ${total(after, kind)}`)
    .join(', ')
}

/**
 * The stand-in is the only network this app uses here, so "no network" is a stand-in that does not answer. This
 * sits in front of it: `up` passes bytes on, `cut` drops every connection, `silent` takes them and says nothing.
 */
function startSwitch(port) {
  let mode = 'up'
  const open = new Set()
  const server = createServer((client) => {
    open.add(client)
    client.on('close', () => open.delete(client))
    client.on('error', () => {})
    if (mode === 'cut') return client.destroy()
    if (mode === 'silent') return
    const upstream = connectTcp(port, '127.0.0.1')
    upstream.on('error', () => client.destroy())
    upstream.on('close', () => client.destroy())
    client.on('close', () => upstream.destroy())
    client.pipe(upstream).pipe(client)
  })
  return new Promise((ready) =>
    server.listen(0, '127.0.0.1', () =>
      ready({
        url: `https://127.0.0.1:${server.address().port}/v1`,
        set(next) {
          if (next === mode) return
          mode = next
          for (const client of open) client.destroy()
        },
        close() {
          for (const client of open) client.destroy()
          server.close()
        }
      })
    )
  )
}

/** The app's processes with their kind, memory and processor time: main and everything below it. */
function sampleOf(exe, mainPid) {
  if (WINDOWS) return sampleWindows({ mainPid, installRoot: dirname(exe) }).processes
  const table = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,time=,command='], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30_000
  })
  const all = table.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.]+)\s+(.+)$/.exec(line)
    if (!match) return []
    const [, pid, ppid, rss, time, command] = match
    const cpuSeconds = time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
    return [{ pid: Number(pid), ppid: Number(ppid), rssBytes: Number(rss) * 1024, cpuSeconds, command }]
  })
  const ours = all.filter((entry) => entry.pid === mainPid)
  for (let i = 0; i < ours.length; i++) ours.push(...all.filter((entry) => entry.ppid === ours[i].pid))
  return ours.map(({ pid, rssBytes, cpuSeconds, command }) => ({
    pid,
    rssBytes,
    cpuSeconds,
    kind:
      pid === mainPid
        ? 'main'
        : namedKind(classifyProcess({ exe: command.split(' --')[0], commandLine: command }), command)
  }))
}

function endByForce(pid) {
  try {
    if (!WINDOWS) return process.kill(pid, 'SIGKILL')
    const taskkill = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    execFileSync(taskkill, ['/F', '/PID', String(pid)], { stdio: 'ignore', timeout: 30_000 })
  } catch {
    // Already gone; the row checks what is left.
  }
}

/** The share of `before`'s words that are still in `after`. Order is left alone: the two sides of a call overlap. */
function keptShare(before, after) {
  const left = new Map()
  for (const word of after) left.set(word, (left.get(word) ?? 0) + 1)
  let kept = 0
  for (const word of before) {
    if (!left.get(word)) continue
    left.set(word, left.get(word) - 1)
    kept++
  }
  return before.length ? kept / before.length : 0
}

export async function longUse({ exe, out, pre = [], repoRoot = process.cwd(), env = process.env, only = null }) {
  const session = walkSession({
    exe,
    out,
    pre,
    repoRoot,
    env,
    what: 'long use',
    names: ROWS,
    budgetMs: BUDGET_MS,
    rowMs: ROW_MS,
    report: 'long-use',
    markdown: summaryMarkdown
  })
  const { base, profile, answers, mine, theirs, evaluate, send, screen, api, sees, point, click, press } = session
  const { open, close, home, read, folder, transcripts, startListening, showLive, picture } = session

  // Newest last. The first one is 731 days old, so none lies in the future.
  const made = manyMeetings({ count: MEETINGS, from: Date.now() - 731 * 86_400_000, seed: 1 })
  // A meeting saved encrypted has no title in its file name, as the app names them.
  const fileOf = made.map(
    (meeting) =>
      `${meeting.name.slice(0, 17)}-${createHash('sha256').update(meeting.name).digest('hex').slice(0, 12)}.md`
  )
  // What a model leaves in .brain once it has read them: what the dashboard shows and what an ask can draw from.
  const knowledge = manyKnowledgeItems(made.map((meeting, i) => ({ name: fileOf[i], title: meeting.title })))
  const ACCOUNT = 'Client Larkspur 20'
  // What an ask sends of an account is the saved notes of its latest meetings, each under that meeting's title.
  const account = knowledge.find((item) => item.path.startsWith('entities/account/') && item.value.name === ACCOUNT)
  const itsMeetings = account.value.meetings.map((meeting) => meeting.title)
  const asked = []
  const reply = (body) => {
    const text = JSON.stringify(body.messages ?? [])
    if (!text.includes(QUESTION_MARK)) return aiReply(body)
    asked.push(text)
    return `${ANSWER_WORD}. The team agreed to finish it before the next review.`
  }

  /**
   * brain-root.ts: the knowledge store is .brain inside the meetings folder. It stays plain, which the app reads too:
   * the shim's encryption gives a file a new name, and these are found by their names. An ask uses a record only when
   * it can prove its source (context-envelope.ts), so each meeting gets the receipt an ingest writes (inputs.ts).
   */
  function writeKnowledge(where) {
    const sha256 = (data) => createHash('sha256').update(data).digest('hex')
    const sourceRootId = sourceRootIdOf(where)
    for (const item of knowledge) {
      for (const [name, receipt] of Object.entries(item.value.ingested ?? {})) {
        const file = join(where, name)
        const { mtimeMs, size } = statSync(file)
        Object.assign(receipt, {
          sourceRootId,
          sourceDigest: sha256(readFileSync(file)),
          sourceVersion: `${Math.round(mtimeMs)}:${size}`
        })
      }
      for (const meeting of item.value.meetings ?? []) meeting.sourceRootId = sourceRootId
      const path = join(where, '.brain', item.path)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(item.value))
    }
  }

  // Node utility processes all have one command line; only the app knows their service names. The walk shim can
  // write them here (app.getAppMetrics) as { pid: name }.
  function processesOf(exe, mainPid) {
    let names = {}
    try {
      names = JSON.parse(readFileSync(join(answers, 'processes.json'), 'utf8'))
    } catch {
      // Not written: the kind from the command line stays.
    }
    return sampleOf(exe, mainPid).map((entry) =>
      names[entry.pid] && /utility/.test(entry.kind) ? { ...entry, kind: `utility ${names[entry.pid]}` } : entry
    )
  }

  let gate = null
  const setUp = () =>
    api(
      `setSettings({ onboardingDone: true, overlayLayout: 'bar', autoHideOverlay: false, recordingConsent: true, profile: { name: '${USER}', role: '', company: '', resume: '', jobDescription: '', notes: '' }, provider: 'custom', customBaseUrl: '${gate.url}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
    )

  /** What the app itself wrote, next to a row that failed: it names what held the main process. */
  function keepLog(id) {
    const log = join(profile, 'logs', 'main.log')
    if (existsSync(log)) writeFileSync(join(out, `${id}-main.log`), readFileSync(log).subarray(-200_000))
  }

  async function row(id, run, limitMs) {
    if (only && id !== 'fill' && !only.includes(id)) return
    gate.set('up')
    const last = session.rows.at(-1)
    // A row that broke may leave the app on any screen; the next one must not fail for that. A slow figure does not.
    const broken = !!last && !last.pass && !/^(over the limit|not run)/.test(last.detail)
    await session.row(
      id,
      async (result) => {
        result.figures = []
        if (broken) {
          await close()
            .then(() => open())
            .then(setUp)
            .catch(() => {})
        }
        await session
          .page()
          ?.evaluate(PROBE)
          .catch(() => {})
        const log = join(profile, 'logs', 'main.log')
        const mark = logMark(log)
        let detail
        try {
          detail = await run(result)
        } finally {
          // The app sees a stop half a second after it ends and writes the line in the background.
          await sleep(1_000)
          result.figures.push(stallFigure(logSince(log, mark)))
        }
        const over = overLimit(result.figures)
        check(!over.length, `over the limit: ${over.map(figureText).join('; ')}. ${detail}`)
        return detail
      },
      limitMs
    )
    if (!session.rows.at(-1).pass) keepLog(id)
  }

  function figure(result, what, value, unit, target, limit) {
    check(Number.isFinite(value), `${what}: could not be measured`)
    result.figures.push({ what, value: Math.round(value * 100) / 100, unit, target, limit })
  }
  const freeze = async (result, target, limit, page = session.page()) =>
    figure(result, 'longest freeze', (await page.evaluate(FROZEN)) ?? NaN, 'ms', target, limit)

  /** From a real input to the first painted frame where `seen` is true, in seconds, on the page's own clock. */
  async function timed(what, seen, act, { on = 'pointerdown', timeoutMs = 30_000, page = session.page() } = {}) {
    check(!(await page.evaluate(`!!(${seen})`)), `${what}: it was on screen before, so there was nothing to time`)
    await page.evaluate(`${MEASURE}; window.__took = window.__measure('${on}', () => ${seen}, ${timeoutMs}); 1`)
    await act()
    const ms = await page.evaluate('window.__took', timeoutMs + 10_000)
    check(ms !== null, `${what}: not on screen after ${timeoutMs / 1000} s`)
    return ms / 1000
  }

  /**
   * Where to press, once the element stands still: a page that is still filling moves it, and a press at the old
   * place lands on something else.
   */
  const centre = (element) => {
    let before = ''
    return waitFor(
      async () => {
        const at = await evaluate(
          `(() => { const el = ${element}; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
        )
        const still = String(at) === before
        before = String(at)
        return still ? at : null
      },
      15_000,
      `not on screen: ${element}`
    )
  }
  const rowOf = (file) => `document.querySelector('[data-meeting-row="${file}"]')`
  const ASK = `document.querySelector('[aria-label="Ask Métis anything"]')`
  const shownButton = (label) =>
    `[...document.querySelectorAll('button')].some((b) => b.getClientRects().length && (b.getAttribute('aria-label') || b.innerText).trim().startsWith(${JSON.stringify(label)}))`
  const focusBox = (element) => evaluate(`(() => { const el = ${element}; el.focus(); el.select() })()`)

  /** Back to the bar, also out of the small pill the dashboard leaves behind. */
  async function atBar() {
    await home()
    if (await sees('Expand Métis')) await press('Expand Métis')
    await home()
  }

  const spoken = (text) => normaliseWords(text).filter((word) => mine.has(word) || theirs.has(word))
  const onScreen = async () => spoken(await evaluate(TRANSCRIPT))
  // The newest words may still be rewritten. Five seconds settle the ones before them.
  const settled = async () => {
    const shown = (await onScreen()).slice(0, -SETTLING)
    await sleep(5000)
    return shown
  }
  // New meetings are found by their file names: listing 2,000 encrypted meetings through the app takes long.
  const files = async () => transcripts(await folder())
  const wordsOf = async (file) => spoken((await read(file)).lines.map((line) => line.text).join(' '))

  /** A meeting saved since `had`, with lines, or null when none shows in time. */
  const savedSince = (had, timeoutMs) =>
    waitFor(
      async () => {
        for (const file of (await files()).filter((name) => !had.includes(name))) {
          if ((await read(file)).lines?.length) return file
        }
        return null
      },
      timeoutMs,
      'late'
    ).catch(() => null)

  /** A meeting that has started and shows at least `words` of the played speech. Gives the meetings saved before. */
  async function meet(words = 20) {
    await atBar()
    const had = await files()
    const startedAt = Date.now()
    await startListening()
    await showLive()
    await waitFor(async () => (await onScreen()).length >= words, 60_000, `the meeting showed no speech after 60 s`)
    return { had, startedAt }
  }

  /**
   * Presses until the press takes, and gives how many did nothing. The bar sits under the live lines and moves as
   * they grow, so one press can land beside it; a person presses again.
   */
  async function pressUntil(label, done, problem) {
    for (let missed = 0; missed < 3; missed++) {
      if (await sees(label)) await press(label, { timeoutMs: 30_000 })
      if (await waitFor(done, 10_000, 'late').catch(() => false)) return missed
    }
    const said = await evaluate(
      `[...document.querySelectorAll('[role=alert], [role=status]')].map((e) => e.innerText.trim()).filter(Boolean).join(' ')`
    )
    throw new Error(`${problem}. On screen: "${said.slice(0, 200)}"`)
  }
  const stop = () =>
    pressUntil(
      'Stop meeting',
      async () => !(await sees('Stop meeting')),
      'three presses on "Stop meeting" did not stop the meeting'
    )

  /** Stop, and require the meeting to hold the words that were on screen. */
  async function stopAndKeep(had, before) {
    await stop()
    const file = await savedSince(had, 60_000)
    check(file, 'no saved meeting with lines 60 s after Stop')
    const saved = await wordsOf(file)
    const share = keptShare(before, saved)
    const lost = before.filter((word) => !saved.includes(word)).slice(0, 8)
    check(
      share >= 0.95,
      `only ${Math.round(share * 100)} % of the words shown are in the saved meeting; not there: ${lost.join(' ')}`
    )
    return { file, share: Math.round(share * 100) }
  }

  /** The process of this kind, of at least `minBytes`, that used the most processor time while `during` ran. */
  async function busiestOf(kinds, during, minBytes = 0) {
    const before = new Map(processesOf(exe, session.pid()).map((entry) => [entry.pid, entry.cpuSeconds]))
    await during()
    return processesOf(exe, session.pid())
      .filter((entry) => kinds.test(entry.kind) && (entry.rssBytes ?? 0) >= minBytes)
      .map((entry) => ({ ...entry, used: entry.cpuSeconds - (before.get(entry.pid) ?? 0) }))
      .sort((a, b) => b.used - a.used)[0]
  }

  const megabytes = (list) => Math.round(list.reduce((sum, entry) => sum + (entry.rssBytes ?? 0), 0) / 1024 ** 2)
  const memory = async () => {
    const first = processesOf(exe, session.pid())
    await sleep(3000)
    const list = lasting(first, processesOf(exe, session.pid()))
    return {
      list,
      mb: megabytes(list),
      count: list.length,
      sizes: list.map((entry) => [entry.kind, Math.round((entry.rssBytes ?? 0) / 1024 ** 2)]),
      kinds: list.map((entry) => `${entry.kind} ${Math.round((entry.rssBytes ?? 0) / 1024 ** 2)}`).sort()
    }
  }

  /** What the page still holds once everything unused is thrown away: this growing with each meeting is a leak. */
  async function held() {
    await send('HeapProfiler.collectGarbage')
    const { usedSize } = await send('Runtime.getHeapUsage')
    const { nodes, jsEventListeners } = await send('Memory.getDOMCounters')
    return { mb: usedSize / 1024 ** 2, nodes, listeners: jsEventListeners }
  }

  return session.walkThrough(reply, async (aiUrl) => {
    gate = await startSwitch(Number(new URL(aiUrl).port))
    try {
      // paths.ts: with an own data folder the meetings live inside it. listMeetings (history-read.ts) gives every file.
      await row(
        'fill',
        async (result) => {
          await open()
          await setUp()
          // Ended before Windows has stored the key of the settings, a first start is forgotten (settings-key-pending.ts).
          if (WINDOWS) check(await keyIsSaved(profile), 'the key of the settings was not stored 20 s after the start')
          await close()
          await open()
          check((await api('getSettings()')).onboardingDone, 'started again, the app had forgotten its settings')
          const where = await folder()
          const inside = relative(base, where)
          check(
            inside && !inside.startsWith('..') && !isAbsolute(inside),
            `the meetings folder is not our own: ${where}`
          )
          mkdirSync(where, { recursive: true })
          const began = Date.now()
          const paths = made.map((meeting, i) => {
            const path = join(where, fileOf[i])
            writeFileSync(path, meeting.markdown)
            return path
          })
          const done = join(answers, 'encrypt.done.json')
          rmSync(done, { force: true })
          writeFileSync(join(answers, 'encrypt.json'), JSON.stringify({ files: paths }))
          await waitFor(async () => existsSync(done), 180_000, 'the shim did not finish encrypting in 180 s')
          const encrypted = JSON.parse(readFileSync(done, 'utf8'))
          check(
            encrypted.count === paths.length,
            `${encrypted.count} of ${paths.length} encrypted ${encrypted.error ?? ''}`
          )
          check(readFileSync(paths[0]).subarray(0, 8).toString() === 'ATKENC2\n', 'the first file is not encrypted')
          writeKnowledge(where)
          figure(result, 'written and encrypted in', (Date.now() - began) / 1000, 's')
          let count = 0
          // A meeting the app cannot decrypt is still listed, as locked: only the ones it can read count. A first
          // reading of 2,000 files can take longer than one DevTools call usually may.
          const readable = () =>
            session
              .page()
              .evaluate(
                'window.toto.recallList().then((list) => list.filter((m) => !m.locked && !m.unavailable && !m.notDownloaded).length)',
                180_000
              )
          await waitFor(async () => (count = await readable()) >= MEETINGS, 120_000, 'late').catch(() => {})
          check(count === MEETINGS, `the app can read ${count} of the ${MEETINGS} meetings`)
          return `${MEETINGS} encrypted meetings and their knowledge store in the app's folder, and the app reads ${count}`
        },
        300_000
      )

      // startup-gate.ts takes the single-instance lock, then the bar is drawn; History is read only when asked for.
      await row('start', async (result) => {
        await close()
        const spawnedAt = Date.now()
        await open(`${USABLE}; ${PROBE}; 1`)
        const usable = await evaluate(USABLE)
        // The page may have been replaced after the first look, and the probe with it.
        const probed = await evaluate('!!window.__freeze')
        if (!probed) await evaluate(`${PROBE}; 1`)
        figure(result, usable.late ? 'usable bar, at most' : 'usable bar', (usable.at - spawnedAt) / 1000, 's', 6)
        await sleep(Math.max(0, 30_000 - (Date.now() - spawnedAt)))
        await freeze(result, 200)
        const since = probed ? 'the first 30 s' : 'the first 30 s from when the bar could be looked at'
        return `started with 2,000 meetings on disk; freezes counted over ${since}`
      })

      // use-history-list.ts: the newest 100 are asked for first and drawn, then the whole list, which counts them all.
      await row('history', async (result) => {
        await atBar()
        const rows = `document.querySelector('[data-meeting-row]')`
        const first = await timed('History', rows, async () => click(await point('History')), { timeoutMs: 60_000 })
        figure(result, 'first rows', first, 's', 1)
        await sleep(1000)
        await atBar()
        const openedAt = Date.now()
        const again = await timed('History again', rows, async () => click(await point('History')))
        figure(result, 'again', again, 's', 0.3)
        const whole = `Show all ${MEETINGS} meetings`
        await waitFor(() => sees(whole), 20_000, `History does not offer "${whole}"`)
        figure(result, 'whole list', (Date.now() - openedAt) / 1000, 's', 3)
        await freeze(result, 200)
        // A locked, unavailable or cloud-only meeting is a row too; only its icon is named (RowIcon).
        const drawn = await evaluate(
          `(() => { const all = [...document.querySelectorAll('[data-meeting-row]')]; const bad = all.filter((r) => r.querySelector('svg[role="img"]')); return { all: all.length, bad: bad.length, first: bad[0]?.querySelector('svg[role="img"]').getAttribute('aria-label') ?? '', newest: all.find((r) => r.dataset.meetingRow === '${fileOf[MEETINGS - 1]}')?.innerText ?? '' } })()`
        )
        check(!drawn.bad, `${drawn.bad} of the ${drawn.all} rows cannot be read: "${drawn.first}"`)
        const newest = made[MEETINGS - 1].title
        check(
          drawn.newest.includes(newest),
          `the newest meeting, "${newest}", is not among the ${drawn.all} rows drawn`
        )
        return `the newest meeting is on screen by its title, ${drawn.all} rows are drawn and all can be read`
      })

      // RecallView waits 250 ms after the last letter, then recallSearch ranks the meetings that hold the word.
      await row('search', async (result) => {
        await atBar()
        await press('History')
        const box = `document.querySelector('[aria-label="Search past meetings"]')`
        await waitFor(() => evaluate(`!!${box}`), 30_000, 'History did not open')
        // Old meetings: neither is among the 100 drawn before a search.
        for (const [what, index, target] of [
          ['first word', 200, 1],
          ['second word', 900, 0.3]
        ]) {
          await focusBox(box)
          const alone = `(() => { const r = document.querySelectorAll('[data-meeting-row]'); return r.length === 1 && r[0].dataset.meetingRow === '${fileOf[index]}' })()`
          const took = await timed(what, alone, () => send('Input.insertText', { text: made[index].rareWord }), {
            on: 'beforeinput',
            timeoutMs: 60_000
          })
          figure(result, what, took, 's', target)
        }
        await freeze(result, 200)
        return 'each rare word left exactly its one meeting on screen'
      })

      // App.tsx openPastMeeting: recallRead, then the Review of that meeting; the transcript may sit behind a button.
      await row('open', async (result) => {
        await atBar()
        await press('History')
        // Every twentieth generated meeting lasts an hour.
        const index = 319
        check(made[index].minutes === 60, 'the chosen meeting is not one hour long')
        await waitFor(() => sees('Search past meetings'), 30_000, 'History did not open')
        await focusBox(`document.querySelector('[aria-label="Search past meetings"]')`)
        await send('Input.insertText', { text: made[index].rareWord })
        await centre(rowOf(fileOf[index]))
        const line = /\*\*\[[^\]]+\] [^:]+:\*\* (.+)/.exec(made[index].markdown)[1]
        const text = `document.body.innerText.includes(${JSON.stringify(line)})`
        // One clock from the first press to the transcript, the wait for a second button included.
        const took = await timed(
          'the transcript',
          text,
          async () => {
            await click(await centre(rowOf(fileOf[index])))
            await waitFor(
              () => evaluate(`${text} || ${shownButton('Show Transcript')}`),
              60_000,
              'the meeting did not open'
            )
            if (await evaluate(text)) return
            const button = `[...document.querySelectorAll('button')].find((b) => b.innerText.trim().startsWith('Show Transcript'))`
            await click(await session.page().evaluate(still(button), 20_000))
          },
          { timeoutMs: 60_000 }
        )
        figure(result, 'press to transcript', took, 's', 1)
        await freeze(result, 200)
        return `the first line of a meeting of one hour is on screen`
      })

      // The Intelligence tab reads the whole brain (BrainView.tsx); its "Open the full Mantu Intelligence dashboard"
      // button then opens a window of its own that reads .brain again.
      for (let pass = 0; pass < 25; pass++) await row(
        'dashboard',
        async (result) => {
          await atBar()
          await press('History')
          // The button stands under the list, so it moves until the meetings are there.
          await waitFor(() => sees(`Show all ${MEETINGS}`), 60_000, 'History did not list the meetings')
          const full = 'Open the full Mantu Intelligence dashboard'
          // The first real content is the row of counts, shown early or with the rest.
          const counts = `[...document.querySelectorAll('div')].some((d) => !d.childElementCount && d.textContent === 'Connections')`
          const whole = `${counts} && ${shownButton(full)}`
          check(!(await evaluate(counts)), 'the Intelligence tab was on screen before it was pressed')
          await evaluate(`${PROBE}; 1`)
          await evaluate(
            `${MEASURE}; window.__first = window.__measure('pointerdown', () => ${counts}, 60000); window.__whole = window.__measure('pointerdown', () => ${whole}, 60000); 1`
          )
          const tab = session.page()
          const button = `[...document.querySelectorAll('button')].find((b) => b.title === 'Open Intelligence')`
          await click(await tab.evaluate(still(button), 20_000))
          for (const [what, promise, shown] of [
            ['Intelligence, first content', 'window.__first', 'its counts'],
            ['Intelligence, full dashboard button', 'window.__whole', `its counts and "${full}"`]
          ]) {
            const ms = await tab.evaluate(promise, 70_000)
            check(ms !== null, `the Intelligence tab did not show ${shown} in 60 s`)
            figure(result, what, ms / 1000, 's', 1)
          }
          figure(result, 'longest freeze on the Intelligence tab', (await tab.evaluate(FROZEN)) ?? NaN, 'ms', 200)
          await evaluate(
            `addEventListener('pointerdown', (e) => (window.__pressedAt = performance.timeOrigin + e.timeStamp), { capture: true, once: true }), 1`
          )
          await evaluate('(window.__freeze.call = 0), 1')
          await click(await point(full))
          const url = await waitFor(
            async () => {
              const list = await (await fetch(`http://127.0.0.1:${session.port()}/json/list`)).json()
              return list.find((t) => t.type === 'page' && /intelligence[\\/](dist[\\/])?index\.html/.test(t.url))
            },
            30_000,
            'the dashboard window did not open'
          )
          const dash = await connect(url.webSocketDebuggerUrl)
          try {
            const proofs = pageProofs(made.map((meeting) => meeting.title))
            const content = (path) =>
              `(() => { const main = document.querySelector('main#main'); return !!main && new RegExp(${JSON.stringify(proofs[path])}, 'i').test(main.innerText) })()`
            const late = await dash.evaluate(content('today')).catch(() => false)
            await dash.until(content('today'), 60_000).catch(async () => {
              result.pictures.push(await picture('dashboard not loaded', dash))
              const shown = await dash.evaluate(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200)`)
              throw new Error(`Today did not show what the store holds in 60 s, only: "${shown}"`)
            })
            const shownAt = await dash.evaluate('performance.timeOrigin + performance.now()')
            const firstTook = (shownAt - (await evaluate('window.__pressedAt'))) / 1000
            figure(result, late ? 'Today, at most' : 'Today', firstTook, 's', 1)
            const trail = []
            const mark = (step) => trail.push([Date.now(), step])
            const shot = async (name) => {
              mark(`picture of ${name}`)
              const made = await picture(name, dash)
              mark(`after the picture of ${name}`)
              return made
            }
            mark('Today is shown')
            await dash.evaluate(freezeProbe('Promise.resolve()'))
            await dash.evaluate(
              `window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push([Math.round(performance.timeOrigin + e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true }), 1`
            )
            result.pictures.push(await shot('dashboard today'))
            const link = (label) =>
              `[...document.querySelectorAll('nav[aria-label="Views"] a, nav[aria-label="Views"] summary')].find((a) => a.innerText.trim() === '${label}')`
            const pressIn = async (label) => {
              const at = await dash.evaluate(
                `(() => { const r = ${link(label)}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
              )
              await click(at, dash)
            }
            const pages = { Deals: 'deals', Accounts: 'accounts', Meetings: 'meetings', Coaching: 'coaching' }
            for (const [label, path] of Object.entries({ ...pages, Relationships: 'graph', Numbers: 'stats' })) {
              mark(`press ${label}`)
              if (path === 'graph' || path === 'stats') await pressIn('More')
              const seen = `location.hash.startsWith('#/${path}') && ${content(path)}`
              figure(result, label, await timed(label, seen, () => pressIn(label), { page: dash }), 's', 1)
              mark(`${label} is shown`)
              await sleep(500)
              mark(`text of ${label}`)
              const text = await dash.evaluate(`document.body.innerText`)
              mark(`after the text of ${label}`)
              check(!/Something went wrong/i.test(text), `the page ${label} shows "Something went wrong"`)
              result.pictures.push(await shot(`dashboard ${label}`))
            }
            figure(result, 'longest freeze on the dashboard', (await dash.evaluate(FROZEN)) ?? NaN, 'ms', 200)
            figure(result, 'longest stop of the main process with it', (await evaluate(MAIN_FROZEN)) ?? NaN, 'ms', 200)
            const gaps = (await dash.evaluate('window.__freeze.gaps ?? []')) ?? []
            const long = (await dash.evaluate('window.__long ?? []')) ?? []
            const told = gaps.map(([at, ms]) => {
              const before = trail.filter(([t]) => t <= at + 5).at(-1)
              const next = trail.find(([t]) => t >= at + ms - 5)
              const busy = long.filter(([a, d]) => a < at + ms && a + d > at).map(([a, d]) => [a - at, d])
              return `${ms} ms, ${before ? `${at - before[0]} ms after "${before[1]}"` : 'before the first step'}, next "${next ? next[1] : 'the end'}", long tasks ${JSON.stringify(busy)}`
            })
            return `HUNT ${told.join(' | ')}`
          } finally {
            await dash.evaluate('setTimeout(() => window.close(), 50), 1').catch(() => {})
            dash.close()
            await sleep(500)
          }
        },
        240_000
      )

      // The ask box is a controlled input in the same page that draws the live lines, so speech competes with typing.
      await row('typing', async (result) => {
        const { had } = await meet()
        const sentence = 'please remind me about the budget sheet today '
        await click(await centre(ASK))
        const before = (await onScreen()).length
        // Per letter: from its keydown to the frame painted after the box holds it.
        await evaluate(`(() => {
          const box = ${ASK}, pressed = []
          window.__typed = []
          box.addEventListener('keydown', (e) => pressed.push(e.timeStamp), true)
          box.addEventListener('input', () => {
            const from = pressed.shift()
            requestAnimationFrame(() => setTimeout(() => window.__typed.push(performance.now() - from), 0))
          })
        })()`)
        // At least 40 letters, and on until words arrive between the first and the last: only then did speech compete.
        let letters = ''
        let arrived = false
        const typingSince = Date.now()
        while (letters.length < 40 || (!arrived && Date.now() - typingSince < 30_000)) {
          const letter = sentence[letters.length % sentence.length]
          letters += letter
          const code = letter === ' ' ? 32 : letter.toUpperCase().charCodeAt(0)
          for (const type of ['keyDown', 'keyUp']) {
            await send('Input.dispatchKeyEvent', {
              type,
              key: letter,
              windowsVirtualKeyCode: code,
              text: type === 'keyDown' ? letter : undefined
            })
          }
          await sleep(120)
          if (letters.length >= 40 && letters.length % 5 === 0) arrived = (await onScreen()).length > before
        }
        const grew = (await onScreen()).length - before
        await waitFor(() => evaluate(`window.__typed.length >= ${letters.length}`), 20_000, 'letters were not painted')
        const times = (await evaluate('window.__typed')).sort((a, b) => a - b)
        const value = await evaluate(`${ASK}.value`)
        check(value === letters, `the box holds "${value}" after typing "${letters}"`)
        figure(result, 'letter to painted, middle', times[Math.floor(times.length / 2)], 'ms', 50)
        figure(result, 'worst', times.at(-1), 'ms', 200)
        await freeze(result, 200)
        check(grew > 0, `no speech arrived while ${letters.length} letters were typed`)
        await focusBox(ASK)
        await session.key('Backspace', 8)
        await stop()
        // The app stops an ask's answer when the conversation changes under it, and this meeting is still being
        // finished: the next row starts once it is saved and summed up.
        const file = await savedSince(had, 60_000)
        if (file) {
          await waitFor(async () => (await read(file)).recapStatus === 'complete', 60_000, 'late').catch(() => {})
        }
        return `${letters.length} letters typed while ${grew} words arrived, all of them in the box`
      })

      // brain/context.ts: an ask draws the past from the .brain records its words name, with the saved notes of their
      // latest meetings. So the request must name meetings of that account, or the answer is not about the past.
      await row('answer', async (result) => {
        await atBar()
        const question = `${QUESTION_MARK}: what did we hear from ${ACCOUNT}?`
        await click(await centre(ASK))
        await focusBox(ASK)
        await send('Input.insertText', { text: question })
        const seen = `document.body.innerText.includes('${ANSWER_WORD}')`
        const took = await timed('the answer', seen, () => session.key('Enter', 13, '\r'), { on: 'keydown' })
        figure(result, 'first word', took, 's', 2)
        await freeze(result, 200)
        const request = asked.at(-1) ?? ''
        const carried = itsMeetings.filter((title) => request.includes(title)).length
        const notes = request.split('Notes of ').length - 1
        check(
          carried,
          `the answer showed, but the request to the AI named no meeting with ${ACCOUNT}: it had ${notes} saved notes and ${request.length} characters`
        )
        return `the answer showed, and the request to the AI carried the notes of ${carried} meetings with ${ACCOUNT}`
      })

      await row('memory', async (result) => {
        await atBar()
        await sleep(5000)
        const now = await memory()
        figure(result, 'memory', now.mb, 'MB')
        figure(result, 'processes', now.count, '')
        return now.kinds.join(', ')
      })

      // draft-autosave.ts writes a draft at 10, 20, 30, 45 s and then every minute, the live journal every line;
      // recoverOrphanDrafts (transcripts.ts, draft-recovery.ts) makes a meeting of them at the next start.
      await row('power', async (result) => {
        const { had, startedAt } = await meet()
        await sleep(Math.max(0, 22_000 - (Date.now() - startedAt)))
        const before = (await onScreen()).slice(0, -SETTLING)
        await sleep(10_000)
        const all = processesOf(exe, session.pid())
        session.letGo()
        for (const entry of all) endByForce(entry.pid)
        await waitFor(async () => session.exited(), 20_000, 'the app did not end')
        await close()
        await open()
        await waitFor(() => sees('Start listening'), 60_000, 'no "Start listening" after the power cut')
        const restartedAt = Date.now()
        const file = await savedSince(had, 60_000)
        check(file, 'the meeting is not in the meetings folder 60 s after the next start')
        figure(result, 'recovered after', (Date.now() - restartedAt) / 1000, 's')
        const share = keptShare(before, await wordsOf(file))
        check(share >= 0.95, `only ${Math.round(share * 100)} % of the words shown 10 s before the cut are saved`)
        await press('History')
        await waitFor(() => evaluate(`!!${rowOf(file)}`), 30_000, 'the recovered meeting is not listed in History')
        return `${all.length} processes ended at once; after the next start History lists the meeting with ${Math.round(share * 100)} % of the words shown 10 s before`
      })

      // index.ts render-process-gone: capture stops, the window is loaded again (lifecycle/reload-budget.ts, three a
      // minute), and the meeting is made of its draft and live journal at once, not at the next start.
      await row('window', async (result) => {
        const { had, startedAt } = await meet()
        await sleep(Math.max(0, 25_000 - (Date.now() - startedAt)))
        const before = (await onScreen()).slice(0, -SETTLING)
        await sleep(5000)
        const page = await busiestOf(/renderer/, () =>
          evaluate('(() => { const end = Date.now() + 1500; while (Date.now() < end) {} })(), 1')
        )
        check(page, 'no window process was found')
        // Gone with the page: a window that still carries this mark was never ended.
        await evaluate('(window.__beforeKill = true)')
        const killedAt = Date.now()
        endByForce(page.pid)
        session.letGo()
        const back = await waitFor(
          async () => {
            await Promise.race([
              session.attach(3000),
              sleep(4000).then(() => Promise.reject(new Error('not back yet')))
            ])
            if (await evaluate('!!window.__beforeKill')) return false
            return (await sees('Start listening')) || (await sees('Stop meeting'))
          },
          30_000,
          'the bar did not come back after the window process ended'
        ).catch((error) => error)
        const backAfter = (Date.now() - killedAt) / 1000
        check(
          !processesOf(exe, session.pid()).some((entry) => entry.pid === page.pid),
          'the window process could not be ended, so nothing was broken'
        )
        if (back instanceof Error) throw back
        figure(result, 'bar back', backAfter, 's', undefined, 15)
        const file = await savedSince(had, 45_000)
        check(file, 'the meeting is not in the meetings folder 45 s after the window process ended')
        figure(result, 'meeting saved by itself', (Date.now() - killedAt) / 1000, 's')
        const share = keptShare(before, await wordsOf(file))
        check(share >= 0.95, `only ${Math.round(share * 100)} % of the words from before are saved`)
        return `the bar came back; ${Math.round(share * 100)} % of the words from before are saved, without a restart`
      })

      // parakeet.ts handleExit: the waiting windows fail and the next one starts a new helper; after three failures
      // listen-decode-pump.ts moves the meeting to Whisper.
      await row('helper', async (result) => {
        const { had } = await meet()
        // The network and audio services are utility processes too; a speech helper is the one holding a model.
        const helper = await busiestOf(/utility/, () => sleep(6000), 150 * 1024 ** 2)
        check(
          helper && helper.used >= 0.2,
          `no helper process did the speech work (engine ${await api('getSettings().then((s) => s.asrEngine)')}), so there is none to end`
        )
        const before = await settled()
        const killedAt = Date.now()
        endByForce(helper.pid)
        // Windows decoded before the end may still arrive for a moment.
        await sleep(2000)
        check(!processesOf(exe, session.pid()).some((entry) => entry.pid === helper.pid), 'the helper did not end')
        const base = (await onScreen()).length
        await waitFor(
          async () => (await onScreen()).length >= base + 3,
          killedAt + 20_000 - Date.now(),
          'no new words 20 s after the speech helper ended'
        )
        figure(result, 'new words after', (Date.now() - killedAt) / 1000, 's', undefined, 20)
        await freeze(result, undefined, 1000)
        const { share } = await stopAndKeep(had, before)
        return `the ${helper.kind} process was ended, words went on, ${share} % of the words from before are saved`
      })

      // Review.tsx: a failed summary leaves the meeting saved and says so, with "Retry summary".
      await row('aiaway', async (result) => {
        const { had } = await meet()
        const before = await settled()
        gate.set('cut')
        const stoppedAt = Date.now()
        const { file, share } = await stopAndKeep(had, before)
        await waitFor(() => sees('Retry summary'), 90_000, 'no "Retry summary" 90 s after Stop with the AI away')
        figure(result, 'told after', (Date.now() - stoppedAt) / 1000, 's')
        const said = await evaluate(
          `[...document.querySelectorAll('[role=alert]')].map((e) => e.innerText.trim()).join(' ') || (document.body.innerText.match(/.*(summary|Summary).*/)?.[0] ?? '')`
        )
        check((await read(file)).recapStatus !== 'complete', 'the meeting claims a complete summary with the AI away')
        result.pictures.push(await picture('ai away'))
        gate.set('up')
        await press('Retry summary')
        await waitFor(
          async () => (await read(file)).recapStatus === 'complete' && (await screen()).includes(SUMMARY_MARK),
          60_000,
          '"Retry summary" did not give the summary with the AI back'
        )
        return `saved with ${share} % of the words, the screen said "${said.slice(0, 120)}", and "Retry summary" gave it`
      })

      // ensureMeetingsFolder (transcripts.ts) makes a missing folder again at save; a refused save is said by
      // review/save-failed.tsx and kept for later (features/meetings/unsaved-meeting-keep.ts).
      await row('moved', async (result) => {
        const { had } = await meet()
        const where = await folder()
        const away = `${where} moved away`
        const before = await settled()
        try {
          await renameWhenFree(where, away)
        } catch (error) {
          await stop()
          throw new Error(`the folder cannot be moved while a meeting runs: ${error.code}`)
        }
        let outcome = null
        let notPutBack = null
        try {
          await stop()
          outcome = await waitFor(
            async () => {
              if (transcripts(where).length) return 'saved in a new folder of the same name'
              return /Couldn't save the transcript/.test(await screen()) ? 'said on screen' : null
            },
            60_000,
            'nothing was saved and nothing was said 60 s after Stop'
          )
          result.pictures.push(await picture('folder away'))
        } finally {
          // The folder comes back; what was saved meanwhile goes into it. A failure here must not hide the row's own.
          try {
            for (const name of transcripts(where)) await renameWhenFree(join(where, name), join(away, name))
            if (existsSync(where)) await renameWhenFree(where, `${where} made meanwhile`)
            await renameWhenFree(away, where)
          } catch (error) {
            notPutBack = error
          }
        }
        check(!notPutBack, `${outcome}, but the folder could not be put back: ${notPutBack?.code}`)
        const file = await savedSince(had, 90_000)
        check(file, `${outcome}, but the meeting is not saved 90 s after the folder came back`)
        const share = keptShare(before, await wordsOf(file))
        check(share >= 0.95, `only ${Math.round(share * 100)} % of the words are saved`)
        return `${outcome}; with the folder back the meeting is in it with ${Math.round(share * 100)} % of the words`
      })

      // Speech is decoded on the computer and only the AI is over the network, so listening goes on without it.
      await row('network', async (result) => {
        const { had } = await meet()
        const before = (await onScreen()).length
        // The AI stops answering, and the window is told it is offline. The main process is not: only the AI is cut
        // for it.
        const offline = (on) =>
          send('Network.emulateNetworkConditions', {
            offline: on,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: -1
          })
        await send('Network.enable')
        gate.set('silent')
        await offline(true)
        check(!(await evaluate('navigator.onLine')), 'the window could not be taken offline')
        const goneAt = Date.now()
        let count = before
        let grewAt = goneAt
        let longest = 0
        while (Date.now() - goneAt < 30_000) {
          await sleep(1000)
          const now = (await onScreen()).length
          if (now > count) grewAt = Date.now()
          count = now
          longest = Math.max(longest, Date.now() - grewAt)
        }
        gate.set('up')
        await offline(false)
        figure(result, 'words that arrived in the 30 s', count - before, '')
        figure(result, 'longest wait for new words', longest / 1000, 's', undefined, 20)
        await freeze(result, undefined, 1000)
        check(count >= before + 5, 'listening did not go on while the network was gone')
        const { share } = await stopAndKeep(had, await settled())
        check(share === 100, `${100 - share} % of the words shown are missing from the saved meeting`)
        return 'listening went on, and every word shown is in the saved meeting'
      })

      // damaged-settings.ts: the damaged file is kept as settings.json.damaged-<date>, a backup or the defaults
      // replace it, and a dialog says so.
      await row('settings', async (result) => {
        await atBar()
        await close()
        const file = join(profile, 'settings.json')
        const bytes = readFileSync(file)
        writeFileSync(file, bytes.subarray(0, bytes.length >> 1))
        rmSync(join(answers, 'dialogs.jsonl'), { force: true })
        const startedAt = Date.now()
        await open()
        try {
          // Onboarding opens on "Next".
          const onboarding = async () => (await sees('Next')) || (await sees('Get started'))
          await waitFor(
            async () => (await sees('Start listening')) || (await onboarding()),
            60_000,
            'neither the bar nor onboarding showed'
          )
          figure(result, 'screen after', (Date.now() - startedAt) / 1000, 's')
          const where = (await sees('Start listening')) ? 'the bar' : 'onboarding'
          result.pictures.push(await picture('settings damaged'))
          const kept = readdirSync(profile).filter((name) => name.startsWith(DAMAGED))
          check(kept.length, `started to ${where}, but the damaged file was not kept aside`)
          let said = ''
          await waitFor(
            async () => {
              const lines = readFileSync(join(answers, 'dialogs.jsonl'), 'utf8').trim().split('\n')
              said = lines.map((line) => JSON.parse(line).message).find((m) => /settings/i.test(m ?? '')) ?? ''
              return said
            },
            20_000,
            `started to ${where}, but nothing said that the settings file was damaged`
          )
          await setUp()
          await close()
          await open()
          const now = await api('getSettings()')
          check(now.customBaseUrl === gate.url && now.onboardingDone, 'a setting saved afterwards was not kept')
          return `started to ${where}, said "${said}", kept the damaged file, and saved settings again`
        } finally {
          // The rows after this one need the set-up app, whatever happened here.
          await setUp()
            .then(close)
            .then(() => open())
            .catch(() => {})
        }
      })

      // startup-gate.ts claimStartup: the second launch does not get the lock and quits; the first one is shown.
      await row('second', async (result) => {
        const { had } = await meet()
        const { launch } = await session.launchOptions()
        const startedAt = Date.now()
        const second = session.start(launch)
        const ended = await waitFor(async () => second.exited(), 10_000, 'late').catch(() => false)
        if (!ended) endByForce(second.pid)
        check(ended, 'the second copy was still running after 10 s')
        // startup-gate.ts quits the second copy, which ends with 0; a crash or a failed start does not.
        check(
          second.code() === 0,
          `the second copy did not hand over: it ended with ${second.code() ?? 'no exit code'}`
        )
        figure(result, 'second copy ended after', (Date.now() - startedAt) / 1000, 's', undefined, 10)
        const before = (await onScreen()).length
        await waitFor(async () => (await onScreen()).length >= before + 3, 20_000, 'the first copy stopped listening')
        const { share } = await stopAndKeep(had, await settled())
        return `the second copy ended by itself, the first went on listening, ${share} % of its words are saved`
      })

      // Each Stop saves the meeting, then the summary is written into it; speech helpers are released or reused.
      await row(
        'twelve',
        async (result) => {
          await atBar()
          const had = await files()
          const fresh = async () => (await files()).filter((name) => !had.includes(name))
          const whole = async () => {
            let state = []
            await waitFor(
              async () => {
                state = await Promise.all((await fresh()).map(async (name) => ({ ...(await read(name)), name })))
                return state.length === IN_A_ROW && state.every((m) => m.lines.length && m.recapStatus === 'complete')
              },
              120_000,
              'late'
            ).catch(() => {
              const seen = state.map((m) => `${m.lines.length} lines, ${m.recapStatus ?? 'no summary'}`).join('; ')
              throw new Error(`${state.length} of ${IN_A_ROW} meetings saved: ${seen}`)
            })
            return state
          }
          let third = null
          let last = null
          let missed = 0
          let slowest = 0
          // What each meeting showed, to hold against what it saved.
          const kept = []
          for (let i = 1; i <= IN_A_ROW; i++) {
            if (await sees('New meeting')) await press('New meeting')
            missed += await pressUntil(
              'Start listening',
              () => sees('Stop meeting'),
              `meeting ${i}: three presses on "Start listening" started nothing`
            )
            // The clock starts once the meeting has: a press that did nothing is no time without speech.
            const startedAt = Date.now()
            await showLive()
            const words = (least) =>
              waitFor(
                async () => (await onScreen()).length >= least,
                startedAt + 60_000 - Date.now(),
                `meeting ${i} showed fewer than ${least} words after 60 s`
              )
            await words(3)
            slowest = Math.max(slowest, (Date.now() - startedAt) / 1000)
            await words(20)
            const shown = await settled()
            await sleep(Math.max(0, 15_000 - (Date.now() - startedAt)))
            // Both samples are taken while listening: between meetings the app may or may not have let its speech
            // helper go (parakeet.ts, idle unload), which is more than a gigabyte and says nothing about a leak.
            if (i === 3) third = { ...(await memory()), page: await held() }
            if (i === IN_A_ROW) last = { ...(await memory()), page: await held() }
            missed += await stop()
            await waitFor(() => sees('Start listening'), 30_000, `no "Start listening" after meeting ${i}`)
            // The next one is started once this one is in its file: until then the app may still be stopping.
            await waitFor(async () => (await fresh()).length >= i, 60_000, `meeting ${i} was not saved after 60 s`)
            // The first 17 characters of a name are its start time, which a later rename keeps.
            const stamp = (await fresh()).map((name) => name.slice(0, 17)).find((s) => !kept.some((k) => k.stamp === s))
            kept.push({ stamp, shown })
          }
          const state = await whole()
          const shares = kept.map(({ stamp, shown }) => {
            const file = state.find((meeting) => meeting.name.startsWith(stamp))
            return keptShare(shown, spoken((file?.lines ?? []).map((line) => line.text).join(' ')))
          })
          figure(result, 'slowest first words', slowest, 's')
          figure(result, 'fewest words kept in one meeting', Math.round(Math.min(...shares) * 100), '%')
          const short = shares.flatMap((share, i) => (share >= 0.95 ? [] : [`${i + 1}: ${Math.round(share * 100)} %`]))
          check(!short.length, `saved without the words that were on screen, meeting ${short.join(', ')}`)
          figure(result, 'memory in the third meeting', third.mb, 'MB')
          figure(result, 'in the last', last.mb, 'MB')
          figure(result, 'held by the page in the third', third.page.mb, 'MB')
          figure(result, 'in the last', last.page.mb, 'MB')
          figure(result, 'page elements in the third', third.page.nodes, '')
          figure(result, 'in the last', last.page.nodes, '')
          figure(result, 'page listeners in the third', third.page.listeners, '')
          figure(result, 'in the last', last.page.listeners, '')
          // A speech helper is started for a meeting and ended after it, so its size is no sign of a leak. What stays
          // for all twelve must not grow.
          const stayed = lasting(third.list, last.list)
          check(stayed.length >= 2, `only ${stayed.length} processes lived from the third meeting to the last`)
          const then = megabytes(lasting(last.list, third.list))
          figure(result, 'processes that stay, in the third', then, 'MB')
          figure(result, 'the same processes in the last', megabytes(stayed), 'MB', undefined, Math.round(then * 1.1))
          figure(result, 'presses that did nothing', missed, '')
          await freeze(result, undefined, 1000)
          check(
            last.count === third.count,
            `${third.count} processes in the third meeting (${third.kinds.join(', ')}), ${last.count} in the last (${last.kinds.join(', ')})`
          )
          // Which processes the memory is in, so that a failure says where to look.
          const moved = changedMemory(third.sizes, last.sizes)
          return `${IN_A_ROW} meetings saved with lines and summary, ${last.count} processes in the third and the last${moved && `; MB in the third to the last: ${moved}`}`
        },
        10 * 60_000
      )
    } finally {
      gate.close()
    }
  })
}

async function main(argv) {
  const exe = argv[0] ? resolve(argv[0]) : null
  const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null)
  const out = valueOf('--out')
  const only = valueOf('--rows')?.split(',') ?? null
  const pre = argv.flatMap((arg, i) => (argv[i - 1] === '--pre' ? [arg] : []))
  if (!exe || !out) {
    throw new Error('usage: windows-long-use.mjs <Metis.exe> --out <folder> [--rows id,id] [--pre <arg>]...')
  }
  const rows = await longUse({ exe, out: resolve(out), pre, only })
  const markdown = summaryMarkdown(everyRow(rows))
  console.log(markdown)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  // Exit at once: a stray pipe or socket must not hold the step open.
  process.exit(everyRow(rows).every((row) => row.pass) ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
