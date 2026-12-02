/**
 * Hash-pinned dependency tree for a managed CLI that needs `npm ci` (the Dust CLI, SEC-06). Everything here runs
 * BEFORE the installer writes or spawns anything: the reviewed lockfile is checked against its pinned sha256, its
 * entries and the package manifest, and the one native module (keytar) is downloaded, hash-checked and held in memory.
 * `npm ci --ignore-scripts` then installs the lockfile, and keytar.node is placed from the verified bytes.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { readTarEntries } from './cli-installer-tar'

/** The subset of an npm lockfile (lockfileVersion 3) the installer reads and checks. */
export interface NpmLockfile {
  name?: string
  version?: string
  lockfileVersion?: number
  packages?: Record<
    string,
    {
      version?: string
      resolved?: string
      integrity?: string
      inBundle?: boolean
      link?: boolean
      dependencies?: Record<string, string>
    }
  >
}

export interface PinnedNativeDeps {
  /** Reviewed lockfile, bundled into the app. Its canonical text must hash to `lockfileSha256`. */
  lockfile: NpmLockfile
  lockfileSha256: string
  /** keytar's N-API prebuilt module per `${process.platform}-${process.arch}`, each pinned by archive sha256. */
  keytar: { version: string; archives: Record<string, { url: string; sha256: string }> }
}

const SHA512_SRI = /^sha512-[A-Za-z0-9+/]{86}==$/
const NPM_REGISTRY_PREFIX = 'https://registry.npmjs.org/'
const KEYTAR_NODE_ENTRY = 'build/Release/keytar.node'
const KEYTAR_ARCHIVE_MAX_BYTES = 4 * 1024 * 1024
const PACKAGE_MANIFEST_ENTRY = 'package/package.json'

/** The text npm writes for a lockfile (two-space JSON, trailing newline); `lockfileSha256` covers exactly this. */
export function lockfileText(lock: NpmLockfile): string {
  return JSON.stringify(lock, null, 2) + '\n'
}

/**
 * Fail closed unless `lock` is the reviewed lockfile: its text hashes to `sha256`, it describes `expected`, and every
 * package is fixed by a sha512 integrity at the npm registry. A package bundled inside another package's tarball
 * (`inBundle`, as the `npm` dependency's own tree is) has no integrity of its own but must sit under a package that
 * is in the lockfile, whose integrity covers it. No link, git, file or other-host source is accepted.
 */
export function assertReviewedLockfile(
  lock: NpmLockfile,
  sha256: string,
  expected: { name: string; version: string }
): void {
  if (createHash('sha256').update(lockfileText(lock)).digest('hex') !== sha256) {
    throw new Error('Dust CLI lockfile does not match the reviewed hash; nothing was installed')
  }
  const packages = lock.packages
  const root = packages?.['']
  if (lock.lockfileVersion !== 3 || !packages || !root) throw new Error('Dust CLI lockfile has an unexpected format')
  if (root.version !== expected.version || lock.name !== expected.name) {
    throw new Error(`Dust CLI lockfile is for ${lock.name}@${root.version}, not ${expected.name}@${expected.version}`)
  }
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue
    const bad = (why: string): Error => new Error(`Dust CLI lockfile entry '${path}' ${why}; nothing was installed`)
    if (entry.link) throw bad('is a link')
    if (entry.inBundle) {
      const at = path.lastIndexOf('/node_modules/')
      const parent = at < 0 ? '' : path.slice(0, at)
      if (!parent || !packages[parent]) throw bad('is bundled but its parent package is absent')
      continue
    }
    if (typeof entry.integrity !== 'string' || !SHA512_SRI.test(entry.integrity)) throw bad('lacks a sha512 integrity')
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(NPM_REGISTRY_PREFIX)) {
      throw bad('does not resolve to the npm registry')
    }
  }
}

/** Read the keytar download as a stream and stop as soon as it passes the cap, so an oversized body is never held. */
async function readCapped(res: Response): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'))
  const tooLarge = (): Error => new Error('keytar archive is larger than expected; nothing was installed')
  if (Number.isFinite(declared) && declared > KEYTAR_ARCHIVE_MAX_BYTES) throw tooLarge()
  const reader = res.body?.getReader()
  if (!reader) throw new Error('keytar download had no body; nothing was installed')
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > KEYTAR_ARCHIVE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw tooLarge()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/** Fetch keytar's prebuilt archive for this platform, check its pinned sha256, and return only keytar.node. */
async function fetchPinnedKeytar(deps: PinnedNativeDeps, signal: AbortSignal | undefined): Promise<Buffer> {
  const key = `${process.platform}-${process.arch}`
  const pin = Object.hasOwn(deps.keytar.archives, key) ? deps.keytar.archives[key] : undefined
  if (!pin) throw new Error(`Dust CLI has no reviewed keytar build for ${key}; nothing was installed`)
  const res = await fetch(pin.url, { signal })
  if (!res.ok) throw new Error(`keytar download failed: HTTP ${res.status}; nothing was installed`)
  const bytes = await readCapped(res)
  if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256.toLowerCase()) {
    throw new Error(`keytar archive sha256 does not match the pin for ${key}; nothing was installed`)
  }
  const entry = readTarEntries(gunzipSync(bytes)).find(
    (e) => e.name === KEYTAR_NODE_ENTRY && (e.type === '0' || e.type === '')
  )
  if (!entry?.data.length) throw new Error(`keytar archive has no ${KEYTAR_NODE_ENTRY}; nothing was installed`)
  return entry.data
}

/** npm ci refuses a manifest that disagrees with the lockfile, so check it up front from the in-memory tarball. */
function assertLockMatchesTarball(lock: NpmLockfile, tarball: Buffer): void {
  const manifestEntry = readTarEntries(gunzipSync(tarball)).find(
    (e) => e.name === PACKAGE_MANIFEST_ENTRY && (e.type === '0' || e.type === '')
  )
  if (!manifestEntry) throw new Error('Dust CLI tarball has no package.json; nothing was installed')
  const manifest = JSON.parse(manifestEntry.data.toString('utf8')) as { dependencies?: Record<string, string> }
  const sorted = (deps: Record<string, string> | undefined): string =>
    JSON.stringify(Object.entries(deps ?? {}).sort(([a], [b]) => a.localeCompare(b)))
  if (sorted(manifest.dependencies) !== sorted(lock.packages?.['']?.dependencies)) {
    throw new Error('Dust CLI lockfile does not match the package.json dependencies; nothing was installed')
  }
}

export interface VerifiedNativeDeps {
  lockfile: NpmLockfile
  lockText: string
  keytarNode: Buffer
}

/**
 * Check every pin for `spec` before anything is written: the lockfile hash and entries, the lockfile against the
 * already-verified in-memory `tarball`, then the keytar archive. A package that needs `npm ci` with no pins is refused
 * instead of falling back to a range install.
 */
export async function verifyPinnedNativeDeps(
  spec: { npmPackage: string; pinnedDeps?: PinnedNativeDeps },
  version: string,
  tarball: Buffer,
  signal: AbortSignal | undefined
): Promise<VerifiedNativeDeps> {
  const deps = spec.pinnedDeps
  if (!deps) throw new Error(`${spec.npmPackage} has no reviewed dependency lockfile; nothing was installed`)
  assertReviewedLockfile(deps.lockfile, deps.lockfileSha256, { name: spec.npmPackage, version })
  assertLockMatchesTarball(deps.lockfile, tarball)
  const keytarNode = await fetchPinnedKeytar(deps, signal)
  return { lockfile: deps.lockfile, lockText: lockfileText(deps.lockfile), keytarNode }
}

/**
 * Prepare the extracted package for `npm ci`: runtime dependencies only (the lockfile covers no devDependencies),
 * then write the reviewed lockfile as npm-shrinkwrap.json, which npm prefers over any lockfile the tarball carries.
 */
export async function writeLockedManifest(packageDir: string, lockText: string): Promise<void> {
  const manifestPath = join(packageDir, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { devDependencies?: unknown }
  delete manifest.devDependencies
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  await writeFile(join(packageDir, 'npm-shrinkwrap.json'), lockText, 'utf8')
}

/** Put the sha256-verified keytar.node where keytar's lib/keytar.js loads it (`../build/Release/keytar.node`). */
export async function placeKeytarNative(packageDir: string, keytarNode: Buffer): Promise<void> {
  const release = join(packageDir, 'node_modules', 'keytar', 'build', 'Release')
  await mkdir(release, { recursive: true })
  await writeFile(join(release, 'keytar.node'), keytarNode)
}
