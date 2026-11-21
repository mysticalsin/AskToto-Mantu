#!/usr/bin/env node
/**
 * Packaged proof for M2-0233. Runs on hosted macOS and Windows QA lanes against an installed packaged
 * app and fresh ASKTOTO_USERDATA profiles. The required proof registers a live stand-in sidecar with the
 * same append-only identity contract as llama-server, hard-kills the app, relaunches, and requires the
 * old sidecar pid to disappear within 5 s of boot with a sidecar.reaped safe-ownership audit. Local AI is
 * removed, so the earlier rows that started the bundled model (the real llama-server row and the legacy-orphan
 * row) are retired: the package carries no model or llama-server to start.
 *
 * Usage:
 *   node scripts/qa/sidecar-boot-reaper.mjs <installed app> <report.json>
 *
 * Exit 0 PASS · 1 FAIL · 2 usage/precondition. The report is content-free: pids, counts,
 * timings and audit event counts only; no paths, command lines, profile locations or user content.
 */

import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { listProcesses, ownedProcesses, roleCounts } from './owned-processes.mjs'

const READY_TIMEOUT_MS = 150_000
const REAPER_BOUND_MS = 5_000
const POLL_MS = 250

class Precondition extends Error {}
class Failure extends Error {}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function parseAuditLog(text) {
  const records = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      records.push(JSON.parse(trimmed))
    } catch {
      /* ignore partial or malformed lines */
    }
  }
  return records
}

function readAudit(profile) {
  try {
    return parseAuditLog(readFileSync(join(profile, 'logs', 'audit.log'), 'utf8'))
  } catch {
    return []
  }
}

export function parseSidecarRegistry(text) {
  const records = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      records.push(JSON.parse(trimmed))
    } catch {
      /* corrupt registry lines are product failures, but the proof must not guess from them */
    }
  }
  return records
}

export function registryHasSpawnedPid(records, pid) {
  return records.some((record) => record?.kind === 'spawned' && record.pid === pid)
}

function eventCounts(records) {
  const counts = {}
  for (const event of [
    'app.started',
    'app.renderer.ready',
    'sidecar.spawn',
    'sidecar.reaped',
    'sidecar.reap.skipped'
  ]) {
    counts[event] = records.filter((record) => record.event === event).length
  }
  return counts
}

export function hasAtLeastEvent(records, event, count) {
  return records.filter((record) => record.event === event).length >= count
}

function sidecarReapReason(records, pid) {
  const record = records.find(
    (entry) =>
      entry.event === 'sidecar.reaped' &&
      entry.pid === pid &&
      (entry.reason === 'registry' || entry.reason === 'legacy-orphan')
  )
  return record?.reason
}

export function observedReapedOrphan(records, pid, alive = processAlive) {
  const reason = sidecarReapReason(records, pid)
  if (!reason || alive(pid)) return null
  return reason
}

function argsFingerprint(args) {
  return createHash('sha256').update(JSON.stringify(args), 'utf8').digest('hex')
}

/**
 * `ps`'s command column is argv joined with plain spaces, with no quoting to mark which spaces were
 * inside a single argv element (e.g. a `node -e "<js with spaces>"` stand-in) versus between elements —
 * re-splitting it on whitespace cannot recover the original argv and silently produces the wrong
 * fingerprint. macOS production identity (registry.ts's darwin branch) never does this: it shells out to
 * the packaged metis-mac-helper's `proc-info`, which reads the kernel's real argv via KERN_PROCARGS2
 * (native/mac-helper/main.swift). This proof must use the exact same source, or its registration check
 * exercises a path the product never takes.
 */
export function parseMacHelperProcInfo(stdout) {
  let parsed
  try {
    parsed = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  if (
    typeof parsed?.pid !== 'number' ||
    typeof parsed?.osStartTime !== 'string' ||
    typeof parsed?.exeRealpath !== 'string' ||
    !Array.isArray(parsed?.args)
  ) {
    return null
  }
  return {
    pid: parsed.pid,
    ppid: typeof parsed.ppid === 'number' ? parsed.ppid : undefined,
    pgid: typeof parsed.pgid === 'number' ? parsed.pgid : undefined,
    osStartTime: parsed.osStartTime,
    exeRealpath: parsed.exeRealpath,
    args: parsed.args
  }
}

function macHelperProcInfo(installRoot, pid) {
  const helperPath = join(installRoot, 'Contents', 'Resources', 'mac-helper', 'metis-mac-helper')
  let stdout
  try {
    stdout = execFileSync(helperPath, ['proc-info', String(pid)], { encoding: 'utf8', timeout: 5_000 })
  } catch {
    return null
  }
  return parseMacHelperProcInfo(stdout)
}

function windowsProcessIdentity(pid) {
  const powershell = win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
  const script = [
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class MetisProcNative { [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetProcessTimes(IntPtr hProcess, out long creation, out long exit, out long kernel, out long user); [DllImport("shell32.dll", SetLastError=true)] public static extern IntPtr CommandLineToArgvW([MarshalAs(UnmanagedType.LPWStr)] string commandLine, out int argc); [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr handle); public static string[] SplitCommandLine(string commandLine) { if (String.IsNullOrWhiteSpace(commandLine)) return new string[0]; int argc = 0; IntPtr argv = CommandLineToArgvW(commandLine, out argc); if (argv == IntPtr.Zero) return new string[] { commandLine }; try { string[] args = new string[argc]; for (int i = 0; i < argc; i++) args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size)) ?? ""; return args; } finally { LocalFree(argv); } } }\'',
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    'if ($null -eq $p) { exit 0 }',
    `$cim = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"`,
    '[long]$creation = 0; [long]$exit = 0; [long]$kernel = 0; [long]$user = 0',
    'if (-not [MetisProcNative]::GetProcessTimes($p.Handle, [ref]$creation, [ref]$exit, [ref]$kernel, [ref]$user)) { exit 0 }',
    '$start = [DateTime]::FromFileTimeUtc($creation).ToString("o")',
    '$payload = @{ pid = [int]$p.Id; ppid = [int]$cim.ParentProcessId; pgid = [int]$p.Id; osStartTime = $start; exeRealpath = $p.Path; args = @([MetisProcNative]::SplitCommandLine($cim.CommandLine)) }',
    '$payload | ConvertTo-Json -Compress'
  ].join('; ')
  const stdout = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true
  }).trim()
  return stdout ? JSON.parse(stdout) : null
}

function processIdentity(pid, installRoot) {
  if (process.platform === 'win32') return windowsProcessIdentity(pid)
  return macHelperProcInfo(installRoot, pid)
}

function identityArgsMatchFingerprint(args, expected) {
  if (argsFingerprint(args) === expected) return true
  if (args.length > 0 && argsFingerprint(args.slice(1)) === expected) return true
  return false
}

function appendRegistryRecord(profile, sessionId, record) {
  const runDir = join(profile, 'run')
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  appendFileSync(join(runDir, `sidecars-${sessionId}.json`), `${JSON.stringify(record)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  })
}

function recordSpawnedStandIn(profile, sessionId, name, child, executable, args, installRoot) {
  appendRegistryRecord(profile, sessionId, {
    kind: 'intent',
    sessionId,
    name,
    argsFingerprint: argsFingerprint(args),
    recordedAt: new Date().toISOString()
  })
  const pid = child.pid
  if (typeof pid !== 'number') throw new Failure('stand-in sidecar pid was unavailable')
  const identity = processIdentity(pid, installRoot)
  const exeRealpath = realpathSync.native(executable)
  if (!identity) throw new Failure('stand-in sidecar identity was unavailable')
  if (identity.pid !== pid) throw new Failure('stand-in sidecar identity pid mismatch')
  if (identity.exeRealpath !== exeRealpath) throw new Failure('stand-in sidecar identity executable mismatch')
  if (!identityArgsMatchFingerprint(identity.args, argsFingerprint(args)))
    throw new Failure('stand-in sidecar identity argv mismatch')
  appendRegistryRecord(profile, sessionId, {
    kind: 'spawned',
    sessionId,
    name,
    pid,
    pgid: identity.pgid ?? pid,
    osStartTime: identity.osStartTime,
    exeRealpath,
    argsFingerprint: argsFingerprint(args),
    recordedAt: new Date().toISOString()
  })
  return identity
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * The app's launch env: the isolated profile, no API keys, and no QA RAM-floor override. The override only
 * served the retired model rows, so any inherited value is dropped.
 */
export function launchEnv(baseEnv, profile, { extraEnv = {} } = {}) {
  const env = { ...baseEnv, ASKTOTO_USERDATA: profile, METIS_DISABLE_APPLE_FM: '1', ...extraEnv }
  for (const key of Object.keys(env)) if (/_API_KEY$/i.test(key)) delete env[key]
  delete env.METIS_QA_HOST_FLOOR_OVERRIDE
  return env
}

function launch(executable, profile, port, options) {
  return spawn(executable, [`--remote-debugging-port=${port}`], {
    env: launchEnv(process.env, profile, options),
    stdio: 'ignore'
  })
}

async function waitFor(predicate, timeoutMs, intervalMs = POLL_MS) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) return undefined
    await sleep(intervalMs)
  }
}

export async function waitForSpawnedRegistry({
  readRegistry,
  pid,
  timeoutMs,
  intervalMs = POLL_MS,
  now = Date.now,
  sleepFn = sleep
}) {
  const startedAt = now()
  const deadline = startedAt + timeoutMs
  for (;;) {
    if (registryHasSpawnedPid(readRegistry(), pid)) return { found: true, waitedMs: now() - startedAt }
    if (now() > deadline) return { found: false, waitedMs: now() - startedAt }
    await sleepFn(intervalMs)
  }
}

async function waitForRendererReady(profile) {
  return waitFor(() => readAudit(profile).some((record) => record.event === 'app.renderer.ready'), READY_TIMEOUT_MS)
}

function killBestEffort(pid) {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

function cleanOwned(child, installRoot) {
  try {
    const table = listProcesses(process.platform)
    const pid = child && child.exitCode === null && child.signalCode === null ? child.pid : null
    for (const proc of ownedProcesses(table, { mainPid: pid ?? null, installRoot, platform: process.platform })) {
      killBestEffort(proc.pid)
    }
  } catch {
    /* best effort */
  }
}

function resolveTarget(target) {
  if (process.platform === 'darwin') {
    const installRoot = realpathSync.native(target)
    return { installRoot, executable: join(installRoot, 'Contents', 'MacOS', basename(installRoot, '.app')) }
  }
  if (process.platform === 'win32') {
    const executable = realpathSync.native(target)
    return { installRoot: dirname(executable), executable }
  }
  throw new Precondition('sidecar boot reaper proof runs on macOS and Windows hosted runners only')
}

function initialObservation(kind) {
  return {
    kind,
    result: 'fail',
    failures: [],
    timingsMs: { firstReady: null, sidecarStarted: null, reaped: null },
    pids: { firstMain: null, sidecar: null, secondMain: null },
    events: {},
    reapedReason: null,
    processes: { beforeKill: null, afterReaper: null },
    unblock: null
  }
}

export function summarizeProof(report) {
  return {
    schema: 1,
    ticket: 'M2-0233',
    kind: report.kind,
    result: report.result,
    failures: report.failures,
    unblock: report.unblock,
    timingsMs: report.timingsMs,
    pids: report.pids,
    reapedReason: report.reapedReason,
    events: report.events,
    processes: report.processes
  }
}

function failureLabel(error) {
  if (error instanceof Precondition || error instanceof Failure) return error.message
  if (error && typeof error === 'object' && typeof error.code === 'string' && error.code.trim())
    return `unexpected-error:${error.code}`
  if (error && typeof error === 'object' && typeof error.name === 'string' && error.name.trim())
    return `unexpected-error:${error.name}`
  return 'unexpected-error'
}

export function topLevelFailureReport(error) {
  return {
    schema: 3,
    ticket: 'M2-0233',
    result: 'fail',
    failures: [failureLabel(error)],
    proofs: {},
    externalBlockers: []
  }
}

function removeProfileBestEffort(profile) {
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 5 : 0, retryDelay: 250 })
  } catch {
    /* A hosted-runner temp profile can remain locked briefly after process exit; cleanup is not proof evidence. */
  }
}

async function runStandInProof({ installRoot, executable }) {
  const profile = mkdtempSync(join(tmpdir(), 'metis-sidecar-reaper-'))
  let first = null
  let second = null
  let standIn = null
  const observation = initialObservation('stand-in-registry')

  try {
    const busy = ownedProcesses(listProcesses(process.platform), {
      mainPid: null,
      installRoot,
      platform: process.platform
    })
    if (busy.length > 0) throw new Precondition('install root already has resident processes')

    const firstPort = await freeLoopbackPort()
    const firstStartedAt = Date.now()
    first = launch(executable, profile, firstPort)
    observation.pids.firstMain = first.pid ?? null
    if (!first.pid) throw new Failure('first main pid was unavailable')
    if (!(await waitForRendererReady(profile))) throw new Failure('first launch did not reach renderer ready')
    observation.timingsMs.firstReady = Date.now() - firstStartedAt

    const sidecarStartedAt = Date.now()
    const standInArgs = ['-e', 'setInterval(() => {}, 1000)']
    standIn = spawn(process.execPath, standInArgs, { stdio: 'ignore' })
    const identity = await waitFor(
      () => {
        try {
          return standIn?.pid
            ? recordSpawnedStandIn(
                profile,
                'stand-in',
                'llama-server',
                standIn,
                process.execPath,
                standInArgs,
                installRoot
              )
            : null
        } catch {
          return null
        }
      },
      5_000,
      POLL_MS
    )
    if (!identity) throw new Failure('stand-in sidecar spawned identity registry did not land before hard kill')
    observation.pids.sidecar = standIn.pid
    observation.timingsMs.sidecarStarted = Date.now() - sidecarStartedAt
    observation.processes.beforeKill = roleCounts(
      ownedProcesses(listProcesses(process.platform), { mainPid: first.pid, installRoot, platform: process.platform })
    )

    killBestEffort(first.pid)
    await waitFor(() => !processAlive(first.pid), 10_000, POLL_MS)

    const secondPort = await freeLoopbackPort()
    second = launch(executable, profile, secondPort)
    observation.pids.secondMain = second.pid ?? null
    if (!second.pid) throw new Failure('second main pid was unavailable')

    const secondBoot = await waitFor(
      () => {
        const audit = readAudit(profile)
        const reason = observedReapedOrphan(audit, standIn.pid)
        if (reason) {
          observation.reapedReason = reason
          return { alreadyReaped: true }
        }
        if (hasAtLeastEvent(audit, 'app.started', 2)) return { alreadyReaped: false }
        return false
      },
      READY_TIMEOUT_MS,
      POLL_MS
    )
    if (!secondBoot) throw new Failure('second launch did not record app.started before the boot timeout')

    const reaperStartedAt = Date.now()
    const reaped =
      secondBoot.alreadyReaped ||
      (await waitFor(
        () => {
          const reason = observedReapedOrphan(readAudit(profile), standIn.pid)
          if (!reason) return false
          observation.reapedReason = reason
          return true
        },
        REAPER_BOUND_MS,
        POLL_MS
      ))
    observation.timingsMs.reaped = reaped ? (secondBoot.alreadyReaped ? 0 : Date.now() - reaperStartedAt) : null
    observation.events = eventCounts(readAudit(profile))
    observation.processes.afterReaper = roleCounts(
      ownedProcesses(listProcesses(process.platform), { mainPid: second.pid, installRoot, platform: process.platform })
    )

    if (!reaped) {
      throw new Failure('stand-in sidecar was not reaped within 5 s of second boot')
    }
    observation.result = 'pass'
  } catch (error) {
    observation.result = error instanceof Precondition ? 'BLOCKED_EXTERNAL' : 'fail'
    observation.failures.push(failureLabel(error))
    if (error instanceof Precondition) observation.unblock = error.message
    observation.events = eventCounts(readAudit(profile))
  } finally {
    cleanOwned(first, installRoot)
    cleanOwned(second, installRoot)
    if (standIn && processAlive(standIn.pid)) killBestEffort(standIn.pid)
    await waitFor(() => !first?.pid || !processAlive(first.pid), 5_000, POLL_MS)
    await waitFor(() => !second?.pid || !processAlive(second.pid), 5_000, POLL_MS)
    await waitFor(() => !standIn?.pid || !processAlive(standIn.pid), 5_000, POLL_MS)
    removeProfileBestEffort(profile)
  }
  return summarizeProof(observation)
}

export function combinedReport(standIn) {
  return {
    schema: 3,
    ticket: 'M2-0233',
    result: standIn.result === 'pass' ? 'pass' : 'fail',
    proofs: { standIn },
    externalBlockers: []
  }
}

/** 0 PASS · 1 FAIL. A precondition the harness throws before any proof ends the run with 2 in main(). */
export function exitCodeFor(report) {
  return report.result === 'pass' ? 0 : 1
}

export function parseCliArgs(argv) {
  if (argv.length !== 2 || argv.some((arg) => arg.startsWith('--'))) {
    throw new Precondition('usage: node scripts/qa/sidecar-boot-reaper.mjs <installed app> <report.json>')
  }
  return { target: argv[0], reportPath: argv[1] }
}

async function main() {
  const { target, reportPath } = parseCliArgs(process.argv.slice(2))

  const targetInfo = resolveTarget(target)
  const standIn = await runStandInProof(targetInfo)
  const report = combinedReport(standIn)
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  process.exit(exitCodeFor(report))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main()
  } catch (error) {
    try {
      const { reportPath } = parseCliArgs(process.argv.slice(2))
      mkdirSync(dirname(reportPath), { recursive: true })
      writeFileSync(reportPath, `${JSON.stringify(topLevelFailureReport(error), null, 2)}\n`)
    } catch {
      /* Usage errors or report-write failures are already represented by stderr and the exit code. */
    }
    console.error(`[sidecar-boot-reaper] ${failureLabel(error)}`)
    process.exit(error instanceof Precondition ? 2 : 1)
  }
}
