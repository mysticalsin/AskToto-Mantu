/**
 * Launch and stop only the app under test.
 * Packaged: Contents/MacOS/<name> inside the .app passed to --app.
 * Unpackaged: the electron binary from an electron-vite build, with the project as the app path.
 * `open`, pkill and killall are never used. A pid is signaled only while its command still matches
 * the command recorded at launch, so a recycled pid is left alone.
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import {
  assertArgvAllowed,
  assertIsolatedUserData,
  assertLaunchPath,
  assertLoopbackOnly,
  assertSameCommand,
  evidenceFileAllowed,
  parseDfAvailableBytes,
  parseLsofRemoteEndpoints,
  parsePsRssCpu,
  planStop,
  scrubEnv,
  signalOwned,
  stressError
} from './guards.mjs'

export function electronExecutable(root, platform) {
  if (platform === 'darwin') {
    return join(root, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  }
  if (platform === 'win32') return join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
  return join(root, 'node_modules', 'electron', 'dist', 'electron')
}

export function packagedExecutable(appPath) {
  const app = appPath.endsWith('.app') ? appPath : appPath.replace(/(\.app)(\/.*)?$/, '$1')
  return join(app, 'Contents', 'MacOS', basename(app, '.app'))
}

export function resolveTarget({ app, unpacked, repoRoot, home, platform }) {
  if (app && unpacked) throw stressError('STRESS_PATH', 'pass only one of --app or --unpacked')
  if (!app && !unpacked) throw stressError('STRESS_PATH', 'pass --app <Metis.app> or --unpacked <project>')
  if (app) {
    const appPath = assertLaunchPath(app, home)
    const command = packagedExecutable(appPath)
    assertLaunchPath(command, home)
    return { kind: 'app', appPath, command, argsApp: null, cwd: appPath }
  }
  const root = assertLaunchPath(unpacked === true ? repoRoot : unpacked, home)
  const command = electronExecutable(root, platform)
  assertLaunchPath(command, home)
  return {
    kind: 'unpacked',
    appPath: root,
    command,
    argsApp: root,
    cwd: root,
    main: join(root, 'out', 'main', 'index.js')
  }
}

export function launchArgs({ userData, port, wavPath, argsApp }) {
  const args = [
    `--user-data-dir=${userData}`,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    '--use-fake-device-for-media-stream',
    '--use-mock-keychain',
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'
  ]
  if (wavPath) args.push(`--use-file-for-fake-audio-capture=${wavPath}`)
  if (argsApp) args.push(argsApp)
  assertArgvAllowed(['Metis', ...args])
  return args
}

export const MIN_APP_VERSION = '7.1.0'

/** Commits that contain the keystore fix. The live gate accepts these when the bundle version is older. */
export const KEYSTORE_FIX_COMMITS = Object.freeze([])

export function versionAtLeast(version, minimum = MIN_APP_VERSION) {
  const parts = (value) => String(value || '').split('.').map((part) => {
    const match = String(part).match(/\d+/)
    return match ? Number(match[0]) : 0
  })
  const left = parts(version)
  const right = parts(minimum)
  const width = Math.max(left.length, right.length, 3)
  for (let index = 0; index < width; index += 1) {
    const a = left[index] || 0
    const b = right[index] || 0
    if (a > b) return true
    if (a < b) return false
  }
  return true
}

export function assertKeystoreReady({ version, commit, override = false, allow = KEYSTORE_FIX_COMMITS } = {}) {
  if (override === true) return { ok: true, via: 'override', override: true }
  if (commit && allow.includes(commit)) return { ok: true, via: 'allowlist', override: false }
  if (version && versionAtLeast(version)) return { ok: true, via: 'version', override: false }
  throw stressError(
    'STRESS_HOST',
    `refuse live run: app ${version || 'unknown'} is older than ${MIN_APP_VERSION} and --app-commit is not on the keystore-fix allowlist`
  )
}

export function installSecurityStub(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const stub = join(dir, 'security')
  writeFileSync(stub, '#!/bin/sh\nprintf "%s\\n" "stress-harness refused security" >&2\nexit 44\n', { mode: 0o700 })
  chmodSync(stub, 0o700)
  return stub
}

export function buildChildEnv(parent, { userData, tmp }) {
  const env = scrubEnv(parent)
  const stubDir = join(tmp, 'bin')
  installSecurityStub(stubDir)
  const parentPath = env.PATH || ''
  env.PATH = parentPath ? `${stubDir}${delimiter}${parentPath}` : stubDir
  env.ASKTOTO_USERDATA = userData
  env.TMPDIR = tmp
  env.TEMP = tmp
  env.TMP = tmp
  env.HOME = tmp
  env.USERPROFILE = tmp
  env.ASKTOTO_LOCAL_KEYSTORE = '1'
  return env
}

export function createIsolatedProfile(tmpRoot = tmpdir(), prefix = 'metis-stress-') {
  const base = assertIsolatedUserData(tmpRoot, tmpRoot)
  const root = mkdtempSync(join(base, prefix))
  try {
    assertIsolatedUserData(root, base)
    const userData = join(root, 'user-data')
    const tmp = join(root, 'tmp')
    mkdirSync(userData, { recursive: true })
    mkdirSync(tmp, { recursive: true })
    assertIsolatedUserData(userData, base)
    return { root, userData, tmp, tmpRoot: base }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

export function deleteIsolatedProfile(profile) {
  const root = resolve(profile.root)
  const tmpRoot = resolve(profile.tmpRoot || resolve(root, '..'))
  assertIsolatedUserData(root, tmpRoot)
  if (root === tmpRoot) throw stressError('STRESS_PROFILE', 'refuse to delete the temp root itself')
  rmSync(root, { recursive: true, force: true })
}

export function readFreeBytes(path, exec = execFileSync) {
  assertArgvAllowed(['df', '-k', path])
  const stdout = exec('df', ['-k', path], { encoding: 'utf8', timeout: 10_000 })
  return parseDfAvailableBytes(stdout)
}

export function hashFile(path) {
  if (!path || !existsSync(path)) return null
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function lookupProcess(pid, exec = execFileSync) {
  try {
    const stdout = exec('ps', ['-p', String(pid), '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5_000 })
    const line = String(stdout)
      .trim()
      .split(/\r?\n/)
      .find(Boolean)
    if (!line) return null
    const match = line.match(/^(\d+)\s+(.*)$/)
    if (!match) return null
    return { pid: Number(match[1]), command: match[2] }
  } catch {
    return null
  }
}

export function directChildren(root, exec = execFileSync) {
  try {
    const stdout = exec('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 5_000 })
    const children = []
    for (const line of String(stdout).split(/\r?\n/)) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
      if (match && Number(match[2]) === root) children.push({ pid: Number(match[1]), command: match[3] })
    }
    return children
  } catch {
    return []
  }
}

export async function stopLaunched(snapshot, owned, deps) {
  const listed = deps.listChildren?.(snapshot.pid) || []
  const tracked = [...(deps.trackedChildren || []), ...listed]
  for (const child of tracked) {
    if (!owned.has(child.pid)) owned.noteChild(snapshot.pid, child.pid)
  }
  const signals = signalsForStop({
    snapshot,
    lookup: deps.lookup,
    trackedChildren: tracked,
    handleAlive: deps.handleAlive?.() === true
  })
  for (const step of signals) {
    if (step.signal === 'SIGKILL' && step.pid === snapshot.pid && deps.handleAlive && !deps.handleAlive() && !deps.lookup(snapshot.pid)) {
      continue
    }
    signalOwned(step.pid, step.signal, owned, deps.kill)
    if (step.waitMs) {
      const deadline = Date.now() + step.waitMs
      while (Date.now() < deadline) {
        if (deps.handleAlive && !deps.handleAlive()) break
        await deps.sleep(200)
      }
    }
  }
  return signals
}

export function sampleProcess(pid, exec = execFileSync) {
  assertArgvAllowed(['ps', '-o', 'rss=,%cpu=', '-p', String(pid)])
  try {
    const stdout = exec('ps', ['-o', 'rss=,%cpu=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 })
    return parsePsRssCpu(stdout)
  } catch {
    return null
  }
}

export function sampleHandleCount(pid, exec = execFileSync) {
  assertArgvAllowed(['lsof', '-p', String(pid)])
  try {
    const stdout = exec('lsof', ['-p', String(pid)], { encoding: 'utf8', timeout: 5_000 })
    const lines = String(stdout)
      .split(/\r?\n/)
      .filter((line) => line.trim())
    return lines.length > 1 ? lines.length - 1 : lines.length
  } catch {
    return null
  }
}

export function parseTopSample(text, pid) {
  const rows = []
  for (const line of String(text).split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (Number(parts[0]) !== pid || parts.length < 4) continue
    const cpuPercent = Number(parts[1])
    const energyImpact = Number(parts[3])
    if (Number.isFinite(cpuPercent) && Number.isFinite(energyImpact)) rows.push({ cpuPercent, energyImpact })
  }
  return rows
}

export function lsofNetworkArgs(pid) {
  return ['-a', '-nP', '-i', '-p', String(pid)]
}

export function lsofListenArgs(port) {
  return ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN']
}

export function lsofLinesForPid(text, pid) {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => Number(line.trim().split(/\s+/)[1]) === pid)
    .join('\n')
}

export function parseListenPids(text) {
  const pids = []
  for (const line of String(text).split(/\r?\n/)) {
    if (!/\(LISTEN\)/.test(line)) continue
    const pid = Number(line.trim().split(/\s+/)[1])
    if (Number.isInteger(pid) && pid > 0) pids.push(pid)
  }
  return pids
}

export function sampleOwnedEndpoints(pids, exec = execFileSync) {
  const endpoints = []
  for (const pid of pids) endpoints.push(...sampleEndpoints(pid, exec))
  return endpoints
}

export function sampleOwnedHandles(pids, exec = execFileSync) {
  let total = 0
  let seen = false
  for (const pid of pids) {
    const count = sampleHandleCount(pid, exec)
    if (count == null) continue
    seen = true
    total += count
  }
  return seen ? total : null
}

export function sampleEndpoints(pid, exec = execFileSync) {
  const args = lsofNetworkArgs(pid)
  assertArgvAllowed(['lsof', ...args])
  let stdout = ''
  try {
    stdout = exec('lsof', args, { encoding: 'utf8', timeout: 5_000 })
  } catch (error) {
    if (error?.code === 'STRESS_NETWORK') throw error
    const stdout = `${error?.stdout || ''}`
    if (error?.status === 1 && stdout.trim() === '') return []
    const failure = stressError('STRESS_SAMPLE', `lsof failed for pid ${pid}`)
    failure.cause = error
    throw failure
  }
  const owned = lsofLinesForPid(stdout, pid)
  assertLoopbackOnly(owned)
  return parseLsofRemoteEndpoints(owned)
}

export function sumRss(root, rows) {
  const main = rows.find((row) => row.pid === root)
  const helpers = rows.filter((row) => row.ppid === root)
  const helperRssBytes = helpers.reduce((sum, row) => sum + (row.rssBytes || 0), 0)
  return { rssBytes: (main?.rssBytes || 0) + helperRssBytes, helperRssBytes }
}

export function alignEnergy(samples, rows) {
  const usable = (rows || []).slice(1)
  return (samples || []).map((sample) => {
    const when = Number.isFinite(sample.atEpochMs) ? sample.atEpochMs : sample.tMs
    const bucket = []
    let nearest = null
    for (const row of usable) {
      const delta = Math.abs((row.atMs || 0) - (when || 0))
      if (delta <= 1000) bucket.push(row)
      if (!nearest || delta < nearest.delta) nearest = { row, delta }
    }
    const chosen = bucket.length ? bucket : nearest ? [nearest.row] : []
    if (!chosen.length) return sample
    return {
      ...sample,
      cpuPercent: chosen.reduce((sum, row) => sum + (row.cpuPercent || 0), 0),
      energyImpact: chosen.reduce((sum, row) => sum + (row.energyImpact || 0), 0)
    }
  })
}

export function signalsForStop({ snapshot, lookup, trackedChildren = [], handleAlive = false }) {
  const rootNow = lookup(snapshot.pid)
  if (rootNow && rootNow.command && snapshot.command && rootNow.command !== snapshot.command && !rootNow.command.startsWith(snapshot.command)) {
    throw stressError('STRESS_PID', `pid ${snapshot.pid} is no longer the process this harness launched`)
  }
  const signals = []
  if (rootNow || snapshot.fromHandle || handleAlive) {
    signals.push({ pid: snapshot.pid, signal: 'SIGTERM', waitMs: 10_000 })
    signals.push({ pid: snapshot.pid, signal: 'SIGKILL', waitMs: 0 })
  }
  for (const child of trackedChildren) {
    const now = lookup(child.pid)
    if (now && now.command === child.command) signals.push({ pid: child.pid, signal: 'SIGKILL', waitMs: 0, tracked: true })
  }
  return signals
}

export function canDeleteProfile({ handleAlive, stopError }) {
  if (handleAlive) return false
  if (stopError) return false
  return true
}

let activeSamplerPid = null

export function energySamplerPid() {
  return activeSamplerPid
}

export function startEnergySampler(pidOrPids, outFile, spawnImpl = spawn) {
  const pids = (Array.isArray(pidOrPids) ? pidOrPids : [pidOrPids]).map((pid) => Number(pid)).filter((pid) => pid > 0)
  if (pids.length === 0) throw stressError('STRESS_PID', 'energy sampler needs a pid')
  if (activeSamplerPid) throw stressError('STRESS_PID', `energy sampler pid ${activeSamplerPid} is still running`)
  const fd = openSync(outFile, 'a')
  const rows = []
  const children = []
  const attach = (child, pid) => {
    let pending = ''
    child.stdout?.on('data', (chunk) => {
      pending += chunk.toString()
      const lines = pending.split('\n')
      pending = lines.pop() || ''
      for (const line of lines) {
        const parsed = parseTopSample(`${line}\n`, pid)
        const atMs = Date.now()
        for (const row of parsed) rows.push({ ...row, atMs, pid })
        try {
          writeSync(fd, `${atMs} ${pid} ${line}\n`)
        } catch {
          // The evidence file is best-effort. The in-memory rows keep the wall clock.
        }
      }
    })
  }
  try {
    for (const pid of pids) {
      const args = ['-l', '0', '-s', '5', '-pid', String(pid), '-stats', 'pid,cpu,mem,power']
      assertArgvAllowed(['top', ...args])
      const child = spawnImpl('top', args, { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
      if (!child?.pid) throw stressError('STRESS_PID', 'energy sampler did not return a pid')
      children.push(child)
      attach(child, pid)
    }
  } catch (error) {
    try { closeSync(fd) } catch { /* already closed */ }
    throw error
  }
  const primary = children[0]
  primary.rows = rows
  primary.pids = pids
  primary.children = children
  primary.fd = fd
  activeSamplerPid = primary.pid
  return primary
}

export function stopEnergySampler(sampler, { owned, lookup, kill } = {}) {
  try {
    const targets = sampler?.children?.length ? sampler.children : sampler ? [sampler] : []
    for (const child of targets) {
      if (!child?.pid || !owned?.has(child.pid)) continue
      const current = lookup?.(child.pid)
      const executable = current?.command?.split(/\s+/)[0]?.split('/').pop()
      if (!current || executable === 'top') signalOwned(child.pid, 'SIGKILL', owned, kill)
    }
  } finally {
    if (sampler?.fd != null) {
      try { closeSync(sampler.fd) } catch { /* already closed */ }
    }
    if (!sampler || sampler.pid === activeSamplerPid || sampler?.children?.some((child) => child.pid === activeSamplerPid)) {
      activeSamplerPid = null
    }
  }
}

export function hashTree(root) {
  if (!root || !existsSync(root)) return null
  const files = []
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const relative = prefix ? `${prefix}/${name}` : name
      const info = lstatSync(path)
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) walk(path, relative)
      else files.push(relative)
    }
  }
  walk(root, '')
  const hash = createHash('sha256')
  for (const relative of files) {
    hash.update(relative)
    hash.update('\0')
    hash.update(readFileSync(join(root, relative)))
    hash.update('\n')
  }
  return hash.digest('hex')
}

export function hashUnpacked(appPath) {
  const outHash = hashTree(join(appPath, 'out'))
  const pkg = hashFile(join(appPath, 'package.json'))
  if (!outHash && !pkg) return null
  return createHash('sha256').update(`${outHash || ''}\n${pkg || ''}`).digest('hex')
}

export function readAppVersion(appPath) {
  const plist = join(appPath || '', 'Contents', 'Info.plist')
  if (!existsSync(plist)) return null
  const text = readFileSync(plist, 'utf8')
  const match = text.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/)
  return match ? match[1] : null
}

function assertBackupOutside(outDir, backupDir) {
  const out = resolve(outDir)
  const backup = resolve(backupDir)
  const rel = relative(out, backup)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
    throw stressError('STRESS_PATH', `logs backup ${backup} must stay outside ${out}`)
  }
}

function copyTreePrivate(source, dest) {
  mkdirSync(dest, { recursive: true, mode: 0o700 })
  chmodSync(dest, 0o700)
  for (const name of readdirSync(source)) {
    const from = join(source, name)
    const info = lstatSync(from)
    if (info.isSymbolicLink()) continue
    const to = join(dest, name)
    if (info.isDirectory()) copyTreePrivate(from, to)
    else {
      writeFileSync(to, readFileSync(from), { mode: 0o600 })
      chmodSync(to, 0o600)
    }
  }
}

export function copyLogsSnapshot(home, outDir, { backupDir = null } = {}) {
  const source = join(home, 'Library', 'Logs', 'asktoto')
  const destDir = join(outDir, 'before-run')
  mkdirSync(destDir, { recursive: true })
  const manifest = { present: false, deleted: false, files: [] }
  if (backupDir) assertBackupOutside(outDir, backupDir)
  if (!existsSync(source)) {
    writeSyncSafe(join(destDir, 'asktoto-logs-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    return manifest
  }
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const relName = prefix ? `${prefix}/${name}` : name
      const info = lstatSync(path)
      if (info.isSymbolicLink()) {
        manifest.files.push({ name: relName, symlink: true, size: info.size, mtimeMs: info.mtimeMs, sha256: null })
        continue
      }
      if (info.isDirectory()) {
        walk(path, relName)
        continue
      }
      manifest.files.push({
        name: relName,
        size: info.size,
        mtimeMs: info.mtimeMs,
        sha256: createHash('sha256').update(readFileSync(path)).digest('hex')
      })
    }
  }
  walk(source, '')
  manifest.present = true
  if (backupDir) copyTreePrivate(source, backupDir)
  writeSyncSafe(join(destDir, 'asktoto-logs-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return backupDir ? { ...manifest, backup: backupDir } : manifest
}

function writeSyncSafe(path, text) {
  const fd = openSync(path, 'w')
  try { writeSync(fd, text) } finally { closeSync(fd) }
}

export function readLogExcerpt(profile, maxBytes = 64 * 1024) {
  const logs = join(profile.userData, 'logs')
  if (!existsSync(logs)) return 'no app log directory\n'
  const chunks = []
  for (const name of readdirSync(logs)) {
    const relative = `logs/${name}`
    if (!evidenceFileAllowed(relative) || !name.endsWith('.log')) continue
    const text = readFileSync(join(logs, name), 'utf8')
    chunks.push(`# ${name}\n${text.slice(-maxBytes)}`)
  }
  return chunks.join('\n') || 'no plain log files\n'
}

export function spawnApp({ command, args, env, cwd }) {
  assertArgvAllowed([command, ...args])
  return spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

export function toolText(command, args, exec = execFileSync) {
  assertArgvAllowed([command, ...args])
  try {
    return exec(command, args, { encoding: 'utf8', timeout: 60_000 })
  } catch (error) {
    return error.stdout || `not-run: ${error.message}\n`
  }
}
