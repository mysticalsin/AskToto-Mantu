// Runs the invented meetings through the app's coach path with the cheapest Claude model (CLI), and counts what a
// person would see. Usage: node scripts/coach-eval/run.mjs [trials] [caseIdPrefix]. Needs a signed-in `claude` CLI.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = join(here, '../..')
const out = mkdtempSync(join(tmpdir(), 'coach-eval-'))
await build({
  entryPoints: [join(here, 'entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: join(out, 'app.mjs'),
  logLevel: 'error',
  alias: {
    '@shared': join(root, 'src/shared'),
    '@main': join(root, 'src/main'),
    electron: join(here, 'electron-stub.mjs')
  },
  define: { __METIS_EMBEDDED_OPERATOR_URL__: 'false', __METIS_QA_IDENTITY__: 'false' },
  banner: { js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" }
})
const app = await import(pathToFileURL(join(out, 'app.mjs')).href)

const CLAUDE = process.env.CLAUDE_BIN ?? join(homedir(), '.local/bin/claude')
const trials = Number(process.argv[2] ?? 3)
const cases = JSON.parse(readFileSync(join(here, 'cases.json'))).filter((c) => c.id.startsWith(process.argv[3] ?? ''))

function ask(system, user) {
  const args = ['-p', '--model', 'haiku', '--output-format', 'json', '--max-turns', '1', '--tools', '']
  args.push('--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--system-prompt', system)
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      cwd: out,
      env: { ...process.env, MAX_THINKING_TOKENS: '0' }
    })
    let text = ''
    const kill = setTimeout(() => child.kill(), 90_000)
    child.stdout.on('data', (d) => (text += d))
    child.on('close', () => {
      clearTimeout(kill)
      try {
        const reply = JSON.parse(text)
        if (reply.is_error) reject(new Error(String(reply.result)))
        else resolve(String(reply.result ?? ''))
      } catch (err) {
        reject(err)
      }
    })
    child.stdin.end(user)
  })
}

/** Why a proposed line was not shown, in the order a reader would check it. */
function dropReason(insight, sent) {
  const quote = ` ${app.normalizeQuote(insight.evidenceQuote)} `
  const said = sent.some((l) => ` ${app.normalizeQuote(l.text)} `.includes(quote))
  if (!said || quote.trim().split(' ').length < 4) return 'quote not in transcript'
  if (app.sayWordCount(insight.say) > 16) return 'over 16 words'
  return 'another check (unsaid detail, language, kind)'
}

async function runCase(c, trial) {
  const start = 1_700_000_000_000
  const lines = c.lines.map(([speaker, text], i) => ({ speaker, text, t: start + i * 5_000 }))
  const nowMs = lines[lines.length - 1].t + 1_000
  const reason = app.hasUrgentSignal(lines, 0) || app.wordsSince(lines, 0) >= app.BACKSTOP_WORDS
  const state = app.coachStep(app.initialCoachState(), {
    lines,
    nowMs,
    meetingStartMs: start,
    plannedEndMs: null,
    intensity: 'standard',
    mode: c.mode,
    enabled: true,
    quiet: false,
    userPaused: false,
    health: 'ok',
    farSideHeard: true
  })
  const record = { id: c.id, set: c.set, lang: c.lang, speak: c.speak, trial, called: reason }
  record.local = state.arbiter.visible?.say ?? null
  if (!reason) return record

  let raw = ''
  const analyze = app.createCoachAnalyzeFn({
    getSettings: () => ({ ...app.DEFAULT_SETTINGS, provider: 'anthropic', redactSensitive: false }),
    getApiKey: () => 'k',
    getAllowedProviders: () => null,
    providerBaseUrl: () => '',
    redactSecrets: (t) => t,
    getPolicy: () => null,
    createStream: (opts) => {
      // The CLI answers in one piece, later than an API's first token: keep the idle clock from firing.
      const alive = setInterval(() => opts.handlers.onDelta(''), 1_000)
      ask(opts.system, opts.req.transcript)
        .then((text) => {
          raw = text
          opts.handlers.onDelta(text)
          opts.handlers.onDone({})
        })
        .catch((err) => opts.handlers.onError(err))
        .finally(() => clearInterval(alive))
      return { abort: () => clearInterval(alive) }
    }
  })
  const sent = app.recentWindow(lines)
  const sales = c.mode === 'sales' || c.mode === 'cold-call'
  const began = Date.now()
  const result = await analyze(
    {
      meetingStartedAt: start,
      lines: sent,
      open: sales ? ['context', 'pain', 'impact', 'tools', 'stakeholders', 'timeline', 'nextStep'] : [],
      intensity: 'standard',
      mode: c.mode,
      ...(c.goal ? { goal: c.goal } : {})
    },
    new AbortController().signal
  )
  record.ms = Date.now() - began
  record.result = result.kind
  record.raw = raw
  if (result.kind !== 'ok') return record
  const lang = app.meetingLang(sent.filter((l) => l.speaker === 'them').map((l) => l.text))
  const insight = result.output.insights?.[0]
  if (insight) {
    record.proposed = insight.say
    const cue = app.verifyInsight({
      insight,
      intensity: 'standard',
      sent,
      sources: result.sources ?? [],
      nowMs,
      known: c.goal,
      lang
    })
    if (cue) Object.assign(record, { shown: cue.say, why: cue.why, quote: insight.evidenceQuote })
    else record.dropped = dropReason(insight, sent)
  }
  return record
}

const jobs = cases.flatMap((c) => Array.from({ length: trials }, (_, t) => () => runCase(c, t + 1)))
const records = []
let next = 0
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (next < jobs.length) records.push(await jobs[next++]())
  })
)
records.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }) || a.trial - b.trial)
writeFileSync(join(out, 'records.json'), JSON.stringify(records, null, 1))

for (const r of records) {
  const seen = r.shown ?? r.local
  const note = r.shown ? `SHOWN ${r.shown} // ${r.why}` : r.local ? `LOCAL ${r.local}` : 'silent'
  const extra = r.dropped ? ` [dropped: ${r.dropped}: ${r.proposed}]` : r.result === 'failed' ? ' [failed]' : ''
  console.log(`${r.id} #${r.trial} ${r.ms ?? 0}ms ${r.speak === Boolean(seen) ? 'ok  ' : 'MISS'} ${note}${extra}`)
}
for (const set of ['base', 'held', 'fresh']) {
  const rows = records.filter((r) => r.set === set)
  const speak = rows.filter((r) => r.speak)
  const quiet = rows.filter((r) => !r.speak)
  const times = rows.map((r) => r.ms).filter(Boolean)
  times.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      set,
      runs: rows.length,
      shouldSpeak: speak.length,
      spoke: speak.filter((r) => r.shown ?? r.local).length,
      shouldStaySilent: quiet.length,
      stayedSilent: quiet.filter((r) => !r.shown && !r.local).length,
      droppedQuoteNotSaid: rows.filter((r) => r.dropped === 'quote not in transcript').length,
      droppedTooLong: rows.filter((r) => r.dropped === 'over 16 words').length,
      droppedOtherCheck: rows.filter((r) => r.dropped?.startsWith('another')).length,
      failed: rows.filter((r) => r.result === 'failed').length,
      medianMs: times[Math.floor(times.length / 2)] ?? 0
    })
  )
}
console.log(join(out, 'records.json'))
