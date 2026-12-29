// Windows-specific trust + confidentiality primitives.
//
// Two platform gaps this module closes:
//
//  1. Machine managed-config trust. On macOS/Linux the file is trusted only when its owner
//     is root, it is a regular file, it is not a symlink, and it is not group- or world-writable.
//     A user-writable copy is never policy. On Windows `%ProgramData%\Métis` inherits a Users
//     write ACE, so a standard user can plant managed-config.json. `isAdminManagedTrusted`
//     rejects that file unless it is admin/SYSTEM-owned and grants no write to non-privileged
//     principals.
//
//  2. `writeFileSync(..., { mode: 0o600 })` is a NO-OP on Windows (Node ignores POSIX mode bits; the
//     file inherits its parent dir's ACL). `lockPathToCurrentUserWin32` applies a real owner-only DACL
//     via icacls for cleartext material that must not widen beyond the current user.
//
// Windows ACL probes shell out to powershell / icacls. Off win32 the policy file still has to be
// root-owned and not group- or world-writable before it is trusted.

import { execFileSync, spawn } from 'node:child_process'
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, statSync, type Stats } from 'node:fs'
import { constants as fsConstants, lstat, open, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { devEnv } from './dev-env'
import { programDataPath, system32Path, systemToolEnv } from './windows-system-root'
// Via logger.ts, never `electron-log` directly — see the note on the same import in updater.ts.
import { mainLog as log } from './logger'
import { policyText } from './policy-text'

// Invoke Windows system tools by an absolute path from the validated Windows directory, never a bare
// name and never a raw SystemRoot. CreateProcess searches the current working directory first, so a
// bare powershell or icacls could run a binary planted next to a shortcut. That would subvert the ACL
// check that decides whether to trust machine policy.
/** The ONE name any main-process module may use for powershell. Exported (rather than each caller
 *  re-deriving or, worse, spelling a bare 'powershell.exe') so the invariant above holds repo-wide:
 *  no main-process module spells a bare 'powershell.exe'. */
export const WINDOWS_POWERSHELL = system32Path('WindowsPowerShell\\v1.0\\powershell.exe')
const ICACLS = system32Path('icacls.exe')
const ACL_PROBE_ENV = systemToolEnv()
const PROGRAM_DATA = programDataPath()

/** Single source of truth for the machine-wide org-policy managed-config path (was duplicated across
 *  store.ts / auth.ts / transcripts.ts). On Windows only a development run follows the ProgramData variable: a person
 *  can set it, and an installed app would then look past the company's file. */
export function adminManagedConfigPath(): string {
  if (process.platform === 'darwin') return '/Library/Application Support/Métis/managed-config.json'
  if (process.platform === 'win32') return join(devEnv('ProgramData') || PROGRAM_DATA, 'Métis', 'managed-config.json')
  return '/etc/asktoto/managed-config.json'
}

// Well-known SIDs that legitimately author a machine policy (deployed by MSI/GPO/Intune, which run as
// SYSTEM or TrustedInstaller, or by a hardened Administrators-owned dir).
const ADMIN_OWNER_SIDS = new Set([
  'S-1-5-18', // NT AUTHORITY\SYSTEM
  'S-1-5-19', // LOCAL SERVICE
  'S-1-5-20', // NETWORK SERVICE
  'S-1-5-32-544', // BUILTIN\Administrators
  // TrustedInstaller
  'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
])

// SIDs that may legitimately hold a WRITE ACE on an admin-authored policy file: the admin/SYSTEM owner
// set, plus CREATOR OWNER / OWNER RIGHTS (these resolve to the file's owner at evaluation time, and the
// owner is separately pinned to an admin SID). This is a WHITELIST — any Allow-write ACE held by a SID
// outside it is untrusted. A whitelist (vs the previous group blacklist) also rejects the narrow case of
// an admin-owned file that grants write to a specific standard-user account (RID >= 1000), which a
// blacklist of well-known groups would have missed.
const ADMIN_WRITE_SIDS = new Set([
  ...ADMIN_OWNER_SIDS,
  'S-1-3-0', // CREATOR OWNER (resolves to the file owner — already pinned admin by the owner check)
  'S-1-3-4' // OWNER RIGHTS
])

/** True when this SID is allowed to hold a write ACE on an admin-authored policy file. */
function isAdminWriteSid(sid: string): boolean {
  return ADMIN_WRITE_SIDS.has(sid)
}

// FileSystemRights bits that let a principal modify/replace/relabel the file (write-data, append,
// write-EA/attrs, delete, write-DAC, write-owner, generic-write, generic-all).
const WRITE_MASK = 0x2 | 0x4 | 0x10 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000

export type AclProbe = { owner: string; aces: { sid: string; rights: number; type: string }[] }

/** Pure trust decision over a probed ACL: the file is admin-authored iff it is owned by a well-known
 *  admin/SYSTEM principal AND no broad non-admin principal holds a write ACE. Exported for unit tests. */
export function evaluateAclTrust(acl: AclProbe): boolean {
  const ownerOk = ADMIN_OWNER_SIDS.has(acl.owner)
  // Whitelist: reject if ANY Allow-write ACE is held by a principal outside the admin-write set.
  const hasUntrustedWrite = acl.aces.some(
    (a) => a.type === 'Allow' && (a.rights & WRITE_MASK) !== 0 && !isAdminWriteSid(a.sid)
  )
  return ownerOk && !hasUntrustedWrite
}

/**
 * Exported ONLY so a test can assert the probe resolves a real owner SID (MQA-008). Every live ACL test
 * before it asserted the reject direction, which a probe that returns `owner: ''` for every file passes
 * trivially — the trust decision failed closed and looked correct while silently disabling all Windows
 * machine policy. Nothing in the app should call this directly; use isAdminManagedTrusted.
 */
export function readAclForTest(path: string): AclProbe | null {
  return readAcl(path)
}

/** What the probe prints instead of an ACL when AppLocker or WDAC restricts PowerShell. */
const CONSTRAINED_LANGUAGE_MARKER = 'METIS_ACL_CONSTRAINED_LANGUAGE'

/** The path comes in a variable, so no Windows path can become PowerShell source text. The first line
 *  names a restricted shell before the .NET calls below fail there without saying why. */
const ACL_PROBE_SCRIPT = `
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { '${CONSTRAINED_LANGUAGE_MARKER}'; exit }
$ErrorActionPreference='Stop'
$env:PSModulePath=$PSHOME+'\\Modules'
Import-Module ($PSHOME+'\\Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$path = $env:METIS_ACL_PATH
try {
  $a = Get-Acl -LiteralPath $path
  function SidOf($ref){ try { return $ref.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { return $ref.Value } }
  # MQA-008: the owner MUST come from GetOwner(), not from the .Owner property. FileSecurity.Owner is a
  # System.String (e.g. "BUILTIN\\Administrators"), not an IdentityReference — so SidOf() threw on
  # .Translate(), fell back to .Value on a String (null), and every managed-config file on win32 was
  # judged untrusted. Silent effect: requireAuth, allowedProviders, lockedKeys and disableAutoUpdate
  # were NEVER enforced from a machine policy, while IT saw only a single "not admin-owned" warning.
  # ACE identities are genuine NTAccount objects, so SidOf stays correct for them.
  $ownerSid = ''
  try { $ownerSid = $a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value } catch {
    try { $ownerSid = (New-Object System.Security.Principal.NTAccount($a.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $ownerSid = '' }
  }
  $out = [ordered]@{ owner = $ownerSid; aces = @() }
  foreach($ace in $a.Access){
    $out.aces += [ordered]@{ sid = (SidOf $ace.IdentityReference); rights = [int]$ace.FileSystemRights.value__; type = $ace.AccessControlType.ToString() }
  }
  $out | ConvertTo-Json -Compress -Depth 5
} catch { '' }`

type AclProbeCommand = { command: string; args: string[]; env: Record<string, string> }
/** The executable and module path are pinned to the same Windows PowerShell installation, and none of the person's
 *  variables reach it. */
export function aclProbeCommand(path: string): AclProbeCommand {
  return {
    command: WINDOWS_POWERSHELL,
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(ACL_PROBE_SCRIPT, 'utf16le').toString('base64')
    ],
    env: { ...ACL_PROBE_ENV, METIS_ACL_PATH: path }
  }
}

/** A partial or unparseable ACL is never authority for machine-managed settings. */
export function parseAclOutput(output: string): AclProbe | null {
  try {
    const parsed: unknown = JSON.parse(output.trim())
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (typeof record.owner !== 'string' || !/^S-1-\d+(-\d+)+$/.test(record.owner)) return null
    // ConvertTo-Json can emit one ACE as a bare object. Normalize before checking every field.
    const entries = Array.isArray(record.aces) ? record.aces : record.aces ? [record.aces] : []
    if (entries.length === 0) return null
    const aces: AclProbe['aces'] = []
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null
      const ace = entry as Record<string, unknown>
      if (
        typeof ace.sid !== 'string' ||
        !/^S-1-\d+(-\d+)+$/.test(ace.sid) ||
        typeof ace.rights !== 'number' ||
        !Number.isInteger(ace.rights) ||
        (ace.type !== 'Allow' && ace.type !== 'Deny')
      )
        return null
      aces.push({ sid: ace.sid, rights: ace.rights, type: ace.type })
    }
    return { owner: record.owner, aces }
  } catch {
    return null
  }
}

let warnedUntrusted = false

/** Still fails closed. Reading SIDs needs .NET calls that this mode refuses, and matching account names
 *  instead would change the trust decision, so the cause is logged once and the file stays untrusted. */
function parseProbeOutput(output: string): AclProbe | null {
  if (output.trim() !== CONSTRAINED_LANGUAGE_MARKER) return parseAclOutput(output)
  if (!warnedUntrusted) {
    warnedUntrusted = true // replaces the ownership warning, which would blame the wrong thing
    log.warn(
      '[win-security] cannot read file permissions: Windows PowerShell runs in Constrained Language Mode ' +
        '(AppLocker or WDAC). The machine managed-config is ignored and permission-checked files are untrusted.'
    )
  }
  return null
}

function readAcl(path: string): AclProbe | null {
  const spec = aclProbeCommand(path)
  try {
    const output = execFileSync(spec.command, spec.args, {
      env: spec.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8000,
      windowsHide: true
    })
    return parseProbeOutput(output)
  } catch {
    return null
  }
}

/** Upper bound for one async ACL probe; a wedged PowerShell is killed and the path is untrusted. */
const ACL_ASYNC_TIMEOUT_MS = 8000

// A cold PowerShell behind an antivirus scan can need more than the synchronous probe waits. Nothing is frozen by
// waiting longer in the background.
const ACL_BACKGROUND_TIMEOUT_MS = 20_000

/** Same probe as `readAcl`, but the Electron main thread is never blocked. PowerShell gets no input: it would wait for
 *  the end of it, and a main process that is still loading cannot send that. */
function readAclAsync(path: string, timeout = ACL_ASYNC_TIMEOUT_MS): Promise<AclProbe | null> {
  const { command, args, env } = aclProbeCommand(path)
  return new Promise((resolve) => {
    try {
      const signal = AbortSignal.timeout(timeout)
      const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'ignore'], signal, windowsHide: true })
      let output = ''
      child.on('error', () => resolve(null)) // also at the time limit, even when PowerShell does not end
      child.on('close', (code) => resolve(code === 0 ? parseProbeOutput(output) : null))
      // The signal ends with PowerShell. If something else still holds its output open, 'close' would never come.
      child.on('exit', () => setTimeout(() => resolve(null), timeout).unref())
      child.stdout?.setEncoding('utf8').on('data', (text: string) => (output += text)) // none when it cannot start
    } catch {
      resolve(null)
    }
  })
}

/**
 * Is this file or folder writable only by admin principals (owner and every write ACE)? ASYNC (no synchronous
 * PowerShell on the main process); callers may probe a file and its folder in parallel. Fails closed: an unreadable
 * ACL, an error or a timeout is untrusted. Not memoised (a spawn target is checked right before each launch).
 * Non-win32: the OS decides.
 */
export async function isPathAdminOnlyWritableAsync(path: string): Promise<boolean> {
  if (process.platform !== 'win32') return true
  const acl = await readAclAsync(path)
  return acl !== null && evaluateAclTrust(acl)
}

// The ACL verdict is memoized ONLY under a key its subject cannot forge, and ONLY for seconds.
//
// An earlier version cached it keyed on `${mtimeMs}:${size}` alone (content metadata) on the theory that
// "a mid-session ACL swap would itself require the very privilege this check denies." That was wrong
// twice over: icacls/Set-Acl changes a DACL without touching content, so the key is blind to the exact
// thing this module exists to check; and BOTH halves of that key are chosen by whoever creates the file,
// so a standard user — who already has create/delete on `%ProgramData%\Métis`, the premise of this whole
// module — could delete an admin-owned policy and drop in a forged one carrying the same mtime and size
// to inherit its trusted verdict. It also never expired.
//
// Removing the cache outright was not sustainable either (MQA-028 / MQA-034): each probe is a SYNCHRONOUS
// execFileSync(powershell) measured at 0.5-1.9 s on a managed install, requireAuth() alone fires three of
// them before any privileged IPC handler body runs, and store.ts's allowlist read hangs off a 6 s
// background tick — seconds of frozen main process per user action, on every IT-managed Windows install.
//
// So the memo is keyed on the file's KERNEL-assigned identity (dev + inode), its content metadata and its
// change time, and its age is bounded:
//   • dev+ino are handed out by the filesystem, never chosen by the file's creator: a delete-and-replace
//     (the only swap a non-elevated user can perform, since editing a DACL in place needs WRITE_DAC on a
//     file they do not own) lands a different inode and re-probes at once, synchronously, forged
//     mtime/size or not. So does the first read of any file.
//   • ctime moves when permissions are edited in place (IT running icacls to harden or loosen the policy),
//     so that re-probes at once too. It can be set by whoever may write the file's attributes, so it only
//     adds to the inode check above.
//   • the age bound is the backstop for a change the identity misses. A verdict ACL_REFRESH_AFTER_MS old
//     is still answered at once and re-probed in the background, one probe at a time. A background answer
//     never overturns a judgement: a probe that would grant trust to a file judged untrusted drops the memo
//     so the next read decides synchronously, and so does a failed probe over a trusted verdict. A failed
//     probe over an untrusted one keeps it for another period, so a PC where the probe never works does not
//     stall on every retry. A verdict ACL_VERDICT_MAX_AGE_MS old is never served.
//   • a file whose synchronous probe did not answer is unread, not judged. It stays untrusted, the log says
//     that the policy is not applied yet, and one longer probe starts off the main thread at once. That
//     answer may grant trust, under the same identity check, which includes the change time and so is
//     no looser than the one a synchronous read makes after its probe. A second synchronous probe would
//     only hold the window again.
// Both ages are long because every probe starts a PowerShell process: refreshing every few seconds is
// itself a constant load on a weak PC. The maximum leaves room for the refresh to land before a read would
// have to wait for one.
const ACL_REFRESH_AFTER_MS = 60_000
const ACL_VERDICT_MAX_AGE_MS = 180_000

type AclMemo = {
  path: string
  dev: number
  ino: number
  mtimeMs: number
  ctimeMs: number
  size: number
  trusted: boolean
  at: number
  /** When a question about it last stayed without an answer. */
  askedAt?: number
  /** No probe of this identity has answered yet. */
  unread: boolean
}
const POLICY_APPLIED_NOW = '[win-security] the file permissions are read: company policy is applied now.'
// One slot: production probes exactly one path (adminManagedConfigPath()); a second path just evicts it.
let aclMemo: AclMemo | null = null
// Background probes by file identity, so a burst of reads starts only one.
const aclRefreshing = new Map<string, Promise<void>>()

/** Test-only: drop the ACL verdict memo between cases that recreate the policy file or fake the clock. */
export function resetAclMemoForTests(): void {
  aclMemo = null
  refusingSince = null
  aclRefreshing.clear()
  warnedUntrusted = false
}

/** Test-only: resolves once every background refresh has finished. */
export async function settleAclRefreshForTests(): Promise<void> {
  await Promise.all(aclRefreshing.values())
}

function memoDescribes(memo: AclMemo, path: string, st: Stats): boolean {
  return (
    memo.path === path &&
    memo.dev === st.dev &&
    memo.ino === st.ino &&
    memo.mtimeMs === st.mtimeMs &&
    memo.ctimeMs === st.ctimeMs &&
    memo.size === st.size
  )
}

function refreshAclVerdict(stale: AclMemo): void {
  const identity = [stale.path, stale.dev, stale.ino, stale.mtimeMs, stale.ctimeMs, stale.size].join('|')
  if (aclRefreshing.has(identity)) return
  const at = Date.now() // age counts from the start: the ACL may change while the probe runs
  const refresh = async (): Promise<void> => {
    const acl = await readAclAsync(stale.path, ACL_BACKGROUND_TIMEOUT_MS)
    // The probe went by path. If another file is there now, the answer may be about that one.
    const now = await lstat(stale.path).catch(() => null)
    // Checked after the last await: a newer synchronous probe owns the slot and must not be overwritten.
    if (aclMemo !== stale) return
    const trusted = acl !== null && evaluateAclTrust(acl)
    // Nothing to lose by waiting: keep refusing and try again in the background one period later.
    if (acl === null && !stale.trusted) {
      aclMemo = { ...stale, at }
      return
    }
    // No answer must not withdraw a valid policy, and a judgement is never overturned from the background.
    if (acl === null || (trusted && !stale.trusted && !stale.unread)) {
      aclMemo = null
      return
    }
    if (!now || !memoDescribes(stale, stale.path, now)) return
    aclMemo = { ...stale, trusted, at, unread: false }
    if (!stale.unread) return
    if (trusted) log.warn(POLICY_APPLIED_NOW)
    else {
      warnedUntrusted = false
      warnUntrusted(stale.path)
    }
  }
  aclRefreshing.set(
    identity,
    refresh().finally(() => void aclRefreshing.delete(identity))
  )
}

/** Trust verdict for the file `st` describes. `st` must be the caller's OWN stat/fstat of the file it is
 *  about to act on, so a memo can never be applied to a different file than the one that was probed. */
function aclTrusted(path: string, st: Stats): boolean {
  const now = Date.now()
  const known = aclMemo && memoDescribes(aclMemo, path, st) ? aclMemo : null
  if (known) {
    const age = now - known.at
    // A clock set backwards must not extend a memo indefinitely: treat any negative age as expired.
    if (age >= 0 && age < ACL_VERDICT_MAX_AGE_MS) {
      if (age >= ACL_REFRESH_AFTER_MS) refreshAclVerdict(known)
      return known.trusted
    }
  }
  return keepVerdict(path, st, readAcl(path), now)
}

/** Judges the first answer about the file `st` describes, and keeps it for the next readers. */
function keepVerdict(path: string, st: Stats, acl: AclProbe | null, at: number): boolean {
  // A failed probe memoizes its fail-closed `false` too: otherwise a machine where powershell is missing
  // or wedged pays readAcl's full 8 s timeout on every privileged IPC call.
  const trusted = acl ? evaluateAclTrust(acl) : false
  const unread = acl === null
  const { dev, ino, mtimeMs, ctimeMs, size } = st
  aclMemo = { path, dev, ino, mtimeMs, ctimeMs, size, trusted, at, unread }
  if (unread) {
    aclMemo.askedAt = at
    warnUnread(path)
    refreshAclVerdict(aclMemo)
  }
  return trusted
}

/**
 * The first question about the machine policy, asked while the app is still loading: PowerShell needs from a quarter of
 * a second to several seconds, and the first reader would hold the main process for all of it. Never rejects.
 */
export async function askAboutMachinePolicyEarly(path: string = adminManagedConfigPath()): Promise<void> {
  const st = process.platform === 'win32' ? regularFile(path) : null
  if (!st) return
  const at = Date.now()
  const acl = await readAclAsync(path)
  // The question went by path, so it counts only when the same file is still there. Who asked meanwhile knows more.
  const now = await lstat(path).catch(() => null)
  if (!aclMemo && now && sameTrustedAdminSnapshot(st, now)) keepVerdict(path, st, acl, at)
}

/**
 * aclTrusted for the running app: a verdict older than ACL_REFRESH_AFTER_MS is asked for again without holding the main
 * process. The caller holds the file open meanwhile and compares it with the path afterwards, as a synchronous read
 * does, so this answer may also grant trust. Without an answer the last verdict about this very file stands, and a file
 * nobody has judged yet is refused. It asks again a period later: every question starts a PowerShell process.
 */
async function aclTrustedLater(path: string, st: Stats): Promise<boolean> {
  const before = aclMemo
  const known = before && memoDescribes(before, path, st) ? before : null
  const now = Date.now()
  const recent = (at: number | undefined): boolean => at !== undefined && now >= at && now - at < ACL_REFRESH_AFTER_MS
  if (known && (recent(known.askedAt) || (!known.unread && recent(known.at)))) return known.trusted
  if (!known) warnedUntrusted = false // what is wrong with this file is said again
  const acl = await readAclAsync(path, ACL_BACKGROUND_TIMEOUT_MS)
  if (acl && before?.unread) warnedUntrusted = false
  const { dev, ino, mtimeMs, ctimeMs, size } = st
  const file = { path, dev, ino, mtimeMs, ctimeMs, size }
  const trusted = acl !== null && evaluateAclTrust(acl)
  const next: AclMemo = acl
    ? { ...file, trusted, at: now, unread: false }
    : { ...(known ?? { ...file, trusted, at: now, unread: true }), askedAt: now }
  if (aclMemo === before) aclMemo = next // else a synchronous read asked meanwhile, and its verdict is the newer one
  if (next.unread) warnUnread(path)
  if (trusted && before?.unread) log.warn(POLICY_APPLIED_NOW)
  return next.trusted
}

function warnUnread(path: string): void {
  if (warnedUntrusted) return
  warnedUntrusted = true // "not admin-owned" would name a cause nobody has seen
  log.warn(
    `[win-security] could not read the permissions of ${path} in time: company policy is not applied yet. ` +
      'Trying again in the background.'
  )
}

function warnUntrusted(path: string): void {
  if (warnedUntrusted) return
  warnedUntrusted = true
  log.warn(
    `[win-security] ignoring machine managed-config at ${path}: not admin-owned or writable by ` +
      `non-privileged users. Deploy it via an elevated installer/GPO so it is owned by ` +
      `SYSTEM/Administrators with no Users-write ACE.`
  )
}

/**
 * Is the machine managed-config file safe to honor as ADMIN-authored policy?
 * - Non-win32: yes only for a root-owned regular file that is not a symlink and not group-
 *   or world-writable. A user-owned or writable file is never admin policy.
 * - win32: yes only if the file is owned by SYSTEM/Administrators/TrustedInstaller AND no broad
 *   non-admin principal (Users, Authenticated Users, Everyone, Domain Users…) has a write ACE.
 *   A file planted by a standard user fails BOTH tests (they own it; it inherits Users:Write).
 * Fails to "untrusted" both when the file is absent AND when the ACL cannot be read, so an
 * unreadable/oddly-permissioned policy is never silently honored. Absent must NOT report trusted:
 * that opened a stat→read TOCTOU where a standard user create/delete loop on the ProgramData path
 * could win the race and get a forged policy honored for that read (and cached by mtime upstream).
 * Legitimate behavior is identical — every reader already treats an absent file as no-policy.
 *
 * NOTE: this function alone is NOT enough to safely read the file's content — a caller that does
 * `if (isAdminManagedTrusted(p)) readFileSync(p)` reopens a TOCTOU between this check and that read
 * (the file can be swapped in between). Use readTrustedAdminManaged() or
 * readTrustedAdminManagedBytes() for actual content; this export remains for the boolean question and
 * is what the unit tests exercise directly.
 */
/** Root-owned regular file, not a symlink, and not group- or world-writable. */
export function posixAdminFileTrusted(st: {
  uid: number
  mode: number
  isFile(): boolean
  isSymbolicLink(): boolean
}): boolean {
  return st.uid === 0 && st.isFile() && !st.isSymbolicLink() && (st.mode & 0o022) === 0
}

function regularFile(path: string): Stats | null {
  try {
    const st = lstatSync(path)
    return st.isFile() && !st.isSymbolicLink() ? st : null
  } catch {
    return null
  }
}

export function isAdminManagedTrusted(path: string = adminManagedConfigPath()): boolean {
  const st = regularFile(path)
  if (!st) return false // absent → no policy to honor; returning true here reopens the stat→read race
  if (process.platform !== 'win32') {
    const trusted = posixAdminFileTrusted(st)
    if (!trusted) warnUntrusted(path)
    return trusted
  }

  const trusted = aclTrusted(path, st)
  if (!trusted) warnUntrusted(path)
  return trusted
}

/** The machine managed-config path, or null on win32 when it is not admin-trusted (see above).
 *  Path-only — safe for cache keys/mtime/display, but reading content by this path afterward reopens
 *  the check→read TOCTOU (see readTrustedAdminManaged). Content readers use a held-descriptor reader
 *  instead. */
export function trustedAdminManagedPath(): string | null {
  const p = adminManagedConfigPath()
  return isAdminManagedTrusted(p) ? p : null
}

export interface MachinePolicy {
  text: string | null
  /** 'present' without a text: a file is there that must not be honored. */
  state: 'absent' | 'present' | 'unknown'
}
const REFUSED_POLICY: MachinePolicy = { text: null, state: 'present' }
const adminPolicyOpenFlags = (): number =>
  fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW ?? 0))

/**
 * Read the machine managed-config file's content IFF it is admin-trusted — closing the TOCTOU that
 * `isAdminManagedTrusted(p) ? readFileSync(p) : ...` leaves open: a standard user with create/delete
 * rights on the ProgramData dir can swap a forged file in between that check and that read, so the
 * content actually read never matches what was ACL-verified.
 *
 * Fix: open the file ONCE and keep the fd for both the trust decision and the read.
 * - The fd is opened before anything else, so its content is fixed at open time regardless of what
 *   later happens at that path.
 * - `Get-Acl` only takes a path (no Win32 API here operates on a Node fd without a native addon), so
 *   after the ACL check we re-stat the path and require it still resolve to the SAME file (matching
 *   device+inode) our fd holds. If an attacker swapped the path mid-ACL-check, the identity no longer
 *   matches and the read is refused — the trust decision and the fd's content are provably about the
 *   same on-disk file, not just "some file that was at this path at some point".
 * - The content is then read from the held fd, never re-opened by path, so nothing can be substituted
 *   after the identity check passes.
 *
 * Non-win32: the same held descriptor must be a root-owned regular file opened without
 * following a symlink, and it must not be group- or world-writable. The text is null when
 * the file is absent, unreadable, untrusted, or was swapped mid-check; `state` tells whether one is there.
 */
export function readMachinePolicy(path: string = adminManagedConfigPath()): MachinePolicy {
  let fd: number
  try {
    fd = openSync(path, adminPolicyOpenFlags())
  } catch (error) {
    // absent, symlink, or unreadable → no policy to honor
    return { text: null, state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unknown' }
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) return REFUSED_POLICY
    if (process.platform === 'win32') {
      const trusted = aclTrusted(path, st)
      if (!trusted) {
        warnUntrusted(path)
        return REFUSED_POLICY
      }
      // Defend the Get-Acl-by-path step above: confirm the path still resolves to the exact file our fd
      // holds before trusting its content. A swap during the ACL check would change dev/ino here.
      let st2: ReturnType<typeof statSync>
      try {
        st2 = statSync(path)
      } catch {
        return REFUSED_POLICY
      }
      if (st2.dev !== st.dev || st2.ino !== st.ino) return REFUSED_POLICY
    } else if (!posixAdminFileTrusted(st)) {
      warnUntrusted(path)
      return REFUSED_POLICY
    }

    return { text: policyText(readFileSync(fd, 'utf8')), state: 'present' }
  } catch {
    return REFUSED_POLICY
  } finally {
    closeSync(fd)
  }
}

/** The machine policy's text when an administrator wrote it, else null (see readMachinePolicy). */
export const readTrustedAdminManaged = (path?: string): string | null => readMachinePolicy(path).text

/** How long the policy file may refuse to be read before that counts as an answer. */
const REFUSE_AFTER_MS = 5_000
let refusingSince: number | null = null

/**
 * readMachinePolicy without holding the main process, for the running app: the same held descriptor and the same rules,
 * with the Windows permission question asked in the background. A file that cannot be read for a moment (locked, or
 * being replaced) rejects, so the caller keeps what was last proven. One that stays so is refused, as a synchronous read
 * refuses it at once: holding a new policy shut must not keep the old one in force.
 */
export async function lookAtMachinePolicy(path: string = adminManagedConfigPath()): Promise<MachinePolicy> {
  try {
    const policy = await judgeMachinePolicy(path)
    refusingSince = null
    return policy
  } catch (error) {
    refusingSince ??= performance.now()
    if (performance.now() - refusingSince < REFUSE_AFTER_MS) throw error
    return { text: null, state: 'unknown' }
  }
}

async function judgeMachinePolicy(path: string): Promise<MachinePolicy> {
  let handle: FileHandle
  try {
    handle = await open(path, adminPolicyOpenFlags())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: null, state: 'absent' }
    throw error
  }
  try {
    const st = await handle.stat()
    if (!st.isFile()) return REFUSED_POLICY
    const trusted = process.platform === 'win32' ? await aclTrustedLater(path, st) : posixAdminFileTrusted(st)
    if (!trusted) {
      warnUntrusted(path)
      return REFUSED_POLICY
    }
    const text = policyText(await handle.readFile('utf8'))
    // The permissions were asked about by path, and the text was read over time: both must be about this very file.
    if (!sameTrustedAdminSnapshot(st, await stat(path)) || !sameTrustedAdminSnapshot(st, await handle.stat()))
      throw new Error('the machine policy changed while it was read')
    return { text, state: 'present' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

const MAX_TRUSTED_ADMIN_MANAGED_BYTES = 1_048_576
const TRUSTED_ADMIN_READ_CHUNK_BYTES = 64 * 1024

function sameTrustedAdminSnapshot(left: Stats, right: Stats): boolean {
  return (
    left.isFile() &&
    right.isFile() &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  )
}

export type ManagedPolicyAuthorityRead =
  | { status: 'absent' }
  | { status: 'invalid' }
  | { status: 'present'; bytes: Uint8Array }

/** Read bounded regular-file bytes from one verified descriptor; optionally require machine ACL trust. */
export async function readManagedPolicyAuthorityFile(
  path: string,
  maxBytes = MAX_TRUSTED_ADMIN_MANAGED_BYTES,
  requireAdminTrust = false
): Promise<ManagedPolicyAuthorityRead> {
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    maxBytes > MAX_TRUSTED_ADMIN_MANAGED_BYTES
  )
    return { status: 'invalid' }

  let beforeOpen: Stats
  try {
    beforeOpen = await lstat(path)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'absent' } : { status: 'invalid' }
  }
  if (
    beforeOpen.isSymbolicLink() ||
    !beforeOpen.isFile() ||
    !Number.isSafeInteger(beforeOpen.size) ||
    beforeOpen.size < 0 ||
    beforeOpen.size > maxBytes
  )
    return { status: 'invalid' }
  if (requireAdminTrust && process.platform !== 'win32' && !posixAdminFileTrusted(beforeOpen)) {
    warnUntrusted(path)
    return { status: 'invalid' }
  }

  let handle: FileHandle
  try {
    const flags =
      fsConstants.O_RDONLY |
      (fsConstants.O_NOFOLLOW ?? 0) |
      // A hostile path replacement with a FIFO must not leave the main process blocked in open().
      (fsConstants.O_NONBLOCK ?? 0)
    handle = await open(path, flags)
  } catch {
    return { status: 'invalid' }
  }

  try {
    const opened = await handle.stat()
    const pathAtOpen = await lstat(path)
    if (!sameTrustedAdminSnapshot(beforeOpen, opened) || !sameTrustedAdminSnapshot(beforeOpen, pathAtOpen))
      return { status: 'invalid' }

    if (requireAdminTrust && process.platform === 'win32') {
      // Raw bytes establish fresh policy authority; use the async probe so main never stalls on PowerShell.
      const acl = await readAclAsync(path)
      const trusted = acl !== null && evaluateAclTrust(acl)
      if (!trusted) {
        warnUntrusted(path)
        return { status: 'invalid' }
      }
      const pathAfterAcl = await lstat(path)
      const fdAfterAcl = await handle.stat()
      if (!sameTrustedAdminSnapshot(beforeOpen, pathAfterAcl) || !sameTrustedAdminSnapshot(beforeOpen, fdAfterAcl))
        return { status: 'invalid' }
    }

    // One extra byte detects growth beyond the caller's cap without allocating according to file size.
    const buffer = Buffer.alloc(maxBytes + 1)
    let total = 0
    while (total <= maxBytes) {
      const length = Math.min(TRUSTED_ADMIN_READ_CHUNK_BYTES, maxBytes + 1 - total)
      const { bytesRead } = await handle.read(buffer, total, length, null)
      if (bytesRead === 0) break
      total += bytesRead
    }
    if (total > maxBytes) return { status: 'invalid' }

    const afterRead = await handle.stat()
    const pathAfterRead = await lstat(path)
    if (
      !sameTrustedAdminSnapshot(beforeOpen, afterRead) ||
      !sameTrustedAdminSnapshot(beforeOpen, pathAfterRead) ||
      total !== afterRead.size
    )
      return { status: 'invalid' }

    return { status: 'present', bytes: Buffer.from(buffer.subarray(0, total)) }
  } catch {
    return { status: 'invalid' }
  } finally {
    try {
      await handle.close()
    } catch {
      // A close failure cannot make an otherwise untrusted read safe to return.
    }
  }
}

/** Read exact bytes from one regular, non-symlink admin-policy file, failing closed on any race. */
export async function readTrustedAdminManagedBytes(
  path: string = adminManagedConfigPath(),
  maxBytes = MAX_TRUSTED_ADMIN_MANAGED_BYTES
): Promise<Uint8Array | null> {
  const read = await readManagedPolicyAuthorityFile(path, maxBytes, true)
  return read.status === 'present' ? read.bytes : null
}

/** Apply an owner-only DACL (current user + SYSTEM, inheritance removed) to a file on win32, where
 *  `{ mode: 0o600 }` is ignored. No-op off win32 and best-effort (never throws). */
export function lockPathToCurrentUserWin32(path: string): void {
  if (process.platform !== 'win32') return
  try {
    // /inheritance:r drops inherited ACEs; grant only the current user + SYSTEM full control.
    execFileSync(ICACLS, [path, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', `${currentUserGrant()}:(F)`], {
      stdio: 'ignore',
      timeout: 8000,
      windowsHide: true
    })
  } catch {
    /* best-effort: the file already lives under the per-user %TEMP%/userData ACL */
  }
}

function currentUserGrant(): string {
  // USERDOMAIN\USERNAME is what icacls expects; fall back to bare USERNAME.
  const u = process.env.USERNAME || ''
  const d = process.env.USERDOMAIN || ''
  return d && u ? `${d}\\${u}` : u
}
