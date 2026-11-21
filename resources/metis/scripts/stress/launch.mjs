/**
 * Launch and stop only the app under test.
 * Packaged: Contents/MacOS/<name> inside the .app passed to --app.
 * Unpackaged: the electron binary from an electron-vite build, with the project as the app path.
 * `open`, pkill and killall are never used. A pid is signaled only while its command still matches
 * the command recorded at launch, so a recycled pid is left alone.
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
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
    '--use-fake-device-for-media-stream'
  ]
  if (wavPath) args.push(`--use-file-for-fake-audio-capture=${wavPath}`)
  if (argsApp) args.push(argsApp)
  assertArgvAllowed(['Metis', ...args])
  return args
}

export function buildChildEnv(parent, { userData, tmp }) {
  const env = scrubEnv(parent)
  env.ASKTOTO_USERDATA = userData
  env.TMPDIR = tmp
  env.TEMP = tmp
  env.TMP = tmp
  env.HOME = tmp
  env.USERPROFILE = tmp
  return env
}

export function createIsolatedProfile(tmpRoot = tmpdir(), prefix = 'metis-stress-') {
  const root = mkdtempSync(join(tmpRoot, prefix))
  assertIsolatedUserData(root, tmpRoot)
  const userData = join(root, 'user-data')
  const tmp = join(root, 'tmp')
  mkdirSync(userData, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  assertIsolatedUserData(userData, tmpRoot)
  return { root, userData, tmp, tmpRoot }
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

export async function stopLaunched(snapshot, owned, { kill, listChildren, lookup, sleep, isAlive }) {
  const children = listChildren(snapshot.pid)
  const expected = new Map([[snapshot.pid, snapshot.command]])
  for (const child of children) expected.set(child.pid, child.command)
  const plan = planStop(
    snapshot.pid,
    owned,
    children.map((child) => child.pid)
  )
  for (const step of plan) {
    const current = lookup(step.pid)
    if (!current) continue
    const recorded = expected.get(step.pid)
    if (!recorded) continue
    try {
      assertSameCommand({ pid: step.pid, command: recorded }, current)
    } catch (error) {
      if (step.pid === snapshot.pid) throw error
      continue
    }
    if (step.onlyIfParent) {
      const parent = lookup(step.onlyIfParent)
      if (!parent || parent.command !== snapshot.command) continue
    }
    if (step.signal === 'SIGKILL' && isAlive && !isAlive(step.pid)) continue
    signalOwned(step.pid, step.signal, owned, kill)
    if (step.waitMs) {
      const deadline = Date.now() + step.waitMs
      while (Date.now() < deadline) {
        if (isAlive && !isAlive(step.pid)) break
        await sleep(200)
      }
    }
  }
  return plan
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

export function sampleEndpoints(pid, exec = execFileSync) {
  assertArgvAllowed(['lsof', '-nP', '-i', '-p', String(pid)])
  try {
    const stdout = exec('lsof', ['-nP', '-i', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 })
    assertLoopbackOnly(stdout)
    return parseLsofRemoteEndpoints(stdout)
  } catch (error) {
    if (error?.code === 'STRESS_NETWORK') throw error
    return []
  }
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

export function startEnergySampler(pid, outFile) {
  const args = ['-l', '0', '-s', '5', '-pid', String(pid), '-stats', 'pid,cpu,mem,power']
  assertArgvAllowed(['top', ...args])
  const fd = openSync(outFile, 'w')
  return spawn('top', args, { stdio: ['ignore', fd, 'ignore'], detached: true })
}

export function toolText(command, args, exec = execFileSync) {
  assertArgvAllowed([command, ...args])
  try {
    return exec(command, args, { encoding: 'utf8', timeout: 60_000 })
  } catch (error) {
    return error.stdout || `not-run: ${error.message}\n`
  }
}
