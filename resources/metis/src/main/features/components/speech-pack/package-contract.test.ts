import { createHash } from 'node:crypto'
import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { shouldArmAutoBackup } from './auto-backup'
import { packageResourceRejected } from './package-resource-guard'
import {
  createPackageRuntimeContractProvider,
  readPackageRuntimeContract,
  type PackageInventoryV1
} from './package-contract'

const roots: string[] = []

async function fixture(profile: 'full' | 'lean' = 'lean'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
  roots.push(root)
  const profileBytes = Buffer.from(JSON.stringify({ schema: 1, profile }) + '\n')
  await writeFile(join(root, 'speech-pack-profile.json'), profileBytes)
  const coreFiles = [
    {
      path: 'speech-pack-profile.json',
      bytes: profileBytes.byteLength,
      sha256: createHash('sha256').update(profileBytes).digest('hex')
    },
    ...['cloudflare-embed/.gitkeep', 'license-lease/.gitkeep', 'operator/.gitkeep'].map((path) => ({
      path,
      bytes: 0,
      sha256: createHash('sha256').update(Buffer.alloc(0)).digest('hex')
    }))
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const payload = {
    schema: 1 as const,
    profile,
    platform: 'darwin' as const,
    arch: 'arm64' as const,
    appVersion: '2.1.0',
    electronVersion: '43.8.3',
    sourceCommit: 'a'.repeat(40),
    coreFiles
  }
  const identity = createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
  const inventory: PackageInventoryV1 = { ...payload, identity }
  await writeFile(join(root, 'package-inventory.json'), JSON.stringify(inventory) + '\n')
  for (const file of coreFiles) {
    if (file.path === 'speech-pack-profile.json') continue
    const full = join(root, ...file.path.split('/'))
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, Buffer.alloc(file.bytes))
  }
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('readPackageRuntimeContract', () => {
  it('preserves the legacy full-package path when both package resources are absent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
    roots.push(root)
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'full',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'legacy-full', profile: 'full' })
  })

  it('preserves an established full package with its valid profile marker and no inventory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
    roots.push(root)
    await writeFile(join(root, 'speech-pack-profile.json'), JSON.stringify({ schema: 1, profile: 'full' }) + '\n')
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'full',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'legacy-full', profile: 'full', inventory: null })
  })

  const contractOptions = (root: string) => ({
    resourcesRoot: root,
    compiledProfile: 'lean' as const,
    appVersion: '2.1.0',
    platform: 'darwin' as const,
    arch: 'arm64' as const,
    electronVersion: '43.8.3'
  })

  it('rejects a symlinked profile, a world-writable file, and a mismatched owner', async () => {
    const linked = await fixture()
    const realProfile = join(linked, 'speech-pack-profile.json')
    const moved = join(linked, 'speech-pack-profile.real')
    await writeFile(moved, await readFile(realProfile))
    await rm(realProfile)
    await symlink(moved, realProfile)
    await expect(readPackageRuntimeContract(contractOptions(linked))).resolves.toMatchObject({ status: 'invalid' })

    const writable = await fixture()
    await chmod(join(writable, 'speech-pack-profile.json'), 0o666)
    await expect(readPackageRuntimeContract(contractOptions(writable))).resolves.toMatchObject({ status: 'invalid' })

    expect(packageResourceRejected({ uid: 5, mode: 0o644 }, 1)).toBe(true)
    expect(packageResourceRejected({ uid: 1, mode: 0o666 }, 1)).toBe(true)
    expect(packageResourceRejected({ uid: 1, mode: 0o644 }, 1)).toBe(false)
  })

  it('verifies a lean inventory after an extra hard link, which is what lets the speech backup arm', async () => {
    const root = await fixture()
    await link(join(root, 'speech-pack-profile.json'), join(root, 'speech-pack-profile.linked'))
    await link(join(root, 'package-inventory.json'), join(root, 'package-inventory.linked'))
    const contract = await readPackageRuntimeContract({
      resourcesRoot: root,
      compiledProfile: 'lean',
      appVersion: '2.1.0',
      platform: 'darwin',
      arch: 'arm64',
      electronVersion: '43.8.3'
    })
    expect(contract).toMatchObject({ status: 'verified', profile: 'lean' })
    expect(shouldArmAutoBackup(contract)).toBe(true)
  })

  it('accepts the actual lean staged inventory shape, including zero-byte .gitkeep entries', async () => {
    const root = await fixture()
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'verified', profile: 'lean' })
  })

  it('does not use full compatibility for a lean build or a mismatched full marker', async () => {
    const leanRoot = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
    roots.push(leanRoot)
    await writeFile(join(leanRoot, 'speech-pack-profile.json'), JSON.stringify({ schema: 1, profile: 'lean' }) + '\n')
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: leanRoot,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'invalid', reason: 'inventory-missing' })

    await expect(
      readPackageRuntimeContract({
        resourcesRoot: leanRoot,
        compiledProfile: 'full',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'invalid', reason: 'profile-mismatch' })
  })

  it('requires a matching profile and inventory for lean packages', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
    roots.push(root)
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'invalid' })
  })

  it('accepts only the inventory matching the compiled profile and exact runtime target', async () => {
    const root = await fixture()
    const options = {
      resourcesRoot: root,
      compiledProfile: 'lean' as const,
      appVersion: '2.1.0',
      platform: 'darwin' as const,
      arch: 'arm64' as const,
      electronVersion: '43.8.3'
    }
    await expect(readPackageRuntimeContract(options)).resolves.toMatchObject({ status: 'verified', profile: 'lean' })
    await expect(readPackageRuntimeContract({ ...options, compiledProfile: 'full' })).resolves.toMatchObject({
      status: 'invalid',
      reason: 'profile-mismatch'
    })
    await expect(readPackageRuntimeContract({ ...options, arch: 'x64' })).resolves.toMatchObject({
      status: 'invalid',
      reason: 'target-mismatch'
    })
    await expect(readPackageRuntimeContract({ ...options, electronVersion: '42.0.0' })).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  })

  it('rejects inventory identity drift and universal lean inventories', async () => {
    const root = await fixture()
    const path = join(root, 'package-inventory.json')
    const inventory = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    inventory.identity = '0'.repeat(64)
    await writeFile(path, JSON.stringify(inventory))
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'invalid', reason: 'inventory-invalid' })

    const universalPayload = {
      schema: 1,
      profile: 'lean',
      platform: 'darwin',
      arch: 'universal',
      appVersion: '2.1.0',
      electronVersion: '43.8.3',
      sourceCommit: 'a'.repeat(40),
      coreFiles: [
        {
          path: 'speech-pack-profile.json',
          bytes: Buffer.byteLength(JSON.stringify({ schema: 1, profile: 'lean' }) + '\n'),
          sha256: createHash('sha256')
            .update(JSON.stringify({ schema: 1, profile: 'lean' }) + '\n')
            .digest('hex')
        }
      ]
    }
    const universal = {
      ...universalPayload,
      identity: createHash('sha256').update(JSON.stringify(universalPayload), 'utf8').digest('hex')
    }
    await writeFile(path, JSON.stringify(universal))
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'invalid', reason: 'target-mismatch' })
  })

  it('loads startup package facts once and reuses the immutable result', async () => {
    const root = await fixture()
    const provider = createPackageRuntimeContractProvider({
      resourcesRoot: root,
      compiledProfile: 'lean',
      appVersion: '2.1.0',
      platform: 'darwin',
      arch: 'arm64',
      electronVersion: '43.8.3'
    })
    const first = await provider()
    await writeFile(join(root, 'package-inventory.json'), '{}')
    const second = await provider()
    expect(first.status).toBe('verified')
    expect(second).toBe(first)
  })

  it('rejects a profile marker whose bytes do not match the package inventory', async () => {
    const root = await fixture()
    await writeFile(join(root, 'speech-pack-profile.json'), JSON.stringify({ schema: 1, profile: 'lean' }))
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'invalid', reason: 'inventory-invalid' })
  })
})
