/**
 * Local Windows users for the acceptance workflow: create a standard (non-admin) user with an in-run password,
 * resolve its profile, build the environment a process started as that user needs, and start processes as it
 * through launch-as-user.ps1. The password lives only in $env:ACC_PW and is never printed or written.
 *
 * Importing this module starts no process.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const HOSTILE_USER = 'Metis Q&A User'
export const OTHER_USER = 'MetisQAUserB'
export const SHARE_DIR = 'C:\\acc-share'

const LAUNCHER = fileURLToPath(new URL('./launch-as-user.ps1', import.meta.url))

export function powershellPath(env = process.env) {
  return path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** True iff the name has a space and an ampersand: the "hostile" shape the owner's checklist asks for. */
export function isHostileName(name) {
  return /\s/.test(name) && name.includes('&')
}

/** Environment keys that must never be handed to a process started as another user. */
const SECRET_KEY = /(PASSWORD|TOKEN|SECRET|CREDENTIAL|_API_KEY|^ACC_PW$)/i

/**
 * The environment block for a process started as `userName` whose profile lives at `profile`. Everything
 * user-specific points into that profile (the runner account's TEMP and APPDATA are not writable by it); the
 * rest (SystemRoot, PATH, ComSpec) is inherited. Secret-looking keys are dropped.
 */
export function buildUserEnv(baseEnv, userName, profile, extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string' && !SECRET_KEY.test(key)) env[key] = value
  }
  const local = path.win32.join(profile, 'AppData', 'Local')
  const temp = path.win32.join(local, 'Temp')
  const parsed = path.win32.parse(profile)
  Object.assign(env, {
    USERNAME: userName,
    USERPROFILE: profile,
    HOME: profile,
    HOMEDRIVE: parsed.root.replace(/\\$/, ''),
    HOMEPATH: profile.slice(parsed.root.replace(/\\$/, '').length),
    APPDATA: path.win32.join(profile, 'AppData', 'Roaming'),
    LOCALAPPDATA: local,
    TEMP: temp,
    TMP: temp,
    ...extra
  })
  return env
}

/** Parse the one JSON line launch-as-user.ps1 prints. Anything else is a launcher failure. */
export function parseLauncherOutput(text) {
  const line = String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .pop()
  if (!line) return { ok: false, stage: 'launcher', type: 'NoOutput', code: 0 }
  try {
    const parsed = JSON.parse(line)
    if (parsed && parsed.ok === true && Number.isSafeInteger(parsed.pid)) return parsed
    if (parsed && parsed.ok === false) {
      return {
        ok: false,
        stage: String(parsed.stage ?? 'start'),
        type: String(parsed.type ?? 'Error'),
        code: Number.isSafeInteger(parsed.code) ? parsed.code : 0
      }
    }
  } catch {
    /* fall through */
  }
  return { ok: false, stage: 'launcher', type: 'BadOutput', code: 0 }
}

/**
 * A failed `net` command, named by stage and exit status only. execFileSync's own message carries the command line
 * (user name and the in-run password), so it is never forwarded: `code` is what the check record shows.
 */
export class NetCommandError extends Error {
  constructor(stage, status, systemError) {
    super(`net ${stage} failed`)
    this.name = 'NetCommandError'
    this.stage = stage
    this.status = status
    this.systemError = systemError
    this.code = `${stage}:exit${status ?? 'none'}${systemError ? `:sys${systemError}` : ''}`
  }
}

function net(args, stage, exec = execFileSync) {
  // execFileSync passes an argv array, so "&" and spaces in a user name never reach a shell.
  try {
    return exec('net', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8'
    })
  } catch (error) {
    const text = `${error?.stdout ?? ''}\n${error?.stderr ?? ''}`
    const systemError = /System error (\d{1,5}) has occurred/i.exec(text)?.[1] ?? null
    throw new NetCommandError(stage, typeof error?.status === 'number' ? error.status : null, systemError)
  }
}

/** True iff `userName` is listed as a member of the local group `group`. */
export function isLocalGroupMember(group, userName, exec = execFileSync) {
  const wanted = userName.toLowerCase()
  return net(['localgroup', group], 'group-list', exec)
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .some((l) => l === wanted || l.endsWith(`\\${wanted}`))
}

/**
 * Create a standard user (member of Users only) with the in-run password.
 *
 * `net user /add` already puts a new local account into BUILTIN\Users, so the explicit `localgroup Users /add` that
 * follows fails with System error 1378 ("already a member") on a healthy machine. That is the end state this wants,
 * so the group add is verified by membership instead of by its exit status.
 */
export function createStandardUser(userName, password = process.env.ACC_PW, exec = execFileSync) {
  if (!password) throw new Error('ACC_PW is not set')
  net(['user', userName, password, '/add', '/y', '/expires:never'], 'user-add', exec)
  try {
    net(['localgroup', 'Users', userName, '/add'], 'users-group-add', exec)
  } catch (error) {
    if (!isLocalGroupMember('Users', userName, exec)) throw error
  }
}

export function removeUser(userName) {
  try {
    net(['user', userName, '/delete'], 'user-delete')
  } catch {
    /* best effort on an ephemeral VM */
  }
}

/** True iff `userName` is a member of the local Administrators group. */
export function isLocalAdministrator(userName, exec = execFileSync) {
  return isLocalGroupMember('Administrators', userName, exec)
}

/** The profile directory Windows created for the user (after its first profile load). */
export function resolveProfilePath(userName) {
  const script =
    `$sid=(New-Object System.Security.Principal.NTAccount($env:COMPUTERNAME + '\\${userName}')).Translate([System.Security.Principal.SecurityIdentifier]).Value;` +
    '(Get-CimInstance Win32_UserProfile -Filter ("SID=\'" + $sid + "\'")).LocalPath'
  const out = execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: powershell51Env()
  })
  const profile = out.trim()
  if (!profile) throw new Error('profile not created')
  return profile
}

/** True iff the process `pid` runs as `userName` (Win32_Process GetOwner); prints nothing. */
export function processRunsAs(pid, userName) {
  const script = `$o = Invoke-CimMethod -InputObject (Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}') -MethodName GetOwner; $o.User`
  try {
    const out = execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      env: powershell51Env()
    })
    return out.trim().toLowerCase() === userName.toLowerCase()
  } catch {
    return false
  }
}

/**
 * The environment Windows PowerShell 5.1 is spawned with. The runner's steps run under pwsh 7, whose PSModulePath
 * would otherwise point 5.1 at 7's modules ("ConvertTo-SecureString ... module could not be loaded").
 */
export function powershell51Env(baseEnv = process.env) {
  const env = { ...baseEnv }
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key]
  return env
}

function launcherArgs({ filePath, argumentLine, userName, envFile, workingDirectory, wait, timeoutSeconds }) {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    LAUNCHER,
    '-FilePath',
    filePath,
    '-Arguments',
    argumentLine,
    '-UserName',
    userName,
    '-EnvFile',
    envFile
  ]
  if (workingDirectory) args.push('-WorkingDirectory', workingDirectory)
  if (wait) args.push('-Wait', '-TimeoutSeconds', String(timeoutSeconds ?? 120))
  return args
}

function writeEnvFile(envDir, name, env) {
  mkdirSync(envDir, { recursive: true })
  const file = path.win32.join(envDir, `${name}.env.json`)
  writeFileSync(file, JSON.stringify(env))
  return file
}

/**
 * Start `filePath` as `userName` and return as soon as it is running: { ok, pid } or { ok: false, code, type }.
 * The caller owns the process afterwards (it is not waited for and not tied to this process).
 */
export function launchAsUser({ filePath, argumentLine = '', userName, env, envDir, workingDirectory = '' }) {
  const envFile = writeEnvFile(envDir, `launch-${Date.now()}`, env)
  return new Promise((resolve) => {
    const child = spawn(
      powershellPath(),
      launcherArgs({
        filePath,
        argumentLine,
        userName,
        envFile,
        workingDirectory,
        wait: false
      }),
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, env: powershell51Env() }
    )
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    const timer = setTimeout(() => {
      child.kill()
      resolve({ ok: false, stage: 'launcher', type: 'Timeout', code: 0 })
    }, 60_000)
    child.once('exit', () => {
      clearTimeout(timer)
      rmSync(envFile, { force: true })
      resolve(parseLauncherOutput(out))
    })
    child.once('error', () => {
      clearTimeout(timer)
      resolve({ ok: false, stage: 'launcher', type: 'SpawnError', code: 0 })
    })
  })
}

/** Run `filePath` as `userName` to completion (or the timeout): { ok, exitCode, timedOut }. */
export function runAsUserAndWait({
  filePath,
  argumentLine = '',
  userName,
  env,
  envDir,
  workingDirectory = '',
  timeoutSeconds = 120
}) {
  const envFile = writeEnvFile(envDir, `run-${Date.now()}`, env)
  return new Promise((resolve) => {
    const child = spawn(
      powershellPath(),
      launcherArgs({
        filePath,
        argumentLine,
        userName,
        envFile,
        workingDirectory,
        wait: true,
        timeoutSeconds
      }),
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, env: powershell51Env() }
    )
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    const timer = setTimeout(
      () => {
        child.kill()
        resolve({ ok: false, stage: 'launcher', type: 'Timeout', code: 0 })
      },
      (timeoutSeconds + 60) * 1000
    )
    child.once('exit', () => {
      clearTimeout(timer)
      rmSync(envFile, { force: true })
      resolve(parseLauncherOutput(out))
    })
    child.once('error', () => {
      clearTimeout(timer)
      resolve({ ok: false, stage: 'launcher', type: 'SpawnError', code: 0 })
    })
  })
}

/**
 * Make Windows create the user's profile (first logon with LoadUserProfile) and return its path. Needed before
 * anything is written into the profile on the user's behalf.
 */
export async function primeProfile(userName, baseEnv, envDir) {
  const seed = path.win32.join(process.env.SystemDrive || 'C:', 'Users', 'Default')
  const env = buildUserEnv(baseEnv, userName, seed)
  const comspec = baseEnv.ComSpec || path.win32.join(baseEnv.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  const result = await runAsUserAndWait({
    filePath: comspec,
    argumentLine: '/c exit 0',
    userName,
    env,
    envDir,
    timeoutSeconds: 120
  })
  if (!result.ok) return { ok: false, ...result }
  return { ok: true, profile: resolveProfilePath(userName) }
}

/**
 * Grant `userName` modify rights on `dir` (and everything below it). icacls is called with an argv array.
 */
export function grantModify(dir, userName) {
  execFileSync('icacls', [dir, '/grant', `${userName}:(OI)(CI)M`, '/T', '/Q'], {
    stdio: 'ignore'
  })
}

/** The OS caption and ProductType (1 client, 2 domain controller, 3 server) the runner reports; nulls when unreadable. */
export function osProductFacts(exec = execFileSync) {
  const script =
    '$o = Get-CimInstance Win32_OperatingSystem; ConvertTo-Json -Compress @{ caption = $o.Caption; productType = [int]$o.ProductType }'
  try {
    const out = exec(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      env: powershell51Env(),
      timeout: 60_000
    })
    const parsed = JSON.parse(out.trim().split('\n').pop() ?? '{}')
    return {
      osCaption: typeof parsed.caption === 'string' ? parsed.caption.slice(0, 120) : null,
      productType: Number.isInteger(parsed.productType) ? parsed.productType : null
    }
  } catch {
    return { osCaption: null, productType: null }
  }
}
