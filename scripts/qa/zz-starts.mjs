// Throwaway: node scripts/qa/zz-starts.mjs <old exe> <new exe> <number of this PC> <minutes>
// Starts the packaged app of before and of now in turns, with a company policy file in place, and reads the times that
// zz-start.cjs notes from inside. Then a few starts by a person who has set variables.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isHostedRunner, startApp } from './lib/windows-host.mjs'

if (!isHostedRunner()) throw new Error('only on a hosted runner')
const [oldExe, newExe, nth, minutes] = process.argv.slice(2)
const exes = { old: path.resolve(oldExe), new: path.resolve(newExe) }
const out = path.resolve('hunt')
mkdirSync(out, { recursive: true })
const base = mkdtempSync(path.join(os.tmpdir(), 'metis-starts-'))
const folder = 'C:\\ProgramData\\Métis'
const policyFile = path.join(folder, 'managed-config.json')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = Date.now() + Number(minutes) * 60_000

function policy(content) {
  rmSync(policyFile, { force: true })
  if (!content) return
  mkdirSync(folder, { recursive: true })
  writeFileSync(policyFile, `${JSON.stringify(content)}\n`)
  const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe')
  const run = (args) => execFileSync(icacls, args, { stdio: 'ignore', timeout: 30_000 })
  run([policyFile, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)', '*S-1-5-32-545:(R)'])
  run([policyFile, '/setowner', '*S-1-5-32-544'])
}

let round = 0
const all = []
function begin(version, mode, env) {
  const log = path.join(base, `${++round}.json`)
  const spawned = Date.now()
  const app = startApp(exes[version], {
    profile: path.join(base, version),
    env: { METIS_QA_START_LOG: log, METIS_QA_SPAWNED: String(spawned), METIS_QA_START_MODE: mode, ...env }
  })
  const ended = async (limitMs) => {
    while (!app.exited() && Date.now() - spawned < limitMs) await sleep(20)
    return app.exited() ? Date.now() - spawned : null
  }
  return { app, log, ended }
}
async function start(version, scenario, { env = {}, mode = 'measure' } = {}) {
  const { app, log, ended } = begin(version, mode, env)
  const exitMs = await ended(60_000)
  await app.stop()
  const seen = existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : null
  const row = { pc: Number(nth), round, version, scenario, exitMs, ...seen }
  all.push(row)
  appendFileSync(path.join(out, 'starts.jsonl'), `${JSON.stringify(row)}\n`)
  return row
}
const at = (row, what, more = () => true) => row.rows?.find((r) => r.what === what && more(r))
const last = (row) => at(row, 'state')
const order = Number(nth) % 2 ? ['old', 'new'] : ['new', 'old']

const OPEN = { allowNoSso: true }
try {
  policy(OPEN)
  for (const version of order) console.log('prepared', version, JSON.stringify((await start(version, 'prepare', { mode: 'prepare' })).rows))

  // What a person with variables of their own gets. First, so that a slow PC still shows it.
  const tries = [
    ['ProgramData set by the person', OPEN, { ProgramData: path.join(base, 'elsewhere') }],
    ['a variable that stops .NET', OPEN, { COMPLUS_Version: 'v0.0.0' }],
    [
      'sign-in variables set by the person',
      {
        azure: {
          clientId: '11111111-1111-4111-8111-111111111111',
          tenantId: '22222222-2222-4222-8222-222222222222',
          allowedDomain: 'company.example'
        }
      },
      {
        AZURE_CLIENT_ID: '33333333-3333-4333-8333-333333333333',
        AZURE_TENANT_ID: '44444444-4444-4444-8444-444444444444',
        ASKTOTO_ALLOWED_DOMAIN: 'person.example'
      }
    ],
    ['nothing set', OPEN, {}]
  ]
  mkdirSync(path.join(base, 'elsewhere'), { recursive: true })
  for (const [scenario, content, env] of tries) {
    policy(content)
    for (let again = 0; again < 2; again++)
      for (const version of order) {
        const row = await start(version, scenario, { env })
        console.log('STATE', version.padEnd(4), scenario.padEnd(36), JSON.stringify(last(row)?.auth), JSON.stringify(last(row)?.text?.slice(0, 60)))
      }
  }

  // A second copy, started while the first runs.
  policy(OPEN)
  for (let again = 0; again < 2; again++)
    for (const version of order) {
      const first = begin(version, 'stay', { METIS_QA_START_LIMIT: '30000' })
      await sleep(8000)
      const second = begin(version, 'measure', {})
      const exitMs = await second.ended(20_000)
      appendFileSync(path.join(out, 'starts.jsonl'), `${JSON.stringify({ pc: Number(nth), round, version, scenario: 'second copy', exitMs })}\n`)
      all.push({ version, scenario: 'second copy', exitMs })
      await first.app.stop()
    }

  // The times, in turns: with the file, and every fourth pair without one.
  for (let pair = 0; Date.now() < until; pair++) {
    const without = pair % 4 === 3
    policy(without ? null : OPEN)
    for (const version of pair % 2 ? [...order].reverse() : order) await start(version, without ? 'times, no file' : 'times, with the file')
  }
} finally {
  policy(null)
  const pick = (row) => ({
    'answer about the policy waited for': row.rows?.filter((r) => r.what === 'waited for a program' && r.policy).reduce((sum, r) => sum + r.took, 0),
    'code loaded': row.stops?.[0]?.until,
    ready: at(row, 'ready')?.ms,
    'first window': at(row, 'window made')?.ms,
    'page loaded': at(row, 'page loaded', (r) => r.page === 'index.html')?.ms,
    usable: at(row, 'usable')?.ms,
    'longest stop': Math.max(0, ...(row.stops ?? []).map((s) => s.ms)),
    'app ended by itself': row.exitMs
  })
  const quantile = (list, q) => list[Math.min(list.length - 1, Math.floor(list.length * q))]
  for (const scenario of new Set(all.map((row) => row.scenario)))
    for (const version of ['old', 'new']) {
      const rows = all.filter((row) => row.scenario === scenario && row.version === version)
      if (!rows.length || scenario === 'prepare') continue
      const figures = rows.map(pick)
      for (const key of Object.keys(figures[0])) {
        const list = figures.map((f) => f[key]).filter(Number.isFinite).sort((a, b) => a - b)
        if (list.length) console.log('TIMES', scenario.padEnd(36), version, key.padEnd(36), `n ${list.length}`.padEnd(6), `middle ${quantile(list, 0.5)}`.padEnd(13), `p90 ${quantile(list, 0.9)}`.padEnd(11), `most ${list.at(-1)}`)
      }
    }
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
