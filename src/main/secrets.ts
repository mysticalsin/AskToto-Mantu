/**
 * secrets.ts — app-managed AES-256-GCM encrypted-file backend.
 *
 * WHY THIS EXISTS
 * Electron's safeStorage on macOS delegates to the system Keychain. The Keychain ties the
 * trust anchor to the binary's code signature. Every time a dev rebuild changes the signature
 * (which happens on every `npm run dev`), macOS throws a password-prompt modal asking the
 * user to allow access — a huge UX pain that blocks daily development.
 *
 * BACKEND SELECTION (checked per-call so env-var overrides work mid-run in tests):
 *   FILE backend — when ANY of:
 *     • !app.isPackaged   (dev / electron-vite dev mode)
 *     • process.env.ASKTOTO_LOCAL_KEYSTORE is set
 *     • safeStorage.isEncryptionAvailable() returns false (Windows/Linux without OS storage)
 *   → Per-install 32-byte key persisted to <userData>/secret-key.bin (mode 0o600).
 *   → AES-256-GCM; format: [12-byte IV][16-byte authTag][ciphertext].
 *   → NEVER touches the macOS Keychain → no Keychain prompts in dev.
 *
 *   SAFE-STORAGE backend — packaged app, env override off.
 *   → OS Keychain (macOS), Windows DPAPI, or Linux secret-service.
 *   → Signed macOS releases never downgrade to a newly created raw key when Keychain is unavailable.
 *   → Callers continue to call safeStorage directly in the prod path; this module is the
 *     file-backend half only, imported where safeStorage was used before.
 *
 * CODE-SIGNING NOTE (prod):
 *   The file-backend REMOVES dev keychain prompts NOW. For production, code-signing still
 *   requires Tony's Apple Developer ID certificate. To sign + notarise:
 *     1. Export your Developer ID cert as a .p12 and set:
 *          CSC_LINK=<path or base64 of .p12>
 *          CSC_KEY_PASSWORD=<cert password>
 *          APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID   (for notarise)
 *     2. Run `npm run dist` — electron-builder reads those env vars automatically.
 *   The build works WITHOUT a cert (signing is skipped when no CSC_LINK is set).
 *   electron-builder.yml already has hardenedRuntime:true and the entitlements wired.
 */

import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { ENCRYPTED_PROFILE_RECOVERY_ERROR_PREFIX } from '@shared/encrypted-profile-recovery'

const KEY_FILE = 'secret-key.bin'
const ALG = 'aes-256-gcm' as const

/** Byte lengths for the [IV][tag][ciphertext] wire format. */
const IV_LEN = 12
const TAG_LEN = 16

/**
 * An older packaged build may have wrapped this file-backend key with macOS
 * Keychain. The current unsigned/file-keystore build must never replace that
 * key until the original Keychain has unlocked it, or existing encrypted data
 * would become irrecoverable.
 */
export class KeychainKeyRecoveryError extends Error {
  constructor() {
    const credentialStore =
      process.platform === 'win32'
        ? 'the Windows credential store'
        : process.platform === 'darwin'
          ? 'the original macOS Keychain'
          : 'the original system credential store'
    super(
      `${ENCRYPTED_PROFILE_RECOVERY_ERROR_PREFIX} Unlock or grant access to ${credentialStore}, then try again. No data was changed.`
    )
    this.name = 'KeychainKeyRecoveryError'
  }
}

export class FileKeyRecoveryError extends Error {
  constructor(reason: 'empty' | 'missing' = 'empty') {
    super(
      `${ENCRYPTED_PROFILE_RECOVERY_ERROR_PREFIX} The local encryption key file is ${reason}. ` +
        'Restore it from a backup or use the in-app recovery action to archive the existing data. No data was changed.'
    )
    this.name = 'FileKeyRecoveryError'
  }
}

/** Cached per-install key — module-level singleton, never re-read after first load. */
let _key: Buffer | null = null
let _rawMacReleaseKeyNeedsWrap = false

/**
 * True when the AES-GCM file backend should be used for crypto operations.
 * Evaluated per-call so env-var changes (e.g. integration tests) are respected
 * without restarting the process.
 */
export function useFileBackend(): boolean {
  try {
    if (!app.isPackaged || !!process.env.ASKTOTO_LOCAL_KEYSTORE) return true
    // The signed Mac release must never silently downgrade to a raw file key when Keychain is
    // unavailable. Also avoid even probing Keychain on the synchronous pre-paint settings read.
    if (process.platform === 'darwin') return false
    return !safeStorage.isEncryptionAvailable()
  } catch {
    // app not ready (test environment) — default to file backend
    return true
  }
}

/**
 * Load or generate the per-install AES-256-GCM key.
 * Persisted to <userData>/secret-key.bin with mode 0o600.
 * Created once on first use; stable for the lifetime of the userData directory.
 * An existing file is never silently regenerated. Even a zero-byte file may be the only remaining
 * sign of an encrypted profile; replacing it with a new key would make existing ciphertext unusable.
 *
 * KEY-ENCRYPTION-KEY (KEK):
 *   On an explicit write, when safeStorage.isEncryptionAvailable() is true the 32-byte key is wrapped with
 *   safeStorage.encryptString(base64(key)) before writing, so a bare copy of secret-key.bin
 *   is not directly usable without this device's keychain.
 *   Legacy files (exactly 32 raw bytes) are still readable. Windows migrates them on read;
 *   signed macOS defers the wrap until an explicit write so startup does not prompt before paint.
 *   When safeStorage is unavailable outside signed macOS (Linux / CI), the raw key is written as before.
 *
 * WINDOWS / DPAPI BINDING (the cost of wrapping):
 *   safeStorage on Windows is DPAPI, scoped to the signed-in Windows USER. Once secret-key.bin is
 *   wrapped, the profile folder stops being portable: a different Windows account, a reimaged
 *   machine, or a roaming profile restored elsewhere cannot unwrap it. That is the intended
 *   trade for not leaving a raw AES key next to its own ciphertext — but it means the failure is
 *   permanent for anyone without a key escrow. We fail CLOSED there (KeychainKeyRecoveryError, never
 *   a silent regenerate) so the encrypted files stay byte-intact and recoverable if the original
 *   Windows account comes back; settings > Recovery (settings:recoverProfile) is the escape hatch
 *   that archives them and starts a fresh local profile without deleting anything.
 */
function isKeychainAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

/**
 * Replace secret-key.bin via tmp+rename, never in place.
 *
 * Used for BOTH migration directions, and that is load-bearing for the forward (raw -> wrapped) one:
 * it runs on the boot READ path, synchronously inside the first getSettings(), for every upgrading
 * Windows user. A plain writeFileSync truncates before it writes, so a crash, an EDR/AV handle denial
 * or ENOSPC in that window leaves a 0-byte or partial key file — and because this file is the only
 * copy of the KEK, every existing ciphertext becomes permanently unreadable while looking intact.
 * rename() is atomic, so the old key survives any failure before it. Callers swallow the error: the
 * in-memory key still works for the session, and the migration simply retries on the next launch.
 */
function persistKeyFileAtomically(p: string, key: Buffer): void {
  const tmp = `${p}.migrate.tmp`
  try {
    writeFileSync(tmp, key, { mode: 0o600 })
    renameSync(tmp, p)
  } finally {
    try {
      if (existsSync(tmp)) rmSync(tmp)
    } catch {
      /* best-effort cleanup; the original key remains intact if rename failed */
    }
  }
}

function getOrCreateKey(allowKeychainMigration = false): Buffer {
  if (_key && !(allowKeychainMigration && _rawMacReleaseKeyNeedsWrap)) return _key

  const p = join(app.getPath('userData'), KEY_FILE)
  // A decrypt with no key file is an unrecoverable profile read, NOT first-run key creation. Otherwise
  // an ATKENC2 settings read can generate a foreign key beside valuable ciphertext before first paint.
  if (!allowKeychainMigration && !existsSync(p)) throw new FileKeyRecoveryError('missing')
  // `ASKTOTO_LOCAL_KEYSTORE` is an explicit opt-out of macOS Keychain / Windows DPAPI. It is used
  // for isolated packaged QA and recovery environments specifically so first-run settings writes
  // cannot trigger a platform credential prompt. Availability alone is not consent to use it.
  const localKeystoreForced = !!process.env.ASKTOTO_LOCAL_KEYSTORE
  const macRelease = process.platform === 'darwin' && app.isPackaged && !localKeystoreForced
  // Do not even probe Keychain when the file backend is forced. On macOS that synchronous probe can
  // display a credential dialog behind onboarding and block the first settings save before the UI can
  // explain what happened. The forced local keystore is deliberately independent of that OS service.
  const keychainAvailable = !localKeystoreForced &&
    (!macRelease || allowKeychainMigration || !existsSync(p)) && isKeychainAvailable()
  // The file backend is the default for unpackaged/dev runs. Never create a Keychain-wrapped key in
  // that mode: a later test/build or a different unsigned binary must remain able to use the raw local
  // keystore without inheriting a signature-bound credential it cannot unlock.
  const canWrap = app.isPackaged && !localKeystoreForced && keychainAvailable

  if (existsSync(p)) {
    const buf = readFileSync(p)
    if (buf.length === 0) throw new FileKeyRecoveryError()
    if (canWrap || (macRelease && buf.length !== 32)) {
      if (buf.length === 32) {
        // Legacy raw key written before KEK support — migrate to wrapped format now. Atomic, because
        // this fires on the boot read path for every upgrading Windows user and the file is the only
        // copy of the KEK (see persistKeyFileAtomically).
        _key = buf
        _rawMacReleaseKeyNeedsWrap = macRelease
        try {
          persistKeyFileAtomically(p, safeStorage.encryptString(buf.toString('base64')))
          _rawMacReleaseKeyNeedsWrap = false
        } catch (e) {
          // Windows keeps the original raw key and retries next launch. A signed Mac release
          // cannot keep writing under a raw master key after a failed Keychain migration.
          if (macRelease) throw new KeychainKeyRecoveryError()
        }
      } else {
        // safeStorage-wrapped key (new format) — unwrap. A non-empty key file is always treated as
        // valuable encrypted profile state: if the Keychain cannot unlock it, fail closed instead of
        // regenerating a key and making every existing ciphertext permanently unreadable.
        try {
          const unwrapped = Buffer.from(safeStorage.decryptString(buf), 'base64')
          // AES-256 requires exactly 32 bytes. A stale, truncated, or foreign wrapped value must
          // never reach createCipheriv(), where it would crash every encrypted write with the
          // unhelpful "Invalid key length" error.
          if (unwrapped.length === 32) {
            _key = unwrapped
            _rawMacReleaseKeyNeedsWrap = false
          }
          else throw new KeychainKeyRecoveryError()
        } catch (e) {
          if (e instanceof KeychainKeyRecoveryError) throw e
          throw new KeychainKeyRecoveryError()
        }
      }
    } else {
      // No keychain available now. A raw 32-byte key is usable directly.
      if (buf.length === 32) {
        _key = buf
        _rawMacReleaseKeyNeedsWrap = macRelease
        if (macRelease && allowKeychainMigration) throw new KeychainKeyRecoveryError()
      } else if (allowKeychainMigration && !localKeystoreForced && buf.length > 0) {
        // An old signed build may have Keychain-wrapped the same file key. Try the original
        // safeStorage decrypt during an explicit user write even when availability is reporting false:
        // macOS can briefly report stale availability while the Keychain is still able to answer, and
        // this recovery attempt never generates or overwrites a key unless decrypt succeeds. A forced
        // local keystore never reaches this branch: it surfaces the recovery action instead of hiding
        // a Keychain prompt behind onboarding.
        try {
          const unwrapped = Buffer.from(safeStorage.decryptString(buf), 'base64')
          if (unwrapped.length !== 32) throw new KeychainKeyRecoveryError()
          persistKeyFileAtomically(p, unwrapped)
          _key = unwrapped
        } catch (e) {
          if (e instanceof KeychainKeyRecoveryError) throw e
          throw new KeychainKeyRecoveryError()
        }
      } else {
        // Non-empty but not a raw key — almost certainly a safeStorage-WRAPPED key written
        // when the keychain WAS available (availability has since flipped to false). Regenerating
        // here would silently destroy every existing encrypted secret, session, and transcript
        // content-key. Fail-closed: refuse to overwrite so the data stays recoverable once the
        // keychain returns.
        throw new KeychainKeyRecoveryError()
      }
    }
    if (_key) return _key
  }

  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

  if (macRelease && !canWrap) throw new KeychainKeyRecoveryError()

  // Do not cache the new key until its sole persistent copy is safely written. Otherwise a failed
  // Keychain wrap leaves an in-memory key that can encrypt new data with no way to recover it later.
  const newKey = randomBytes(32)
  if (canWrap) {
    writeFileSync(p, safeStorage.encryptString(newKey.toString('base64')), { mode: 0o600 })
  } else {
    writeFileSync(p, newKey, { mode: 0o600 })
  }
  _key = newKey
  return _key
}

/** Clear the in-memory key after an explicit profile archive so the next write creates a fresh key. */
export function resetSecretKeyCache(): void {
  _key = null
  _rawMacReleaseKeyNeedsWrap = false
}

/** Called only after the signed Mac unlock screen has painted. Never creates or rewrites a key. */
export function unlockExistingFileKeyForBoot(): void {
  if (fileKeyExists()) getOrCreateKey(false)
}

/** True when this profile already holds a file key — i.e. there is existing state to protect. */
function fileKeyExists(): boolean {
  try {
    return existsSync(join(app.getPath('userData'), KEY_FILE))
  } catch {
    return false
  }
}

/**
 * Prepare the file keystore for a write. A signed Mac release migrates a legacy raw key only here,
 * never on the pre-paint settings read. An existing wrapped key still needs its original Keychain;
 * if that service is unavailable, refuse the write without changing any profile bytes.
 *
 * It runs even when the file backend is NOT the active backend, provided this profile already has a
 * secret-key.bin. That is the Windows-after-DPAPI case: settings.json (ATKENC2), key-<provider>.bin
 * (ATKAES1) and transcript 'F:' content keys written by an earlier forced-local-keystore build are
 * still encrypted under that file key, so a write must fail closed here rather than quietly replace
 * them with fresh safeStorage-backed state. A profile with no key file (fresh install) is untouched —
 * this never CREATES a key for a backend that would not otherwise use one.
 */
export function prepareFileKeyForWrite(): void {
  if (useFileBackend() || fileKeyExists()) getOrCreateKey(true)
}

/**
 * Encrypt `data` with AES-256-GCM using the per-install file key.
 * Output format: [12-byte IV][16-byte authTag][ciphertext].
 *
 * Every call uses a fresh IV so identical plaintexts produce distinct ciphertexts.
 * The returned Buffer is what callers write directly to disk.
 */
export function encryptSecret(data: string | Buffer): Buffer {
  const key = getOrCreateKey(true)
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv(ALG, key, iv)
  const input = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()])
  const authTag = cipher.getAuthTag() // always TAG_LEN (16) bytes for GCM
  return Buffer.concat([iv, authTag, ciphertext])
}

/**
 * Decrypt a buffer produced by `encryptSecret`.
 * Throws if the buffer is too short, the authentication tag is wrong, or the key doesn't match.
 * Callers should catch and treat as "not our format" to trigger safeStorage migration.
 */
export function decryptSecret(buf: Buffer): string {
  if (buf.length < IV_LEN + TAG_LEN) {
    // A valid envelope is [12 IV][16 tag][N ciphertext]; N may be 0 (empty plaintext encrypts
    // to exactly IV_LEN+TAG_LEN bytes), so the floor is IV_LEN+TAG_LEN, not +1.
    throw new Error('secrets: buffer too short to be a valid AES-GCM ciphertext')
  }
  const key = getOrCreateKey()
  const iv = buf.subarray(0, IV_LEN)
  const authTag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN)
  const ciphertext = buf.subarray(IV_LEN + TAG_LEN)
  const decipher = createDecipheriv(ALG, key, iv)
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}
