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
 *   FILE backend — unpackaged dev and packaged QA-identity builds only, when ANY of:
 *     • !isPackagedBuild()   (dev / electron-vite dev mode)
 *     • ASKTOTO_LOCAL_KEYSTORE === '1' (no other string; ignored in production; see localKeystoreEnabled)
 *     • safeStorage.isEncryptionAvailable() returns false (Linux without secret-service, CI)
 *   → Per-install 32-byte key persisted to <userData>/secret-key.bin (mode 0o600).
 *   → AES-256-GCM; format: [12-byte IV][16-byte authTag][ciphertext].
 *   → NEVER touches the macOS Keychain → no Keychain prompts in dev.
 *   → A production build (packaged, not QA-identity) never selects this backend. If OS credential
 *     storage cannot wrap the key, it throws FileKeystoreRefusedError and writes no raw key.
 *
 *   SAFE-STORAGE backend — packaged production app, safeStorage available, env override off.
 *   → OS Keychain (macOS), Windows DPAPI, or Linux secret-service.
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
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { renameWhenFreeSync } from './infra/storage/durable-write'
import { dirname, join } from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { isEncryptedProfileFileName } from './profile-recovery-files'
import {
  deleteMasterKey,
  masterKeyAccount,
  masterKeyService,
  readMasterKey,
  storeMasterKey,
  type MasterKeyItem
} from './infra/process/mac-keychain-key'
import { QA_IDENTITY_BUILD } from './qa-identity'
import { isPackagedBuild } from './dev-env'
import { mainLog } from './logger'
import { ENCRYPTED_PROFILE_RECOVERY_ERROR_PREFIX } from '@shared/encrypted-profile-recovery'
import type { KeyId } from '@shared/providers'

const KEY_FILE = 'secret-key.bin'
const ALG = 'aes-256-gcm' as const

/** Byte lengths for the [IV][tag][ciphertext] wire format. */
const IV_LEN = 12
const TAG_LEN = 16

const PROVIDER_ENV_VARIABLE: Record<KeyId, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  minimax: 'MINIMAX_API_KEY',
  kimi: 'KIMI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  grok: 'XAI_API_KEY',
  dust: 'DUST_API_KEY',
  'claude-cli': '',
  'codex-cli': '',
  'gemini-cli': '',
  gemini: 'GEMINI_API_KEY',
  // The cloud speech token (SPEECH_TOKEN_ID), under the variable older builds read.
  cloudflare: 'METIS_PROXY_KEY',
  local: '',
  custom: 'ASKTOTO_CUSTOM_API_KEY'
}

/** Environment-backed provider credentials are part of the secret source, not settings persistence. */
export function providerEnvironmentVariable(provider: KeyId): string {
  return PROVIDER_ENV_VARIABLE[provider]
}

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

/** A decrypt on a profile that has no file key: typed so a denied read can say why without parsing a message. */
export class ProfileKeyMissingError extends Error {
  constructor() {
    super('secrets: this profile has no file key to decrypt with')
    this.name = 'ProfileKeyMissingError'
  }
}

/** Packaged shipping build. QA-identity packages stay on the dev file keystore. Fail-closed if packaged throws. */
export function isProductionKeystoreBuild(): boolean {
  return isPackagedBuild() && !QA_IDENTITY_BUILD
}

/** Production refused to use or create a raw 32-byte secret-key.bin. OS credential storage is required. */
export class FileKeystoreRefusedError extends Error {
  constructor() {
    super('secrets: raw file keystore is refused in production builds; OS credential storage is required')
    this.name = 'FileKeystoreRefusedError'
  }
}

const KEYSTORE_WARNING = {
  'dev-qa-active': '[secrets] using unprotected local file keystore (dev/QA only)',
  'prod-env-ignored': '[secrets] ignoring ASKTOTO_LOCAL_KEYSTORE=1 in production build',
  'prod-refused': '[secrets] refusing raw file keystore in production build: OS credential storage unavailable'
} as const

type KeystoreWarningCode = keyof typeof KEYSTORE_WARNING
const warnedKeystore = new Set<KeystoreWarningCode>()

/** One line per code per process. The text is fixed: no secret, path, or key bytes. */
function warnKeystoreOnce(code: KeystoreWarningCode): void {
  if (warnedKeystore.has(code)) return
  warnedKeystore.add(code)
  mainLog.warn(KEYSTORE_WARNING[code])
}

/** Cached per-install key — module-level singleton, never re-read after first load. */
let _key: Buffer | null = null

/**
 * True when the AES-GCM file backend should be used for crypto operations.
 * Evaluated per-call so env-var changes (e.g. integration tests) are respected
 * without restarting the process.
 */
/** Only the exact value `1` enables the file keystore. `true`, `yes`, and any other string do not. */
export function localKeystoreEnabled(): boolean {
  if (process.env.ASKTOTO_LOCAL_KEYSTORE !== '1') return false
  // A planted env must not downgrade a shipping build. Dev and QA-identity builds still honour it.
  if (isProductionKeystoreBuild()) {
    warnKeystoreOnce('prod-env-ignored')
    return false
  }
  return true
}

let keystoreImpliedByUserData = false

/**
 * An isolated profile (`ASKTOTO_USERDATA`) uses the file keystore for Métis secrets. That implication
 * is not an explicit Dust refusal: only a keystore that was already `1` before this call forces Dust off.
 */
export function noteUserDataLocalKeystore(): void {
  if (!process.env.ASKTOTO_USERDATA) return
  if (process.env.ASKTOTO_LOCAL_KEYSTORE == null) keystoreImpliedByUserData = true
  process.env.ASKTOTO_LOCAL_KEYSTORE ??= '1'
}

/** True only when the file keystore was forced on purpose, not implied by an isolated profile path. */
export function localKeystoreExplicitlyForced(): boolean {
  return localKeystoreEnabled() && !keystoreImpliedByUserData
}

export function resetLocalKeystoreImplicationForTests(): void {
  keystoreImpliedByUserData = false
}

export function useFileBackend(): boolean {
  // Checked before safeStorage. On macOS, isEncryptionAvailable() can itself touch the login Keychain.
  if (localKeystoreEnabled()) {
    warnKeystoreOnce('dev-qa-active')
    return true
  }
  // Production never selects the raw file backend, even when OS credential storage is unavailable.
  // When macOS login-Keychain master-key mode is active, do not probe safeStorage here (on an ad-hoc
  // signed macOS build safeStorage triggers a hidden SecurityAgent password prompt during boot).
  if (isProductionKeystoreBuild()) {
    if (!macKeychainKeyMode()) {
      try {
        if (!safeStorage.isEncryptionAvailable()) warnKeystoreOnce('prod-refused')
      } catch {
        warnKeystoreOnce('prod-refused')
      }
    }
    return false
  }
  let fileBackend = true
  try {
    fileBackend = !isPackagedBuild() || !safeStorage.isEncryptionAvailable()
  } catch {
    // safeStorage not ready (test environment) — dev/QA stay on the file backend
    fileBackend = true
  }
  if (fileBackend) warnKeystoreOnce('dev-qa-active')
  return fileBackend
}

/**
 * Load the per-install AES-256-GCM key; only a write (`createIfMissing`) may generate it.
 * Persisted to <userData>/secret-key.bin with mode 0o600; stable for the lifetime of the userData directory.
 * "No key" means no file, or a zero-byte file on an unwrapped keystore. Any other key file that does not
 * yield a 32-byte key fails closed and is never overwritten.
 *
 * KEY-ENCRYPTION-KEY (KEK):
 *   When safeStorage.isEncryptionAvailable() is true the 32-byte key is wrapped with
 *   safeStorage.encryptString(base64(key)) before writing, so a bare copy of secret-key.bin
 *   is not directly usable without this device's keychain.
 *   Legacy files (exactly 32 raw bytes, written before this change) are detected on read and
 *   migrated to the wrapped format in-place.
 *   When safeStorage is unavailable, dev and QA-identity builds still write the raw key. A production
 *   build refuses instead of leaving that key beside the ciphertext.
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
export function isKeychainAvailable(): boolean {
  // A forced local keystore is not keychain-available. Returning here skips the darwin probe
  // that used to run before any caller reached decryptString.
  if (localKeystoreEnabled()) return false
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
    renameWhenFreeSync(tmp, p)
  } finally {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* best-effort cleanup; the original key remains intact if rename failed */
    }
  }
}

/** Read a profile file, or null when it is absent or unreadable. One call site so the sync count stays put. */
function readFileOrNull(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch {
    return null
  }
}

/**
 * A `key-<provider>.bin` whose bytes start with `plain:` is legacy plaintext, not ciphertext under the
 * file key. It must not block minting the key that replaces it. A short, unreadable, or other file still
 * counts as encrypted state. `auth-session.bin` is never plaintext.
 */
function isLegacyPlainKeyFile(dir: string, name: string): boolean {
  if (!/^key-.+\.bin$/.test(name)) return false
  const buf = readFileOrNull(join(dir, name))
  return buf !== null && buf.length >= 6 && buf.subarray(0, 6).toString('utf8') === 'plain:'
}

/** True when this profile already holds files only the lost or emptied key could open (D7-5, D7-8). */
function encryptedProfileFilesExist(dir: string): boolean {
  try {
    return readdirSync(dir).some((name) => isEncryptedProfileFileName(name) && !isLegacyPlainKeyFile(dir, name))
  } catch {
    return false
  }
}

/**
 * macOS login-Keychain master key (owner decision 2026-10-26). Packaged darwin sets ASKTOTO_MAC_KEYCHAIN_KEY
 * without the file keystore. An explicit ASKTOTO_LOCAL_KEYSTORE=1 ignores that inherited flag and never
 * reaches `security`. safeStorage stays off whenever the Keychain flag is set: on an ad-hoc-signed build it
 * prompts for the login password during boot. See infra/process/mac-keychain-key.ts.
 */
function macKeychainSelected(): boolean {
  return process.platform === 'darwin' && isPackagedBuild() && process.env.ASKTOTO_MAC_KEYCHAIN_KEY === '1'
}

function macKeychainKeyMode(): boolean {
  // An explicit local keystore ignores an inherited ASKTOTO_MAC_KEYCHAIN_KEY=1.
  if (localKeystoreEnabled()) return false
  return macKeychainSelected()
}

/** True when packaged macOS routes secrets through the login-Keychain master key instead of safeStorage. */
export function isMacKeychainKeyMode(): boolean {
  return macKeychainKeyMode()
}

/**
 * True when AES-GCM `encryptSecret`/`decryptSecret` is the active persistence backend:
 * either the local file keystore (dev/QA) OR the macOS login-Keychain master key (packaged darwin).
 * Packaged darwin sets ASKTOTO_MAC_KEYCHAIN_KEY=1 specifically to avoid Chromium's signature-bound
 * safeStorage on ad-hoc signed builds so sessions and tokens survive app restarts cleanly.
 */
export function usesMasterKeyBackend(): boolean {
  return useFileBackend() || macKeychainKeyMode()
}

function keychainItem(): MasterKeyItem {
  return { service: masterKeyService(QA_IDENTITY_BUILD), account: masterKeyAccount(app.getPath('userData')) }
}

/** Set once the Keychain fails to answer; the file backend serves the rest of this run without more 3 s waits. */
let _keychainDown = false
let _keyInKeychain = false
/** Read-only probe result for masterKeyLocation() before any key is loaded. */
let _probedInKeychain: boolean | null = null

/** Where this profile's master key lives: the login Keychain, or the file in userData. */
export function masterKeyLocation(): 'keychain' | 'file' {
  if (_key) return _keyInKeychain ? 'keychain' : 'file'
  if (!macKeychainKeyMode() || _keychainDown) return 'file'
  if (_probedInKeychain === null) {
    try {
      _probedInKeychain = readMasterKey(keychainItem()) !== null
    } catch {
      _keychainDown = true
      return 'file'
    }
  }
  return _probedInKeychain ? 'keychain' : 'file'
}

/**
 * Before a recovery puts the profile away: may its key still be in the Keychain? One that was silent when the app first
 * asked is not asked again in this run, so until the next start a good key looks lost. `null`: the key is really gone.
 */
export function masterKeyOutOfReach(): 'silent' | 'back' | null {
  if (!macKeychainKeyMode() || !_keychainDown) return null
  try {
    if (readMasterKey(keychainItem())) return 'back'
    _keychainDown = false // it answers and holds no key of this profile: the next one can be stored there
    return null
  } catch {
    return 'silent' // also an item that is no key: nothing could be stored in its place either
  }
}

/** Encryption facts for the settings view (hasEncryption mirrors store.encryptionAvailable: always true). */
export function encryptionView(): { hasEncryption: boolean; masterKeyInKeychain: boolean } {
  return { hasEncryption: true, masterKeyInKeychain: masterKeyLocation() === 'keychain' }
}

/**
 * Resolve the key through the Keychain, or null to continue with the file backend unchanged.
 *  - item present: it wins; an identical secret-key.bin means migration finished, so the file goes; a DIFFERENT
 *    32-byte file is newer and wins (see below);
 *  - no item and a raw 32-byte file: store, read back, compare, and only then remove the file. Any failure keeps
 *    the file as the only copy and the migration retries next launch.
 */
function keyFromKeychain(p: string, item: MasterKeyItem, stored: Buffer | null, fileBuf: Buffer | null): Buffer | null {
  let key = stored
  if (key && fileBuf?.length === 32 && !fileBuf.equals(key)) {
    // Migration always removes the file after a verified write, so a different 32-byte file is NEWER than the item
    // (a rollback to a file-backend build minted it). The file is authoritative. Keep the stale item's bytes in a
    // recovery folder first, delete the item, then migrate the file the normal verified way. Any failure here keeps
    // the file in use and leaves the item untouched: neither copy is destroyed before the other is safe.
    try {
      const archive = join(dirname(p), `.metis-recovery-stale-${Date.now()}`)
      mkdirSync(archive, { recursive: true, mode: 0o700 })
      persistKeyFileAtomically(join(archive, `${KEY_FILE}.keychain-stale`), key)
      if (!deleteMasterKey(item)) return null
    } catch {
      return null
    }
    key = null
  }
  if (!key) {
    if (fileBuf?.length !== 32) return null
    try {
      storeMasterKey(item, fileBuf) // add + read back + byte compare; throws on any mismatch
    } catch {
      return null
    }
    key = fileBuf
  }
  _keyInKeychain = true
  if (fileBuf?.equals(key)) {
    try {
      rmSync(p)
    } catch {
      /* the identical copy stays; removal retries next launch */
    }
  }
  return key
}

function loadKey({
  createIfMissing,
  allowKeychainMigration = false
}: {
  /** Generate and persist a key when this profile has none. Writes only: a decrypt never creates a key. */
  createIfMissing: boolean
  /** Explicit user write only: may ask the original Keychain to unwrap a legacy wrapped key. */
  allowKeychainMigration?: boolean
}): Buffer {
  if (_key) return _key

  const p = join(app.getPath('userData'), KEY_FILE)
  // Dev/QA opt out of macOS Keychain / Windows DPAPI so a first settings write cannot prompt.
  // Production ignores the env: availability alone is not consent to store a raw key.
  const localKeystoreForced = localKeystoreEnabled()
  // Do not even probe Keychain when the file backend is forced. On macOS that synchronous probe can
  // display a credential dialog behind onboarding and block the first settings save before the UI can
  // explain what happened. The forced local keystore is deliberately independent of that OS service.
  // The file backend is the default for unpackaged/dev runs. Never create a Keychain-wrapped key in
  // that mode: a later test/build or a different unsigned binary must remain able to use the raw local
  // keystore without inheriting a signature-bound credential it cannot unlock. The macOS `security`
  // master key is the same kind of opt-out: a failed `security` call keeps an existing raw file (the
  // only copy) and must not fall through into safeStorage. Production still refuses to create one.
  const canWrap = isPackagedBuild() && !localKeystoreForced && !macKeychainSelected() && isKeychainAvailable()

  let item: MasterKeyItem | null = null
  let stored: Buffer | null = null
  if (macKeychainKeyMode() && !_keychainDown) {
    try {
      item = keychainItem()
      stored = readMasterKey(item)
    } catch {
      item = null
      _keychainDown = true
    }
  }

  // A zero-byte key file (what a crash during first key creation leaves) holds no key. It counts as absent
  // only while no other encrypted profile file exists; beside one, it fails closed like any unreadable key.
  let zeroByteKeyFile = false
  const hasKeyFile = existsSync(p)
  if (item && stored && !hasKeyFile) {
    _keyInKeychain = true
    return (_key = stored)
  }
  if (hasKeyFile) {
    const buf = readFileOrNull(p)
    if (!buf) throw new KeychainKeyRecoveryError()
    zeroByteKeyFile = buf.length === 0
    const viaKeychain = item ? keyFromKeychain(p, item, stored, buf) : null
    if (viaKeychain) return (_key = viaKeychain)
    if (canWrap) {
      if (zeroByteKeyFile) {
        // no key: handled below, the same as the unwrapped keystore
      } else if (buf.length === 32) {
        // Legacy raw key written before KEK support — migrate to wrapped format now. Atomic, because
        // this fires on the boot read path for every upgrading Windows user and the file is the only
        // copy of the KEK (see persistKeyFileAtomically).
        _key = buf
        try {
          persistKeyFileAtomically(p, safeStorage.encryptString(buf.toString('base64')))
        } catch {
          // Migration is best-effort; the raw key is still usable this session and retried next launch.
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
          if (unwrapped.length === 32) _key = unwrapped
          else throw new KeychainKeyRecoveryError()
        } catch (e) {
          if (e instanceof KeychainKeyRecoveryError) throw e
          throw new KeychainKeyRecoveryError()
        }
      }
    } else if (isProductionKeystoreBuild() && !macKeychainKeyMode()) {
      // Never use a raw key, and never replace a wrapped key with raw bytes, while OS storage is down.
      // The file stays byte-intact so a later Keychain/DPAPI recovery can still migrate it.
      // macOS Keychain mode is exempt: a failed migration keeps using the existing raw file (the only copy).
      if (buf.length === 32) {
        warnKeystoreOnce('prod-refused')
        throw new FileKeystoreRefusedError()
      }
      if (buf.length > 0) throw new KeychainKeyRecoveryError()
    } else {
      // Dev/QA, or a production Keychain migration that did not take the file. A raw key stays usable.
      // Only dev/QA may unwrap a wrapped key onto raw bytes.
      if (buf.length === 32) {
        if (!isProductionKeystoreBuild()) warnKeystoreOnce('dev-qa-active')
        _key = buf
      } else if (!isProductionKeystoreBuild() && allowKeychainMigration && !localKeystoreForced && buf.length > 0) {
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
          warnKeystoreOnce('dev-qa-active')
          _key = unwrapped
        } catch (e) {
          if (e instanceof KeychainKeyRecoveryError) throw e
          throw new KeychainKeyRecoveryError()
        }
      } else if (buf.length > 0) {
        // Non-empty but not a raw key — almost certainly a safeStorage-WRAPPED key written
        // when the keychain WAS available (availability has since flipped to false). Regenerating
        // here would silently destroy every existing encrypted secret, session, and transcript
        // content-key. Fail-closed: refuse to overwrite so the data stays recoverable once the
        // keychain returns. (A genuinely zero-byte file holds no key and falls through to the no-key
        // case below.)
        throw new KeychainKeyRecoveryError()
      }
      // else (empty file): no key, handled below.
    }
    if (_key) return _key
  }

  // This profile holds no key: no key file, or a zero-byte one. Only a write creates the key. A decrypt
  // fails here instead: a key generated now can never open bytes written before it, and generating one
  // would leave secret-key.bin behind as a side effect of a read.
  const dir = app.getPath('userData')
  const orphaned = encryptedProfileFilesExist(dir)
  if (orphaned && zeroByteKeyFile) throw new KeychainKeyRecoveryError()
  if (!createIfMissing) throw new ProfileKeyMissingError()
  // Minting beside encrypted files would silently orphan every secret already written under the lost key.
  if (orphaned) throw new KeychainKeyRecoveryError()

  mkdirSync(dir, { recursive: true })

  // Atomic, and cached only once it is on disk: a key that never reached the file must not encrypt anything.
  const fresh = randomBytes(32)
  if (item) {
    try {
      storeMasterKey(item, fresh)
      _keyInKeychain = true
      return (_key = fresh)
    } catch {
      /* Keychain unavailable. Dev/QA persist a raw file below; production refuses that write. */
    }
  }
  if (!canWrap && isProductionKeystoreBuild()) {
    warnKeystoreOnce('prod-refused')
    throw new FileKeystoreRefusedError()
  }
  persistKeyFileAtomically(p, canWrap ? safeStorage.encryptString(fresh.toString('base64')) : fresh)
  if (!canWrap) warnKeystoreOnce('dev-qa-active')
  _key = fresh
  return _key
}

/** Clear the in-memory key after an explicit profile archive so the next write creates a fresh key. */
export function resetSecretKeyCache(): void {
  _key = null
  _keyInKeychain = false
  _probedInKeychain = null
  warnedKeystore.clear()
}

/**
 * Archive step for the explicit profile recovery: the Keychain item is the key of the profile being archived, so it
 * moves into the recovery folder with the other files (under the key file's name, with a .keychain suffix when a
 * file key was archived too) and the item is deleted, so a fresh profile cannot inherit it. If the item cannot be read
 * it stays; a new key never overwrites it. Then the in-memory key is dropped.
 */
export function archiveMasterKeyForRecovery(backupDir: string, archivedFiles: readonly string[]): void {
  try {
    if (macKeychainKeyMode()) {
      const item = keychainItem()
      const key = readMasterKey(item)
      if (key) {
        const name = archivedFiles.includes(KEY_FILE) ? `${KEY_FILE}.keychain` : KEY_FILE
        persistKeyFileAtomically(join(backupDir, name), key)
        deleteMasterKey(item)
      }
    }
  } catch {
    /* an unreadable item is left in place; nothing is deleted without a copy */
  }
  resetSecretKeyCache()
}

/** True when this profile already holds a file key — i.e. there is existing state to protect. */
function fileKeyExists(): boolean {
  try {
    return existsSync(join(app.getPath('userData'), KEY_FILE))
  } catch {
    return false
  }
}

/** Pure-read state of the file backend key. Never creates or rewrites secret-key.bin. */
export function fileKeyState(): 'absent' | 'locked' | 'available' {
  let p: string
  try {
    p = join(app.getPath('userData'), KEY_FILE)
  } catch {
    return 'absent'
  }
  if (!existsSync(p)) return masterKeyLocation() === 'keychain' ? 'available' : 'absent'
  let buf: Buffer
  try {
    buf = readFileSync(p)
  } catch {
    return 'locked'
  }
  if (buf.length === 0) return encryptedProfileFilesExist(dirname(p)) ? 'locked' : 'absent'
  if (buf.length === 32) {
    // A raw key cannot be used in production until OS credential storage can wrap or hold it.
    if (isProductionKeystoreBuild() && !isKeychainAvailable() && !macKeychainKeyMode()) return 'locked'
    return 'available'
  }
  if (localKeystoreEnabled() || !isKeychainAvailable()) return 'locked'
  try {
    return Buffer.from(safeStorage.decryptString(buf), 'base64').length === 32 ? 'available' : 'locked'
  } catch {
    return 'locked'
  }
}

/**
 * Prepare the file keystore for an explicit user-initiated write. This is the
 * only path allowed to ask the original Keychain to unlock and migrate a
 * legacy wrapped file key; ordinary reads remain prompt-free and fail closed.
 *
 * It runs even when the file backend is NOT the active backend, provided this profile already has a
 * secret-key.bin. That is the Windows-after-DPAPI case: settings.json (ATKENC2), key-<provider>.bin
 * (ATKAES1) and transcript 'F:' content keys written by an earlier forced-local-keystore build are
 * still encrypted under that file key, so a write must fail closed here rather than quietly replace
 * them with fresh safeStorage-backed state. A profile with no key file (fresh install) is untouched —
 * this never CREATES a key for a backend that would not otherwise use one.
 */
export function prepareFileKeyForWrite(): void {
  if (useFileBackend() || fileKeyExists()) loadKey({ createIfMissing: true, allowKeychainMigration: true })
}

/**
 * Encrypt `data` with AES-256-GCM using the per-install file key.
 * Output format: [12-byte IV][16-byte authTag][ciphertext].
 *
 * Every call uses a fresh IV so identical plaintexts produce distinct ciphertexts.
 * The returned Buffer is what callers write directly to disk.
 */
export function encryptSecret(data: string | Buffer): Buffer {
  const key = loadKey({ createIfMissing: true })
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv(ALG, key, iv)
  const input = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()])
  const authTag = cipher.getAuthTag() // always TAG_LEN (16) bytes for GCM
  return Buffer.concat([iv, authTag, ciphertext])
}

/**
 * Decrypt a buffer produced by `encryptSecret`.
 * Throws if the buffer is too short, this profile has no file key (a decrypt never creates one), the authentication tag is wrong, or the key doesn't match.
 * Callers should catch and treat as "not our format" to trigger safeStorage migration.
 */
export function decryptSecret(buf: Buffer): string {
  if (buf.length < IV_LEN + TAG_LEN) {
    // A valid envelope is [12 IV][16 tag][N ciphertext]; N may be 0 (empty plaintext encrypts
    // to exactly IV_LEN+TAG_LEN bytes), so the floor is IV_LEN+TAG_LEN, not +1.
    throw new Error('secrets: buffer too short to be a valid AES-GCM ciphertext')
  }
  const key = loadKey({ createIfMissing: false })
  const iv = buf.subarray(0, IV_LEN)
  const authTag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN)
  const ciphertext = buf.subarray(IV_LEN + TAG_LEN)
  const decipher = createDecipheriv(ALG, key, iv)
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}
