/**
 * SIMULATED OneDrive known-folder redirection for the hostile-profile check (WIN-UNBLOCK).
 *
 * A hosted VM has no OneDrive sync client, so this is NOT a real OneDrive profile and is always labelled SIMULATED.
 * What it does for real: in the synthetic user's own registry hive it redirects the Documents known folder
 * (User Shell Folders\Personal) to a "OneDrive - ..." folder inside the profile, gives the app process the OneDrive
 * variables a sync client sets, launches the installed app as that user, and asks the app's own main process where
 * Electron resolves "documents". PASS needs a clean lifecycle AND the redirected Documents path.
 *
 * Importing this module starts nothing.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { STATUS } from './lib.mjs'

export const SIM_FOLDER = 'OneDrive - Metis QA'
const SHELL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'
const HIVE = 'AccHostileHive'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Case-insensitive, separator-insensitive comparison of two Windows paths. */
export function samePath(a, b) {
  if (!a || !b) return false
  const norm = (p) =>
    path.win32
      .normalize(String(p ?? ''))
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  return norm(a) !== '' && norm(a) === norm(b)
}

/** The environment a OneDrive sync client gives its user's processes. */
export function oneDriveEnv(root) {
  return { OneDrive: root, OneDriveCommercial: root, OneDriveConsumer: root }
}

/** Redirects Documents in the user's (offline) hive. Throws a closed-word error. */
export async function redirectDocuments(profile, documents, exec = execFileSync, wait = sleep) {
  const hive = path.win32.join(profile, 'NTUSER.DAT')
  let loaded = false
  for (let attempt = 0; attempt < 12 && !loaded; attempt += 1) {
    try {
      exec('reg', ['load', `HKU\\${HIVE}`, hive], { stdio: 'ignore' })
      loaded = true
    } catch {
      await wait(5000)
    }
  }
  if (!loaded) throw new Error('hive-load')
  try {
    exec('reg', ['add', `HKU\\${HIVE}\\${SHELL_KEY}`, '/v', 'Personal', '/t', 'REG_EXPAND_SZ', '/d', documents, '/f'], {
      stdio: 'ignore'
    })
  } finally {
    // The handle on the hive may linger a moment after the add; retry the unload.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        exec('reg', ['unload', `HKU\\${HIVE}`], { stdio: 'ignore' })
        break
      } catch {
        await wait(2000)
      }
    }
  }
}

/** The part for the simulation. `run` is runLifecycle's result, `resolved` what the app's main process reported. */
export function simulationPart({ run, redirected, resolved }) {
  const id = 'onedrive-redirect-simulated'
  const base = 'SIMULATED (no OneDrive sync client on a hosted VM; not a real OneDrive profile): '
  if (run.verdict.result === 'blocked')
    return { id, status: STATUS.BLOCKED, summary: `${base}${run.verdict.blockedReason}` }
  if (run.verdict.result !== 'pass')
    return {
      id,
      status: STATUS.FAIL,
      summary: `${base}the app failed with Documents redirected: ${run.verdict.failures.join(', ')}`
    }
  if (!samePath(resolved?.documents, redirected))
    return {
      id,
      status: STATUS.FAIL,
      summary: `${base}the app ran but Electron did not resolve "documents" to the redirected folder`
    }
  return {
    id,
    status: STATUS.PASS,
    summary: `${base}with User Shell Folders Documents redirected to a "${SIM_FOLDER}" folder and the OneDrive variables set, the app launched as the standard user, resolved Documents to the redirected folder and quit cleanly`
  }
}

/** Runs the simulation. `lifecycle` is runLifecycle, `evaluateInMain` the inspector helper (both injected). */
export async function runOneDriveSimulation({
  lifecycle,
  evaluateInMain,
  executable,
  installRoot,
  userName,
  profile,
  envDir,
  userData
}) {
  const root = path.win32.join(profile, SIM_FOLDER)
  const documents = path.win32.join(root, 'Documents')
  try {
    mkdirSync(documents, { recursive: true })
    await redirectDocuments(profile, documents)
  } catch (error) {
    return {
      part: {
        id: 'onedrive-redirect-simulated',
        status: STATUS.BLOCKED,
        summary: `SIMULATED (not a real OneDrive profile): the registry redirection could not be applied (${error?.message ?? 'error'})`
      },
      evidence: { applied: false }
    }
  }
  const run = await lifecycle({
    executable,
    installRoot,
    userData,
    runAs: { userName, profile, envDir },
    extraEnv: oneDriveEnv(root),
    afterReady: async ({ inspectPort }) => {
      const reply = await evaluateInMain(
        inspectPort,
        `(async () => ({ documents: process.mainModule.require('electron').app.getPath('documents'), oneDriveEnv: Boolean(process.env.OneDrive) }))()`
      )
      return { resolved: reply }
    }
  })
  const resolved = run.observation.hook?.resolved
  return {
    part: simulationPart({ run, redirected: documents, resolved }),
    evidence: {
      applied: true,
      lifecycle: run.evidence,
      documentsMatchesRedirect: samePath(resolved?.documents, documents),
      oneDriveVariableSeenByApp: resolved?.oneDriveEnv ?? null
    }
  }
}
