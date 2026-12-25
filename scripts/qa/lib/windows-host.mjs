// Windows side of the packaged measurements: process table with CPU and memory, window appearance, start and stop.
// Ownership stays structural (main, its descendants, residents of the install root), never by process name.
import { execFileSync, spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { classifyProcess } from '../census/lib.mjs'
import { launchVerdict } from '../../launch-window-verdict.mjs'
import { listProcesses, ownedProcesses, parseProcessTable } from '../owned-processes.mjs'

export function powershellPath(env = process.env) {
  return path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-Command']

/** Guard for everything that changes the machine: trust store, machine config, install. */
export function isHostedRunner(env = process.env) {
  return env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'
}

// One query per sample. No double quotes: they do not survive every Windows command-line round trip.
const SAMPLE_QUERY = `[Console]::OutputEncoding = [Text.Encoding]::UTF8;
$at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();
$rows = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{
  pid = $_.ProcessId; ppid = $_.ParentProcessId;
  started = if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { 0 };
  exe = $_.ExecutablePath; cmd = $_.CommandLine; ws = $_.WorkingSetSize;
  cpu100ns = [double]($_.KernelModeTime + $_.UserModeTime) } });
@{ at = $at; rows = $rows } | ConvertTo-Json -Compress -Depth 3`

/** Which program a helper runs: the name of a script, a class in it, or the program. Never its command line. */
export function helperName(command) {
  const encoded = /-EncodedCommand\s+([A-Za-z0-9+/=]+)/i.exec(command)?.[1]
  const text = encoded ? Buffer.from(encoded, 'base64').toString('utf16le') : command
  const name = /[\w-]+\.ps1/i.exec(text)?.[0] ?? /class (\w+)/.exec(text)?.[1] ?? /[\w.-]+\.exe/i.exec(command)?.[0]
  return name ?? 'unnamed'
}

/**
 * A kind that says which process it is. A Node utility process's command line holds no service name, only its
 * sub-type. A PowerShell helper with an inline script is named by its first cmdlet and the class it asks for.
 */
export function namedKind(kind, command) {
  if (kind === 'utility') return `utility ${/--utility-sub-type=([\w.-]+)/.exec(command)?.[1] ?? 'unnamed'}`
  if (kind !== 'other') return kind
  const name = helperName(command)
  if (name.toLowerCase() !== 'powershell.exe') return `other ${name}`
  const script = command.slice(command.search(/-Command\b/i) + 1)
  const cmdlet = /\b(?:Get|Set|New|Add|Start|Stop|Invoke|Test|Out|ConvertTo)-[A-Za-z]+/.exec(script)?.[0]
  const asked = [cmdlet, /\bWin32_\w+/.exec(script)?.[0]].filter(Boolean).join(' ')
  return `other powershell ${asked || 'inline command'}`
}

/** One sample of the app's tree in the shape the macOS sampler returns. Command lines never leave this function. */
export function parseWindowsSample(output, { mainPid, installRoot }) {
  // PowerShell's UTF-8 console encoding can prefix a byte order mark, which JSON.parse refuses.
  const { at, rows } = JSON.parse(output.replace(/^\uFEFF/, ''))
  if (!Number.isFinite(at) || !Array.isArray(rows)) throw new Error('the process query returned no table')
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const table = parseProcessTable('win32', JSON.stringify(rows))
  const owned = ownedProcesses(table, { mainPid, installRoot, platform: 'win32' })
  return {
    wallMs: at,
    mainAlive: owned.some((entry) => entry.pid === mainPid),
    processes: owned.map((entry) => {
      const row = byPid.get(entry.pid)
      const kind = entry.pid === mainPid ? 'main' : classifyProcess({ ...entry, commandLine: row.cmd ?? '' })
      return {
        pid: entry.pid,
        startedMs: entry.startedMs,
        kind: namedKind(kind, row.cmd ?? ''),
        rssBytes: Number.isFinite(row.ws) ? row.ws : null,
        cpuSeconds: Number.isFinite(row.cpu100ns) ? row.cpu100ns / 1e7 : null
      }
    })
  }
}

/** What each process of the tree used while it was seen, busiest first; one that ended counts too. No command lines. */
export function busiest(samples, count = 8) {
  const seconds = (samples[samples.length - 1].wallMs - samples[0].wallMs) / 1000
  // A process id can be given out again: the start time tells the two apart.
  const seen = new Map()
  for (const [i, sample] of samples.entries()) {
    for (const entry of sample.processes) {
      const key = `${entry.pid} ${entry.startedMs}`
      seen.set(key, { late: i > 0, from: i > 0 ? 0 : (entry.cpuSeconds ?? 0), ...seen.get(key), last: entry })
    }
  }
  const all = [...seen.values()]
  return {
    // Seen only in the five-second samples, so helpers that live shorter are partly missed.
    startedDuringWindow: all.filter((process) => process.late).length,
    processes: all
      .map(({ from, last }) => ({
        kind: last.kind,
        percentOfOneCore: seconds > 0 ? Math.round((((last.cpuSeconds ?? 0) - from) / seconds) * 1000) / 10 : null,
        memoryMb: Math.round((last.rssBytes ?? 0) / 1024 ** 2)
      }))
      .sort((a, b) => b.percentOfOneCore - a.percentOfOneCore)
      .slice(0, count)
  }
}

export function sampleWindows({ mainPid, installRoot }) {
  const output = execFileSync(powershellPath(), [...PS_ARGS, SAMPLE_QUERY], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000
  })
  return parseWindowsSample(output, { mainPid, installRoot })
}

/** @returns {{ windowAt: number | null, verdict: string }} */
export function parseWindowWatch(output) {
  let windowAt = null
  const titles = []
  for (const line of String(output).split(/\r?\n/)) {
    const shown = /^WINDOW (\d+)$/.exec(line)
    if (shown) windowAt = Number(shown[1])
    const titled = /^TITLE \d+ (.*)$/.exec(line)
    if (titled) titles.push(titled[1])
  }
  return { windowAt, verdict: launchVerdict({ titles, exited: null, deadlinePassed: true }) }
}

// Armed before the app starts, so PowerShell's own start-up time is not counted as launch time. Processes are
// matched by the full executable path.
function watchScript(exe, timeoutSeconds) {
  const quoted = exe.replaceAll("'", "''")
  return `[Console]::OutputEncoding = [Text.Encoding]::UTF8;
$exe = '${quoted}'; $leaf = [IO.Path]::GetFileNameWithoutExtension($exe);
$end = (Get-Date).AddSeconds(${timeoutSeconds}); $seen = $false;
[Console]::Out.WriteLine('ARMED'); [Console]::Out.Flush();
while ((Get-Date) -lt $end) {
  foreach ($p in @(Get-Process -Name $leaf -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })) {
    if ($p.MainWindowHandle -eq 0) { continue }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if (-not $seen) { $seen = $true; [Console]::Out.WriteLine('WINDOW ' + $now) }
    $title = $p.MainWindowTitle
    if ($title -match '^Error$' -or $title -match 'M.tis') {
      [Console]::Out.WriteLine('TITLE ' + $now + ' ' + $title); exit 0 }
  }
  Start-Sleep -Milliseconds 100
}`
}

/** Resolves once the watcher is polling. `result` settles with what it saw. */
export async function watchWindow(exe, timeoutSeconds = 90) {
  const child = spawn(powershellPath(), [...PS_ARGS, watchScript(exe, timeoutSeconds)], {
    stdio: ['ignore', 'pipe', 'ignore']
  })
  let output = ''
  let armed
  const ready = new Promise((resolve) => (armed = resolve))
  // A title split across two chunks must not break its accented letter.
  child.stdout.setEncoding('utf8')
  const result = new Promise((resolve) => {
    const guard = setTimeout(() => child.kill(), (timeoutSeconds + 30) * 1000)
    const done = () => {
      clearTimeout(guard)
      armed()
      resolve(parseWindowWatch(output))
    }
    child.stdout.on('data', (data) => {
      output += data
      if (output.includes('ARMED')) armed()
    })
    child.once('error', done)
    child.once('close', done)
  })
  await ready
  return { result, stop: () => child.kill() }
}

/** The environment for a throwaway profile, with provider keys and tokens stripped. */
export function throwawayEnv(profile, env = process.env) {
  const next = { ...env, ASKTOTO_USERDATA: profile }
  for (const key of Object.keys(next)) if (/_API_KEY$|TOKEN|SECRET/i.test(key)) delete next[key]
  return next
}

/**
 * Ask the app to quit, then end whatever is left. 'closed' means the whole tree was gone without a forced kill.
 * `ask` sends the polite request, `remaining` lists processes under the install folder, `kill` forces one tree.
 * @returns {Promise<'closed' | 'killed'>}
 */
export async function quitApp({ pid, exited, remaining, ask, kill, politeMs, wait, now }) {
  if (politeMs && !exited()) {
    ask()
    const end = now() + politeMs
    while (now() < end) {
      if (exited() && !remaining().length) return 'closed'
      await wait(250)
    }
  }
  if (!exited()) kill(pid)
  for (let attempt = 0; attempt < 10; attempt++) {
    const left = remaining()
    if (!left.length) return 'killed'
    for (const entry of left) kill(entry.pid)
    await wait(500)
  }
  throw new Error('processes from the install folder are still running after 10 kill attempts')
}

/**
 * GitHub runs its steps below normal priority and every child inherits that, so any other busy program would hold the
 * app up. A click starts it at normal priority: call this before a start, so that the app gets the same.
 */
export function useNormalPriority() {
  if (process.platform === 'win32') os.setPriority(os.constants.priority.PRIORITY_NORMAL)
}

/** Start the app. `stop` ends the whole tree and waits until nothing is left under the install root. */
export function startApp(exe, { profile, args = [], env = {} }) {
  useNormalPriority()
  const child = spawn(exe, args, { stdio: 'ignore', env: { ...throwawayEnv(profile), ...env } })
  let exited = false
  // Null until the process ends by itself, and for one that never started.
  let code = null
  child.once('exit', (status) => {
    exited = true
    code = status
  })
  child.once('error', () => (exited = true))
  const installRoot = path.dirname(exe)
  const taskkill = (args) => {
    try {
      execFileSync('taskkill', args, { stdio: 'ignore' })
    } catch {
      // Already gone, or it refused the polite request.
    }
  }
  const limits = { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }
  const remaining = () =>
    ownedProcesses(listProcesses('win32', limits), { mainPid: null, installRoot, platform: 'win32' })
  return {
    pid: child.pid,
    exited: () => exited,
    code: () => code,
    /** @returns {Promise<'closed' | 'killed'>} */
    stop: ({ politeMs = 0 } = {}) =>
      quitApp({
        pid: child.pid,
        exited: () => exited,
        remaining,
        // No /T: a forced-only child would make taskkill refuse the whole request.
        ask: () => taskkill(['/PID', String(child.pid)]),
        kill: (pid) => taskkill(['/PID', String(pid), '/T', '/F']),
        politeMs,
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now()
      })
  }
}
