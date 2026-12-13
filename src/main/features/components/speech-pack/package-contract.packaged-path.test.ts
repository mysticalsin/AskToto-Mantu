import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { PACKAGE_INVENTORY_MAX_FILES, validatePackageInventory } from '../../../../../scripts/lib/package-inventory.mjs'
import {
  PACKAGE_INVENTORY_MAX_FILES as RUNTIME_MAX_FILES,
  readPackageRuntimeContract,
  type PackageInventoryV1
} from './package-contract'
import { InfrastructureError, withInfraRetry } from '../../../../test-helpers/packaged-verifier-harness'

/**
 * Measured on Tony's lean mac arm64 package at 60f67d0b (prepare-lean-package-stage log).
 * The runtime used to reject anything over 4096 files, so this inventory never verified.
 */
const LEAN_MAC_ARM64_CORE_FILES = 4835
const OLD_RUNTIME_FILE_CAP = 4096

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  )
})

function profileBytes(): Buffer {
  return Buffer.from('{"schema":1,"profile":"lean"}\n')
}

function coreBody(seed: number): Buffer {
  return Buffer.from(`core-${seed}`)
}

function coreFile(path: string, seed: number): { path: string; bytes: number; sha256: string } {
  const body = coreBody(seed)
  return { path, bytes: body.byteLength, sha256: createHash('sha256').update(body).digest('hex') }
}

function inventoryFor(count: number, profile: Buffer): PackageInventoryV1 {
  const files = [coreFile('speech-pack-profile.json', profile.byteLength)]
  files[0] = {
    path: 'speech-pack-profile.json',
    bytes: profile.byteLength,
    sha256: createHash('sha256').update(profile).digest('hex')
  }
  for (let i = files.length; i < count; i++) {
    const bucket = i % 3
    const path =
      bucket === 0
        ? `managed-node/darwin-arm64/lib/node_modules/npm/node_modules/@npmcli/arborist/lib/file-${i}.js`
        : bucket === 1
          ? `managed-node/darwin-arm64/lib/node_modules/npm/node_modules/semver/ranges/min-version+build-${i}.js`
          : `skills/common/note-${i}.md`
    files.push(coreFile(path, i))
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const payload = {
    schema: 1 as const,
    profile: 'lean' as const,
    platform: 'darwin' as const,
    arch: 'arm64' as const,
    appVersion: '2.12.1',
    electronVersion: '43.8.3',
    sourceCommit: '60f67d0b346e28aa2fa0a5082fe1134ab026ef87',
    coreFiles: files
  }
  const identity = createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
  return { ...payload, identity }
}

async function writeInventory(inventory: PackageInventoryV1, profile: Buffer): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'metis-packaged-inventory-'))
  roots.push(root)
  await writeFile(join(root, 'speech-pack-profile.json'), profile)
  await writeFile(join(root, 'package-inventory.json'), JSON.stringify(inventory))
  const targets: Array<{ full: string; seed: number }> = []
  const dirs = new Set<string>()
  for (const file of inventory.coreFiles) {
    if (file.path === 'speech-pack-profile.json') continue
    if (file.path.split('/').some((part) => !part || part === '.' || part === '..')) continue
    const full = join(root, ...file.path.split('/'))
    const rel = relative(root, full)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
    const seed = Number(file.path.match(/-(\d+)\.(?:js|md)$/)?.[1])
    dirs.add(dirname(full))
    targets.push({ full, seed })
  }
  await Promise.all([...dirs].map((dir) => mkdir(dir, { recursive: true })))
  for (let start = 0; start < targets.length; start += 64) {
    await Promise.all(targets.slice(start, start + 64).map(({ full, seed }) => writeFile(full, coreBody(seed))))
  }
  return root
}

const options = (root: string) => ({
  resourcesRoot: root,
  compiledProfile: 'lean' as const,
  appVersion: '2.12.1',
  platform: 'darwin' as const,
  arch: 'arm64' as const,
  electronVersion: '43.8.3'
})

describe('packaged lean inventory verifier', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(fileURLToPath(import.meta.url), 'utf8')
    expect(src).not.toMatch(
      /\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\btest\.todo\(|\.fails\(/
    )
  })

  it('counts a timeout as an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      withInfraRetry(async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 50))
        return 'ok'
      }, 5)
    ).rejects.toBeInstanceOf(InfrastructureError)
    expect(calls).toBe(2)
    await expect(withInfraRetry(async () => Promise.reject(new Error('product')), 20)).rejects.toThrow('product')
  })

  it('shares one file ceiling with the packager, above the measured lean mac arm64 inventory', () => {
    expect(LEAN_MAC_ARM64_CORE_FILES).toBeGreaterThan(OLD_RUNTIME_FILE_CAP)
    expect(RUNTIME_MAX_FILES).toBe(PACKAGE_INVENTORY_MAX_FILES)
    expect(RUNTIME_MAX_FILES).toBeGreaterThanOrEqual(LEAN_MAC_ARM64_CORE_FILES)
    expect(() => validatePackageInventory(inventoryFor(RUNTIME_MAX_FILES + 1, profileBytes()))).toThrow(/ceiling/)
  })

  it('verifies the measured lean mac arm64 inventory, including scoped paths and an extra hard link', async () => {
    const profile = profileBytes()
    const inventory = inventoryFor(LEAN_MAC_ARM64_CORE_FILES, profile)
    validatePackageInventory(inventory)
    const root = await writeInventory(inventory, profile)
    await link(join(root, 'package-inventory.json'), join(root, 'package-inventory.linked'))
    const contract = await withInfraRetry(() => readPackageRuntimeContract(options(root)), 10_000)
    expect(contract).toMatchObject({ status: 'verified', profile: 'lean' })
  })

  it('keeps the old 4096 boundary inside the verified set and rejects one past the shared ceiling', async () => {
    const profile = profileBytes()
    const atOldCap = await writeInventory(inventoryFor(OLD_RUNTIME_FILE_CAP, profile), profile)
    await expect(readPackageRuntimeContract(options(atOldCap))).resolves.toMatchObject({ status: 'verified' })
    const justOverOld = await writeInventory(inventoryFor(OLD_RUNTIME_FILE_CAP + 1, profile), profile)
    await expect(readPackageRuntimeContract(options(justOverOld))).resolves.toMatchObject({
      status: 'verified',
      profile: 'lean'
    })
    const over = await writeInventory(inventoryFor(RUNTIME_MAX_FILES + 1, profile), profile)
    await expect(readPackageRuntimeContract(options(over))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  }, 90_000)

  it('property: every in-ceiling inventory the packager accepts verifies, and a drifted identity does not', async () => {
    const profile = profileBytes()
    for (const count of [1, 2, 17, 128]) {
      const inventory = inventoryFor(count, profile)
      expect(() => validatePackageInventory(inventory)).not.toThrow()
      const root = await writeInventory(inventory, profile)
      await expect(readPackageRuntimeContract(options(root))).resolves.toMatchObject({ status: 'verified' })
      const drifted = { ...inventory, identity: '0'.repeat(64) }
      const bad = await writeInventory(drifted, profile)
      await expect(readPackageRuntimeContract(options(bad))).resolves.toMatchObject({
        status: 'invalid',
        reason: 'inventory-invalid'
      })
    }
  })

  it('rejects a parent-segment path even when the rest of the inventory is well formed', async () => {
    const profile = profileBytes()
    const made = inventoryFor(2, profile)
    const inventory = {
      ...made,
      coreFiles: made.coreFiles.map((file, index) =>
        index === 0 ? { ...file, path: 'managed-node/../speech-pack-profile.json' } : file
      )
    }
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
    const rewritten = {
      ...inventory,
      identity: createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
    }
    const root = await writeInventory(rewritten, profile)
    await expect(readPackageRuntimeContract(options(root))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  })
})
