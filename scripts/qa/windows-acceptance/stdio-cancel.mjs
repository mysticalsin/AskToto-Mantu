/**
 * Runner side of the stdio-mcp-cancel part (orphan-processes check). It runs live/stdio-cancel.live.ts under vitest
 * (the PRODUCTION custom-MCP stdio path: policy, launch gate, ACL probe, wire, transport, killTree) against the
 * harness's own test server, then takes the process census itself.
 *
 *   cancel          the caller aborts a tools/call the server never answers; the server tree must be gone
 *   hard-kill       the host process is terminated abruptly with the call in flight; 5 s later no process may remain
 *
 * Importing this module starts nothing.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { STATUS } from './lib.mjs'
import { powershell51Env, powershellPath } from './users.mjs'

const CENSUS_IMAGES = ['node.exe', 'cmd.exe', 'ping.exe', 'acc-mcp-server.exe']
const SETTLE_MS = 5000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Wall and CPU time of the app's own Windows process listing (the script the descendant poll runs once per tick),
 * run `runs` times in a fresh Windows PowerShell. CPU is that PowerShell's TotalProcessorTime, read by itself at the end.
 */
/** Must equal WINDOWS_LINKS_SCRIPT in src/main/infra/process/descendant-tracker.ts (stdio-cancel.test.ts checks it). */
export const LISTING_SCRIPT =
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'

export function measureListingCost(runs = 3, exec = execFileSync) {
  const script = `${LISTING_SCRIPT} | Out-Null; [int](Get-Process -Id $PID).TotalProcessorTime.TotalMilliseconds`
  const wallMs = []
  const cpuMs = []
  for (let i = 0; i < runs; i += 1) {
    const started = Date.now()
    try {
      const out = exec(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        env: powershell51Env(),
        windowsHide: true,
        timeout: 60_000
      })
      wallMs.push(Date.now() - started)
      cpuMs.push(Number(String(out).trim().split(/\r?\n/).pop()))
    } catch {
      /* a failed measurement is simply absent */
    }
  }
  return { runs: wallMs.length, wallMs, cpuMs }
}

/** pids per image name, from tasklist (no command lines, no user names). */
export function censusPids(exec = execFileSync) {
  const out = {}
  for (const image of CENSUS_IMAGES) {
    let text = ''
    try {
      text = exec('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
    } catch {
      /* none */
    }
    out[image] = text
      .split(/\r?\n/)
      .map((line) => /^"[^"]+","(\d+)"/.exec(line)?.[1])
      .filter(Boolean)
      .map(Number)
  }
  return out
}

/** Per image: pids present now that were not in the baseline. */
export function newSince(baseline, now) {
  const out = {}
  for (const image of CENSUS_IMAGES) {
    const fresh = (now[image] ?? []).filter((pid) => !(baseline[image] ?? []).includes(pid))
    if (fresh.length) out[image] = fresh.length
  }
  return out
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function killTreeQuiet(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    /* already gone */
  }
}

/** The event names the test server logged (e.g. stdin-closed, exit), without timestamps. */
export function serverEvents(dir) {
  try {
    return readFileSync(path.join(dir, 'pids.json.log'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.replace(/^\d+ /, ''))
  } catch {
    return null
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** The cancel part: PASS only on a measured, complete observation. */
export function cancelPart(obs) {
  const id = 'stdio-mcp-cancel'
  if (!obs) return { id, status: STATUS.FAIL, summary: 'the live stdio probe wrote no observation' }
  if (obs.error) return { id, status: STATUS.FAIL, summary: `the live stdio probe stopped early (${obs.error})` }
  if (obs.verify !== 'ok')
    return {
      id,
      status: STATUS.FAIL,
      summary: `the production launch gate refused the pinned test server (${obs.verify})`
    }
  if (!Array.isArray(obs.listedTools) || !obs.listedTools.includes('hold'))
    return { id, status: STATUS.FAIL, summary: 'the production wire did not list the test server tool (tools/list)' }
  if (!obs.inFlight || obs.pingCaptured !== true || obs.pidsReported !== 4)
    return {
      id,
      status: STATUS.FAIL,
      summary:
        'the tools/call never reached the server or its descendants (including the cmd.exe-started ping.exe) were not identified'
    }
  if (obs.callSettled !== 'rejected')
    return { id, status: STATUS.FAIL, summary: `the aborted call did not reject (${obs.callSettled})` }
  if (obs.aliveBeforeCancel !== 4)
    return { id, status: STATUS.FAIL, summary: 'the server tree was not fully alive when the call was cancelled' }
  return obs.allGoneAfterCancel === true && obs.survivors === 0
    ? {
        id,
        status: STATUS.PASS,
        summary:
          'tools/call through the production stdio path (policy pin, ACL, hash, wire) was cancelled mid-call: the server (which ignores stdin closing), its cmd.exe, its node.exe and the ping.exe the cmd.exe started were all gone within 15 s'
      }
    : {
        id,
        status: STATUS.FAIL,
        summary: `${obs.survivors} process(es) of the cancelled stdio server tree survived the cancel`
      }
}

/**
 * The hard-kill part. `before` / `after` name the recorded processes (server, cmd, idle, ping) alive 5 s after the host
 * was hard-killed and after the boot reaper ran over the registry it left; `strays` the new census rows after the
 * reap. PASS needs nothing left after the reap; the pre-reap survivors stay in the summary so the behaviour is visible.
 */
export function hardKillPart(ready, before, after, strays, reap) {
  const id = 'stdio-hard-kill'
  if (!ready?.ready || !ready.inFlight || ready.pingCaptured !== true)
    return {
      id,
      status: STATUS.FAIL,
      summary: 'the host never reached an in-flight tools/call with its descendants identified before the hard kill'
    }
  if (ready.pingRegistered !== true)
    return {
      id,
      status: STATUS.FAIL,
      summary: 'the app registry never recorded the ping.exe grandchild while the host was running'
    }
  if (!reap)
    return { id, status: STATUS.FAIL, summary: 'the boot reaper run over the left-over registry wrote no result' }
  const stray = Object.values(strays).reduce((a, b) => a + b, 0)
  const seen = `before the reap ${before.length} recorded process(es) survived the host's hard kill (${before.join(', ') || 'none'}); the boot reaper reaped ${reap.reaped?.length ?? 0}`
  return after.length === 0 && stray === 0
    ? {
        id,
        status: STATUS.PASS,
        summary: `host hard-killed with a tools/call in flight: ${seen}; afterwards no server, cmd.exe, node.exe or ping.exe from it was alive`
      }
    : {
        id,
        status: STATUS.FAIL,
        summary: `host hard-killed with a tools/call in flight: ${seen}; after the reap ${after.length} recorded process(es) (${after.join(', ') || 'none'}) and ${stray} new census process(es) were still alive`
      }
}

function vitestLive({ repo, env, timeout }) {
  return spawnSync(
    process.execPath,
    [
      path.join(repo, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      '--config',
      path.join(repo, 'scripts', 'qa', 'windows-acceptance', 'vitest.live.config.mjs'),
      'stdio-cancel'
    ],
    { cwd: repo, env: { ...process.env, ...env }, stdio: 'ignore', timeout }
  )
}

function removeFixtures() {
  const base = process.env.ProgramData || 'C:\\ProgramData'
  try {
    for (const name of readdirSync(base)) {
      if (name.startsWith('metis-acc-mcp-')) rmSync(path.join(base, name), { recursive: true, force: true })
    }
  } catch {
    /* best effort on an ephemeral VM */
  }
}

/** Runs the cancel scenario and both hard-kill scenarios. Windows only. */
export async function runStdioCancel({ repo, work }) {
  const parts = []
  const evidence = {}
  const baseline = censusPids()

  const cancelOut = path.join(work, 'stdio-cancel.json')
  rmSync(cancelOut, { force: true })
  const cancelRun = vitestLive({
    repo,
    env: {
      ACC_LIVE_OUT: cancelOut,
      ACC_LIVE_MODE: 'cancel',
      ACC_LIVE_SERVER: 'stubborn',
      ACC_LIVE_USERDATA: path.join(work, 'stdio-userdata-cancel')
    },
    timeout: 300_000
  })
  const cancelObs = readJson(cancelOut)
  parts.push(cancelPart(cancelObs))
  evidence.listingCost = measureListingCost()
  evidence.cancel = { vitestExit: cancelRun.status, observation: cancelObs }
  await sleep(SETTLE_MS)
  evidence.cancel.newProcessesAfter5s = newSince(baseline, censusPids())

  const userData = path.join(work, 'stdio-userdata')
  rmSync(userData, { recursive: true, force: true })
  const before = censusPids()
  const readyFile = path.join(work, 'stdio-hardkill-stubborn.json')
  rmSync(readyFile, { force: true })
  const run = vitestLive({
    repo,
    env: {
      ACC_LIVE_OUT: readyFile,
      ACC_LIVE_MODE: 'hardkill',
      ACC_LIVE_SERVER: 'stubborn',
      ACC_LIVE_USERDATA: userData
    },
    timeout: 300_000
  })
  const ready = readJson(readyFile)
  await sleep(SETTLE_MS)
  const recorded = ready?.pids
    ? Object.entries(ready.pids).filter(([k, v]) => k !== 'mode' && typeof v === 'number')
    : []
  const aliveRoles = () => recorded.filter(([, pid]) => isAlive(pid)).map(([role]) => role)
  const survivorsBefore = aliveRoles()
  const reapOut = path.join(work, 'stdio-reap.json')
  rmSync(reapOut, { force: true })
  const reapRun = vitestLive({
    repo,
    env: { ACC_LIVE_OUT: reapOut, ACC_LIVE_MODE: 'reap', ACC_LIVE_USERDATA: userData },
    timeout: 300_000
  })
  const reap = readJson(reapOut)
  await sleep(3000)
  const survivorsAfter = aliveRoles()
  const strays = newSince(before, censusPids())
  parts.push(hardKillPart(ready, survivorsBefore, survivorsAfter, strays, reap))
  evidence.hardKill = {
    vitestExit: run.status,
    reapVitestExit: reapRun.status,
    inFlight: ready?.inFlight ?? false,
    pingRegistered: ready?.pingRegistered ?? false,
    recordedProcesses: recorded.length,
    survivorRolesBeforeReap: survivorsBefore,
    survivorRolesAfterReap: survivorsAfter,
    reap,
    newCensusProcessesAfterReap: strays,
    serverEvents: serverEvents(ready?.dir)
  }
  for (const [, pid] of recorded) if (isAlive(pid)) killTreeQuiet(pid)
  const after = censusPids()
  for (const image of CENSUS_IMAGES) {
    for (const pid of after[image]) if (!(before[image] ?? []).includes(pid)) killTreeQuiet(pid)
  }
  removeFixtures()
  return { parts, evidence }
}
