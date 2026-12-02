/**
 * Sample CPU% and RSS for every QA Métis process once a second.
 * Does not launch the app. Inject listProcesses in tests; the CLI reads the local process table.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { collectSamples } from './process-budget.mjs'

const execFileAsync = promisify(execFile)

/**
 * ps and PowerShell must not print a comma decimal, or the CPU column becomes NaN and the row is dropped.
 * @param {NodeJS.ProcessEnv} [base]
 * @returns {NodeJS.ProcessEnv}
 */
export function sampleProcessEnv(base = {}) {
  return { ...base, LC_ALL: 'C', LANG: 'C' }
}

function flag(argv, name) {
  const index = argv.indexOf(name)
  if (index < 0) return undefined
  return argv[index + 1]
}

/**
 * @param {string[]} argv
 * @param {{
 *   listProcesses: () => Promise<unknown[]>,
 *   sleep: (ms: number) => Promise<void>,
 *   now: () => number,
 *   write: (text: string) => void,
 *   platform?: string
 * }} io
 * @returns {Promise<number>}
 */
export async function runSampleCli(argv, io) {
  const scenario = flag(argv, '--scenario') ?? 'idle'
  const seconds = Number(flag(argv, '--seconds') ?? '1')
  const host = flag(argv, '--host') ?? io.platform ?? 'darwin'
  const collected = await collectSamples({
    seconds,
    listProcesses: io.listProcesses,
    sleep: io.sleep,
    now: io.now,
    qaExecutable: flag(argv, '--exe')
  })
  if (!collected.ok) {
    io.write(`${JSON.stringify(collected)}\n`)
    return 1
  }
  io.write(`${JSON.stringify({ scenario, host, samples: collected.samples })}\n`)
  return 0
}

/**
 * `ps -o time` cumulative CPU, `[dd-][hh:]mm:ss[.cc]`. A value ps cannot print is NaN.
 * @param {string} text
 */
export function parsePsCpuSeconds(text) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(String(text).trim())
  if (!match) return Number.NaN
  const days = Number(match[1] ?? 0)
  const hours = Number(match[2] ?? 0)
  const minutes = Number(match[3])
  const seconds = Number(match[4])
  return days * 86400 + hours * 3600 + minutes * 60 + seconds
}

/**
 * CPU percent from two cumulative samples. No prior sample, a non-positive window, or a backwards clock is 0.
 * @param {number} beforeSeconds
 * @param {number} afterSeconds
 * @param {number} elapsedMs
 */
export function cpuPercentBetween(beforeSeconds, afterSeconds, elapsedMs) {
  if (!(elapsedMs > 0) || !Number.isFinite(beforeSeconds) || !Number.isFinite(afterSeconds)) return 0
  const delta = afterSeconds - beforeSeconds
  if (!(delta >= 0)) return 0
  return (delta / (elapsedMs / 1000)) * 100
}

/** pid, parent, cumulative CPU time, RSS. `pcpu` is a decayed lifetime average, so the harness derives the interval. */
export const DARWIN_PS_ARGS = ['-axo', 'pid=,ppid=,time=,rss=,command=']

/**
 * @param {string} stdout
 * @param {number} nowMs
 * @param {Map<number, { cpuSeconds: number, atMs: number }>} state
 */
export function rowsFromDarwinPs(stdout, nowMs, state) {
  const rows = []
  const seen = new Set()
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\s\S]*)$/.exec(trimmed)
    if (!match) continue
    const cpuSeconds = parsePsCpuSeconds(match[3])
    const rssKb = Number(match[4])
    if (!Number.isFinite(cpuSeconds) || !Number.isFinite(rssKb)) continue
    const pid = Number(match[1])
    const prior = state.get(pid)
    const cpuPercent = prior ? cpuPercentBetween(prior.cpuSeconds, cpuSeconds, nowMs - prior.atMs) : 0
    state.set(pid, { cpuSeconds, atMs: nowMs })
    seen.add(pid)
    rows.push({
      pid,
      ppid: Number(match[2]),
      cpuPercent,
      rssBytes: rssKb * 1024,
      command: match[5]
    })
  }
  for (const pid of state.keys()) {
    if (!seen.has(pid)) state.delete(pid)
  }
  return rows
}

/** A pid that exits between samples is dropped, so the next pid starts from a fresh baseline. */
const darwinCpu = new Map()

export async function listDarwinProcesses() {
  const { stdout } = await execFileAsync('/bin/ps', DARWIN_PS_ARGS, {
    maxBuffer: 8 * 1024 * 1024,
    env: sampleProcessEnv(process.env)
  })
  return rowsFromDarwinPs(stdout, Date.now(), darwinCpu)
}

const WINDOWS_ROOT = /^([A-Za-z]):\\Windows$/i

function windowsRoot(value) {
  if (typeof value !== 'string') return ''
  const match = WINDOWS_ROOT.exec(value.trim().replace(/\//g, '\\'))
  if (!match) return ''
  return `${match[1].toUpperCase()}:\\Windows`
}

/** System32 Windows PowerShell. A bare `powershell.exe` would follow PATH, including the current directory. */
export function windowsPowerShellPath(env) {
  const source = env && typeof env === 'object' ? env : {}
  const root = windowsRoot(source.SystemRoot) || windowsRoot(source.windir) || 'C:\\Windows'
  return `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

export const WINDOWS_SAMPLE_TIMEOUT_MS = 15_000

const WINDOWS_PROCESS_SCRIPT = [
  "$env:PSModulePath = $PSHOME + '\\Modules'",
  // No BOM. Redirected Windows PowerShell 5.1 otherwise writes UTF-16 and every row is dropped.
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '$OutputEncoding = [Console]::OutputEncoding',
  "$cpu = @{}",
  'Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object {',
  '  $cpu[[int]$_.IDProcess] = [double]$_.PercentProcessorTime',
  '}',
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '  $id = [int]$_.ProcessId',
  '  $pct = 0',
  '  if ($cpu.ContainsKey($id)) { $pct = $cpu[$id] }',
  '  $inv = [Globalization.CultureInfo]::InvariantCulture',
  '  $cpuText = $pct.ToString($inv)',
  '  $rssText = ([int64]$_.WorkingSetSize).ToString($inv)',
  '  $cmd = [string]$_.CommandLine',
  '  $cmd = $cmd.Replace("`r", " ").Replace("`n", " ")',
  // Real tabs. PowerShell single quotes do not treat `t as a tab.
  "  '{0}\t{1}\t{2}\t{3}\t{4}' -f $id, [int]$_.ParentProcessId, $cpuText, $rssText, $cmd",
  '}'
].join('\n')

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ file: string, args: string[] }}
 */
export function windowsSampleCommand(env) {
  return {
    file: windowsPowerShellPath(env),
    args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_SCRIPT]
  }
}

/**
 * @param {unknown} stdout
 * @returns {{ pid: number, ppid: number, cpuPercent: number, rssBytes: number, command: string }[]}
 */
export function rowsFromWindowsProcessTable(stdout) {
  if (typeof stdout !== 'string' || stdout.length === 0) return []
  const rows = []
  for (const line of stdout.split('\n')) {
    const parts = line.trim().split('\t')
    if (parts.length < 5) continue
    const pid = Number(parts[0])
    const ppid = Number(parts[1])
    const cpuPercent = Number(parts[2])
    const rssBytes = Number(parts[3])
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue
    if (!Number.isFinite(cpuPercent) || !Number.isFinite(rssBytes)) continue
    rows.push({
      pid,
      ppid,
      cpuPercent,
      rssBytes,
      command: parts.slice(4).join('\t')
    })
  }
  return rows
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {(file: string, args: string[], options: object) => Promise<{ stdout: string }>} [execFileImpl]
 */
export async function listWindowsProcesses(env = process.env, execFileImpl = execFileAsync) {
  const source = env && typeof env === 'object' ? env : process.env
  const command = windowsSampleCommand(source)
  const run = typeof execFileImpl === 'function' ? execFileImpl : execFileAsync
  const { stdout } = await run(command.file, command.args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: WINDOWS_SAMPLE_TIMEOUT_MS,
    windowsHide: true,
    encoding: 'utf8',
    env: sampleProcessEnv(source)
  })
  return rowsFromWindowsProcessTable(stdout)
}

async function main() {
  const listProcesses = process.platform === 'win32' ? listWindowsProcesses : listDarwinProcesses
  const code = await runSampleCli(process.argv.slice(2), {
    listProcesses,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    write: (text) => process.stdout.write(text),
    platform: process.platform
  })
  process.exitCode = code
}

const entry = process.argv[1]
if (entry && fileURLToPath(import.meta.url) === entry) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : 'sample failed'
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}
