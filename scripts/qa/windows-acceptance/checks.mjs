#!/usr/bin/env node
/**
 * Runner for the Windows acceptance checks (.github/workflows/windows-acceptance.yml). One command per check id:
 *
 *   node scripts/qa/windows-acceptance/checks.mjs <id>
 *
 * plus `generate-password`, `assemble` and `cleanup`. Every check writes a content-free record through runCheck, even
 * when it throws. Inputs come from the workflow's environment:
 *   ACC_APP         the installed Metis.exe (the runner-user install the build-install step made)
 *   ACC_SETUP       the NSIS Setup the build produced (or, on the win11 leg, downloaded from the server leg)
 *   ACC_SETUP_ORIGIN  'job1-artifact' when the Setup was downloaded and sha-verified instead of built
 *   ACC_LEG         'win11-arm64' on the windows-11-arm leg; anything else is the server x64 leg
 *   ACC_PW          the in-run password for the synthetic users (set by generate-password, masked, never printed)
 *   ACC_REPORT_DIR  where records and artifacts go (default: ./acceptance-report)
 *   RUNNER_TEMP     scratch space
 *
 * Importing this module starts nothing.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sleep } from '../lib/app-driver.mjs'
import { summarizeHkW } from '../hk-w-report.mjs'
import {
  evaluateInMain,
  evaluateInOverlay,
  deepPath,
  longPathOutcome,
  productionUserDataDir,
  runLifecycle
} from './lifecycle.mjs'
import {
  CHECK_IDS,
  STATUS,
  assembleReport,
  gateExitCode,
  installerShaPart,
  generatePassword,
  readRecords,
  runCheck,
  runnerFacts,
  summaryMarkdown
} from './lib.mjs'
import {
  DEFENDER_STATUS_SCRIPT,
  defenderParts,
  dpapiParts,
  exclusionsCovering,
  STARTUP_REASON_FILE,
  longPathAwareInManifest,
  longPathPart,
  productionProfilePart,
  parseDefenderStatus,
  parseStartupReason,
  parseLongPathsValue,
  tlsEvidence,
  tlsInspectionCodePresent,
  tlsAppProbeExpression,
  tlsParts,
  tlsProbeExpression,
  writableFolderParts
} from './probes.mjs'
import { runOneDriveSimulation } from './onedrive-sim.mjs'
import { runStdioCancel } from './stdio-cancel.mjs'
import {
  HOSTILE_USER,
  OTHER_USER,
  SHARE_DIR,
  buildUserEnv,
  createStandardUser,
  grantModify,
  isHostileName,
  isLocalAdministrator,
  osProductFacts,
  powershellPath,
  primeProfile,
  processRunsAs,
  removeUser,
  runAsUserAndWait
} from './users.mjs'
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const REPORT_DIR = path.resolve(process.env.ACC_REPORT_DIR ?? 'acceptance-report')
const TEMP = process.env.RUNNER_TEMP ?? os.tmpdir()
const WORK = path.join(TEMP, 'acc')
const STATE_FILE = path.join(WORK, 'state.json')
const DUMMY_CREDENTIAL = 'acc-qa-dummy-credential'
const MITM_PORT = 18080
const TLS_HOST = 'example.com'
const readState = () => {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  } catch {
    return {}
  }
}
const writeState = (patch) => {
  mkdirSync(WORK, { recursive: true })
  writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), ...patch }))
}
function requireEnv(name) {
  const value = process.env[name]
  if (!value) throw new Error(`missing ${name}`)
  return value
}
function installRootOf(app) {
  return path.win32.dirname(app)
}
/** Silent NSIS install as the runner user. The /D= argument must be last and unquoted, hence verbatim arguments. */
function installAsRunner(setup, dir) {
  const result = spawnSync(setup, ['/S', `/D=${dir}`], {
    windowsVerbatimArguments: true,
    timeout: 600_000
  })
  return result.status
}

function ensureUserDirs(profile) {
  mkdirSync(path.win32.join(profile, 'AppData', 'Local', 'Temp'), {
    recursive: true
  })
  mkdirSync(path.win32.join(profile, 'AppData', 'Roaming'), {
    recursive: true
  })
}
const lifecycleToPart = (id, run, passText) => {
  const { verdict } = run
  if (verdict.result === 'pass') return { id, status: STATUS.PASS, summary: passText }
  if (verdict.result === 'blocked') return { id, status: STATUS.BLOCKED, summary: verdict.blockedReason }
  return {
    id,
    status: STATUS.FAIL,
    summary: `failed: ${verdict.failures.join(', ')}`
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 1. build-install                                                                                            */
/* ---------------------------------------------------------------------------------------------------------- */

async function buildInstall() {
  const smokePath = path.join(REPORT_DIR, 'packaged-smoke.json')
  let smoke = null
  try {
    smoke = JSON.parse(readFileSync(smokePath, 'utf8'))
  } catch {
    /* handled below */
  }
  const installExit = process.env.ACC_INSTALL_EXIT === undefined ? null : Number(process.env.ACC_INSTALL_EXIT)
  const sha = process.env.ACC_SETUP_SHA256 ?? ''
  const parts = [
    installerShaPart(sha, process.env.ACC_SETUP_ORIGIN),
    installExit === 0
      ? {
          id: 'silent-install',
          status: STATUS.PASS,
          summary: 'Setup /S exited 0 into a fresh directory'
        }
      : {
          id: 'silent-install',
          status: STATUS.FAIL,
          summary: `Setup /S exit code ${String(installExit)}`
        },
    smoke === null
      ? {
          id: 'packaged-smoke',
          status: STATUS.FAIL,
          summary: 'packaged-smoke.json was not written'
        }
      : smoke.result === 'pass'
        ? {
            id: 'packaged-smoke',
            status: STATUS.PASS,
            summary: 'start, renderer ready, clean quit, no owned process 5 s later'
          }
        : {
            id: 'packaged-smoke',
            status: STATUS.FAIL,
            summary: `packaged smoke failed: ${(smoke.failures ?? []).join(', ')}`
          }
  ]
  return {
    summary: 'unsigned Windows build installed from the shipped NSIS Setup and run through packaged-smoke.mjs',
    parts,
    evidence: {
      installerSha256: sha,
      installExit,
      smoke: smoke && {
        result: smoke.result,
        failures: smoke.failures,
        timingsMs: smoke.timingsMs,
        processes: smoke.processes
      }
    }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 2. hostile-profile                                                                                          */
/* ---------------------------------------------------------------------------------------------------------- */

async function hostileProfile() {
  const setup = requireEnv('ACC_SETUP')
  createStandardUser(HOSTILE_USER)
  const parts = []
  const nonAdmin = !isLocalAdministrator(HOSTILE_USER)
  parts.push(
    nonAdmin
      ? {
          id: 'standard-user',
          status: STATUS.PASS,
          summary: 'the synthetic user is a standard user (not in Administrators)'
        }
      : {
          id: 'standard-user',
          status: STATUS.FAIL,
          summary: 'the synthetic user is an administrator'
        }
  )
  const primed = await primeProfile(HOSTILE_USER, process.env, WORK)
  if (!primed.ok) {
    parts.push({
      id: 'launch-as-user',
      status: STATUS.BLOCKED,
      summary: `the runner could not start a process as the synthetic user (${primed.type}:${primed.code})`
    })
    return {
      summary: 'could not start any process as the hostile-named user on this runner',
      parts,
      evidence: { stage: 'prime-profile' }
    }
  }
  const profile = primed.profile
  ensureUserDirs(profile)
  const profileName = path.win32.basename(profile)
  parts.push(
    isHostileName(profileName)
      ? {
          id: 'hostile-profile-path',
          status: STATUS.PASS,
          summary: 'the profile directory name contains a space and an ampersand'
        }
      : {
          id: 'hostile-profile-path',
          status: STATUS.FAIL,
          summary: 'the profile directory name lacks a space or an ampersand'
        }
  )

  mkdirSync(SHARE_DIR, { recursive: true })
  copyFileSync(setup, path.win32.join(SHARE_DIR, 'Setup.exe'))
  grantModify(SHARE_DIR, HOSTILE_USER)
  const installDir = path.win32.join(profile, 'AppData', 'Local', 'Programs', 'Metis')
  const env = buildUserEnv(process.env, HOSTILE_USER, profile)
  const install = await runAsUserAndWait({
    filePath: path.win32.join(SHARE_DIR, 'Setup.exe'),
    argumentLine: `/S /D=${installDir}`,
    userName: HOSTILE_USER,
    env,
    envDir: WORK,
    timeoutSeconds: 600
  })
  const exe = path.win32.join(installDir, 'Metis.exe')
  if (!install.ok) {
    parts.push({
      id: 'install-as-user',
      status: STATUS.BLOCKED,
      summary: `Setup could not be started as the user (${install.type}:${install.code})`
    })
    return {
      summary: 'the hostile-named user could not run Setup on this runner',
      parts,
      evidence: { stage: 'install' }
    }
  }
  parts.push(
    install.exitCode === 0 && existsSync(exe)
      ? {
          id: 'install-as-user',
          status: STATUS.PASS,
          summary: 'Setup /S ran as the standard user into its own profile and wrote Metis.exe'
        }
      : {
          id: 'install-as-user',
          status: STATUS.FAIL,
          summary: `Setup as the standard user exited ${String(install.exitCode)} (Metis.exe present: ${existsSync(exe)})`
        }
  )
  if (!existsSync(exe))
    return {
      summary: 'install as the hostile-named user did not produce Metis.exe',
      parts,
      evidence: {}
    }

  const userData = path.win32.join(profile, 'AppData', 'Local', 'MetisAcc', 'userdata')
  const run = await runLifecycle({
    executable: exe,
    installRoot: installDir,
    userData,
    runAs: { userName: HOSTILE_USER, profile, envDir: WORK },
    afterReady: async ({ port, mainPid }) => {
      const ranAsUser = processRunsAs(mainPid, HOSTILE_USER)
      const written = await evaluateInOverlay(
        port,
        async ([provider, key]) => {
          const result = await window.toto.setApiKey(provider, key)
          return Boolean(result && result.hasKeys && result.hasKeys[provider])
        },
        ['anthropic', DUMMY_CREDENTIAL]
      )
      return { ranAsSyntheticUser: ranAsUser, secretWritten: written }
    }
  })
  parts.push(
    lifecycleToPart(
      'launch-as-user',
      run,
      'ready, clean quit and no owned or stray process 5 s later, running as the standard user'
    )
  )
  if (run.observation.hook?.ok && run.observation.hook.ranAsSyntheticUser === false) {
    parts.push({
      id: 'process-owner',
      status: STATUS.FAIL,
      summary: 'the app process did not run as the synthetic user'
    })
  } else if (run.observation.hook?.ok) {
    parts.push({
      id: 'process-owner',
      status: STATUS.PASS,
      summary: 'Win32_Process GetOwner names the synthetic user for the app process'
    })
  }
  const encrypted = existsSync(userData)
    ? readdirSync(userData).filter((name) => /^(secret-key\.bin|key-[a-z0-9-]+\.bin|Local State)$/.test(name))
    : []
  writeState({
    hostileProfile: profile,
    hostileUserData: userData,
    hostileInstall: installDir,
    encryptedFiles: encrypted
  })
  const sim = await runOneDriveSimulation({
    lifecycle: runLifecycle,
    evaluateInMain,
    executable: exe,
    installRoot: installDir,
    userName: HOSTILE_USER,
    profile,
    envDir: WORK,
    userData: path.win32.join(profile, 'AppData', 'Local', 'MetisAcc', 'userdata-onedrive')
  })
  parts.push(sim.part)
  return {
    summary: 'standard user with a space and "&" in its name installed and ran the app from its own profile',
    parts,
    evidence: { lifecycle: run.evidence, encryptedFilesWritten: encrypted, onedriveSimulated: sim.evidence }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 5. dpapi-cross-user                                                                                         */
/* ---------------------------------------------------------------------------------------------------------- */

async function dpapiCrossUser() {
  const state = readState()
  const userData = state.hostileUserData
  const keyFiles = (state.encryptedFiles ?? []).filter((name) => name !== 'Local State')
  if (!userData || keyFiles.length === 0 || !(state.encryptedFiles ?? []).includes('Local State')) {
    return {
      status: STATUS.BLOCKED,
      summary:
        'no encrypted key file was written by the app on the synthetic profile (hostile-profile did not run or its IPC key write did not land); nothing to copy',
      evidence: { encryptedFiles: state.encryptedFiles ?? [] }
    }
  }
  createStandardUser(OTHER_USER)
  const primed = await primeProfile(OTHER_USER, process.env, WORK)
  if (!primed.ok) {
    return {
      status: STATUS.BLOCKED,
      summary: `the runner could not start a process as the second synthetic user (${primed.type}:${primed.code})`,
      evidence: {}
    }
  }
  ensureUserDirs(primed.profile)
  const copyDir = path.win32.join(primed.profile, 'AppData', 'Local', 'MetisAccCopy')
  mkdirSync(copyDir, { recursive: true })
  for (const name of ['Local State', ...keyFiles])
    copyFileSync(path.win32.join(userData, name), path.win32.join(copyDir, name))

  const bin = path.win32.join(SHARE_DIR, 'bin')
  mkdirSync(bin, { recursive: true })
  copyFileSync(process.execPath, path.win32.join(bin, 'node.exe'))
  copyFileSync(
    path.join(REPO, 'scripts', 'qa', 'windows-acceptance', 'dpapi-probe.mjs'),
    path.win32.join(bin, 'dpapi-probe.mjs')
  )
  grantModify(SHARE_DIR, HOSTILE_USER)
  grantModify(SHARE_DIR, OTHER_USER)

  const file = keyFiles.includes('key-anthropic.bin') ? 'key-anthropic.bin' : keyFiles[0]
  const probeAs = async (userName, profile, dir, outName) => {
    const out = path.win32.join(SHARE_DIR, outName)
    rmSync(out, { force: true })
    const ran = await runAsUserAndWait({
      filePath: path.win32.join(bin, 'node.exe'),
      argumentLine: `"${path.win32.join(bin, 'dpapi-probe.mjs')}" --dir "${dir}" --file ${file} --expect ${DUMMY_CREDENTIAL} --out "${out}"`,
      userName,
      env: buildUserEnv(process.env, userName, profile),
      envDir: WORK,
      timeoutSeconds: 180
    })
    if (!ran.ok || !existsSync(out)) return null
    try {
      return JSON.parse(readFileSync(out, 'utf8'))
    } catch {
      return null
    }
  }
  const owner = await probeAs(HOSTILE_USER, state.hostileProfile, userData, 'dpapi-owner.json')
  const other = await probeAs(OTHER_USER, primed.profile, copyDir, 'dpapi-other.json')
  const parts = dpapiParts({ owner, other, copiedFiles: keyFiles.length })
  return {
    summary: 'key files the app wrote for user A were copied to user B; DPAPI decides who can open them',
    parts,
    evidence: {
      copiedFileNames: keyFiles,
      owner: owner && {
        outcome: owner.outcome,
        code: owner.code,
        plaintextMatches: owner.plaintextMatches,
        fileIsV10: owner.fileIsV10
      },
      other: other && {
        outcome: other.outcome,
        code: other.code,
        dpapiRoundtrip: other.dpapiRoundtrip,
        fileIsV10: other.fileIsV10
      },
      scope:
        'DPAPI CurrentUser unwrap of the Chromium OSCrypt master key that safeStorage uses for key-*.bin, secret-key.bin and key-mcp-*.bin',
      notRun:
        'the app itself was not asked to decrypt the copied file as the other user: no QA seam invokes safeStorage.decryptString there'
    }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 3. long-paths                                                                                               */
/* ---------------------------------------------------------------------------------------------------------- */

const FS_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem'

function readLongPaths() {
  try {
    return parseLongPathsValue(
      execFileSync('reg', ['query', FS_KEY, '/v', 'LongPathsEnabled'], {
        encoding: 'utf8'
      })
    )
  } catch {
    return null
  }
}

function setLongPaths(value) {
  try {
    execFileSync('reg', ['add', FS_KEY, '/v', 'LongPathsEnabled', '/t', 'REG_DWORD', '/d', String(value), '/f'], {
      stdio: 'ignore'
    })
  } catch {
    /* read back decides */
  }
  return readLongPaths()
}

/** The app's startup-reason record (codes and path length only), consumed so the next launch starts clean. */
function takeStartupReason() {
  const file = path.join(os.tmpdir(), STARTUP_REASON_FILE)
  let reason = null
  try {
    reason = parseStartupReason(readFileSync(file, 'utf8'))
  } catch {
    /* none written */
  }
  rmSync(file, { force: true })
  return reason
}

async function experiment(app, userData, mode = 'isolated') {
  takeStartupReason()
  const profile = mode === 'production' ? productionUserDataDir(userData) : userData
  try {
    const run = await runLifecycle({ executable: app, installRoot: installRootOf(app), userData, mode })
    return longPathOutcome(profile, mode, run.verdict, run.evidence, takeStartupReason())
  } catch {
    return longPathOutcome(profile, mode, { result: 'error', failures: [] }, null, takeStartupReason())
  } finally {
    rmSync(userData.startsWith('\\\\?\\') ? userData : `\\\\?\\${userData}`, { recursive: true, force: true })
  }
}

async function longPaths() {
  const app = requireEnv('ACC_APP')
  const original = readLongPaths()
  const parts = []
  let manifest = null
  try {
    manifest = longPathAwareInManifest(readFileSync(app))
  } catch {
    /* unreadable: recorded as null */
  }
  const evidence = { original, exeManifestLongPathAware: manifest, modes: {} }
  try {
    for (const mode of [0, 1]) {
      const readback = setLongPaths(mode)
      const userData = deepPath(`C:\\acc-lp\\mode${mode}`, 290)
      takeStartupReason()
      const run =
        readback === mode
          ? await runLifecycle({
              executable: app,
              installRoot: installRootOf(app),
              userData
            })
          : { verdict: { result: 'blocked', failures: [] }, evidence: null }
      const startupReason = takeStartupReason()
      parts.push(
        longPathPart({
          mode,
          readback,
          pathLength: userData.length,
          launch: run.verdict
        })
      )
      evidence.modes[mode] = {
        readback,
        pathLength: userData.length,
        startupReason,
        lifecycle: run.evidence
      }
      rmSync(`\\\\?\\${userData}`, { recursive: true, force: true })
      // Ungraded control: a path just under MAX_PATH, so a failure above is attributable to the path length.
      if (readback === mode) {
        evidence.modes[mode].under260 = await experiment(app, deepPath(`C:\\acc-lp\\u${mode}`, 225))
      }
    }
    evidence.production = await experiment(app, deepPath('C:\\acc-lp\\prod', 280), 'production')
    parts.push(productionProfilePart(evidence.production))
  } finally {
    if (original !== null) setLongPaths(original)
  }
  return {
    summary: 'launch, quit and census with LongPathsEnabled 0 and 1 on a userData path over 260 characters',
    parts,
    evidence
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 4. defender                                                                                                 */
/* ---------------------------------------------------------------------------------------------------------- */

const ps = (script) => {
  try {
    return execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 900_000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    return ''
  }
}

/**
 * The NSIS Setup removes the previously registered install of the same app when it installs, wherever /D= points.
 * The defender check installs a second copy, which therefore deletes the build-install copy (ACC_APP) that
 * orphan-processes and tls-inspection launch afterwards. Put the shared install back, and say what happened.
 */
export function restoreSharedInstall(setup, app, deps = { exists: existsSync, install: installAsRunner }) {
  if (!app) return { restored: false, reason: 'ACC_APP not set' }
  if (deps.exists(app)) return { presentAfterDefenderInstall: true, restored: false }
  const installExit = deps.install(setup, installRootOf(app))
  return { presentAfterDefenderInstall: false, restored: deps.exists(app), installExit }
}

async function defender() {
  const setup = requireEnv('ACC_SETUP')
  const installDir = path.join(TEMP, 'defender-install')
  const before = parseDefenderStatus(ps(DEFENDER_STATUS_SCRIPT))
  if (before.available && !before.realTime) {
    ps('Set-MpPreference -DisableRealtimeMonitoring $false')
    await sleep(5000)
  }
  let after = parseDefenderStatus(ps(DEFENDER_STATUS_SCRIPT))
  const targets = [TEMP, installDir, process.cwd()]
  const covering0 = after.available ? exclusionsCovering(after.exclusionPaths, targets) : []
  for (const exclusion of covering0) ps(`Remove-MpPreference -ExclusionPath '${exclusion.replace(/'/g, "''")}'`)
  if (covering0.length > 0) after = parseDefenderStatus(ps(DEFENDER_STATUS_SCRIPT))
  const covering = after.available ? exclusionsCovering(after.exclusionPaths, targets) : []

  const since = new Date(Date.now() - 60_000).toISOString()
  rmSync(installDir, { recursive: true, force: true })
  const installExit = installAsRunner(setup, installDir)
  const exe = path.win32.join(installDir, 'Metis.exe')
  ps(`Start-MpScan -ScanType CustomScan -ScanPath '${installDir}'`)
  const threatText = ps(
    `@(Get-MpThreatDetection | Where-Object { $_.InitialDetectionTime -ge [datetime]'${since}' }).Count`
  ).trim()
  const threats = /^\d+$/.test(threatText) ? Number(threatText) : 0
  const launch = existsSync(exe)
    ? await runLifecycle({
        executable: exe,
        installRoot: installDir,
        userData: path.join(TEMP, 'defender-userdata')
      })
    : {
        verdict: { result: 'fail', failures: ['not_installed'] },
        evidence: null
      }
  const after2 = parseDefenderStatus(ps(DEFENDER_STATUS_SCRIPT))
  const restored = restoreSharedInstall(setup, process.env.ACC_APP)
  const parts = defenderParts({
    after: after2.available ? after2 : after,
    covering,
    installExit,
    threats,
    launch: launch.verdict
  })
  return {
    summary: 'Defender status recorded, then a fresh install, custom scan and launch ran with it active',
    parts,
    evidence: {
      beforeRealTime: before.available ? before.realTime : null,
      afterRealTime: after2.available ? after2.realTime : null,
      antivirus: after2.available ? after2.antivirus : null,
      tamperProtected: after2.available ? after2.tamper : null,
      engine: after2.available ? after2.engine : null,
      signatures: after2.available ? after2.signatures : null,
      exclusionsRemoved: covering0.length,
      exclusionsRemaining: covering.length,
      installExit,
      threatDetections: threats,
      lifecycle: launch.evidence,
      sharedInstall: restored
    }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 6. orphan-processes                                                                                         */
/* ---------------------------------------------------------------------------------------------------------- */

async function orphanProcesses() {
  const app = requireEnv('ACC_APP')
  const parts = []
  const quit = await runLifecycle({
    executable: app,
    installRoot: installRootOf(app),
    userData: path.join(TEMP, 'orphan-userdata')
  })
  parts.push(
    lifecycleToPart(
      'quit-census',
      quit,
      'after the product Quit, no owned process and no new node.exe, cmd.exe, Metis.exe or llama-server.exe was alive 5 s later'
    )
  )
  const hkDir = path.join(REPORT_DIR, 'hk-w')
  mkdirSync(hkDir, { recursive: true })
  const hk = spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-File',
      path.join(REPO, 'scripts', 'qa', 'hk-w.ps1'),
      '-App',
      app,
      '-OutDir',
      hkDir,
      '-Cycles',
      '2',
      '-PrewarmScript',
      path.join(REPO, 'scripts', 'qa', 'hk-w-prewarm.mjs')
    ],
    { timeout: 1_200_000, stdio: 'ignore' }
  )
  let hkSummary = null
  try {
    hkSummary = summarizeHkW(JSON.parse(readFileSync(path.join(hkDir, 'hk-w.json'), 'utf8')))
  } catch {
    /* reported below */
  }
  parts.push(
    hkSummary === null
      ? {
          id: 'hard-kill-census',
          status: STATUS.FAIL,
          summary: `HK-W wrote no result (exit ${String(hk.status)})`
        }
      : hkSummary.result === 'pass'
        ? {
            id: 'hard-kill-census',
            status: STATUS.PASS,
            summary: `HK-W: ${hkSummary.completedCycles} hard-kill cycle(s), ${hkSummary.cyclesWithSurvivors} with survivors`
          }
        : {
            id: 'hard-kill-census',
            status: STATUS.FAIL,
            summary: `HK-W failed: ${hkSummary.failures.join('; ')}`
          }
  )
  // The production stdio path against the harness's own test server: cancel mid-call, then a hard-killed host.
  const stdio = await runStdioCancel({ repo: REPO, work: WORK })
  parts.push(...stdio.parts)
  return {
    summary: 'quit and hard-kill censuses for orphaned node.exe, cmd.exe and Metis processes',
    parts,
    evidence: {
      quit: quit.evidence,
      hardKill: hkSummary && {
        result: hkSummary.result,
        completedCycles: hkSummary.completedCycles,
        cyclesWithDescendants: hkSummary.cyclesWithDescendants,
        cyclesWithSurvivors: hkSummary.cyclesWithSurvivors,
        survivorRoles: hkSummary.survivorRoles,
        observedRoles: hkSummary.observedRoles
      },
      stdio: stdio.evidence
    }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 7. writable-server-folder                                                                                   */
/* ---------------------------------------------------------------------------------------------------------- */

async function writableServerFolder() {
  mkdirSync(WORK, { recursive: true })
  const out = path.join(WORK, 'writable-folder-observations.json')
  rmSync(out, { force: true })
  // The PRODUCTION stdio launch gate and Windows ACL probe, run under vitest on real folders (live/ in this directory).
  const run = spawnSync(
    process.execPath,
    [
      path.join(REPO, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      '--config',
      path.join(REPO, 'scripts', 'qa', 'windows-acceptance', 'vitest.live.config.mjs')
    ],
    { cwd: REPO, env: { ...process.env, ACC_LIVE_OUT: out }, stdio: 'ignore', timeout: 480_000 }
  )
  let observations = null
  try {
    observations = JSON.parse(readFileSync(out, 'utf8'))
  } catch {
    /* reported as a FAIL part */
  }
  return {
    summary:
      'the production stdio launch gate and Windows ACL probe, run on real folders: an admin-only folder is admitted, a folder or executable a standard user can write to is refused',
    parts: writableFolderParts(observations),
    evidence: { vitestExit: run.status, observations }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* 8. tls-inspection                                                                                           */
/* ---------------------------------------------------------------------------------------------------------- */

function walkSources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkSources(full, out)
    else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full)
  }
  return out
}

function certIssuerIsMitm(port) {
  // Control: a CONNECT through the proxy must present a leaf the mitmproxy CA issued.
  return new Promise((resolve) => {
    import('node:http').then(async (http) => {
      const tls = await import('node:tls')
      const creq = http.request({
        host: '127.0.0.1',
        port,
        method: 'CONNECT',
        path: `${TLS_HOST}:443`
      })
      creq.on('connect', (_res, socket) => {
        const s = tls.connect({ socket, servername: TLS_HOST, rejectUnauthorized: false }, () => {
          const peer = s.getPeerCertificate()
          const issuer = JSON.stringify(peer?.issuer ?? {})
          s.destroy()
          resolve(/mitmproxy/i.test(issuer))
        })
        s.on('error', () => resolve(false))
      })
      creq.on('error', () => resolve(false))
      creq.setTimeout(20_000, () => {
        creq.destroy()
        resolve(false)
      })
      creq.end()
    })
  })
}

async function tlsInspection() {
  // The shipped build has no QA seam; the harness drives the QA-identity unpacked build when the workflow made one.
  const app = process.env.ACC_QA_APP || requireEnv('ACC_APP')
  const confdir = path.join(WORK, 'mitm')
  mkdirSync(confdir, { recursive: true })
  const log = path.join(WORK, 'mitm.log')
  const proxy = spawn(
    'python',
    [
      '-c',
      'from mitmproxy.tools.main import mitmdump; mitmdump()',
      '--listen-host',
      '127.0.0.1',
      '--listen-port',
      String(MITM_PORT),
      '--set',
      `confdir=${confdir}`
    ],
    {
      stdio: ['ignore', openLog(log), openLog(log)],
      detached: false,
      windowsHide: true
    }
  )
  proxy.on('error', () => {})
  writeState({ mitmPid: proxy.pid })
  const pem = path.join(confdir, 'mitmproxy-ca-cert.pem')
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline && !existsSync(pem)) await sleep(500)
  let caInstalled = false
  let thumbprint = null
  if (existsSync(pem)) {
    thumbprint = new X509Certificate(readFileSync(pem)).fingerprint.replace(/:/g, '').toLowerCase()
    try {
      execFileSync('certutil', ['-addstore', '-f', 'Root', pem], {
        stdio: 'ignore'
      })
      execFileSync('certutil', ['-store', 'Root', thumbprint], {
        stdio: 'ignore'
      })
      caInstalled = true
      writeState({ caThumbprint: thumbprint })
    } catch {
      caInstalled = false
    }
  }
  await sleep(2000)
  const interceptionActive = caInstalled ? await certIssuerIsMitm(MITM_PORT) : false

  let probe = null
  let run = null
  if (caInstalled && interceptionActive) {
    run = await runLifecycle({
      executable: app,
      installRoot: installRootOf(app),
      userData: path.join(TEMP, 'tls-userdata'),
      afterReady: async ({ inspectPort }) => {
        probe = await evaluateInMain(inspectPort, tlsProbeExpression({ proxyPort: MITM_PORT, host: TLS_HOST }), 90_000)
        return { probeReturned: true }
      }
    })
  }
  // Untrusted case: take the CA back out of the machine store (verified), relaunch so the app re-reads the OS store,
  // and read what the app itself reports for a request through the same interception proxy.
  let caRemoved = false
  let probeWithoutCa = null
  let runWithoutCa = null
  if (probe && thumbprint) {
    try {
      execFileSync('certutil', ['-delstore', 'Root', thumbprint], { stdio: 'ignore' })
    } catch {
      /* verified below */
    }
    try {
      execFileSync('certutil', ['-store', 'Root', thumbprint], { stdio: 'ignore' })
      caRemoved = false
    } catch {
      caRemoved = true
    }
    if (caRemoved) {
      runWithoutCa = await runLifecycle({
        executable: app,
        installRoot: installRootOf(app),
        userData: path.join(TEMP, 'tls-userdata-no-ca'),
        afterReady: async ({ inspectPort }) => {
          probeWithoutCa = await evaluateInMain(
            inspectPort,
            tlsAppProbeExpression({ proxyPort: MITM_PORT, host: TLS_HOST }),
            90_000
          )
          return { probeReturned: true }
        }
      })
    }
  }
  const sources = walkSources(path.join(REPO, 'src')).map((file) => readFileSync(file, 'utf8'))
  const parts = tlsParts({
    caInstalled,
    interceptionActive,
    probe,
    classificationCodePresent: tlsInspectionCodePresent(sources),
    caRemoved,
    probeWithoutCa
  })
  if (run)
    parts.push(
      lifecycleToPart(
        'app-lifecycle-through-proxy',
        run,
        'the app launched, quit and left no process while the CA was installed'
      )
    )
  return {
    summary: 'mitmproxy root CA in LocalMachine Root; Chromium and Node trust measured from the app main process',
    parts,
    evidence: {
      proxy: 'mitmproxy 11.1.3 on loopback',
      probe: tlsEvidence(probe, probeWithoutCa),
      lifecycle: run?.evidence ?? null,
      lifecycleWithoutCa: runWithoutCa?.evidence ?? null
    }
  }
}

function openLog(file) {
  // A numeric fd for spawn's stdio; the log never leaves the runner (it is not uploaded).
  return openSync(file, 'a')
}

/* ---------------------------------------------------------------------------------------------------------- */
/* cleanup, assemble, entry point                                                                              */
/* ---------------------------------------------------------------------------------------------------------- */

function cleanup() {
  const state = readState()
  if (state.mitmPid) {
    try {
      process.kill(state.mitmPid)
    } catch {
      /* gone */
    }
  }
  if (state.caThumbprint) {
    try {
      execFileSync('certutil', ['-delstore', 'Root', state.caThumbprint], {
        stdio: 'ignore'
      })
    } catch {
      /* best effort */
    }
  }
  removeUser(HOSTILE_USER)
  removeUser(OTHER_USER)
}

function assemble() {
  mkdirSync(REPORT_DIR, { recursive: true })
  const records = readRecords(REPORT_DIR)
  const facts = runnerFacts({
    env: process.env,
    osRelease: os.release(),
    osVersion: typeof os.version === 'function' ? os.version() : null,
    osArch: os.arch(),
    nodeVersion: process.version,
    ...osProductFacts()
  })
  const report = assembleReport({
    records,
    facts,
    installerSha256: process.env.ACC_SETUP_SHA256 ?? null
  })
  writeFileSync(path.join(REPORT_DIR, 'windows-acceptance.json'), `${JSON.stringify(report, null, 2)}\n`)
  const markdown = summaryMarkdown(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  console.log(markdown)
  return gateExitCode(report)
}

const BODIES = {
  'build-install': buildInstall,
  'hostile-profile': hostileProfile,
  'dpapi-cross-user': dpapiCrossUser,
  'long-paths': longPaths,
  defender,
  'orphan-processes': orphanProcesses,
  'writable-server-folder': writableServerFolder,
  'tls-inspection': tlsInspection
}

async function main(argv) {
  const [command] = argv
  if (command === 'generate-password') {
    const password = generatePassword()
    console.log(`::add-mask::${password}`)
    if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `ACC_PW=${password}\n`)
    return 0
  }
  if (command === 'assemble') return assemble()
  if (command === 'cleanup') {
    cleanup()
    return 0
  }
  if (CHECK_IDS.includes(command)) {
    await runCheck(command, REPORT_DIR, BODIES[command])
    return 0
  }
  console.error(`usage: checks.mjs <${[...CHECK_IDS, 'generate-password', 'assemble', 'cleanup'].join('|')}>`)
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    () => process.exit(1)
  )
}
