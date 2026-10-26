/**
 * Reviewed pin for the Microsoft Visual C++ redistributable that Métis signs, bundles and runs with
 * /quiet on Windows (SEC-T H5). The artifact is verified before it is bundled; any mismatch, or an
 * unset pin, fails closed.
 *
 * BLOCKED_EXTERNAL: the values below are intentionally empty. They can only be learned from the
 * official file. Owner/CI steps:
 *   1. On a trusted Windows machine, download the exact version from Microsoft's versioned,
 *      immutable download.visualstudio.microsoft.com URL (resolve the aka.ms link once, record the
 *      final URL; do not keep the aka.ms redirect).
 *   2. Verify Microsoft's signature: `Get-AuthenticodeSignature .\vc_redist.x64.exe` must be
 *      Valid, with subject "Microsoft Corporation".
 *   3. Record `(Get-FileHash -Algorithm SHA256 .\vc_redist.x64.exe).Hash.ToLower()`, the byte size,
 *      the version and the final URL here, in a reviewed commit.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

/** @type {{ version: string, url: string, sha256: string, size: number }} */
export const VC_REDIST_PIN = Object.freeze({
  version: '',
  url: '',
  sha256: '',
  size: 0
})

/** Throws unless the pin is complete, well formed and not a redirect URL. */
export function assertPinConfigured(pin = VC_REDIST_PIN) {
  if (!pin.url || !pin.sha256 || !pin.size || !pin.version) {
    throw new Error(
      'vc_redist pin is not configured (scripts/lib/vcredist-pin.mjs): refusing to download or bundle an unverified VC++ runtime'
    )
  }
  if (!/^https:\/\//.test(pin.url) || /(^|\/\/)aka\.ms\//.test(pin.url)) {
    throw new Error('vc_redist pin url must be a versioned https URL, not an aka.ms redirect')
  }
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) throw new Error('vc_redist pin sha256 must be 64 lowercase hex characters')
  if (!Number.isInteger(pin.size) || pin.size <= 0) throw new Error('vc_redist pin size must be a positive integer')
}

/** Throws unless the file at `path` matches the pinned size and sha256. */
export function verifyVcRedistFile(path, pin = VC_REDIST_PIN) {
  assertPinConfigured(pin)
  const size = statSync(path).size
  if (size !== pin.size) throw new Error(`vc_redist size mismatch: expected ${pin.size}, got ${size}`)
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
  if (actual !== pin.sha256) throw new Error(`vc_redist sha256 mismatch: expected ${pin.sha256}, got ${actual}`)
}

/** Ensure `dest` holds the pinned file. A cached file that fails verification is discarded; a fresh
 *  download is verified in a temporary path and only then moved into place. */
export async function provisionVcRedist(dest, downloadFn, pin = VC_REDIST_PIN) {
  assertPinConfigured(pin)
  mkdirSync(dirname(dest), { recursive: true })
  if (existsSync(dest)) {
    try {
      verifyVcRedistFile(dest, pin)
      return
    } catch {
      rmSync(dest, { force: true })
    }
  }
  const partial = `${dest}.partial`
  rmSync(partial, { force: true })
  try {
    await downloadFn(pin.url, partial)
    verifyVcRedistFile(partial, pin)
    renameSync(partial, dest)
  } finally {
    rmSync(partial, { force: true })
  }
}
