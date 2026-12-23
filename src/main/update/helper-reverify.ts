import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { HelperVerdict } from '@shared/update-lifecycle'
import type { PackageRuntimeContract } from '../features/components/speech-pack/package-contract'
import { execFileNoShell } from '../infra/process/exec-file'
import { setHelperTrust } from './helper-quarantine'

export interface CodeIdentityLike {
  teamId: string
  adhoc: boolean
}

export interface HelperReverifyDeps {
  platform: NodeJS.Platform
  arch: string
  resourcesPath: string
  /** The .app bundle path on macOS, or null. */
  appBundlePath: string | null
  contract(): Promise<PackageRuntimeContract>
  fileExists(path: string): boolean
  /** `codesign --verify --strict`: true when the exit code is 0. `'timeout'`: no answer, so nothing is known. */
  codesignVerify(path: string): Promise<boolean | 'timeout'>
  getCodeIdentity(path: string): Promise<CodeIdentityLike | 'timeout' | null>
  /** Hex sha256 of a file, or null when unreadable. */
  sha256File(path: string): Promise<string | null>
  /** Reason codes only; never a path, a team id or a cdhash. */
  log(message: string): void
}

const CODESIGN_TIMEOUT_MS = 10_000

export function codesignVerifyFixedTool(path: string): Promise<boolean | 'timeout'> {
  return new Promise((resolve) => {
    execFileNoShell(
      '/usr/bin/codesign',
      ['--verify', '--strict', path],
      { shell: false, timeout: CODESIGN_TIMEOUT_MS, windowsHide: true },
      // `killed` is Node ending it at the limit: a slow disk or antivirus, not a bad signature.
      (error) => resolve(error === null ? true : (error as { killed?: boolean }).killed ? 'timeout' : false)
    )
  })
}

export function sha256FileStreaming(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', () => resolve(null))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function macHelpers(deps: HelperReverifyDeps): Array<{ id: string; path: string }> {
  const arch = deps.arch === 'x64' ? 'x64' : 'arm64'
  return [
    { id: 'mac-helper', path: join(deps.resourcesPath, 'mac-helper', 'metis-mac-helper') },
    { id: 'managed-node', path: join(deps.resourcesPath, 'managed-node', arch, 'bin', 'node') }
  ]
}

async function verifyMacHelpers(deps: HelperReverifyDeps): Promise<HelperVerdict[]> {
  const verdicts: HelperVerdict[] = []
  const present = macHelpers(deps).filter((h) => {
    const exists = deps.fileExists(h.path)
    if (!exists) verdicts.push({ id: h.id, result: 'skipped', reason: 'absent' })
    return exists
  })
  // Step 1: every helper must pass the OS signature check BEFORE mac-helper is trusted to read identities.
  const signed = new Map<string, boolean | 'timeout'>()
  for (const h of present) signed.set(h.id, await deps.codesignVerify(h.path))
  const helperTrusted = signed.get('mac-helper') === true
  let appTeam: string | null = null
  let appSigned = false
  // The identity reader and the app it is compared with: with either unanswered, no helper can be judged.
  let unknown = signed.get('mac-helper') === 'timeout'
  if (helperTrusted && deps.appBundlePath) {
    const app = await deps.getCodeIdentity(deps.appBundlePath)
    if (app === 'timeout') unknown = true
    else if (app && !app.adhoc && app.teamId !== '') {
      appSigned = true
      appTeam = app.teamId
    }
  }
  const late = (id: string): HelperVerdict => ({ id, result: 'skipped', reason: 'timeout' })
  for (const h of present) {
    if (signed.get(h.id) === 'timeout') {
      verdicts.push(late(h.id))
      continue
    }
    if (signed.get(h.id) !== true) {
      verdicts.push({ id: h.id, result: 'fail', reason: 'codesign' })
      continue
    }
    if (unknown) {
      verdicts.push(late(h.id))
      continue
    }
    if (!appSigned || !helperTrusted) {
      verdicts.push({ id: h.id, result: 'integrity-only' })
      continue
    }
    const identity = await deps.getCodeIdentity(h.path)
    if (identity === 'timeout') {
      verdicts.push(late(h.id))
      continue
    }
    verdicts.push(
      identity !== null && identity.teamId === appTeam
        ? { id: h.id, result: 'pass' }
        : { id: h.id, result: 'fail', reason: 'team-mismatch' }
    )
  }
  return verdicts
}

async function verifyInventory(deps: HelperReverifyDeps): Promise<HelperVerdict> {
  const contract = await deps.contract()
  if (contract.status !== 'verified') return { id: 'inventory', result: 'skipped-no-inventory' }
  for (const entry of contract.inventory.coreFiles) {
    const actual = await deps.sha256File(join(deps.resourcesPath, entry.path))
    if (actual === null) return { id: 'inventory', result: 'fail', reason: 'missing' }
    if (actual !== entry.sha256) return { id: 'inventory', result: 'fail', reason: 'sha-mismatch' }
  }
  return { id: 'inventory', result: 'pass' }
}

/**
 * Re-check native helpers after an update installed. macOS: signature check, then team-id match against the
 * app when the app is signed (unsigned or ad hoc builds are `integrity-only`). Every platform: the package
 * inventory's core-file hashes. Any failure quarantines helpers (they are not spawned) until a later boot passes.
 */
export async function reverifyHelpers(deps: HelperReverifyDeps): Promise<HelperVerdict[]> {
  const verdicts: HelperVerdict[] = []
  if (deps.platform === 'darwin') verdicts.push(...(await verifyMacHelpers(deps)))
  verdicts.push(await verifyInventory(deps))
  const failed = verdicts.filter((v) => v.result === 'fail')
  const unanswered = verdicts.some((v) => v.reason === 'timeout')
  setHelperTrust(failed.length > 0 || unanswered ? 'quarantined' : 'trusted')
  deps.log(
    failed.length > 0
      ? `[updater] helper re-verification failed: ${failed.map((v) => `${v.id}:${v.reason ?? 'fail'}`).join(',')}`
      : `[updater] helper re-verification ${unanswered ? 'timed out' : 'passed'}`
  )
  return verdicts
}

export function defaultHelperReverifyDeps(base: {
  platform: NodeJS.Platform
  arch: string
  resourcesPath: string
  appBundlePath: string | null
  contract(): Promise<PackageRuntimeContract>
  getCodeIdentity(path: string): Promise<CodeIdentityLike | 'timeout' | null>
  log(message: string): void
}): HelperReverifyDeps {
  return {
    ...base,
    fileExists: existsSync,
    codesignVerify: codesignVerifyFixedTool,
    sha256File: sha256FileStreaming
  }
}
