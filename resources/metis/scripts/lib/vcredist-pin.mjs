/**
 * Reviewed pin for the Microsoft Visual C++ redistributable that Métis signs, bundles and runs with
 * /quiet on Windows (SEC-T H5). The artifact is verified before it is bundled; any mismatch, or an
 * unset pin, fails closed.
 *
 * Recorded 2026-10-26 (owner-authorized): the aka.ms/vs/17/release/vc_redist.x64.exe link resolved to the
 * versioned URL below, whose path embeds the file's SHA-256; the downloaded bytes hash to exactly that value.
 * Authenticode chain read from the PE: Microsoft Corporation <- Microsoft Code Signing PCA 2011 <- Microsoft
 * Root Certificate Authority 2011; FileVersion 14.44.35211.0. To move to a newer build, repeat on a trusted
 * machine (`Get-AuthenticodeSignature` must be Valid / "Microsoft Corporation"; record URL, hash, size, version).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

/** @type {{ version: string, url: string, sha256: string, size: number }} */
export const VC_REDIST_PIN = Object.freeze({
  version: '14.44.35211.0',
  url: 'https://download.visualstudio.microsoft.com/download/pr/990c720a-46ce-4dc7-87b9-c2eb615d34b9/CC0FF0EB1DC3F5188AE6300FAEF32BF5BEEBA4BDD6E8E445A9184072096B713B/VC_redist.x64.exe',
  sha256: 'cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b',
  size: 25635768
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
