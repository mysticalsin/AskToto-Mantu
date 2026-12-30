import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { SpeechPackBuildProfile } from './profile'
import { readSpeechPackProfile } from './profile'

export interface PackageInventoryCoreFile {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
}

export interface PackageInventoryV1 {
  readonly schema: 1
  readonly profile: 'full' | 'lean'
  readonly platform: 'darwin' | 'win32'
  readonly arch: 'arm64' | 'x64' | 'universal'
  readonly appVersion: string
  readonly electronVersion: string
  readonly sourceCommit: string
  readonly coreFiles: readonly PackageInventoryCoreFile[]
  readonly identity: string
}

export type PackageRuntimeContract =
  | { status: 'verified'; profile: 'full' | 'lean'; inventory: PackageInventoryV1 }
  | { status: 'legacy-full'; profile: 'full'; inventory: null }
  | { status: 'development'; profile: 'development'; inventory: null }
  | {
      status: 'invalid'
      reason: 'profile-invalid' | 'profile-mismatch' | 'inventory-invalid' | 'target-mismatch' | 'inventory-missing'
      profile: null
      inventory: null
    }

export interface PackageRuntimeContractOptions {
  resourcesRoot: string
  compiledProfile: SpeechPackBuildProfile
  appVersion: string
  platform?: NodeJS.Platform
  arch?: string
  electronVersion?: string
}

const PROFILE_FILE = 'speech-pack-profile.json'
const INVENTORY_FILE = 'package-inventory.json'
/**
 * The lean mac arm64 package at 60f67d0b inventoried 4835 core files, including scoped
 * npm paths under managed-node (`@npmcli/...`). A 4096-file ceiling rejected that
 * inventory before any byte was checked, and `@` was not a legal path character.
 * 8192 covers that package and some growth, and it still refuses an unbounded list.
 * The packager (scripts/lib/package-inventory.mjs) uses the same ceiling and refuses to emit a
 * document this verifier cannot read.
 */
const MAX_INVENTORY_BYTES = 2 * 1024 * 1024
const MAX_INVENTORY_FILES = 8192
export const PACKAGE_INVENTORY_MAX_BYTES = MAX_INVENTORY_BYTES
export const PACKAGE_INVENTORY_MAX_FILES = MAX_INVENTORY_FILES
const HASH = /^[0-9a-f]{64}$/
const SOURCE_COMMIT = /^[0-9a-f]{40}$/
const SAFE_RESOURCE_PATH = /^[A-Za-z0-9@][A-Za-z0-9@._/+-]*$/

function invalid(reason: Extract<PackageRuntimeContract, { status: 'invalid' }>['reason']): PackageRuntimeContract {
  return { status: 'invalid', reason, profile: null, inventory: null }
}

async function readBoundedFile(path: string, maxBytes: number, bundleUid: bigint): Promise<Buffer | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    const maxSize = BigInt(maxBytes)
    const before = await lstat(path, { bigint: true })
    // A codesign pass may add another name for the same inode. A symlink is still rejected.
    // A file owned by someone other than the bundle is not the staged file.
    if (!before.isFile() || before.isSymbolicLink() || before.size > maxSize || before.uid !== bundleUid) return null
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const opened = await handle.stat({ bigint: true })
    if (
      !opened.isFile() ||
      opened.size > maxSize ||
      opened.uid !== bundleUid ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    )
      return null
    const bytes = Buffer.alloc(maxBytes + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > maxBytes) return null
    const after = await handle.stat({ bigint: true })
    const pathAfter = await lstat(path, { bigint: true })
    if (
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      pathAfter.dev !== opened.dev ||
      pathAfter.ino !== opened.ino ||
      pathAfter.size !== opened.size
    )
      return null
    return bytes.subarray(0, offset)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).join(',') === expected.join(',')
}

function isInventory(value: unknown): value is PackageInventoryV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (
    !exactKeys(record, [
      'schema',
      'profile',
      'platform',
      'arch',
      'appVersion',
      'electronVersion',
      'sourceCommit',
      'coreFiles',
      'identity'
    ]) ||
    record.schema !== 1 ||
    (record.profile !== 'full' && record.profile !== 'lean') ||
    (record.platform !== 'darwin' && record.platform !== 'win32') ||
    (record.arch !== 'arm64' && record.arch !== 'x64' && record.arch !== 'universal') ||
    typeof record.appVersion !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/.test(record.appVersion) ||
    typeof record.electronVersion !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(record.electronVersion) ||
    typeof record.sourceCommit !== 'string' ||
    !SOURCE_COMMIT.test(record.sourceCommit) ||
    !Array.isArray(record.coreFiles) ||
    record.coreFiles.length > MAX_INVENTORY_FILES ||
    typeof record.identity !== 'string' ||
    !HASH.test(record.identity)
  )
    return false

  let previousPath: string | null = null
  for (const item of record.coreFiles) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const file = item as Record<string, unknown>
    if (
      !exactKeys(file, ['path', 'bytes', 'sha256']) ||
      typeof file.path !== 'string' ||
      !SAFE_RESOURCE_PATH.test(file.path) ||
      file.path.includes('\\') ||
      file.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(file.bytes) ||
      (file.bytes as number) < 0 ||
      typeof file.sha256 !== 'string' ||
      !HASH.test(file.sha256) ||
      (previousPath !== null && file.path <= previousPath)
    )
      return false
    previousPath = file.path
  }
  return record.coreFiles.some((item) => (item as PackageInventoryCoreFile).path === PROFILE_FILE)
}

async function inventoriedFileMatches(
  resourcesRoot: string,
  entry: PackageInventoryCoreFile,
  bundleUid: bigint
): Promise<boolean> {
  if (isAbsolute(entry.path) || entry.path.includes('\\') || entry.path.split('/').some((part) => part === '..'))
    return false
  const full = join(resourcesRoot, ...entry.path.split('/'))
  const rel = relative(resourcesRoot, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
  const bytes = await readBoundedFile(full, entry.bytes, bundleUid)
  if (!bytes || bytes.byteLength !== entry.bytes) return false
  return createHash('sha256').update(bytes).digest('hex') === entry.sha256
}

/**
 * Names the inventory cannot list because the packager adds them after staging. This mirrors the build-time gate
 * in scripts/check-lean-package.mjs: the asar and its unpacked tree, the files electron-builder generates, and the
 * executables the installer signer rewrites (scripts/lib/package-inventory.mjs signedPayloadPaths).
 */
export function packagerOwnedResources(platform: 'darwin' | 'win32', arch: string): ReadonlySet<string> {
  const archFolder = `${platform}-${arch}`
  const win = platform === 'win32'
  return new Set([
    'app-update.yml',
    win ? 'elevate.exe' : 'icon.icns',
    `managed-node/${win ? 'win-x64' : archFolder}/${win ? 'node.exe' : 'bin/node'}`,
    win ? 'vcredist/vc_redist.x64.exe' : 'mac-helper/metis-mac-helper',
    `ocr-core/ocr-core.${archFolder}.node`,
    `tinyasr-core/tinyasr-core.${archFolder}.node`,
    ...(win ? ['win-helper/metis-win-helper.exe'] : [])
  ])
}

function isPackagerOwned(rel: string, owned: ReadonlySet<string>): boolean {
  return rel === 'app.asar' || rel.startsWith('app.asar.unpacked/') || owned.has(rel)
}

async function hasUnlistedStagedFile(
  resourcesRoot: string,
  listed: ReadonlySet<string>,
  owned: ReadonlySet<string>
): Promise<boolean> {
  const allowed = new Set<string>()
  const remember = async (path: string): Promise<void> => {
    try {
      const stat = await lstat(path, { bigint: true })
      allowed.add(`${stat.dev}:${stat.ino}`)
    } catch {
      /* a missing listed file is reported by the per-entry check */
    }
  }
  await remember(join(resourcesRoot, INVENTORY_FILE))
  for (const rel of listed) await remember(join(resourcesRoot, ...rel.split('/')))
  const walk = async (directory: string): Promise<boolean> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name)
      if (entry.isSymbolicLink()) return true
      if (entry.isDirectory()) {
        // The unpacked asar tree is packager-owned; scripts/check-lean-package.mjs inspects its contents at build time.
        if (relative(resourcesRoot, full) === 'app.asar.unpacked') continue
        if (await walk(full)) return true
        continue
      }
      if (!entry.isFile()) return true
      const rel = relative(resourcesRoot, full).split(sep).join('/')
      if (rel === INVENTORY_FILE || listed.has(rel) || isPackagerOwned(rel, owned)) continue
      const stat = await lstat(full, { bigint: true })
      if (!allowed.has(`${stat.dev}:${stat.ino}`)) return true
    }
    return false
  }
  return walk(resourcesRoot)
}

function inventoryIdentity(inventory: PackageInventoryV1): string {
  const payload = {
    schema: inventory.schema,
    profile: inventory.profile,
    platform: inventory.platform,
    arch: inventory.arch,
    appVersion: inventory.appVersion,
    electronVersion: inventory.electronVersion,
    sourceCommit: inventory.sourceCommit,
    coreFiles: inventory.coreFiles.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }))
  }
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
}

/** Which package this is and whether it fits this computer: the marker and the inventory, not the listed files. */
async function readPackageFacts(options: PackageRuntimeContractOptions): Promise<PackageRuntimeContract> {
  if (options.compiledProfile === 'development') {
    return { status: 'development', profile: 'development', inventory: null }
  }
  const bundleUid = (await lstat(options.resourcesRoot, { bigint: true })).uid
  const profilePath = join(options.resourcesRoot, PROFILE_FILE)
  const inventoryPath = join(options.resourcesRoot, INVENTORY_FILE)
  let profileExists = false
  let inventoryExists = false
  try {
    await lstat(profilePath)
    profileExists = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return invalid('profile-invalid')
  }
  try {
    await lstat(inventoryPath)
    inventoryExists = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return invalid('inventory-invalid')
  }

  if (!profileExists && !inventoryExists && options.compiledProfile === 'full') {
    return { status: 'legacy-full', profile: 'full', inventory: null }
  }
  if (!profileExists) return invalid(options.compiledProfile === 'lean' ? 'inventory-missing' : 'profile-invalid')

  const profileRead = await readSpeechPackProfile(options.resourcesRoot, true)
  if (profileRead.profile === null) return invalid('profile-invalid')
  if (profileRead.profile !== options.compiledProfile) return invalid('profile-mismatch')
  if (profileRead.profile !== 'full' && profileRead.profile !== 'lean') return invalid('profile-invalid')
  if (!inventoryExists) {
    // Existing full packages ship the exact profile marker but predate the inventory resource.
    // Preserve that established runtime closure only for a valid compiled-full package.
    return options.compiledProfile === 'full' && profileRead.profile === 'full'
      ? { status: 'legacy-full', profile: 'full', inventory: null }
      : invalid('inventory-missing')
  }

  const bytes = await readBoundedFile(inventoryPath, MAX_INVENTORY_BYTES, bundleUid)
  if (!bytes) return invalid('inventory-invalid')
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    return invalid('inventory-invalid')
  }
  if (!isInventory(parsed)) return invalid('inventory-invalid')
  const inventory = parsed
  if (
    inventory.profile !== profileRead.profile ||
    inventory.identity !== inventoryIdentity(inventory) ||
    inventory.appVersion !== options.appVersion ||
    inventory.electronVersion !== (options.electronVersion ?? process.versions.electron)
  )
    return invalid('inventory-invalid')

  // The inventory is only useful when its authoritative profile marker is the exact recorded file.
  // This keeps a forged or replaced marker from turning a valid package inventory into another profile.
  const profileBytes = await readBoundedFile(profilePath, 128, bundleUid)
  const profileEntry = inventory.coreFiles.find((item) => item.path === PROFILE_FILE)
  if (
    !profileBytes ||
    !profileEntry ||
    profileEntry.bytes !== profileBytes.byteLength ||
    profileEntry.sha256 !== createHash('sha256').update(profileBytes).digest('hex')
  ) {
    return invalid('inventory-invalid')
  }
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  if (inventory.platform !== platform || (inventory.arch !== arch && inventory.arch !== 'universal')) {
    return invalid('target-mismatch')
  }
  if (inventory.arch === 'universal' && inventory.profile !== 'full') return invalid('target-mismatch')
  return { status: 'verified', profile: profileRead.profile, inventory }
}

/**
 * Bind runtime admission to the compile-time package choice and the checked package-owned resources.
 * An old full package with neither profile file remains compatible; lean never gets that fallback.
 */
export async function readPackageRuntimeContract(
  options: PackageRuntimeContractOptions,
  mayGoOn?: () => Promise<void>
): Promise<PackageRuntimeContract> {
  const facts = await readPackageFacts(options)
  if (facts.status !== 'verified') return facts
  const { inventory } = facts
  const bundleUid = (await lstat(options.resourcesRoot, { bigint: true })).uid
  for (const entry of inventory.coreFiles) {
    await mayGoOn?.()
    if (!(await inventoriedFileMatches(options.resourcesRoot, entry, bundleUid))) return invalid('inventory-invalid')
  }
  const listedPaths = new Set(inventory.coreFiles.map((entry) => entry.path))
  const owned = packagerOwnedResources(inventory.platform, inventory.arch)
  if (await hasUnlistedStagedFile(options.resourcesRoot, listedPaths, owned)) return invalid('inventory-invalid')
  return facts
}

export interface PackageRuntimeContractProvider {
  /** What is known now, without waiting for `checkFiles`. */
  (): Promise<PackageRuntimeContract>
  /** Reads every listed file once; `mayGoOn` is awaited before each. A damaged package is invalid from then on. */
  checkFiles(mayGoOn?: () => Promise<void>): Promise<void>
}

/**
 * Create an explicit startup-boundary loader. The facts are read once and at once, because the first window waits for
 * them. The about 2,000 listed files are read later, by `checkFiles`: read before the window, they added more than two
 * seconds to a start on Windows. No speech program is among them; those lie in `app.asar.unpacked`.
 */
export function createPackageRuntimeContractProvider(
  options: PackageRuntimeContractOptions
): PackageRuntimeContractProvider {
  const damaged = (): PackageRuntimeContract => invalid('inventory-invalid')
  let known: Promise<PackageRuntimeContract> | null = null
  const provider = (): Promise<PackageRuntimeContract> => (known ??= readPackageFacts(options).catch(damaged))
  const checkFiles = async (mayGoOn?: () => Promise<void>): Promise<void> => {
    const whole = await readPackageRuntimeContract(options, mayGoOn).catch(damaged)
    if (whole.status === 'invalid') known = Promise.resolve(whole)
  }
  return Object.assign(provider, { checkFiles })
}
