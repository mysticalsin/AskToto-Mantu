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
  existsSync,
  mkdirSync,
  readFileSync,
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
import { sampleWindows } from './lib/windows-host.mjs'
import { normaliseWords } from './weak-pc/speech.mjs'
import { SUMMARY_MARK, aiReply } from './windows-walk.mjs'

/** The step has 18 minutes: rows not begun by then are reported as not run, and the report is still written. */
const BUDGET_MS = 16.5 * 60_000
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
  twelve: 'B: twelve meetings in a row',
  helper: 'C: speech helper ended by force',
  window: 'C: window ended by force',
  power: 'C: everything ended by force (power cut)',
  aiaway: 'C: AI away at Stop',
  settings: 'C: settings file cut in half',
  second: 'C: second copy started',
  moved: 'C: meetings folder moved away',
  network: 'C: network gone for 30 s'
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
  const failed = rows.filter((row) => !row.pass).length
  return [
    `### Long use of the packaged app: ${failed ? `${failed} of ${rows.length} rows FAIL` : `all ${rows.length} rows PASS`}`,
    '',
    '| Row | Verdict | Figures | Seconds | What was seen |',
    '|---|---|---|---|---|',
    ...rows.map(
      (row) =>
        `| ${cell(row.name)} | ${row.pass ? 'PASS' : 'FAIL'} | ${cell((row.figures ?? []).map(figureText).join('; '))} | ${row.seconds} | ${cell(row.detail)} |`
    ),
    ''
  ].join('\n')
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
const freezeProbe = (call) => `(() => {
  if (window.__freeze) window.__freeze.on = false
  const w = (window.__freeze = { frame: 0, call: 0, on: true })
  let last = performance.now()
  const tick = (t) => { if (!w.on) return; w.frame = Math.max(w.frame, t - last); last = t; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  ;(async () => {
    while (w.on) {
      const t = performance.now()
      await ${call}
      w.call = Math.max(w.call, performance.now() - t)
      await new Promise((r) => setTimeout(r, 100))
    }
  })()
})()`
const PROBE = freezeProbe('window.toto.getSettings()')
const FROZEN = 'window.__freeze ? Math.round(Math.max(window.__freeze.frame, window.__freeze.call)) : null'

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
function processesOf(exe, mainPid) {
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
    kind: pid === mainPid ? 'main' : classifyProcess({ exe: command.split(' --')[0], commandLine: command })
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
    const sourceRootId = sha256(realpathSync(where))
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

  let gate = null
  const setUp = () =>
    api(
      `setSettings({ onboardingDone: true, overlayLayout: 'bar', autoHideOverlay: false, recordingConsent: true, profile: { name: '${USER}', role: '', company: '', resume: '', jobDescription: '', notes: '' }, provider: 'custom', customBaseUrl: '${gate.url}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
    )

  async function row(id, run, limitMs) {
    if (only && id !== 'fill' && !only.includes(id)) return
    gate.set('up')
    await session.row(
      id,
      async (result) => {
        result.figures = []
        await session
          .page()
          ?.evaluate(PROBE)
          .catch(() => {})
        const detail = await run(result)
        const over = overLimit(result.figures)
        check(!over.length, `over the limit: ${over.map(figureText).join('; ')}. ${detail}`)
        return detail
      },
      limitMs
    )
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

  const memory = () => {
    const list = processesOf(exe, session.pid())
    return {
      mb: Math.round(list.reduce((sum, entry) => sum + (entry.rssBytes ?? 0), 0) / 1024 ** 2),
      count: list.length,
      kinds: list.map((entry) => `${entry.kind} ${Math.round((entry.rssBytes ?? 0) / 1024 ** 2)}`).sort()
    }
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
          await close()
          await open()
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

      // RecallView: recallList reads every meeting, newest first, and draws the first 100.
      await row('history', async (result) => {
        await atBar()
        const rows = `document.querySelector('[data-meeting-row]')`
        const first = await timed('History', rows, async () => click(await point('History')), { timeoutMs: 60_000 })
        figure(result, 'first rows', first, 's', 1)
        await sleep(1000)
        await atBar()
        const again = await timed('History again', rows, async () => click(await point('History')))
        figure(result, 'again', again, 's', 0.3)
        await freeze(result, 200)
        check(await sees(`Show all ${MEETINGS}`), `History does not offer "Show all ${MEETINGS} meetings"`)
        return 'the newest meetings are on screen, and all of them are offered'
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
        let took = await timed(
          'the meeting',
          `${text} || ${shownButton('Show Transcript')}`,
          async () => click(await centre(rowOf(fileOf[index]))),
          { timeoutMs: 60_000 }
        )
        if (!(await evaluate(text))) {
          const button = `[...document.querySelectorAll('button')].find((b) => b.innerText.trim().startsWith('Show Transcript'))`
          const at = await centre(button)
          took += await timed('its transcript', text, () => click(at))
        }
        figure(result, 'press to transcript', took, 's', 1)
        await freeze(result, 200)
        return `the first line of a meeting of one hour is on screen`
      })

      // BrainView's "Open the full Mantu Intelligence dashboard" opens a window of its own that reads .brain.
      await row(
        'dashboard',
        async (result) => {
          await atBar()
          await press('History')
          await press('Intelligence')
          const full = 'Open the full Mantu Intelligence dashboard'
          await waitFor(() => sees(full), 30_000, `no "${full}" button`)
          await evaluate(
            `addEventListener('pointerdown', (e) => (window.__pressedAt = performance.timeOrigin + e.timeStamp), { capture: true, once: true }), 1`
          )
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
            const content = `(() => { const main = document.querySelector('main#main'); return !!main && main.innerText.trim().length > 0 && !/Reading your meetings|Still reading|Loading the/.test(main.innerText) })()`
            const late = await dash.evaluate(content).catch(() => false)
            await dash.until(content, 60_000).catch(async () => {
              result.pictures.push(await picture('dashboard not loaded', dash))
              const shown = await dash.evaluate(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200)`)
              throw new Error(`no page showed in 60 s, only: "${shown}"`)
            })
            const shownAt = await dash.evaluate('performance.timeOrigin + performance.now()')
            const firstTook = (shownAt - (await evaluate('window.__pressedAt'))) / 1000
            figure(result, late ? 'Today, at most' : 'Today', firstTook, 's', 1)
            await dash.evaluate(freezeProbe('Promise.resolve()'))
            result.pictures.push(await picture('dashboard today', dash))
            const link = (label) =>
              `[...document.querySelectorAll('nav[aria-label="Views"] a, nav[aria-label="Views"] summary')].find((a) => a.innerText.trim() === '${label}')`
            const pressIn = async (label) => {
              const at = await dash.evaluate(
                `(() => { const r = ${link(label)}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
              )
              await click(at, dash)
            }
            const empty = []
            const pages = { Deals: 'deals', Accounts: 'accounts', Meetings: 'meetings', Coaching: 'coaching' }
            for (const [label, path] of Object.entries({ ...pages, Relationships: 'graph', Numbers: 'stats' })) {
              if (path === 'graph' || path === 'stats') await pressIn('More')
              const seen = `location.hash.startsWith('#/${path}') && ${content}`
              figure(result, label, await timed(label, seen, () => pressIn(label), { page: dash }), 's', 1)
              await sleep(500)
              const text = await dash.evaluate(`document.body.innerText`)
              check(!/Something went wrong/i.test(text), `the page ${label} shows "Something went wrong"`)
              if (path === 'meetings' && !made.some((meeting) => text.includes(meeting.title.slice(0, 24))))
                empty.push(label)
              result.pictures.push(await picture(`dashboard ${label}`, dash))
            }
            await freeze(result, 200, undefined, dash)
            check(!empty.length, `the dashboard's Meetings page names none of the ${MEETINGS} saved meetings`)
            return 'every page showed its content'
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
        await meet()
        const letters = 'please remind me about the budget sheet today'.slice(0, 40)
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
        for (const letter of letters) {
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
        }
        await waitFor(() => evaluate(`window.__typed.length >= ${letters.length}`), 20_000, 'letters were not painted')
        const times = (await evaluate('window.__typed')).sort((a, b) => a - b)
        const value = await evaluate(`${ASK}.value`)
        check(value === letters, `the box holds "${value}" after typing "${letters}"`)
        figure(result, 'letter to painted, middle', times[Math.floor(times.length / 2)], 'ms', 50)
        figure(result, 'worst', times.at(-1), 'ms', 200)
        await freeze(result, 200)
        await waitFor(async () => (await onScreen()).length > before, 30_000, 'no speech arrived while typing')
        await focusBox(ASK)
        await session.key('Backspace', 8)
        await stop()
        return `${letters.length} letters typed while speech arrived, all of them in the box`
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
        const now = memory()
        figure(result, 'memory', now.mb, 'MB')
        figure(result, 'processes', now.count, '')
        return now.kinds.join(', ')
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
                state = await Promise.all((await fresh()).map(read))
                return state.length === IN_A_ROW && state.every((m) => m.lines.length && m.recapStatus === 'complete')
              },
              120_000,
              'late'
            ).catch(() => {
              const seen = state.map((m) => `${m.lines.length} lines, ${m.recapStatus ?? 'no summary'}`).join('; ')
              throw new Error(`${state.length} of ${IN_A_ROW} meetings saved: ${seen}`)
            })
          }
          let third = null
          let last = null
          let missed = 0
          for (let i = 1; i <= IN_A_ROW; i++) {
            const startedAt = Date.now()
            if (await sees('New meeting')) await press('New meeting')
            missed += await pressUntil(
              'Start listening',
              () => sees('Stop meeting'),
              `meeting ${i}: three presses on "Start listening" started nothing`
            )
            await showLive()
            await sleep(Math.max(0, 15_000 - (Date.now() - startedAt)))
            check((await onScreen()).length >= 3, `meeting ${i} showed no speech in 15 s`)
            // Both samples are taken while listening: between meetings the app may or may not have let its speech
            // helper go (parakeet.ts, idle unload), which is more than a gigabyte and says nothing about a leak.
            if (i === 3) third = memory()
            if (i === IN_A_ROW) last = memory()
            missed += await stop()
            await waitFor(() => sees('Start listening'), 30_000, `no "Start listening" after meeting ${i}`)
            // The next one is started once this one is in its file: until then the app may still be stopping.
            await waitFor(async () => (await fresh()).length >= i, 60_000, `meeting ${i} was not saved after 60 s`)
          }
          await whole()
          figure(result, 'memory in the third meeting', third.mb, 'MB')
          figure(result, 'in the last', last.mb, 'MB', undefined, Math.round(third.mb * 1.1))
          figure(result, 'presses that did nothing', missed, '')
          await freeze(result, undefined, 1000)
          check(
            last.count === third.count,
            `${third.count} processes in the third meeting (${third.kinds.join(', ')}), ${last.count} in the last (${last.kinds.join(', ')})`
          )
          return `${IN_A_ROW} meetings saved with lines and summary, ${last.count} processes in the third and the last`
        },
        8 * 60_000
      )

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

      // index.ts render-process-gone: capture stops and the window is loaded again (lifecycle/reload-budget.ts, three a
      // minute). The words are in the draft and the live journal, which recoverOrphanDrafts saves at the next start.
      await row('window', async (result) => {
        const { had, startedAt } = await meet()
        await sleep(Math.max(0, 25_000 - (Date.now() - startedAt)))
        const before = (await onScreen()).slice(0, -SETTLING)
        await sleep(5000)
        const page = await busiestOf(/renderer/, () =>
          evaluate('(() => { const end = Date.now() + 1500; while (Date.now() < end) {} })(), 1')
        )
        check(page, 'no window process was found')
        const killedAt = Date.now()
        endByForce(page.pid)
        session.letGo()
        await waitFor(
          async () => {
            await Promise.race([
              session.attach(3000),
              sleep(4000).then(() => Promise.reject(new Error('not back yet')))
            ])
            return (await sees('Start listening')) || (await sees('Stop meeting'))
          },
          30_000,
          'the bar did not come back after the window process ended'
        )
        figure(result, 'bar back', (Date.now() - killedAt) / 1000, 's', undefined, 15)
        let when = 'at once'
        let file = await savedSince(had, 20_000)
        if (!file) {
          when = 'only after the next start of the app'
          await close()
          await open()
          file = await savedSince(had, 45_000)
        }
        check(file, 'the meeting is not saved, also after starting again')
        const share = keptShare(before, await wordsOf(file))
        check(share >= 0.95, `only ${Math.round(share * 100)} % of the words from before are saved`)
        return `the bar came back; ${Math.round(share * 100)} % of the words from before are saved, ${when}`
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
        figure(result, 'second copy ended after', (Date.now() - startedAt) / 1000, 's', undefined, 10)
        const before = (await onScreen()).length
        await waitFor(async () => (await onScreen()).length >= before + 3, 20_000, 'the first copy stopped listening')
        const { share } = await stopAndKeep(had, await settled())
        return `the second copy ended by itself, the first went on listening, ${share} % of its words are saved`
      })

      // ensureMeetingsFolder (transcripts.ts) makes a missing folder again at save; a refused save is said by
      // review/save-failed.tsx and kept for later (features/meetings/unsaved-meeting-keep.ts).
      await row('moved', async (result) => {
        const { had } = await meet()
        const where = await folder()
        const away = `${where} moved away`
        const before = await settled()
        try {
          renameSync(where, away)
        } catch (error) {
          await stop()
          throw new Error(`the folder cannot be moved while a meeting runs: ${error.code}`)
        }
        let outcome = null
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
          // The folder comes back; what was saved meanwhile goes into it.
          for (const name of transcripts(where)) renameSync(join(where, name), join(away, name))
          if (existsSync(where)) renameSync(where, `${where} made meanwhile`)
          renameSync(away, where)
        }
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
        gate.set('silent')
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
        figure(result, 'words that arrived in the 30 s', count - before, '')
        figure(result, 'longest wait for new words', longest / 1000, 's', undefined, 20)
        await freeze(result, undefined, 1000)
        check(count >= before + 5, 'listening did not go on while the network was gone')
        const { share } = await stopAndKeep(had, await settled())
        check(share === 100, `${100 - share} % of the words shown are missing from the saved meeting`)
        return 'listening went on, and every word shown is in the saved meeting'
      })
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
