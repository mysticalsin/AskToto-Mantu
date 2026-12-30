// Throwaway: the tool servers a company approved, in the packaged Windows app, from the button to the answer.
//   node scripts/qa/zz-tools.mjs <Metis.exe> <out folder> <old|new>
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { connect } from './lib/cdp.mjs'
import { check, sleep, waitFor, walkSession } from './lib/walk-session.mjs'
import { keyIsSaved } from './measure-windows.mjs'
import { aiReply, summaryMarkdown } from './windows-walk.mjs'

const [exe, out, which] = [resolve(process.argv[2]), resolve(process.argv[3]), process.argv[4]]
const TOOLS = 'C:\\Program Files\\Approved Tools'
const OPEN = 'C:\\Open Tools'
const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const here = (file) => resolve('scripts/qa/zz-tools', file)
const run = (file, args) => execFileSync(file, args, { stdio: 'pipe', encoding: 'utf8', timeout: 120_000 })
mkdirSync(out, { recursive: true })

if (!existsSync(TOOLS)) {
  mkdirSync(TOOLS)
  mkdirSync(OPEN)
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
  run(csc, ['/nologo', '/target:exe', `/out:${TOOLS}\\finder.exe`, '/r:System.Web.Extensions.dll', here('finder.cs')])
  copyFileSync(`${TOOLS}\\finder.exe`, `${OPEN}\\finder.exe`)
  copyFileSync(`${TOOLS}\\finder.exe`, `${TOOLS}\\changed.exe`)
  copyFileSync(here('finder.ps1'), `${TOOLS}\\finder.ps1`)
  // As an installer for the whole PC leaves them: they belong to the administrators.
  run('icacls', [OPEN, '/grant', '*S-1-5-32-545:(OI)(CI)(M)', '/T'])
  for (const folder of [TOOLS, OPEN]) run('icacls', [folder, '/setowner', '*S-1-5-32-544', '/T'])
}
for (const file of [TOOLS, `${TOOLS}\\finder.exe`, `${OPEN}\\finder.exe`, PWSH]) console.log(run('icacls', [file]))

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const log = (name) => join(out, `${name}.log`)
const server = (label, path, args, tools, sha256 = sha(path)) => ({ label, command: { path, sha256, args }, tools })
const servers = [
  server('Reference finder', `${TOOLS}\\finder.exe`, [log('finder')], ['search_references']),
  server(
    'Script library',
    PWSH,
    ['-NoProfile', '-NonInteractive', '-File', `${TOOLS}\\finder.ps1`, log('script')],
    ['search_library']
  ),
  server('Tool in an open folder', `${OPEN}\\finder.exe`, [log('open')], ['search_references']),
  server('Tool that was changed', `${TOOLS}\\changed.exe`, [log('changed')], ['search_references'], 'a'.repeat(64)),
  { ...server('Company knowledge', `${TOOLS}\\finder.exe`, [log('knowledge')], ['search_references']), catalog: 'company-brain' }
]
const CONFIG = join(process.env.ProgramData ?? 'C:\\ProgramData', 'Métis', 'managed-config.json')
/** Written into the same file, so that it keeps its owner and its rights. */
const company = (customMcp) =>
  writeFileSync(CONFIG, JSON.stringify({ allowNoSso: true, allowDebugSwitches: true, ...(customMcp ? { customMcp } : {}) }))
const approve = (more = {}) =>
  company({
    allow: true,
    allowStdio: true,
    stdioExecutables: servers.map(({ command }) => ({ path: command.path, sha256: command.sha256 })),
    servers,
    ...more
  })

const notes = (name) => {
  try {
    return readFileSync(log(name), 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
}
const count = (name, word) => notes(name).filter((line) => line.split(' ')[1] === word).length

// A real hand on the mouse: the confirm window takes a yes only while it is in front.
const mouse = spawn(
  'powershell.exe',
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', here('mouse.ps1')],
  { stdio: ['pipe', 'pipe', 'inherit'] }
)
const lines = createInterface({ input: mouse.stdout })[Symbol.asyncIterator]()
const hand = async (order) => {
  if (order) mouse.stdin.write(`${order}\n`)
  return (await lines.next()).value
}
console.log(await hand())

const NAMES =
  which === 'new'
    ? {
        page: 'The page offers what the company approved',
        connect: 'A program under Program Files connects',
        turnOn: 'Review and turn on, with a real mouse click on Confirm',
        ask: 'A typed question goes to the tool, and its text goes to the AI',
        script: 'A script for PowerShell 7 connects and answers too',
        refused: 'A program in an open folder and a changed one stay refused',
        knowledge: 'The company knowledge server says what it gets, has no tick and is asked',
        rules: 'The rules change: one press on Review and turn on is enough',
        withdrawn: 'The company takes the servers back while the app runs',
        again: 'Approved once more: Connect, turn on, ask',
        quit: 'Quit leaves no tool program behind'
      }
    : { page: 'What the page shows', direct: 'What main answers for each approved server' }

const asked = []
const reply = (body) => {
  const text = JSON.stringify(body.messages ?? [])
  if (text.includes('ingestion step') || text.includes('NUDGE')) return aiReply(body)
  asked.push(text)
  return `Stand-in answer ${asked.length} for the check.`
}

const session = walkSession({
  exe,
  out,
  what: 'tools',
  names: NAMES,
  budgetMs: 20 * 60_000,
  rowMs: 240_000,
  report: 'tools',
  markdown: summaryMarkdown
})
const { api, evaluate, press, sees, screen, row } = session

const panel = () =>
  evaluate(
    `document.querySelector('[data-connector-panel=custom]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`
  )
const tiles = () => evaluate(`document.querySelectorAll('[data-approved-server]').length`)
async function page() {
  await session.home()
  await press('Settings')
  if (!(await sees('Connections'))) await press('Advanced')
  await press('Connections')
  await press('Custom MCP server')
  await waitFor(async () => (await panel()) !== null, 10_000, 'the page of the tool servers did not open')
  await sleep(1500)
}
const rowsNow = async () => (await api('customMcp.list()')).servers ?? []
const stateOf = async (label) => (await rowsNow()).filter((s) => s.label === label).at(-1)?.state
const becomes = async (label, state, ms = 30_000) => {
  const from = Date.now()
  await waitFor(async () => (await stateOf(label)) === state, ms, `"${label}" is not "${state}"`).catch(async (error) => {
    throw new Error(`${error.message}, but "${await stateOf(label)}": ${await panel()}`)
  })
  return Math.round((Date.now() - from) / 100) / 10
}

const confirmPage = async () =>
  (await (await fetch(`http://127.0.0.1:${session.port()}/json/list`)).json()).find(
    (t) => t.type === 'page' && /confirm-window/.test(t.url)
  )?.webSocketDebuggerUrl

/** Presses Review and turn on once, then reads and confirms the card as a person does. Gives what was seen. */
async function turnOn(result) {
  await press('Review and turn on')
  const card = await connect(await waitFor(confirmPage, 20_000, `no confirm window: ${await panel()}`))
  const seen = { real: false }
  seen.text = await waitFor(
    () => card.evaluate(`document.querySelector('[data-connector-confirm]')?.innerText.replace(/\\s+/g, ' ').trim()`),
    8000,
    'the confirm window stayed empty'
  )
  seen.inFrontByItself = await card.evaluate('document.hasFocus()')
  result.pictures.push(await session.picture('confirm window', card))
  const place = (find) =>
    card.evaluate(`(() => {
      const e = ${find}
      if (!e) return null
      const r = e.getBoundingClientRect(), edge = (outerWidth - innerWidth) / 2, d = devicePixelRatio
      return [screenX + edge + r.x + r.width / 2, screenY + outerHeight - innerHeight - edge + r.y + r.height / 2].map((n) => Math.round(n * d))
    })()`)
  const button = `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Confirm')`
  seen.hand = [await hand(`click ${(await place(`document.querySelector('h2')`)).join(' ')}`)]
  const details = await place(`document.querySelector('[data-connector-confirm-details]')`)
  if (details) seen.hand.push(await hand(`wheel ${details.join(' ')} 12`))
  await waitFor(() => card.evaluate(`!${button}.disabled`), 5000, 'Confirm stayed off').catch((e) => (seen.off = e.message))
  const gone = (ms) => waitFor(async () => !(await confirmPage()), ms, 'late').then(() => true, () => false)
  seen.hand.push(await hand(`click ${(await place(button)).join(' ')}`))
  seen.real = await gone(6000)
  if (!seen.real) {
    seen.notice = await card.evaluate('document.body.innerText').catch(() => null)
    const at = await card.evaluate(`(() => { const r = ${button}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
    await session.click(at, card)
    seen.byDevTools = await gone(6000)
  }
  card.close()
  console.log('confirm window', JSON.stringify(seen))
  return seen
}

/** Ticks the first "Use for Ask" that is off. */
async function useForAsk() {
  const at = await evaluate(`(() => {
    const off = [...document.querySelectorAll('[data-connector-panel=custom] label')].find((l) => /^Use for Ask/.test(l.innerText.trim()) && !l.querySelector('input').checked)
    if (!off) return null
    off.scrollIntoView({ block: 'center' })
    const r = off.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  check(at, 'there is no "Use for Ask" to tick')
  await session.click(at)
  await sleep(1200)
}

async function ask(question) {
  await session.home()
  const before = { finder: notes('finder').length, script: notes('script').length, knowledge: notes('knowledge').length, asked: asked.length }
  await press('Ask Métis anything')
  await evaluate(`(() => { const f = document.querySelector('[aria-label="Ask Métis anything"]'); f.focus(); f.select?.() })()`)
  await session.send('Input.insertText', { text: question })
  await sleep(200)
  const from = Date.now()
  await session.key('Enter', 13, '\r')
  const shown = async () => {
    const text = await screen()
    return asked.slice(before.asked).some((_, i) => text.includes(`Stand-in answer ${before.asked + i + 1} `))
  }
  await waitFor(shown, 45_000, 'no answer came')
  const seconds = Math.round((Date.now() - from) / 100) / 10
  await sleep(1500)
  const given = asked.slice(before.asked).join('\n')
  const calls = (name) =>
    notes(name)
      .slice(before[name])
      .filter((line) => / tools\/call /.test(line))
      .map((line) => line.replace(/^\d+ tools\/call /, ''))
  const answer = {
    finder: calls('finder'),
    script: calls('script'),
    knowledge: calls('knowledge'),
    finderText: given.includes('The program found a reference about the pilot'),
    scriptText: given.includes('The script found a page about the pilot'),
    seconds
  }
  console.log(question, JSON.stringify(answer))
  return answer
}

const results = await session.walkThrough(reply, async (aiUrl) => {
  approve()
  await session.open()
  await api(
    `setSettings({ onboardingDone: true, overlayLayout: 'bar', autoHideOverlay: false, recordingConsent: true, profile: { name: 'Alex Morgan', role: '', company: '', resume: '', jobDescription: '', notes: '' }, provider: 'custom', customBaseUrl: '${aiUrl}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
  )
  // Ended before Windows has stored the key of the settings, a first start is forgotten.
  check(await keyIsSaved(session.profile), 'the key of the settings was not stored 20 s after the start')
  await session.close()
  await session.open()
  await waitFor(() => sees('Start listening'), 60_000, 'no bar after a restart').catch(async (error) => {
    throw new Error(`${error.message}: ${(await screen()).replace(/\s+/g, ' ').slice(0, 300)}`)
  })

  if (which !== 'new') {
    await row('page', async () => {
      await page()
      return `${await tiles()} buttons for approved servers. The page says: ${await panel()}`
    })
    await row('direct', async () => {
      const { entries } = await api('customMcp.catalog()')
      const said = []
      for (const entry of entries) {
        const { ok, error, rule } = await api(`customMcp.draftFromCatalog(${JSON.stringify({ key: entry.key })})`)
        said.push(`${entry.label}: ${ok ? 'taken' : `${error} (${rule})`}`)
      }
      return said.join('; ')
    })
    return
  }

  await row('page', async () => {
    await page()
    const text = await panel()
    check((await tiles()) === 5, `${await tiles()} buttons: ${text}`)
    const fields = await evaluate(`document.querySelectorAll('[data-connector-panel=custom] input').length`)
    check(fields === 0, `the form for own servers is still there: ${text}`)
    return `5 buttons, no form for own servers. The page says: ${text}`
  })

  await row('connect', async () => {
    await page()
    await press('Connect Reference finder')
    const seconds = await becomes('Reference finder', 'review')
    await sleep(500)
    const text = await panel()
    check(/Needs review/.test(text), text)
    check((await tiles()) === 4, `${await tiles()} buttons are left`)
    return `it waits for review after ${seconds} s; started ${count('finder', 'start')}, ended ${count('finder', 'end')}`
  })

  await row('turnOn', async (result) => {
    await page()
    const seen = await turnOn(result)
    const seconds = await becomes('Reference finder', 'enabled')
    check(seen.real, `the real click did not confirm: ${JSON.stringify(seen)}`)
    return `on after ${seconds} s. In front by itself: ${seen.inFrontByItself}. The window said: ${seen.text}`
  })

  await row('ask', async () => {
    const off = await ask('Which reference do we have about the first pilot?')
    check(!off.finder.length && !off.finderText, `asked although "Use for Ask" is off: ${JSON.stringify(off)}`)
    await page()
    await useForAsk()
    const on = await ask('Which reference do we have about the second pilot?')
    check(on.finder.length === 1, `the tool was asked ${on.finder.length} times: ${JSON.stringify(on)}`)
    check(on.finder[0] === 'Which reference do we have about the second pilot?', `it was asked "${on.finder[0]}"`)
    check(on.finderText, 'its text did not reach the AI')
    return `off: not asked, answer after ${off.seconds} s. On: asked once with the typed words, its text reached the AI, answer after ${on.seconds} s`
  })

  await row('script', async (result) => {
    await page()
    await press('Connect Script library')
    const seconds = await becomes('Script library', 'review', 45_000)
    await sleep(500)
    const seen = await turnOn(result)
    await becomes('Script library', 'enabled')
    await sleep(500)
    await useForAsk()
    const both = await ask('Which reference do we have about the third pilot?')
    check(both.finder.length === 1 && both.script.length === 1, `asked: ${JSON.stringify(both)}`)
    check(both.finderText && both.scriptText, `reached the AI: ${JSON.stringify(both)}`)
    return `connected after ${seconds} s, real click ${seen.real}, both tools were asked and both texts reached the AI, answer after ${both.seconds} s`
  })

  await row('refused', async () => {
    const said = async (label) => {
      await page()
      await press(`Connect ${label}`)
      const text = await waitFor(
        () =>
          evaluate(`(() => {
            const tile = [...document.querySelectorAll('[data-approved-server]')].find((e) => e.innerText.includes(${JSON.stringify(label)}))
            const alert = tile?.querySelector('[role=alert]')
            if (!alert) return null
            const { x, y, height } = alert.getBoundingClientRect()
            return alert.textContent + (alert.contains(document.elementFromPoint(x + 4, y + height / 2)) ? '' : ' OUT OF SIGHT')
          })()`),
        20_000,
        'nothing was said at its button'
      )
      check(!/OUT OF SIGHT/.test(text), text)
      return text.trim()
    }
    const open = await said('Tool in an open folder')
    const changed = await said('Tool that was changed')
    check(/stdioUntrustedAcl/.test(open), `open folder: ${open}`)
    check(/stdioNotPinned/.test(changed), `changed: ${changed}`)
    check(!notes('open').length && !notes('changed').length, 'one of them was started')
    return `neither was started, and the reason stands at the pressed button. Open folder: "${open}" Changed: "${changed}"`
  })

  await row('knowledge', async (result) => {
    await page()
    await press('Connect Company knowledge')
    await becomes('Company knowledge', 'review')
    await sleep(500)
    const seen = await turnOn(result)
    await becomes('Company knowledge', 'enabled')
    await sleep(500)
    const text = await panel()
    const ticks = await evaluate(
      `[...document.querySelectorAll('[data-connector-panel=custom] label')].filter((l) => /^Use for Ask/.test(l.innerText.trim())).length`
    )
    check(/What it gets Each question you type in Ask/i.test(seen.text), `the window did not say what it gets: ${seen.text}`)
    check(/While it is on, the local program "Company knowledge" gets each question you type in Ask/.test(text), `its row does not say it: ${text}`)
    check(ticks === 2, `${ticks} ticks, expected those of the other two servers`)
    const answers = []
    for (const which of ['eighth', 'ninth', 'tenth']) answers.push(await ask(`Which reference do we have about the ${which} pilot?`))
    const times = answers.map((a) => a.knowledge.length)
    check(times[0] === 1, `asked: ${JSON.stringify(answers)}`)
    return `the window and the row say it, no tick, real click ${seen.real}; three questions reached it ${times.join(', ')} times, answers after ${answers.map((a) => a.seconds).join(', ')} s`
  })

  await row('rules', async (result) => {
    await page()
    approve({ maxTools: 20 })
    const seconds = await becomes('Reference finder', 'stale_catalog', 100_000)
    const waiting = await ask('Which reference do we have about the fourth pilot?')
    check(!waiting.finder.length && !waiting.script.length, `asked without a review: ${JSON.stringify(waiting)}`)
    await page()
    const seen = await turnOn(result)
    await becomes('Reference finder', 'enabled')
    const on = await ask('Which reference do we have about the fifth pilot?')
    return `waits for review ${seconds} s after the change, not asked until then. One press, real click ${seen.real}, on again. "Use for Ask" kept: ${on.finder.length === 1 && on.finderText}`
  })

  await row('withdrawn', async () => {
    await page()
    company({ allow: false })
    const seconds = await becomes('Reference finder', 'policy_blocked', 100_000)
    const answer = await ask('Which reference do we have about the sixth pilot?')
    check(!answer.finder.length && !answer.script.length, `still asked: ${JSON.stringify(answer)}`)
    await page()
    return `blocked ${seconds} s after the change, not asked. The page says: ${await panel()}`
  })

  await row('again', async (result) => {
    await page()
    approve()
    const from = Date.now()
    await waitFor(
      async () => (await api('customMcp.catalog()')).entries?.some((e) => e.label === 'Reference finder' && !e.added),
      100_000,
      'it is not offered again'
    )
    const seconds = Math.round((Date.now() - from) / 100) / 10
    await page()
    await press('Connect Reference finder')
    await becomes('Reference finder', 'review')
    await sleep(500)
    const seen = await turnOn(result)
    await becomes('Reference finder', 'enabled')
    await sleep(500)
    await useForAsk()
    const answer = await ask('Which reference do we have about the seventh pilot?')
    check(answer.finder.length === 1 && answer.finderText, `asked: ${JSON.stringify(answer)}`)
    return `offered again after ${seconds} s, connected, real click ${seen.real}, asked, answer after ${answer.seconds} s`
  })

  await row('quit', async () => {
    try {
      cpSync(join(session.profile, 'logs'), join(out, 'logs'), { recursive: true })
    } catch (error) {
      console.log('no log copied', error.message)
    }
    await evaluate('setTimeout(() => window.toto.quit(), 300), 1')
    session.letGo()
    await waitFor(async () => session.exited(), 30_000, 'the app did not end')
    await sleep(2000)
    const left = run('tasklist', ['/FI', 'IMAGENAME eq finder.exe', '/NH']).trim()
    const counts = ['finder', 'script', 'knowledge'].map((name) => `${name} started ${count(name, 'start')}, ended ${count(name, 'end')}`)
    check(!/finder\.exe/.test(left), left)
    return `${counts.join('; ')}; the list of programs says: ${left}`
  })
})
for (const name of ['finder', 'script']) console.log(name, notes(name).find((line) => / env /.test(line)))
console.log(summaryMarkdown(results))
mouse.stdin.end()
process.exit(results.every((one) => one.pass) ? 0 : 1)
