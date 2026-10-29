#!/usr/bin/env node
/**
 * Cross-user DPAPI probe. Runs as ONE Windows user against ONE directory holding what the packaged app wrote:
 * `Local State` (Chromium OSCrypt's master key, itself DPAPI-protected for the user that ran the app) and the
 * encrypted files built on it (`key-<provider>.bin`, `secret-key.bin`, `key-mcp-*.bin`).
 *
 * The app encrypts those files with Electron `safeStorage` (src/main/store.ts, src/main/secrets.ts): on Windows
 * that is `v10` + 12-byte nonce + AES-256-GCM, keyed by the `os_crypt.encrypted_key` in `Local State`, which is
 * `DPAPI` + a CurrentUser-scope DPAPI blob. So a copied file is only as readable as that blob.
 *
 * The probe (a) unprotects the master key with DPAPI in the CURRENT user's scope, (b) if that works, decrypts the
 * named file and compares the plaintext to `--expect`, and (c) proves the primitive itself works for this user by
 * round-tripping a fresh blob. It prints one JSON object with outcomes, never a key, plaintext or path:
 *   outcome 'decrypted'  master key unwrapped and the file decrypted to the expected plaintext
 *   outcome 'denied'     DPAPI refused to unwrap the master key for this user
 *   outcome 'error'      anything else (file missing, malformed)
 *
 * Usage: node dpapi-probe.mjs --dir <dir> --file <name.bin> --expect <plaintext> --out <result.json>
 */
import { execFileSync } from 'node:child_process'
import { createDecipheriv } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DPAPI_PREFIX = Buffer.from('DPAPI', 'ascii')
const V10 = Buffer.from('v10', 'ascii')
const NONCE_BYTES = 12
const TAG_BYTES = 16

export class ProbeError extends Error {
  constructor(code) {
    super(code)
    this.name = 'ProbeError'
    this.code = code
  }
}

/** The DPAPI blob (prefix stripped) inside a Chromium `Local State` JSON text. */
export function extractDpapiBlob(localStateText) {
  let parsed
  try {
    parsed = JSON.parse(localStateText)
  } catch {
    throw new ProbeError('local_state_unparseable')
  }
  const encoded = parsed?.os_crypt?.encrypted_key
  if (typeof encoded !== 'string' || encoded === '') throw new ProbeError('local_state_no_master_key')
  const raw = Buffer.from(encoded, 'base64')
  if (raw.length <= DPAPI_PREFIX.length || !raw.subarray(0, DPAPI_PREFIX.length).equals(DPAPI_PREFIX)) {
    throw new ProbeError('master_key_not_dpapi')
  }
  return raw.subarray(DPAPI_PREFIX.length)
}

/** True iff the buffer has the Chromium OSCrypt v10 envelope (what safeStorage.encryptString wrote on Windows). */
export function isV10Blob(blob) {
  return blob.length > V10.length + NONCE_BYTES + TAG_BYTES && blob.subarray(0, V10.length).equals(V10)
}

/** Decrypt a `v10` envelope with the 32-byte master key: v10 | nonce(12) | ciphertext | tag(16). */
export function decryptV10(masterKey, blob) {
  if (!isV10Blob(blob)) throw new ProbeError('file_not_v10')
  if (masterKey.length !== 32) throw new ProbeError('master_key_length')
  const nonce = blob.subarray(V10.length, V10.length + NONCE_BYTES)
  const tag = blob.subarray(blob.length - TAG_BYTES)
  const body = blob.subarray(V10.length + NONCE_BYTES, blob.length - TAG_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', masterKey, nonce)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()])
}

/** Classify a DPAPI failure: a CryptographicException is the OS refusing this user; anything else is an error. */
export function classifyUnprotectFailure(errorName) {
  return errorName === 'CryptographicException' ? 'denied' : 'error'
}

const POWERSHELL = path.win32.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)

export const UNPROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security;',
  'try {',
  '  $b = [Convert]::FromBase64String($env:ACC_BLOB);',
  '  $k = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
  '  [Console]::Out.Write([Convert]::ToBase64String($k))',
  '} catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; [Console]::Error.Write($e.GetType().Name); exit 3 }'
].join(' ')

const ROUNDTRIP_SCRIPT = [
  'Add-Type -AssemblyName System.Security;',
  'try {',
  '  $d = [byte[]](1,2,3,4,5,6,7,8);',
  '  $p = [System.Security.Cryptography.ProtectedData]::Protect($d, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
  '  $u = [System.Security.Cryptography.ProtectedData]::Unprotect($p, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
  '  if ($u.Length -eq 8) { [Console]::Out.Write("ok") } else { exit 4 }',
  '} catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; [Console]::Error.Write($e.GetType().Name); exit 3 }'
].join(' ')

function runPowerShell(script, env) {
  try {
    const stdout = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
      // Windows PowerShell 5.1 must not inherit a pwsh 7 PSModulePath.
      env: Object.fromEntries(
        Object.entries({ ...process.env, ...env }).filter(([key]) => key.toLowerCase() !== 'psmodulepath')
      ),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { ok: true, stdout }
  } catch (error) {
    return {
      ok: false,
      errorName:
        String(error?.stderr ?? '')
          .trim()
          .slice(0, 80) || 'UnknownError'
    }
  }
}

/** Run the probe in this user's context. Returns the content-free result object. */
export function probe({ dir, file, expect }) {
  const result = {
    outcome: 'error',
    code: null,
    dpapiRoundtrip: false,
    fileIsV10: null,
    plaintextMatches: null
  }
  const round = runPowerShell(ROUNDTRIP_SCRIPT, {})
  result.dpapiRoundtrip = round.ok && round.stdout.trim() === 'ok'

  let blob
  let encrypted
  try {
    blob = extractDpapiBlob(readFileSync(path.join(dir, 'Local State'), 'utf8'))
    encrypted = readFileSync(path.join(dir, file))
  } catch (error) {
    result.code = error instanceof ProbeError ? error.code : (error?.code ?? 'read_failed')
    return result
  }
  result.fileIsV10 = isV10Blob(encrypted)

  const unwrapped = runPowerShell(UNPROTECT_SCRIPT, {
    ACC_BLOB: blob.toString('base64')
  })
  if (!unwrapped.ok) {
    result.outcome = classifyUnprotectFailure(unwrapped.errorName)
    result.code = unwrapped.errorName
    return result
  }
  const masterKey = Buffer.from(unwrapped.stdout.trim(), 'base64')
  try {
    const plain = decryptV10(masterKey, encrypted)
    result.plaintextMatches = expect !== undefined ? plain.toString('utf8') === expect : null
    result.outcome = 'decrypted'
  } catch (error) {
    result.code = error instanceof ProbeError ? error.code : 'gcm_failed'
  } finally {
    masterKey.fill(0)
  }
  return result
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1]
  return args
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2))
  const result = probe({ dir: args.dir, file: args.file, expect: args.expect })
  if (args.out) writeFileSync(args.out, `${JSON.stringify(result)}\n`)
  else console.log(JSON.stringify(result))
}
