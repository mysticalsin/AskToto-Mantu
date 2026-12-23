#!/usr/bin/env node
// F10: install the NSIS installer the way IT does (silent, current user), start the installed app on a throwaway
// profile, close it, uninstall silently and check what is left. It installs software, so it runs on a hosted runner only.
//
//   node scripts/qa/windows-install-check.mjs <Metis-Setup-x.y.z.exe>
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isHostedRunner, startApp, watchWindow } from './lib/windows-host.mjs'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function entries(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

/** The installed app, up to two folders below the programs folder (as deploy/intune/Detect.ps1 looks for it). */
export function findInstall(programs, depth = 2) {
  for (const entry of entries(programs)) {
    if (!entry.isDirectory()) continue
    const dir = join(programs, entry.name)
    const names = entries(dir).map((child) => child.name)
    const uninstaller = names.find((name) => /^Uninstall.*\.exe$/i.test(name))
    if (names.includes('Metis.exe') && uninstaller) {
      return { dir, exe: join(dir, 'Metis.exe'), uninstaller: join(dir, uninstaller) }
    }
    const nested = depth > 1 ? findInstall(dir, depth - 1) : null
    if (nested) return nested
  }
  return null
}

export function filesUnder(directory) {
  return entries(directory).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? filesUnder(path) : [path]
  })
}

/** The installer keeps user data on uninstall (electron-builder's deleteAppDataOnUninstall is off). */
export function lostUserData(sentinels) {
  return sentinels.filter((path) => !existsSync(path))
}

function regQuery(directory) {
  const reg = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  return spawnSync(reg, ['query', key, '/s', '/f', directory, '/d'], { stdio: 'ignore', timeout: 30_000 }).status
}

/** True while an uninstall entry points into the install folder. reg.exe exits 1 for no match. */
export function uninstallKeyPresent(directory, query = regQuery) {
  const status = query(directory)
  if (status === 0) return true
  if (status === 1) return false
  throw new Error(`the uninstall registry query failed (status ${status})`)
}

/** The %APPDATA% folders electron-builder's uninstaller removes when it is told to delete app data. */
export function userDataFolders(appData, installDir) {
  return [...new Set([basename(installDir), 'Métis', 'asktoto'])].map((name) => join(appData, name))
}

async function waitFor(check, timeoutMs) {
  const end = Date.now() + timeoutMs
  let value = check()
  while (!value && Date.now() < end) {
    await sleep(1000)
    value = check()
  }
  return value
}

function runSilently(exe, label) {
  const started = Date.now()
  const result = spawnSync(exe, ['/S'], { stdio: 'ignore', timeout: 600_000 })
  if (result.error) throw new Error(`${label} did not finish: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${label} exited with code ${result.status}`)
  return Math.round((Date.now() - started) / 1000)
}

async function launchInstalled(exe, profile) {
  const watch = await watchWindow(exe, 120)
  const app = startApp(exe, { profile })
  try {
    const { verdict } = await watch.result
    if (verdict !== 'healthy') throw new Error(`the installed app showed no product window (${verdict})`)
    await sleep(10_000)
    if (app.exited()) throw new Error('the installed app exited within 10 s of showing its window')
    return await app.stop({ politeMs: 10_000 })
  } catch (error) {
    await app.stop().catch(() => {})
    const log = join(profile, 'logs', 'main.log')
    if (existsSync(log)) console.error(readFileSync(log, 'utf8').split('\n').slice(-25).join('\n'))
    throw error
  } finally {
    watch.stop()
  }
}

async function main([installer], env = process.env) {
  if (process.platform !== 'win32' || !isHostedRunner(env)) {
    console.error('[windows-install] refused: it installs and uninstalls Metis, so it runs on a hosted Windows runner')
    return 2
  }
  if (!installer || !existsSync(installer)) {
    console.error('[windows-install] FAIL: no installer file was given')
    return 1
  }
  const programs = join(env.LOCALAPPDATA, 'Programs')
  const profile = mkdtempSync(join(tmpdir(), 'metis-installed-'))
  const sentinels = []
  const done = []
  const report = (line) => {
    done.push(line)
    console.log(`[windows-install] ${line}`)
  }
  let step = 'precondition'
  try {
    if (findInstall(programs)) throw new Error('Metis is already installed on this runner')
    step = 'silent install'
    report(`installed silently for the current user in ${runSilently(resolve(installer), 'the installer')} s`)
    const installed = await waitFor(() => findInstall(programs), 60_000)
    if (!installed) throw new Error(`no Metis.exe with an uninstaller under ${programs}`)
    step = 'start the installed app'
    const quit = await launchInstalled(installed.exe, profile)
    report('started, showed its window and stayed alive')
    report(
      quit === 'closed'
        ? 'quit: the app ended by itself when asked'
        : 'quit: the app had to be killed (no clean quit is proven)'
    )
    step = 'silent uninstall'
    if (!uninstallKeyPresent(installed.dir)) throw new Error('the install wrote no uninstall registry entry')
    for (const folder of userDataFolders(env.APPDATA, installed.dir)) {
      mkdirSync(folder, { recursive: true })
      const sentinel = join(folder, 'metis-ci-user-data.txt')
      writeFileSync(sentinel, 'user data')
      sentinels.push(sentinel)
    }
    runSilently(installed.uninstaller, 'the uninstaller')
    // NSIS copies its uninstaller aside and returns at once. Its last step, after any app-data removal, is deleting
    // the registry entry, so that is the end of the uninstall.
    const ended = await waitFor(() => !uninstallKeyPresent(installed.dir), 300_000)
    if (!ended) throw new Error('the uninstall registry entry is still there after 300 s')
    const left = filesUnder(installed.dir)
    if (left.length) throw new Error(`${left.length} program files are left, first: ${left.slice(0, 10).join(', ')}`)
    report('uninstalled silently; no program files are left')
    step = 'user data after uninstall'
    const lost = lostUserData(sentinels)
    if (lost.length) throw new Error(`the uninstall removed user data it should keep: ${lost.join(', ')}`)
    report('user data was kept')
    return 0
  } catch (error) {
    console.error(`[windows-install] FAIL at "${step}": ${error.message}`)
    done.push(`FAILED at ${step}: ${error.message}`)
    return 1
  } finally {
    for (const sentinel of sentinels) rmSync(sentinel, { force: true })
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `### Windows installer round trip\n\n- ${done.join('\n- ')}\n`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
}
