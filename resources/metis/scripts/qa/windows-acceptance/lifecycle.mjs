/**
 * One packaged-app lifecycle probe for the Windows acceptance checks: start the installed app on an ASKTOTO_USERDATA
 * profile (as the runner user, or as another local user), wait for `app.renderer.ready`, survive 3 s, quit through the
 * product's own Quit IPC, and prove that nothing the app started is alive 5 s after it exits.
 *
 * It reuses scripts/qa/packaged-smoke.mjs's building blocks (seedOnboardedProfile, the audit-log helpers, the
 * process-ownership census) rather than a second copy. The full packaged smoke (RV, HIST, OV-STABLE rows) runs once
 * in the build-install check; this probe is the smaller launch/quit/census loop the other checks repeat under
 * different conditions (user, path length, Defender, proxy).
 *
 * A launch the runner cannot perform at all (a Win32 logon or access error when starting a process as another user)
 * is BLOCKED, never FAIL: it says nothing about the app. An app that started and then misbehaved is FAIL.
 *
 * Importing this module starts no process.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { attach, freeLoopbackPort, killOwned, sleep } from '../lib/app-driver.mjs'
import { AUDIT_POLL_MS, isOverlayUrl, parseAuditLog, readAuditLog } from '../golden-flows/smoke-support.mjs'
import { listProcesses, ownedProcesses, roleCounts, survivors as computeSurvivors } from '../owned-processes.mjs'
import { prepareInspectableCopy } from '../../lib/inspectable-copy.mjs'
import { seedOnboardedProfile } from '../packaged-smoke.mjs'
import { isLaunchBlocking } from './lib.mjs'
import { buildUserEnv, launchAsUser } from './users.mjs'

const READY_TIMEOUT_MS = 150_000
const SURVIVAL_MS = 3_000
const QUIT_TIMEOUT_MS = 30_000
const SURVIVOR_BOUND_MS = 5_000
const CENSUS_POLL_MS = 500

/** Roles that must not outlive the app: the Chromium/Node helpers an orphaned stdio workload would show up as. */
export const STRAY_ROLES = Object.freeze(['node.exe', 'cmd.exe', 'metis.exe', 'llama-server.exe'])

const entryKey = (entry) => `${entry.pid}:${entry.startedMs}`

/** `pid:startedMs` keys of a process table, taken before launch so only NEW processes are judged afterwards. */
export function baselineKeys(table) {
  return new Set(table.map(entryKey))
}

function isDescendantOf(entry, table, ancestorPid) {
  const byPid = new Map(table.map((e) => [e.pid, e]))
  let current = entry
  for (let hops = 0; hops < 64 && current; hops += 1) {
    if (current.ppid === ancestorPid) return true
    const parent = byPid.get(current.ppid)
    // A parent that started after its child is a recycled pid, not a real ancestor.
    if (!parent || parent.startedMs > current.startedMs) return false
    current = parent
  }
  return false
}

/**
 * Processes that did not exist before launch, are of a role an orphaned app workload would have, and are not
 * a descendant of the harness itself (its own helpers). Identity is `(pid, startedMs)`, never a bare pid.
 */
/** @param {Set<string>} baseline @param {any[]} table @param {{ harnessPid?: number, roles?: readonly string[] }} [options] */
export function findStrays(baseline, table, { harnessPid, roles = STRAY_ROLES } = {}) {
  const wanted = new Set(roles.map((role) => role.toLowerCase()))
  return table.filter((entry) => {
    if (baseline.has(entryKey(entry))) return false
    if (entry.pid === harnessPid) return false
    if (!wanted.has(String(entry.role).toLowerCase().split(' ')[0])) return false
    return !(harnessPid !== undefined && isDescendantOf(entry, table, harnessPid))
  })
}

function withoutSecrets(env) {
  const clean = { ...env }
  for (const key of Object.keys(clean)) {
    if (/_API_KEY$/i.test(key) || /^ACC_PW$/i.test(key) || /(TOKEN|SECRET|PASSWORD)/i.test(key)) delete clean[key]
  }
  return clean
}

/** The app's environment: the caller's, without credential-looking keys, pinned to the given profile. */
export function buildAppEnv(baseEnv, userData) {
  return {
    ...withoutSecrets(baseEnv),
    ASKTOTO_USERDATA: userData,
    ASKTOTO_SMOKE_REOPEN_PROBE: '1'
  }
}

let cachedPackageName

/** Folder Electron appends under %APPDATA%: package.json name, which app.getName() uses. */
function packageAppName() {
  if (cachedPackageName) return cachedPackageName
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'package.json')
  const name = JSON.parse(readFileSync(pkgPath, 'utf8')).name
  if (typeof name !== 'string' || name === '') throw new Error('package.json has no name')
  cachedPackageName = name
  return cachedPackageName
}

/** Default userData for a production launch: %APPDATA%\<package name>, with no ASKTOTO_USERDATA. */
export function productionUserDataDir(appData, dirName = packageAppName()) {
  return path.win32.join(appData, dirName)
}

/** Launch env for the real profile. APPDATA is redirected and ASKTOTO_USERDATA is absent. */
export function buildProductionAppEnv(baseEnv, appData) {
  const env = {
    ...withoutSecrets(baseEnv),
    APPDATA: appData,
    ASKTOTO_SMOKE_REOPEN_PROBE: '1'
  }
  delete env.ASKTOTO_USERDATA
  return env
}

/** Refuse a production launch whose profile is not past MAX_PATH, so APPDATA cannot point at a short real folder. */
export function assertProductionProfile(userData, mode) {
  if (mode !== 'production') return
  if (productionUserDataDir(userData).length <= 260) {
    throw new Error('production profile launch needs a path longer than 260 characters')
  }
}

export function longPathOutcome(profile, mode, verdict, evidence, startupReason) {
  return {
    pathLength: profile.length,
    askTotoUserData: mode !== 'production',
    result: verdict?.result,
    failures: Array.isArray(verdict?.failures) ? verdict.failures : [],
    startupReason,
    lifecycle: evidence
  }
}

/** A directory path longer than `minLength` characters made of `segmentLength`-character segments. */
export function deepPath(base, minLength = 280, segmentLength = 24) {
  let dir = base
  let index = 0
  while (dir.length <= minLength) {
    index += 1
    dir = path.win32.join(dir, `${String(index).padStart(2, '0')}-${'d'.repeat(segmentLength - 3)}`)
  }
  return dir
}

const hasEvent = (records, event) => records.some((record) => record.event === event)

/**
 * Pure verdict. `result` is 'pass', 'fail' or 'blocked'; failures are one code per defect.
 * @param {object} obs the observation runLifecycle builds
 */
export function lifecycleVerdict(obs) {
  if (obs.launchBlocked)
    return {
      result: 'blocked',
      failures: [],
      blockedReason: obs.launchBlocked
    }
  const failures = []
  const fail = (code, condition) => {
    if (condition) failures.push(code)
  }
  fail('install_root_busy', obs.installRootBusy)
  fail('launch_failed', obs.launchFailed)
  fail('lifecycle_error', obs.error)
  fail('app_reported_crash', hasEvent(obs.audit, 'app.crash') || hasEvent(obs.audit, 'app.unresponsive'))
  fail('exited_early', obs.exitedEarly)
  fail('renderer_not_ready', obs.launched && obs.readyMs === null && !obs.exitedEarly)
  fail('census_vacuous', obs.ownedAtQuit !== null && obs.ownedAtQuit.length < 2)
  fail('quit_request_failed', obs.quitRequested && !obs.quitDelivered)
  fail('quit_timeout', obs.quitDelivered && !obs.exited)
  fail('exit_not_clean', obs.exited && obs.exitCode !== undefined && obs.exitCode !== null && obs.exitCode !== 0)
  fail('shutdown_not_recorded', obs.exited && !(hasEvent(obs.audit, 'app.shutdown.clean') && obs.marker === true))
  fail('owned_survivors', obs.survivors !== null && obs.survivors.length > 0)
  fail('stray_processes', obs.strays !== null && obs.strays.length > 0)
  fail('hook_failed', obs.hook !== null && obs.hook.ok === false)
  return { result: failures.length === 0 ? 'pass' : 'fail', failures }
}

/** Content-free summary of an observation: counts, codes and timings. No paths, no process command lines. */
export function lifecycleEvidence(obs, verdict) {
  return {
    result: verdict.result,
    failures: verdict.failures,
    ...(verdict.blockedReason ? { blockedReason: verdict.blockedReason } : {}),
    runAs: obs.runAs,
    readyMs: obs.readyMs,
    quitMs: obs.quitMs,
    exitCode: obs.exitCode === undefined ? null : obs.exitCode,
    survivorsGoneMs: obs.survivorsGoneMs,
    ownedAtQuit: obs.ownedAtQuit === null ? null : roleCounts(obs.ownedAtQuit),
    survivors: obs.survivors === null ? null : roleCounts(obs.survivors),
    strays: obs.strays === null ? null : roleCounts(obs.strays),
    auditShutdownClean: hasEvent(obs.audit, 'app.shutdown.clean'),
    cleanMarker: obs.marker,
    drivenApp: obs.drivenApp,
    ...(obs.earlyExit ? { earlyExit: obs.earlyExit } : {}),
    ...(obs.hook ? { hook: obs.hook } : {})
  }
}

/** Audit event names are a closed vocabulary (`app.renderer.ready`); anything else is dropped, never printed. */
const SAFE_EVENT = /^[a-z0-9_.-]{1,64}$/i

/**
 * What an app that vanished before it was ready leaves behind, as codes only: how long it lived, the process exit
 * code (not available for a process started as another user) or the spawn error code, and which audit events it
 * managed to write. Without this an `exited_early` row cannot tell a crash at launch from a clean refusal to start.
 */
export function earlyExitEvidence({ aliveMs, exitCode, spawnErrorCode, audit }) {
  const events = []
  for (const record of Array.isArray(audit) ? audit : []) {
    const name = record?.event
    if (typeof name === 'string' && SAFE_EVENT.test(name) && !events.includes(name)) events.push(name)
  }
  return {
    aliveMs: Number.isFinite(aliveMs) ? Math.max(0, Math.round(aliveMs)) : null,
    exitCode: Number.isInteger(exitCode) ? exitCode : null,
    spawnErrorCode:
      typeof spawnErrorCode === 'string' && /^[A-Z0-9_]{1,32}$/.test(spawnErrorCode) ? spawnErrorCode : null,
    auditEvents: events.slice(0, 24)
  }
}

function readCleanMarker(userData) {
  try {
    return JSON.parse(readFileSync(path.join(userData, 'run-state.json'), 'utf8'))?.clean === true
  } catch {
    return false
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Evaluate `fn` in the app's trusted overlay page over CDP and return its value. */
export async function evaluateInOverlay(port, fn, arg) {
  const browser = await attach(`http://127.0.0.1:${port}`, 30_000)
  try {
    const pages = browser.contexts().flatMap((context) => context.pages())
    const overlay = pages.find((page) => isOverlayUrl(page.url()))
    if (!overlay) throw new Error('overlay page not found')
    return await overlay.evaluate(fn, arg)
  } finally {
    await browser.close().catch(() => {})
  }
}

/**
 * Evaluate an async expression in the app's MAIN process through the Node inspector the launch opened on loopback.
 * `expression` must evaluate to a JSON-serialisable value (a promise is awaited).
 */
export async function evaluateInMain(inspectPort, expression, timeoutMs = 60_000) {
  const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  const url = list.find((target) => typeof target.webSocketDebuggerUrl === 'string')?.webSocketDebuggerUrl
  if (!url) throw new Error('inspector target not found')
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', () => reject(new Error('inspector socket error')), { once: true })
  })
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('inspector evaluate timed out')), timeoutMs)
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data))
        if (message.id !== 1) return
        clearTimeout(timer)
        if (message.error || message.result?.exceptionDetails) reject(new Error('inspector evaluate failed'))
        else resolve(message.result?.result?.value)
      })
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      )
    })
  } finally {
    socket.close()
  }
}

/**
 * Run one lifecycle. Options:
 *  executable, installRoot  the SHIPPED installed app and its directory. The app is not driven from here: the Node
 *                           inspector the harness needs is off in the shipped binary (fuse policy), so each run
 *                           launches an inspectable copy (scripts/lib/inspectable-copy.mjs, one fuse byte
 *                           differs) and the report says so. The shipped root is still checked for residents.
 *  copyParent               where the copy goes. Default: next to the install for `runAs` (inside the user profile
 *                           under test, so the other user can read and run it and the path stays in that profile),
 *                           the OS temp dir for the runner user.
 *  userData                 isolated profile, or the APPDATA root when mode is 'production'
 *  mode                     'isolated' (ASKTOTO_USERDATA) or 'production' (env var unset, profile under APPDATA)
 *  runAs                    null (the runner user) or { userName, profile, envDir }: start the app as that user
 *  afterReady               async ({ port, inspectPort, userData, mainPid }) => object, run once the renderer is up
 *  extraEnv                 extra environment for a run as another user (e.g. OneDrive variables)
 *  harnessPid               process.pid by default
 */
export async function runLifecycle({
  executable,
  installRoot,
  userData,
  runAs = null,
  copyParent = null,
  afterReady = null,
  harnessPid = process.pid,
  prepareCopy = prepareInspectableCopy,
  extraEnv = {},
  mode = 'isolated'
}) {
  assertProductionProfile(userData, mode)
  const profileDir = mode === 'production' ? productionUserDataDir(userData) : userData
  const envFor = (base) => (mode === 'production' ? buildProductionAppEnv(base, userData) : buildAppEnv(base, userData))
  const platform = 'win32'
  const obs = {
    runAs: runAs ? 'other-user' : 'runner-user',
    installRootBusy: false,
    launched: false,
    launchFailed: false,
    launchBlocked: null,
    readyMs: null,
    exitedEarly: false,
    ownedAtQuit: null,
    quitRequested: false,
    quitDelivered: false,
    quitMs: null,
    exited: false,
    exitCode: undefined,
    survivors: null,
    survivorsGoneMs: null,
    strays: null,
    audit: [],
    marker: null,
    hook: null,
    drivenApp: null,
    earlyExit: null,
    error: false
  }
  let spawnErrorCode = null
  let launchStart = Date.now()
  let mainPid = null
  let driven = null
  let drivenRoot = installRoot
  let driveExe = executable
  let child = null
  const exitInfo = { settled: false, code: null }
  const alive = () => (mainPid === null ? false : runAs ? pidAlive(mainPid) : !exitInfo.settled)

  try {
    if (
      ownedProcesses(listProcesses(platform), {
        mainPid: null,
        installRoot,
        platform
      }).length > 0
    ) {
      obs.installRootBusy = true
      return finish(obs)
    }
    // The shipped app is only read (policy check, copy source); the driven process is the inspectable copy.
    try {
      driven = prepareCopy(executable, {
        platform,
        parentDir: copyParent ?? (runAs ? path.win32.dirname(installRoot) : undefined),
        prefix: 'metis-acc-'
      })
    } catch (error) {
      console.error(`[windows-acceptance] ${error?.message ?? error}`)
      obs.drivenApp = { prepared: false, reason: 'inspectable-copy-unavailable' }
      obs.launchFailed = true
      return finish(obs)
    }
    obs.drivenApp = {
      prepared: true,
      mode: driven.description,
      changedBytes: driven.changedBytes,
      // Which path was driven, without printing it: the install-path checks need to know it was not the shipped one.
      placement: copyParent
        ? 'caller-chosen folder'
        : runAs
          ? 'sibling of the install, inside the user profile under test'
          : 'runner temp folder',
      drivenPathLength: driven.exe.length,
      shippedPathLength: executable.length
    }
    drivenRoot = driven.dir
    driveExe = driven.exe
    mkdirSync(profileDir, { recursive: true })
    seedOnboardedProfile(profileDir)
    const baseline = baselineKeys(listProcesses(platform))
    const port = await freeLoopbackPort()
    const inspectPort = await freeLoopbackPort()
    const auditLogPath = path.join(profileDir, 'logs', 'audit.log')
    const appArgs = [`--remote-debugging-port=${port}`, `--inspect=127.0.0.1:${inspectPort}`]
    launchStart = Date.now()

    if (runAs) {
      const env = buildUserEnv(envFor(process.env), runAs.userName, runAs.profile, extraEnv)
      const launched = await launchAsUser({
        filePath: driveExe,
        argumentLine: appArgs.join(' '),
        userName: runAs.userName,
        env,
        envDir: runAs.envDir,
        workingDirectory: path.win32.dirname(driveExe)
      })
      if (!launched.ok) {
        // A refused logon or desktop is the runner's limit, not the app's.
        if (isLaunchBlocking(launched.code) || launched.stage === 'launcher') {
          obs.launchBlocked = `process start as another user refused (${launched.type}:${launched.code})`
        } else {
          obs.launchFailed = true
        }
        return finish(obs)
      }
      mainPid = launched.pid
    } else {
      child = spawn(driveExe, appArgs, {
        env: envFor(process.env),
        stdio: 'ignore'
      })
      child.once('error', (error) => {
        obs.launchFailed = true
        spawnErrorCode = typeof error?.code === 'string' ? error.code : null
      })
      child.once('exit', (code) => {
        exitInfo.settled = true
        exitInfo.code = code
      })
      mainPid = child.pid ?? null
    }
    obs.launched = mainPid !== null

    const readyDeadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < readyDeadline) {
      if (obs.launchFailed) break
      const records = parseAuditLog(readAuditLog(auditLogPath))
      if (hasEvent(records, 'app.crash') || hasEvent(records, 'app.unresponsive')) break
      if (!alive()) {
        obs.exitedEarly = true
        break
      }
      if (hasEvent(records, 'app.renderer.ready')) {
        obs.readyMs = Date.now() - launchStart
        break
      }
      await sleep(AUDIT_POLL_MS)
    }
    if (obs.launchFailed || obs.readyMs === null || obs.exitedEarly) return finish(obs)

    if (afterReady) {
      try {
        const detail = await afterReady({
          port,
          inspectPort,
          userData: profileDir,
          mainPid
        })
        obs.hook = {
          ok: true,
          ...(detail && typeof detail === 'object' ? detail : {})
        }
      } catch (error) {
        obs.hook = { ok: false, error: error?.name ?? 'Error' }
      }
    }

    const survivalDeadline = Date.now() + SURVIVAL_MS
    while (Date.now() < survivalDeadline) {
      const records = parseAuditLog(readAuditLog(auditLogPath))
      if (hasEvent(records, 'app.crash') || hasEvent(records, 'app.unresponsive')) return finish(obs)
      if (!alive()) {
        obs.exitedEarly = true
        return finish(obs)
      }
      await sleep(AUDIT_POLL_MS)
    }

    obs.ownedAtQuit = ownedProcesses(listProcesses(platform), {
      mainPid,
      installRoot: drivenRoot,
      platform
    })
    if (!obs.ownedAtQuit.some((entry) => entry.pid === mainPid) || obs.ownedAtQuit.length < 2) return finish(obs)

    obs.quitRequested = true
    const quitAt = Date.now()
    try {
      await evaluateInOverlay(port, () => {
        void window.toto.quit()
      })
      obs.quitDelivered = true
    } catch {
      obs.quitDelivered = false
    }
    if (!obs.quitDelivered) return finish(obs)

    while (Date.now() < quitAt + QUIT_TIMEOUT_MS && alive()) await sleep(AUDIT_POLL_MS)
    if (alive()) return finish(obs)
    obs.exited = true
    obs.exitCode = runAs ? undefined : exitInfo.code
    obs.quitMs = Date.now() - quitAt

    const goneStart = Date.now()
    let table = listProcesses(platform)
    let left = computeSurvivors(obs.ownedAtQuit, table, {
      installRoot: drivenRoot,
      platform
    })
    while (left.length > 0 && Date.now() < goneStart + SURVIVOR_BOUND_MS) {
      await sleep(CENSUS_POLL_MS)
      table = listProcesses(platform)
      left = computeSurvivors(obs.ownedAtQuit, table, {
        installRoot: drivenRoot,
        platform
      })
    }
    obs.survivors = left
    obs.survivorsGoneMs = left.length === 0 ? Date.now() - goneStart : null
    // Judged one full bound after the exit, so a slow reaper is not misread as an orphan.
    const remaining = quitAt + obs.quitMs + SURVIVOR_BOUND_MS - Date.now()
    if (remaining > 0) await sleep(remaining)
    obs.strays = findStrays(baseline, listProcesses(platform), { harnessPid })
  } catch {
    obs.error = true
  }
  return finish(obs)

  function finish(observation) {
    const tail = { audit: [], marker: null }
    const exitedBeforeReady = observation.exitedEarly || (observation.launchFailed && observation.launched)
    try {
      tail.audit = parseAuditLog(readAuditLog(path.join(profileDir, 'logs', 'audit.log')))
      tail.marker = readCleanMarker(profileDir)
    } catch {
      /* the report simply shows no audit */
    }
    observation.audit = tail.audit
    observation.marker = tail.marker
    if (exitedBeforeReady || spawnErrorCode) {
      observation.earlyExit = earlyExitEvidence({
        aliveMs: Date.now() - launchStart,
        exitCode: runAs ? null : exitInfo.code,
        spawnErrorCode,
        audit: tail.audit
      })
    }
    try {
      const table = listProcesses(platform)
      // Anything running out of the driven copy or, defensively, out of the shipped root.
      const targets = [
        ...ownedProcesses(table, { mainPid, installRoot: drivenRoot, platform }),
        ...(drivenRoot === installRoot ? [] : ownedProcesses(table, { mainPid: null, installRoot, platform }))
      ]
      killOwned(targets.filter((entry) => entry.pid !== harnessPid))
    } catch {
      /* best effort */
    }
    // The copy is throwaway; the shipped install is never touched. The report keeps the removal result.
    if (driven) {
      const removed = driven.cleanup()
      if (observation.drivenApp) observation.drivenApp.copyRemoved = removed
    }
    const verdict = lifecycleVerdict(observation)
    return {
      observation,
      verdict,
      evidence: lifecycleEvidence(observation, verdict)
    }
  }
}
