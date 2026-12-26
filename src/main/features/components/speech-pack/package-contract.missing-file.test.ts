import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createPackageRuntimeContractProvider,
  readPackageRuntimeContract,
  type PackageInventoryV1,
  type PackageRuntimeContractOptions
} from './package-contract'
import {
  assertPackagedParakeetRuntime,
  checkPackageFiles,
  configurePackageRuntimeContractProvider,
  getPackageRuntimeContract,
  onPackageDamaged
} from './package-runtime-state'

vi.mock('electron')

const roots: string[] = []
const NOTE = Buffer.from('staged-bytes')

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A lean package on disk that lists `skills/common/note.md`, but does not hold it yet. */
async function packageWithoutItsNote(): Promise<PackageRuntimeContractOptions> {
  const profile = Buffer.from('{"schema":1,"profile":"lean"}\n')
  const coreFiles = [
    {
      path: 'speech-pack-profile.json',
      bytes: profile.byteLength,
      sha256: createHash('sha256').update(profile).digest('hex')
    },
    {
      path: 'skills/common/note.md',
      bytes: NOTE.byteLength,
      sha256: createHash('sha256').update(NOTE).digest('hex')
    }
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const payload = {
    schema: 1 as const,
    profile: 'lean' as const,
    platform: 'darwin' as const,
    arch: 'arm64' as const,
    appVersion: '2.12.1',
    electronVersion: '43.8.3',
    sourceCommit: 'b'.repeat(40),
    coreFiles
  }
  const inventory: PackageInventoryV1 = {
    ...payload,
    identity: createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
  }
  const root = await mkdtemp(join(tmpdir(), 'metis-missing-core-'))
  roots.push(root)
  await writeFile(join(root, 'speech-pack-profile.json'), profile)
  await writeFile(join(root, 'package-inventory.json'), JSON.stringify(inventory))
  return {
    resourcesRoot: root,
    compiledProfile: 'lean',
    appVersion: '2.12.1',
    platform: 'darwin',
    arch: 'arm64',
    electronVersion: '43.8.3'
  }
}

describe('packaged inventory files on disk', () => {
  it('rejects a lean inventory whose staged core file is missing', async () => {
    const contract = await readPackageRuntimeContract(await packageWithoutItsNote())
    expect(contract.status).toBe('invalid')
    if (contract.status === 'invalid') expect(contract.reason).toBe('inventory-invalid')
  })

  it('closes speech in the running app once a listed file is gone, and tells who started on the first answer', async () => {
    const options = await packageWithoutItsNote()
    const folder = join(options.resourcesRoot, 'skills', 'common')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'note.md'), NOTE)
    configurePackageRuntimeContractProvider(createPackageRuntimeContractProvider(options))
    const told = vi.fn()
    onPackageDamaged(told)

    await checkPackageFiles(async () => {})
    expect((await getPackageRuntimeContract()).status).toBe('verified')
    expect(told).not.toHaveBeenCalled()

    await rm(join(folder, 'note.md'))
    expect((await getPackageRuntimeContract()).status).toBe('verified')
    await checkPackageFiles(async () => {})
    expect(told).toHaveBeenCalledTimes(1)
    expect((await getPackageRuntimeContract()).status).toBe('invalid')
    await expect(assertPackagedParakeetRuntime()).rejects.toThrow('not configured')
  })
})
