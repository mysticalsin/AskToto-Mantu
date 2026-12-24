#!/usr/bin/env node
/**
 * Each job of native/win-helper beside today's PowerShell: time to the first answer (middle of three starts) and the two
 * watchers' memory. Fails only when the program gives no valid answer. The PowerShell is read from the app's own files.
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PROGRAM = join(ROOT, 'resources', 'win-helper', 'metis-win-helper.exe')
const POWERSHELL = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
const QUIET = ['-NoProfile', '-NonInteractive']

/** The value of a string constant, evaluated from the text of the app file that declares it. */
export function appConstant(file, name) {
  const literal = /(`[\s\S]*?`\.trim\(\)|\[[\s\S]*?\]\.join\('\\n'\)|'(?:[^'\\\n]|\\.)*')/.source
  const found = new RegExp(`const ${name} =\\s*${literal}`).exec(readFileSync(join(ROOT, file), 'utf8'))
  if (!found) throw new Error(`${name} is not in ${file} any more`)
  return runInNewContext(found[1])
}

const encoded = (script) => [...QUIET, '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]

function jobs() {
  const parent = String(process.pid)
  const paths = [fileURLToPath(import.meta.url), ROOT, join(ROOT, 'no-such-file')]
  const watcher = encoded(appConstant('src/main/foreground-watcher.ts', 'WATCHER_PS'))
  const keywatch = join(ROOT, 'resources', 'win-ax', 'metis-keywatch.ps1')
  const attributes = appConstant('src/main/infra/storage/dataless.ts', 'WIN_ATTRIBUTES_SCRIPT')
  const links = appConstant('src/main/infra/process/descendant-tracker.ts', 'WINDOWS_LINKS_SCRIPT')
  const charge = appConstant('src/main/careful-pass-power.ts', 'WIN_CHARGE_QUERY')
  const job = (name, args, powershell, valid, extra) => ({ name, args, powershell, valid, ...extra })
  const stays = { watcher: true }
  return [
    job('watch-frontmost', [parent], ['-ExecutionPolicy', 'Bypass', ...watcher], (t) => /^-?\d+\t\d+\t/.test(t), stays),
    job(
      'watch-modifiers',
      ['40', parent],
      [...QUIET, '-ExecutionPolicy', 'Bypass', '-File', keywatch, '40', parent],
      (t) => /^m \d+ \d+\r?\n/.test(t),
      stays
    ),
    job('stat-attributes', [], encoded(attributes), (t) => /^\[\d+,\d+,null\]\s*$/.test(t), {
      stdin: paths.join('\0')
    }),
    job('process-links', [], [...QUIET, '-Command', links], (t) => new RegExp(`^${parent} \\d+\\r?$`, 'm').test(t)),
    job('battery', [], [...QUIET, '-Command', charge], (t) => /^\s*(\d{1,3}\s*)?$/.test(t))
  ]
}

/** Working memory of the process and its console host, in MB. */
function memoryMb(pid) {
  const host = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='conhost.exe'"`
  const script = `$ids = @(${pid}) + @(${host} | ForEach-Object ProcessId); (Get-Process -Id $ids | Measure-Object WorkingSet64 -Sum).Sum`
  const run = spawnSync(POWERSHELL, [...QUIET, '-Command', script], { encoding: 'utf8', timeout: 30_000 })
  const bytes = Number(run.stdout?.trim())
  return bytes > 0 ? Math.round(bytes / 1024 / 1024) : null
}

/** One start: milliseconds to a valid answer (a watcher's first line, else the whole run), or null. */
function start(command, args, { watcher, stdin, valid }, measureMemory) {
  return new Promise((done) => {
    const began = performance.now()
    const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    let answeredMs = null
    let memory = null
    const timer = setTimeout(() => child.kill(), 30_000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      // PowerShell may put a byte order mark first; the app's parser trims it.
      out = (out + chunk).trimStart()
      if (!watcher || answeredMs !== null || !out.includes('\n') || !valid(out)) return
      answeredMs = performance.now() - began
      clearTimeout(timer)
      if (!measureMemory) return child.kill()
      // Two more seconds, so the memory is that of a watcher at rest.
      setTimeout(() => {
        memory = memoryMb(child.pid)
        child.kill()
      }, 2_000)
    })
    child.on('error', () => {})
    child.on('close', (code) => {
      clearTimeout(timer)
      if (!watcher && code === 0 && valid(out)) answeredMs = performance.now() - began
      done({ ms: answeredMs, memory })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(stdin ?? '')
  })
}

async function threeStarts(command, args, job) {
  const runs = []
  for (let n = 0; n < 3; n += 1) runs.push(await start(command, args, job, job.watcher && n === 2))
  const times = runs.map((run) => run.ms).sort((a, b) => a - b)
  return {
    ok: !times.includes(null),
    time: times.includes(null) ? 'no answer' : `${Math.round(times[1])} ms`,
    memory: job.watcher ? `${runs[2].memory ?? '?'} MB` : '-'
  }
}

async function main() {
  if (process.platform !== 'win32') return console.log('[win-helper-measure] Windows only')
  const rows = ['| Job | Program | PowerShell | Program memory | PowerShell memory |', '|---|---|---|---|---|']
  const silent = []
  for (const job of jobs()) {
    const program = await threeStarts(PROGRAM, [job.name, ...job.args], job)
    const powershell = await threeStarts(POWERSHELL, job.powershell, job)
    if (!program.ok) silent.push(job.name)
    rows.push(`| ${job.name} | ${program.time} | ${powershell.time} | ${program.memory} | ${powershell.memory} |`)
  }
  const table = `Windows helper beside PowerShell: time to the first answer, working memory\n\n${rows.join('\n')}\n`
  console.log(table)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table)
  if (silent.length) {
    console.error(`[win-helper-measure] the program gave no valid answer: ${silent.join(', ')}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
