#!/usr/bin/env node
// Silent per-machine MSI install, start the installed app, silent uninstall. Hosted Windows runner only.
//
//   node scripts/qa/windows-msi-install-check.mjs <Metis-x.y.z.msi>
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isHostedRunner, startApp, watchWindow } from './lib/windows-host.mjs'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const SUCCESS_CODES = new Set([0, 3010])
const GUID = /^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/

/** MSI Property.UpgradeCode, braces optional. */
export function parseUpgradeCode(text) {
  const line = String(text ?? '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .at(-1)
  const guid = (line ?? '').replace(/^\{|\}$/g, '')
  if (!GUID.test(guid)) throw new Error(`UpgradeCode is not a GUID: ${JSON.stringify(line ?? '')}`)
  return guid.toUpperCase()
}

/** Read UpgradeCode from a built MSI via WindowsInstaller. Hosted Windows only. */
export function readMsiUpgradeCode(msiPath, run = spawnSync) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    `$msi = ${JSON.stringify(msiPath)}`,
    '$installer = New-Object -ComObject WindowsInstaller.Installer',
    '$db = $installer.OpenDatabase($msi, 0)',
    '$view = $db.OpenView("SELECT Value FROM Property WHERE Property=\'UpgradeCode\'")',
    '$view.Execute()',
    '$rec = $view.Fetch()',
    'if (-not $rec) { throw "UpgradeCode property missing" }',
    'Write-Output $rec.StringData(1)'
  ].join('; ')
  const result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000
  })
  if (result.error) throw new Error(`could not read UpgradeCode: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`could not read UpgradeCode: ${(result.stderr || result.stdout || `exit ${result.status}`).trim()}`)
  }
  return parseUpgradeCode(result.stdout)
}

function entries(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

/** The per-machine app, up to two folders below Program Files (same shape as deploy/intune/Detect.ps1). */
export function findMsiInstall(programFiles, depth = 2) {
  for (const entry of entries(programFiles)) {
    if (!entry.isDirectory()) continue
    const dir = join(programFiles, entry.name)
    if (existsSync(join(dir, 'Metis.exe'))) return { dir, exe: join(dir, 'Metis.exe') }
    const nested = depth > 1 ? findMsiInstall(dir, depth - 1) : null
    if (nested) return nested
  }
  return null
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

function msiexec() {
  return win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe')
}

function runMsiexec(args, label) {
  const started = Date.now()
  const result = spawnSync(msiexec(), args, { stdio: 'ignore', timeout: 600_000 })
  if (result.error) throw new Error(`${label} did not finish: ${result.error.message}`)
  if (!SUCCESS_CODES.has(result.status ?? -1)) throw new Error(`${label} exited with code ${result.status}`)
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
    console.error('[windows-msi] refused: it installs and uninstalls Metis, so it runs on a hosted Windows runner')
    return 2
  }
  if (!installer || !existsSync(installer) || !/\.msi$/i.test(installer)) {
    console.error('[windows-msi] FAIL: no .msi file was given')
    return 1
  }
  const programFiles = env.ProgramFiles || 'C:\\Program Files'
  const profile = mkdtempSync(join(tmpdir(), 'metis-msi-'))
  const done = []
  const report = (line) => {
    done.push(line)
    console.log(`[windows-msi] ${line}`)
  }
  let step = 'precondition'
  try {
    if (findMsiInstall(programFiles)) throw new Error('Metis is already installed under Program Files')
    step = 'read UpgradeCode'
    const msi = resolve(installer)
    const upgradeCode = readMsiUpgradeCode(msi)
    report(`UpgradeCode ${upgradeCode}`)
    step = 'silent install'
    report(`installed silently per-machine in ${runMsiexec(['/i', msi, '/qn', '/norestart'], 'msiexec /i')} s`)
    const installed = await waitFor(() => findMsiInstall(programFiles), 60_000)
    if (!installed) throw new Error(`no Metis.exe under ${programFiles}`)
    step = 'start the installed app'
    const quit = await launchInstalled(installed.exe, profile)
    report('started, showed its window and stayed alive')
    report(
      quit === 'closed'
        ? 'quit: the app ended by itself when asked'
        : 'quit: the app had to be killed (no clean quit is proven)'
    )
    step = 'silent uninstall'
    report(`uninstalled silently in ${runMsiexec(['/x', msi, '/qn', '/norestart'], 'msiexec /x')} s`)
    const gone = await waitFor(() => !existsSync(installed.exe), 300_000)
    if (!gone) throw new Error(`${installed.exe} is still present after 300 s`)
    report(`uninstalled silently; ${basename(installed.exe)} is gone`)
    return 0
  } catch (error) {
    console.error(`[windows-msi] FAIL at "${step}": ${error.message}`)
    done.push(`FAILED at ${step}: ${error.message}`)
    return 1
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `### Windows MSI round trip\n\n- ${done.join('\n- ')}\n`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
}
