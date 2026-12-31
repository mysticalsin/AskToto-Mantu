// A walk through the packaged app, one verdict and one picture per row, as a person would use it: first start,
// Listen with played speech, Stop, summary, history, settings, a quit in the middle, a folder that refuses writes.
//
//   node scripts/qa/windows-walk.mjs <Metis.exe of the shim package> --out walk-report
//
// Runs on the weak-PC proof copy (same build plus weak-pc/shim.cjs, which answers native dialogs for this walk).
// The call side is a recording handed to the page, because a hosted runner has no sound device. The AI is a local
// stand-in. Every name is invented; the pictures are published with the build.
// On a Mac, for work on this script: give the Electron binary, and `--pre <arg>` for each argument before the app's.
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  NAME,
  WINDOWS,
  check,
  everyRowOf,
  heardOf,
  leftRunning,
  nothingLeft,
  shown,
  sleep,
  waitFor,
  walkSession
} from './lib/walk-session.mjs'

export { nothingLeft }

/** The step has 12 minutes: rows not begun by then are reported as not run, and the report is still written. */
const BUDGET_MS = 28 * 60_000
const ROW_MS = 8 * 60_000

const USER = 'Alex Morgan'
const RENAMED = 'Zoé Lambert'
// What the app writes on a line when it has no name for a voice.
const NO_NAME = /^(speaker( \d+)?|unknown speaker.*|overlapping speakers|speaker separation .*)$/i
export const SUMMARY_MARK = 'The walk stand-in summary'
const RECAP = `## Summary\n\n${SUMMARY_MARK}: the team agreed the plan for the week.\n\n## Action items\n\n- [ ] Send the plan | Owner: ${USER} | Due: Friday`

export const ROWS = {
  start: 'First start and onboarding',
  import: 'Voices in an import before the first meeting',
  listen: 'Listen with played audio',
  lines: 'Live lines',
  stop: 'Stop',
  summary: 'Summary (stand-in AI)',
  names: 'Names',
  voices: 'Voices of the other side after Stop',
  rename: 'Rename a speaker',
  search: 'History search with accents',
  export: 'Export',
  second: 'Second meeting right after the first',
  delete: 'Delete one meeting',
  settings: 'Every settings page',
  models: 'AI models page',
  pick: 'Tiny ASR and a second speech model picked by hand: download, cancel, use, a meeting, remove',
  quit: 'Quit in the middle of a meeting and start again',
  unwritable: 'Unwritable meetings folder',
  crashes: 'Crashes on the way'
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

/**
 * Page code that presses `label` half a second later, when this script has let go of the page, and then says yes to the
 * question that may follow. False when there is no such button.
 */
const pressLater = (label, yes) => `(() => {
  const named = (name) => [...document.querySelectorAll('button')].find((one) => one.innerText.trim() === name)
  setTimeout(() => { named(${JSON.stringify(label)})?.click(); setInterval(() => named(${JSON.stringify(yes)})?.click(), 200) }, 500)
  return !!named(${JSON.stringify(label)})
})()`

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

export const everyRow = (rows) => everyRowOf(ROWS, rows)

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
  } catch {
    return false
  }
  rmSync(probe)
  return true
}

export async function walk({ exe, out, pre = [], repoRoot = process.cwd(), env = process.env }) {
  const session = walkSession({
    exe,
    out,
    pre,
    repoRoot,
    env,
    what: 'walk',
    names: ROWS,
    budgetMs: BUDGET_MS,
    rowMs: ROW_MS,
    report: 'walk',
    markdown: summaryMarkdown
  })
  const { profile, answers, moved, mine, rows, answer, evaluate, send, screen, api, sees, press, typeOver, key } = session
  const { open, close, home, meetings, read, folder, transcripts, startListening, showLive, hear } = session
  const { openHistory, picture, row } = session

  /** "Advanced" opens and closes the second row of settings tabs, so it is pressed only while that row is shut. */
  async function openAdvanced() {
    if (!(await sees('AI Models'))) await press('Advanced')
  }

  return session.walkThrough(aiReply, async (aiUrl) => {
    await row('start', async () => {
      await open()
      const done = () => api('getSettings().then((s) => s.onboardingDone)')
      let steps = 0
      for (; steps < 40 && !(await done()); steps++) {
        // Fill what the step asks for, then its main button; where that is still off, its first choice.
        await evaluate(`(() => {
          const name = document.querySelector('input[placeholder="Type your name"]')
          if (name && name.value !== ${JSON.stringify(USER)}) { name.focus(); name.select(); return 1 }
        })()`).then((focused) => focused && send('Input.insertText', { text: USER }))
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
        `setSettings({ overlayLayout: 'bar', autoHideOverlay: false, provider: 'custom', customBaseUrl: '${aiUrl}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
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
        `setSettings({ onboardingDone: true, overlayLayout: 'bar', autoHideOverlay: false, recordingConsent: true, profile: { name: '${USER}', role: '', company: '', resume: '', jobDescription: '', notes: '' }, provider: 'custom', customBaseUrl: '${aiUrl}', providerModels: { custom: 'mock' } }).then(() => window.toto.setApiKey('custom', 'walk-stand-in-key')).then(() => 1)`
      ).catch(() => {})
      await close().catch(() => {})
    }

    await row('import', async () => {
      const model = join(profile, 'models', 'speaker', 'embedding.onnx')
      await waitFor(async () => existsSync(model), 150_000, 'the voice model did not arrive in 150 s')
      const had = (await meetings()).map((one) => one.file)
      answer({ open: session.importPath })
      const picked = await api('importAudioPick()')
      answer({})
      const token = picked?.token ?? picked?.files?.[0]?.token
      check(token, `the recording was not taken: ${JSON.stringify(picked)?.slice(0, 160)}`)
      await api(`importAudioStart(${JSON.stringify(token)})`)
      const file = await waitFor(
        async () => (await meetings()).map((one) => one.file).find((name) => !had.includes(name)),
        180_000,
        'no imported meeting after 180 s'
      )
      const labels = (await read(file)).lines.map((line) => line.name ?? line.speaker)
      const found = new Set(labels.filter((name) => /^Speaker \d+$/.test(name)))
      check(found.size >= 2, `three people speak in the recording, the lines say: ${labels.join(', ')}`)
      return `three people speak in the recording, the lines say: ${labels.join(', ')}`
    })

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
    // Two people speak on the other side; the second one starts after 29 seconds.
    await sleep(Math.max(0, 54_000 - (Date.now() - startedAt)))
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

    const voices = async (file, everyLine) => {
      const lines = (await read(file)).lines
      return lines.filter((line) => everyLine || line.speaker === 'them').map((line) => line.name ?? line.speaker)
    }
    await row('voices', async () => {
      check(meeting, 'no saved meeting to look at')
      let labels = []
      await waitFor(
        async () => (labels = await voices(meeting.file)).some((name) => /^Speaker \d+$/.test(name)),
        150_000,
        'late'
      ).catch(() => {
        throw new Error(`no voice told apart 150 s after Stop: ${labels.join(', ')}`)
      })
      await sleep(3_000)
      return `lines of the other side: ${(await voices(meeting.file)).join(', ')}`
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
        await send('Input.insertText', { text: query })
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
      check(/(Parakeet|Whisper|Cohere|TinyASR)[\s\S]{0,200}In use/.test(text), 'no speech model is shown "In use"')
      return 'the connected AI and the speech model in use are both shown'
    })

    // Every press is one a person makes on the list "Speech on this computer".
    await row('pick', async (result) => {
      const says = async (id) =>
        (await evaluate(`document.querySelector('[data-testid="speech-model-${id}"]')?.innerText ?? ''`)).replace(/\s+/g, ' ')
      const until = (id, words, ms, problem) =>
        waitFor(async () => words.test(await says(id)), ms, 'late').catch(async () => {
          throw new Error(`${problem}; the card says "${(await says(id)).slice(0, 160)}"`)
        })
      const pressOn = async (id, label) => {
        const nth = await evaluate(`${shown(label)}.findIndex((e) => e.closest('[data-testid="speech-model-${id}"]'))`)
        check(nth >= 0, `no "${label}" on the card, which says "${await says(id)}"`)
        await press(label, { nth })
      }
      const openList = async () => {
        await home()
        await press('Settings')
        await openAdvanced()
        await press('Speech & dictation')
        await waitFor(
          () => evaluate(`!!document.querySelector('[data-testid=speech-model-cards]')`),
          20_000,
          'the list of speech models did not show'
        )
      }
      const bytes = (dir) =>
        !existsSync(dir)
          ? 0
          : readdirSync(dir, { recursive: true, withFileTypes: true })
              .filter((one) => one.isFile())
              .reduce((sum, one) => sum + statSync(join(one.parentPath, one.name)).size, 0)
      const engines = () => {
        const file = join(answers, 'engines.jsonl')
        return existsSync(file)
          ? readFileSync(file, 'utf8')
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line))
          : []
      }

      const { cards } = await api('speechModels()')
      const states = cards.map((card) => `${card.id} ${card.state}`).join(', ')
      const first = cards.find((card) => card.state === 'in-use')
      check(first, `no model is in use: ${states}`)
      const absent = (id) => cards.find((card) => card.id === id && card.state === 'not-downloaded')
      const second = ['cohere-transcribe-2-nano', 'whisper-base', 'whisper-small'].map(absent).find(Boolean)
      check(second, `every model is here already: ${states}`)
      const tiny = first.id === 'tinyasr-v1' ? null : absent('tinyasr-v1')
      check(tiny || first.id === 'tinyasr-v1', `Tiny ASR is not offered: ${states}`)
      // Tiny ASR is here within seconds: too fast for a hand to cancel it.
      const said = [...(tiny ? [await byHand(tiny, first, false)] : []), await byHand(second, first, true)]
      return said.join('; ')

      async function byHand(picked, first, cancel) {
      await openList()
      const engine = picked.id.split('-')[0]
      const where = join(profile, engine === 'tinyasr' ? engine : `${engine}-sherpa`, picked.id)

      if (cancel) {
        await pressOn(picked.id, 'Download')
        await until(picked.id, /Downloading, [1-9]\d* %/, 90_000, 'the download never moved')
        result.pictures.push(await picture('pick downloading'))
        await pressOn(picked.id, 'Cancel')
        await until(picked.id, /Not on this computer/, 20_000, 'Cancel did not stop the download')
        const left = bytes(where)
        await sleep(4_000)
        check(bytes(where) <= left, 'the download went on after Cancel')
      }

      await pressOn(picked.id, 'Download')
      const askedAt = Date.now()
      await until(picked.id, /Ready to use/, 240_000, 'the model never became ready')
      const fetched = Math.round((Date.now() - askedAt) / 1000)
      check(bytes(where) >= picked.downloadBytes, `only ${bytes(where)} of ${picked.downloadBytes} bytes are on disk`)
      await pressOn(picked.id, 'Use')
      await until(picked.id, /In use/, 20_000, '"Use" did not take the model')
      check(!/In use/.test(await says(first.id)), 'two models are shown "In use"')
      result.pictures.push(await picture(`pick in use ${engine}`))

      await home()
      const had = (await meetings()).map((one) => one.file)
      const startedAt = Date.now()
      await startListening()
      await showLive()
      const got = await hear(12, 0, 60_000)
      const heardAfter = Math.round((Date.now() - startedAt) / 1000)
      check(got.mine >= 12, `a meeting with ${picked.id} heard ${got.mine} words: "${got.text.slice(0, 160)}"`)
      await press('Stop meeting')
      await waitFor(
        async () => (await meetings()).some((one) => !had.includes(one.file)),
        90_000,
        'the meeting was not in History 90 s after Stop'
      )
      const sent = engines().filter((one) => one.at >= startedAt && one.engine !== 'import')
      const by = [...new Set(sent.map((one) => one.engine))].join(' and ')
      check(sent.some((one) => one.engine === engine), `the meeting was transcribed by ${by || 'nobody'}, not by ${engine}`)

      await openList()
      await pressOn(first.id, 'Use')
      await until(first.id, /In use/, 20_000, 'the first model was not taken back')
      await pressOn(picked.id, 'Remove')
      await pressOn(picked.id, 'Confirm removal')
      await until(picked.id, /Not on this computer/, 30_000, 'the model was not removed')
      const rest = bytes(where)
      check(rest < 1_000_000, `${rest} bytes of the removed model are still on disk`)
      result.pictures.push(await picture(`pick removed ${engine}`))
      return `${picked.id} beside ${first.id}: ${cancel ? 'cancelled once, then ' : ''}fetched in ${fetched} s (${Math.round(picked.downloadBytes / 1e6)} MB), "In use", ${got.mine} words heard within ${heardAfter} s of Start by ${by}, ${first.id} taken back, the picked one removed (${rest} bytes left)`
      }
    })

    await row('quit', async (result) => {
      await home()
      const had = (await meetings()).map((m) => m.file)
      const where = await folder()
      const before = transcripts(where).length
      await startListening()
      await showLive()
      const got = await hear(10, 0, 45_000)
      check(got.mine >= 10, 'the meeting to quit heard too little')
      result.pictures.push(await picture('quit before'))
      // The button a person presses: it saves the meeting and then ends the app. The channel behind it only ends the app.
      await press('Settings')
      await press('Account')
      check(await evaluate(pressLater('Quit', 'Quit anyway')), 'there was no "Quit" to press')
      // Let go of DevTools first, so that nothing of this script holds the app open.
      session.letGo()
      const askedAt = Date.now()
      await waitFor(async () => session.exited(), 40_000, 'late').catch(async () => {
        await close()
        throw new Error('the app was still running 40 s after Quit, and was ended by force')
      })
      const quitSeconds = Math.round((Date.now() - askedAt) / 1000)
      await nothingLeft(() => leftRunning(exe, profile))
      await close()
      // Looked at now: the next start also brings back a meeting that was never saved.
      check(transcripts(where).length === before + 1, 'Quit ended the app without saving the meeting')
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
  })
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
