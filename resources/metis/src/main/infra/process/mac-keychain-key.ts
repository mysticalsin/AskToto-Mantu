/**
 * mac-keychain-key.ts — the macOS master key as a login-Keychain generic password, via Apple's `security` tool.
 *
 * WHY NOT safeStorage: on an ad-hoc-signed build (no Developer ID) Electron's safeStorage asks for the login
 * password synchronously during boot and blocks the UI, so main/index.ts forces the file keystore on macOS. The
 * item here is created by /usr/bin/security, whose Apple signature never changes, so the same tool can read it back
 * without a prompt and an unsigned or rebuilt Métis never triggers one.
 *
 * Rules held by every call:
 *  - the binary is the absolute path /usr/bin/security, started with an argv array and no shell;
 *  - the key never appears in argv (visible to same-user `ps`): it is written as a command on `security -i`'s
 *    stdin, as hex, and read back on stdout;
 *  - every call has a short timeout and any failure is a typed MacKeychainError, never a hang;
 *  - an add never overwrites (no `-U`): an existing item with other bytes fails the read-back instead of being lost.
 *
 * Nothing here touches the file keystore. The caller (secrets.ts) decides what to do on failure.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const SECURITY_BIN = '/usr/bin/security'
const TIMEOUT_MS = 3000
const KEY_BYTES = 32
/** `security` exit status for errSecItemNotFound. */
const EXIT_ITEM_NOT_FOUND = 44

export type MacKeychainErrorKind = 'unavailable' | 'mismatch' | 'invalid'

export class MacKeychainError extends Error {
  readonly kind: MacKeychainErrorKind
  constructor(kind: MacKeychainErrorKind) {
    // Fixed text only: an error from `security` can quote the account name or the value it failed on.
    super(`mac-keychain-key: ${kind}`)
    this.name = 'MacKeychainError'
    this.kind = kind
  }
}

/** Runs `/usr/bin/security` with `args`, feeding `input` on stdin when given. Returns stdout; throws on non-zero. */
export type SecurityRunner = (args: readonly string[], input?: string) => string

const productionRunner: SecurityRunner = (args, input) =>
  execFileSync(SECURITY_BIN, [...args], {
    encoding: 'utf8',
    input,
    timeout: TIMEOUT_MS,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  })

let runner: SecurityRunner = productionRunner

/** Test seam: a fake Keychain. Pass null to restore the real tool. Never called by production code. */
export function setSecurityRunnerForTests(fake: SecurityRunner | null): void {
  runner = fake ?? productionRunner
}

export interface MasterKeyItem {
  readonly service: string
  readonly account: string
}

/** The QA identity has its own service so an isolated QA build can never read, replace or delete the real key. */
export function masterKeyService(qaIdentity: boolean): string {
  return qaIdentity ? 'com.mantu.asktoto.qa.master-key' : 'com.mantu.asktoto.master-key'
}

/** A stable per-profile account: two profiles on one Mac (userData paths) never share an item. */
export function masterKeyAccount(userDataPath: string): string {
  return createHash('sha256').update(userDataPath).digest('hex').slice(0, 32)
}

function exitStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

/** The stored key, or null when the profile has no item. Throws MacKeychainError when the Keychain cannot answer. */
export function readMasterKey(item: MasterKeyItem): Buffer | null {
  let out: string
  try {
    out = runner(['find-generic-password', '-s', item.service, '-a', item.account, '-w'])
  } catch (error) {
    if (exitStatus(error) === EXIT_ITEM_NOT_FOUND) return null
    throw new MacKeychainError('unavailable')
  }
  const hex = out.trim()
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new MacKeychainError('invalid')
  return Buffer.from(hex, 'hex')
}

/**
 * Store `key` and prove it: add on stdin, then read it back and compare byte-for-byte. Throws (leaving the caller's
 * file key untouched) when the add fails, the read-back fails, or the stored bytes differ.
 */
export function storeMasterKey(item: MasterKeyItem, key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new MacKeychainError('invalid')
  try {
    // `security -i` can exit 0 after a failed command, so the read-back below is the only proof.
    runner(
      ['-i'],
      `add-generic-password -s ${item.service} -a ${item.account} -l Metis-master-key -w ${key.toString('hex')}\n`
    )
  } catch {
    throw new MacKeychainError('unavailable')
  }
  const stored = readMasterKey(item)
  if (!stored || !stored.equals(key)) throw new MacKeychainError('mismatch')
}

/** Delete the item. True when it was removed or never existed; false when the Keychain could not do it. */
export function deleteMasterKey(item: MasterKeyItem): boolean {
  try {
    runner(['delete-generic-password', '-s', item.service, '-a', item.account])
    return true
  } catch (error) {
    return exitStatus(error) === EXIT_ITEM_NOT_FOUND
  }
}
