import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readPackageRuntimeContract, type PackageInventoryV1 } from './package-contract'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('packaged inventory files on disk', () => {
  it('rejects a lean inventory whose staged core file is missing', async () => {
    const profile = Buffer.from('{"schema":1,"profile":"lean"}\n')
    const missing = Buffer.from('staged-bytes')
    const coreFiles = [
      {
        path: 'speech-pack-profile.json',
        bytes: profile.byteLength,
        sha256: createHash('sha256').update(profile).digest('hex')
      },
      {
        path: 'skills/common/note.md',
        bytes: missing.byteLength,
        sha256: createHash('sha256').update(missing).digest('hex')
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
    const contract = await readPackageRuntimeContract({
      resourcesRoot: root,
      compiledProfile: 'lean',
      appVersion: '2.12.1',
      platform: 'darwin',
      arch: 'arm64',
      electronVersion: '43.8.3'
    })
    expect(contract.status).toBe('invalid')
    if (contract.status === 'invalid') expect(contract.reason).toBe('inventory-invalid')
  })
})
