import { createHash } from 'node:crypto'
import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
    ...['license-lease/.gitkeep', 'operator/.gitkeep'].map((path) => ({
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

  const target = (root: string) => ({
    resourcesRoot: root,
    compiledProfile: 'lean' as const,
    appVersion: '2.1.0',
    platform: 'darwin' as const,
    arch: 'arm64',
    electronVersion: '43.8.3'
  })

  it('answers before the listed files are read, and closes the package when one of them is damaged', async () => {
    const root = await fixture()
    await writeFile(join(root, 'license-lease', '.gitkeep'), 'changed')
    const provider = createPackageRuntimeContractProvider(target(root))
    expect((await provider()).status).toBe('verified')
    await provider.checkFiles()
    expect(await provider()).toMatchObject({ status: 'invalid', reason: 'inventory-invalid' })
  })

  it('closes the package when a file lies there that the inventory does not list', async () => {
    const root = await fixture()
    await writeFile(join(root, 'license-lease', 'extra.js'), '')
    const provider = createPackageRuntimeContractProvider(target(root))
    await provider.checkFiles()
    expect((await provider()).status).toBe('invalid')
  })

  it('keeps the answer of a whole package, and asks before every file whether it may go on', async () => {
    const provider = createPackageRuntimeContractProvider(target(await fixture()))
    const first = await provider()
    const mayGoOn = vi.fn(async () => {})
    await provider.checkFiles(mayGoOn)
    expect(await provider()).toBe(first)
    if (first.status !== 'verified') throw new Error('expected a whole package')
    expect(mayGoOn).toHaveBeenCalledTimes(first.inventory.coreFiles.length)
  })

  it('accepts a valid lean inventory with the observed 4835 core files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
    roots.push(root)
    const profileBytes = Buffer.from(JSON.stringify({ schema: 1, profile: 'lean' }) + '\n')
    await writeFile(join(root, 'speech-pack-profile.json'), profileBytes)
    const profileEntry = {
      path: 'speech-pack-profile.json',
      bytes: profileBytes.byteLength,
      sha256: createHash('sha256').update(profileBytes).digest('hex')
    }
    const emptyHash = createHash('sha256').update(Buffer.alloc(0)).digest('hex')
    const coreFiles = [
      profileEntry,
      ...Array.from({ length: 4834 }, (_, index) => ({
        path: `res/f${String(index).padStart(5, '0')}.txt`,
        bytes: 0,
        sha256: emptyHash
      }))
    ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    // The verifier now hashes every inventoried file, so the 4834 zero-byte files exist on disk.
    await mkdir(join(root, 'res'), { recursive: true })
    for (let start = 0; start < 4834; start += 200) {
      await Promise.all(
        coreFiles
          .filter((file) => file.path !== 'speech-pack-profile.json')
          .slice(start, start + 200)
          .map((file) => writeFile(join(root, file.path), Buffer.alloc(0)))
      )
    }
    expect(coreFiles).toHaveLength(4835)
    expect(coreFiles.length).toBeGreaterThan(4096)
    const payload = {
      schema: 1 as const,
      profile: 'lean' as const,
      platform: 'darwin' as const,
      arch: 'arm64' as const,
      appVersion: '2.1.0',
      electronVersion: '43.8.3',
      sourceCommit: 'a'.repeat(40),
      coreFiles
    }
    const inventory = {
      ...payload,
      identity: createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
    }
    await writeFile(join(root, 'package-inventory.json'), JSON.stringify(inventory) + '\n')
    await expect(
      readPackageRuntimeContract({
        resourcesRoot: root,
        compiledProfile: 'lean',
        appVersion: '2.1.0',
        platform: 'darwin',
        arch: 'arm64',
        electronVersion: '43.8.3'
      })
    ).resolves.toMatchObject({ status: 'verified', profile: 'lean', inventory: { identity: inventory.identity } })
  })

  it('still rejects an unbounded coreFiles list', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metis-package-contract-'))
    roots.push(root)
    const profileBytes = Buffer.from(JSON.stringify({ schema: 1, profile: 'lean' }) + '\n')
    await writeFile(join(root, 'speech-pack-profile.json'), profileBytes)
    const profileEntry = {
      path: 'speech-pack-profile.json',
      bytes: profileBytes.byteLength,
      sha256: createHash('sha256').update(profileBytes).digest('hex')
    }
    const emptyHash = createHash('sha256').update(Buffer.alloc(0)).digest('hex')
    const coreFiles = [
      profileEntry,
      ...Array.from({ length: 8192 }, (_, index) => ({
        path: `res/f${String(index).padStart(5, '0')}.txt`,
        bytes: 0,
        sha256: emptyHash
      }))
    ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    expect(coreFiles.length).toBeGreaterThan(8192)
    const payload = {
      schema: 1 as const,
      profile: 'lean' as const,
      platform: 'darwin' as const,
      arch: 'arm64' as const,
      appVersion: '2.1.0',
      electronVersion: '43.8.3',
      sourceCommit: 'a'.repeat(40),
      coreFiles
    }
    const inventory = {
      ...payload,
      identity: createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
    }
    await writeFile(join(root, 'package-inventory.json'), JSON.stringify(inventory))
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
