/**
 * Safety guards for the Metis desktop stress harness.
 *
 * These checks exist so a run on Tony's Mac can launch only the app under test.
 * They refuse reserved debug ports, a disk with under 6 GiB free, foreign PIDs,
 * forbidden trees, and commands that would sign in, grant OS permission prompts,
 * bypass Gatekeeper, read the keychain, or invoke ci_motion_profile.py.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

export const GIBIBYTE = 1024 ** 3
export const MIN_FREE_BYTES = 6 * GIBIBYTE
export const DEFAULT_PORT = 9461
export const ALLOWED_PORTS = Object.freeze([9461, 9462])
export const REFUSED_PORTS = Object.freeze([9334, 9341, 9342, 9351, 9352, 9353, 9354])

const ALLOWED_PORT_SET = new Set(ALLOWED_PORTS)
const REFUSED_PORT_SET = new Set(REFUSED_PORTS)

export function stressError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

export function assertDebugPort(port) {
  const value = typeof port === 'number' ? port : Number(String(port).trim())
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw stressError('STRESS_PORT_REFUSED', `debug port ${port} is not a valid TCP port`)
  }
  if (REFUSED_PORT_SET.has(value) || !ALLOWED_PORT_SET.has(value)) {
    const why = REFUSED_PORT_SET.has(value)
      ? `debug port ${value} is reserved for other Metis sessions and is refused`
      : `debug port ${value} is not allowed; use ${ALLOWED_PORTS.join(' or ')}`
    throw stressError('STRESS_PORT_REFUSED', why)
  }
  return value
}

export function resolvePort(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_PORT
  return assertDebugPort(value)
}

/**
 * POSIX `df -k` prints available space in 1024-byte blocks before the capacity
 * percentage. Mount points may contain spaces, so the percentage column is the anchor.
 */
export function parseDfAvailableBytes(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Filesystem\b/i.test(line))
  if (lines.length === 0) throw stressError('STRESS_DISK', 'df produced no data rows')
  const parts = lines[lines.length - 1].split(/\s+/)
  const capacityIndex = parts.findIndex((part) => /^\d+%$/.test(part))
  if (capacityIndex < 1) throw stressError('STRESS_DISK', 'df output has no capacity column')
  const availableKib = Number(parts[capacityIndex - 1])
  if (!Number.isSafeInteger(availableKib) || availableKib < 0) {
    throw stressError('STRESS_DISK', 'df available space is not a kibibyte count')
  }
  return availableKib * 1024
}

export function assertFreeBytes(freeBytes, minimum = MIN_FREE_BYTES) {
  if (!Number.isFinite(freeBytes) || freeBytes < minimum) {
    const seen = Number.isFinite(freeBytes) ? `${freeBytes} bytes` : String(freeBytes)
    throw stressError('STRESS_DISK', `need at least 6 GiB free before launch, saw ${seen}`)
  }
  return freeBytes
}

function childOf(path, root) {
  const foldedPath = path.toLowerCase()
  const foldedRoot = root.toLowerCase()
  if (foldedPath === foldedRoot) return ''
  if (!foldedPath.startsWith(foldedRoot + sep)) return null
  const rest = path.slice(foldedRoot.length).replace(/^[/\\]/, '')
  return rest.split(/[/\\]/)[0] || ''
}

function isMetisPrefix(name) {
  const folded = name.normalize('NFC').toLowerCase()
  return folded.startsWith('metis') || folded.startsWith('métis')
}

export function isForbiddenLaunchPath(target, home = homedir()) {
  const path = resolve(target)
  const folded = path.toLowerCase()
  if (folded === '/applications' || folded.startsWith('/applications/')) return '/Applications'
  const developerChild = childOf(path, join(home, 'Developer'))
  if (developerChild !== null && isMetisPrefix(developerChild)) return '~/Developer/Metis*'
  const devRoot = join(home, 'dev')
  const devFold = devRoot.toLowerCase()
  if (folded === devFold || folded.startsWith(devFold + sep)) return '~/dev/*'
  return null
}

export function assertSameCommand(expected, current) {
  if (!current || current.pid !== expected.pid || current.command !== expected.command) {
    throw stressError('STRESS_PID', `refuse to signal pid ${expected.pid}: it is no longer the process this harness launched`)
  }
  return current
}

export function assertLaunchPath(target, home = homedir()) {
  if (typeof target !== 'string' || target.trim() === '' || !isAbsolute(target)) {
    throw stressError('STRESS_PATH', 'the app path must be an absolute path')
  }
  const absolute = resolve(target)
  const candidates = [absolute]
  if (existsSync(absolute)) {
    try {
      candidates.push(realpathSync(absolute))
    } catch {
      // A path that disappears between exists and realpath is still judged by its absolute form.
    }
  }
  for (const candidate of candidates) {
    const reason = isForbiddenLaunchPath(candidate, home)
    if (reason) {
      throw stressError('STRESS_PATH', `refuse to launch ${candidate}: ${reason} is off limits`)
    }
  }
  return absolute
}

const PROFILE_SEQUENCES = [
  ['library', 'application support'],
  ['library', 'containers'],
  ['library', 'group containers'],
  ['library', 'keychains'],
  ['library', 'cloudstorage'],
  ['appdata', 'roaming'],
  ['appdata', 'local'],
  ['documents']
]

export function foldPath(target) {
  return resolve(target).normalize('NFC').replace(/\\/g, '/').toLowerCase()
}

function existingAncestor(target) {
  let current = resolve(target)
  const missing = []
  while (!existsSync(current)) {
    missing.push(basename(current))
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  let base = current
  try {
    if (existsSync(current)) base = realpathSync(current)
  } catch {
    base = current
  }
  return missing.reverse().reduce((dir, name) => join(dir, name), base)
}

export function pathHasProfileTree(target) {
  const parts = foldPath(existingAncestor(target)).split('/').filter(Boolean)
  return PROFILE_SEQUENCES.some((sequence) => {
    for (let index = 0; index <= parts.length - sequence.length; index += 1) {
      if (sequence.every((part, offset) => parts[index + offset] === part)) return true
    }
    return false
  })
}

export function isUnderPath(child, parent) {
  const foldedChild = foldPath(existingAncestor(child))
  const foldedParent = foldPath(existingAncestor(parent)).replace(/\/$/, '')
  return foldedChild === foldedParent || foldedChild.startsWith(`${foldedParent}/`)
}

/**
 * Isolation does not trust HOME or TMPDIR text. The path is realpath'd when it
 * exists, compared case-insensitively, and rejected when it lands in a profile
 * tree no matter which home the environment claims.
 */
export function assertIsolatedUserData(dir, tmpRoot) {
  const profile = existingAncestor(dir)
  const root = existingAncestor(tmpRoot)
  if (pathHasProfileTree(profile) || pathHasProfileTree(root)) {
    throw stressError('STRESS_PROFILE', `user-data-dir ${profile} points at a real profile tree`)
  }
  if (!isUnderPath(profile, root)) {
    throw stressError('STRESS_PROFILE', `user-data-dir ${profile} is outside the isolated temp root ${root}`)
  }
  return profile
}

let evidenceRoot = null

export function setEvidenceRoot(root) {
  evidenceRoot = root ? foldPath(root) : null
  return evidenceRoot
}

export function assertNoSymlinkAncestors(target) {
  let current = resolve(target)
  while (true) {
    if (evidenceRoot && foldPath(current) === evidenceRoot) break
    try {
      const stat = lstatSync(current)
      if (stat.isSymbolicLink()) throw stressError('STRESS_PATH', `refuse to follow symlink ${current}`)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
}

/**
 * Resolve --out once, including a macOS TMPDIR whose ancestor is a symlink
 * (`/var` -> `/private/var`). Symlinks at or below the resolved directory are
 * still refused. The directory is created without following a leaf symlink
 * and is lstat'd again after creation.
 */
export function prepareEvidenceDir(out) {
  const absolute = resolve(out)
  const parent = dirname(absolute)
  const leaf = basename(absolute)
  let realParent
  try {
    realParent = realpathSync(parent)
  } catch {
    throw stressError('STRESS_PATH', `--out parent ${parent} does not exist`)
  }
  if (lstatSync(realParent).isSymbolicLink()) {
    throw stressError('STRESS_PATH', `refuse to create --out under symlink ${realParent}`)
  }
  const resolved = join(realParent, leaf)
  try {
    const existing = lstatSync(resolved)
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw stressError('STRESS_PATH', `refuse to use ${resolved} as --out`)
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    mkdirSync(resolved)
  }
  const after = lstatSync(resolved)
  if (after.isSymbolicLink() || !after.isDirectory()) {
    throw stressError('STRESS_PATH', `out dir failed re-validation: ${resolved}`)
  }
  const confirmed = realpathSync(resolved)
  if (foldPath(confirmed) !== foldPath(resolved)) {
    throw stressError('STRESS_PATH', 'out dir changed during creation')
  }
  setEvidenceRoot(confirmed)
  return confirmed
}

export function assertOutAllow(dir, { tmpRoot, home }) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) {
    throw stressError('STRESS_PATH', '--out-allow must be an absolute path')
  }
  assertNoSymlinkAncestors(dir)
  let real
  try {
    real = realpathSync(dir)
  } catch {
    throw stressError('STRESS_PATH', '--out-allow must exist and must not be a symlink')
  }
  if (lstatSync(dir).isSymbolicLink()) {
    throw stressError('STRESS_PATH', `--out-allow ${dir} is a symlink`)
  }
  if (foldPath(real) === '/' || foldPath(real) === foldPath(home)) {
    throw stressError('STRESS_PATH', '--out-allow must be under the temp directory or the home directory, not the root or the home itself')
  }
  if (pathHasProfileTree(real) || isForbiddenLaunchPath(real, home)) {
    throw stressError('STRESS_PATH', `--out-allow ${real} is a forbidden tree`)
  }
  if (!isUnderPath(real, tmpRoot) && !isUnderPath(real, home)) {
    throw stressError('STRESS_PATH', '--out-allow must be under the temp directory or the home directory')
  }
  return real
}

export function assertEvidenceDir(out, { tmpRoot, allow = [] } = {}) {
  if (!out) return null
  const roots = [tmpRoot, ...allow].filter((root) => typeof root === 'string' && root.length > 0)
  if (!roots.some((root) => isUnderPath(out, root))) {
    throw stressError('STRESS_PATH', `--out ${resolve(out)} must be under the temp directory or an allowlisted directory`)
  }
  return resolve(out)
}

export function assertVolumesFree(paths, readFree) {
  for (const path of paths) assertFreeBytes(readFree(path))
  return true
}

export function assertPositivePid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw stressError('STRESS_PID', `refuse to signal pid ${pid}: only a launched positive pid is valid`)
  }
  return pid
}

export class OwnedSet {
  constructor() {
    this.pids = new Set()
    this.parents = new Map()
  }

  add(pid) {
    assertPositivePid(pid)
    this.pids.add(pid)
    return pid
  }

  noteChild(root, child) {
    assertPositivePid(root)
    assertPositivePid(child)
    if (!this.pids.has(root)) {
      throw stressError('STRESS_PID', `refuse to adopt child ${child}: root ${root} was not launched by this harness`)
    }
    if (child === root) throw stressError('STRESS_PID', `pid ${root} cannot be its own child`)
    this.pids.add(child)
    this.parents.set(child, root)
    return child
  }

  has(pid) {
    return this.pids.has(pid)
  }
}

export function assertSignalPid(pid, owned) {
  assertPositivePid(pid)
  if (!owned || typeof owned.has !== 'function' || !owned.has(pid)) {
    throw stressError('STRESS_PID', `refuse to signal pid ${pid}: this harness did not launch it`)
  }
  return pid
}

/**
 * Stop plan for one launched root. TERM, wait 10s, then KILL that pid.
 * Direct children recorded for that root may be KILL'd afterwards, and only those.
 * No pkill, killall, or process-group id (a negative pid) is ever produced.
 */
export function planStop(root, owned, childPids = []) {
  assertSignalPid(root, owned)
  const plan = [
    { pid: root, signal: 'SIGTERM', waitMs: 10_000 },
    { pid: root, signal: 'SIGKILL', waitMs: 0 }
  ]
  for (const child of childPids) {
    owned.noteChild(root, child)
    plan.push({ pid: child, signal: 'SIGKILL', waitMs: 0, onlyIfParent: root })
  }
  return plan
}

export function signalOwned(pid, signal, owned, kill) {
  assertSignalPid(pid, owned)
  if (signal !== 'SIGTERM' && signal !== 'SIGKILL') {
    throw stressError('STRESS_PID', `refuse signal ${signal}; only SIGTERM and SIGKILL are used`)
  }
  try {
    kill(pid, signal)
  } catch (error) {
    if (error?.code === 'ESRCH') return
    throw error
  }
}

const DENIED_BASENAMES = new Set([
  'pkill',
  'killall',
  'powermetrics',
  'spctl',
  'tccutil',
  'security',
  'osascript',
  'open'
])

export function assertArgvAllowed(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== 'string')) {
    throw stressError('STRESS_COMMAND', 'refuse to run an empty or non-string command')
  }
  const joined = argv.join(' ')
  if (joined.includes('ci_motion_profile.py')) {
    throw stressError('STRESS_COMMAND', 'refuse to invoke ci_motion_profile.py')
  }
  if (/quarantine|master-disable|find-generic-password|dump-keychain/i.test(joined)) {
    throw stressError('STRESS_COMMAND', 'refuse a Gatekeeper bypass or keychain read')
  }
  const executable = basename(argv[0])
  if (DENIED_BASENAMES.has(executable)) {
    throw stressError('STRESS_COMMAND', `refuse to run ${executable}`)
  }
  return argv
}

const ENV_ALLOW = /^(PATH|HOME|USER|LOGNAME|SHELL|TERM|LANG|LC_[A-Z0-9_]+|TMPDIR|TMP|TEMP|USERPROFILE|XDG_RUNTIME_DIR|DISPLAY|WAYLAND_DISPLAY)$/

export function scrubEnv(parent) {
  const env = {}
  for (const [key, value] of Object.entries(parent || {})) {
    if (typeof value !== 'string') continue
    if (!ENV_ALLOW.test(key)) continue
    if (key.startsWith('DYLD_') || key.startsWith('LD_') || key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS') continue
    env[key] = value
  }
  return env
}

export function scrubLogText(text) {
  return String(text)
    .replace(/bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/authorization\s*:\s*basic\s+\S+/gi, 'Authorization: Basic [redacted]')
    .replace(/^(cookie|set-cookie)\s*:\s*.+$/gim, '$1: [redacted]')
    .replace(/"(token|access_token|refresh_token)"\s*:\s*"(?:\\.|[^"\\])*"/gi, '"$1":"[redacted]"')
    .replace(/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted-jwt]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-aws-key]')
    .replace(/console\.error\s*\((?:[^)(]|\([^)]*\))*\)/g, 'console.error([redacted])')
    .replace(/(\[error\])[^\n]*/gi, '$1 [redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[redacted-secret]')
    .replace(/(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
}

export function isMetisAppCommand(command) {
  if (typeof command !== 'string' || command.length === 0) return false
  const text = command.normalize('NFC')
  if (text.includes('Métis')) return true
  if (text.includes('Metis.app/Contents/MacOS')) return true
  if (text.includes('Metis QA.app')) return true
  const executable = text.trim().split(/\s+/)[0] || ''
  let resolved = executable
  if (executable.startsWith('/') && existsSync(executable)) {
    try {
      resolved = realpathSync(executable).normalize('NFC')
    } catch {
      resolved = executable
    }
  }
  if (resolved.includes('Métis') || resolved.includes('Metis.app/Contents/MacOS')) return true
  const base = resolved.split(/[/\\]/).pop()
  return base === 'Metis' || base === 'Metis.exe' || base === 'Métis'
}

export function findOtherMetisInstances(psText, selfPids = new Set()) {
  const hits = []
  for (const line of String(psText).split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(.*)$/)
    if (!match) continue
    const pid = Number(match[1])
    if (selfPids.has(pid)) continue
    if (isMetisAppCommand(match[2])) hits.push({ pid, command: match[2] })
  }
  return hits
}

export function assertNoOtherMetisInstances(psText, selfPids) {
  const hits = findOtherMetisInstances(psText, selfPids)
  if (hits.length > 0) {
    throw stressError(
      'STRESS_INSTANCE',
      `another Metis instance is running (pid ${hits.map((hit) => hit.pid).join(', ')}); refuse to start`
    )
  }
  return hits
}

export function parsePsRssCpu(text) {
  const line = String(text)
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean)
  if (!line) return null
  const parts = line.split(/\s+/)
  if (parts.length < 2) return null
  const rssKb = Number(parts[0])
  const cpu = Number(parts[1])
  if (!Number.isFinite(rssKb) || !Number.isFinite(cpu) || rssKb < 0 || cpu < 0) return null
  return { rssBytes: rssKb * 1024, cpuPercent: cpu }
}

export function parseLsofRemoteEndpoints(text) {
  const endpoints = []
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.match(/->(\[[^\]]+\]|[^:\s]+):\d+/)
    if (match) endpoints.push(match[1].replace(/^\[|\]$/g, ''))
  }
  return endpoints
}

export function isLoopbackHost(host) {
  const bare = String(host || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (bare === '::1' || bare === 'localhost') return true
  if (bare.startsWith('::ffff:')) return isLoopbackHost(bare.slice('::ffff:'.length))
  const parts = bare.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d+$/.test(part) && Number(part) <= 255)
}

export function assertLoopbackOnly(text) {
  const remote = parseLsofRemoteEndpoints(text).filter((host) => !isLoopbackHost(host))
  if (remote.length > 0) {
    throw stressError('STRESS_NETWORK', `non-loopback connection aborted the case: ${remote.join(', ')}`)
  }
  return true
}

const BANNED_EVIDENCE = new Set([
  'cookies',
  'cookies-journal',
  'session storage',
  'local storage',
  'indexeddb',
  'login data',
  'network persistent state',
  'sessions',
  'session'
])

export function evidenceFileAllowed(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) return false
  const parts = relativePath.split(/[/\\]/).filter(Boolean)
  if (parts.some((part) => BANNED_EVIDENCE.has(part.toLowerCase()))) return false
  if (parts.some((part) => /\.(sqlite|sqlite3|db|ldb)$/i.test(part))) return false
  return true
}

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null
  const sorted = [...values].filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const rank = Math.ceil((p / 100) * sorted.length)
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]
}

export function isMonotonicClimb(values) {
  if (!Array.isArray(values) || values.length < 2) return false
  for (let index = 1; index < values.length; index += 1) {
    if (values[index] < values[index - 1]) return false
  }
  return values[values.length - 1] > values[0]
}

/**
 * Forge rule: a timeout is retried once. The second timeout is an infrastructure
 * error, not a product failure. Any other error is returned on the first attempt.
 */
export async function runWithForgeTimeout(start, { timeoutMs, attempts = 2 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw stressError('STRESS_TIMEOUT', 'a scenario timeout must be a positive number of milliseconds')
  }
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw stressError('STRESS_TIMEOUT', 'retry attempts must be a positive integer')
  }
  let last = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController()
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(stressError('STRESS_TIMEOUT', `timed out after ${timeoutMs}ms`))
      }, timeoutMs)
    })
    const work = Promise.resolve().then(() => start({ attempt, signal: controller.signal }))
    void work.catch(() => {})
    try {
      const result = await Promise.race([work, timeout])
      clearTimeout(timer)
      return { outcome: 'completed', attempt, result }
    } catch (error) {
      clearTimeout(timer)
      last = error
      const settled = await Promise.race([
        work.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('pending'), timeoutMs))
      ])
      if (settled === 'pending') {
        return {
          outcome: 'infra-error',
          attempt,
          error: stressError('STRESS_TIMEOUT', 'previous attempt still running; retry refused')
        }
      }
      if (error?.code !== 'STRESS_TIMEOUT') return { outcome: 'error', attempt, error }
      if (attempt === attempts) return { outcome: 'infra-error', attempt, error }
    }
  }
  return { outcome: 'infra-error', attempt: attempts, error: last }
}
