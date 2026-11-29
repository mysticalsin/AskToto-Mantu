import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readPackageRuntimeContract, type PackageInventoryV1 } from './package-contract'

const LEAN_MAC_ARM64_CORE_FILES = 4835
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 5 })))
})

function inventory(profile: Buffer): PackageInventoryV1 {
  const files = [
    {
      path: 'speech-pack-profile.json',
      bytes: profile.byteLength,
      sha256: createHash('sha256').update(profile).digest('hex')
    }
  ]
  for (let i = 1; i < LEAN_MAC_ARM64_CORE_FILES; i++) {
    const path =
      i % 2 === 0
        ? `managed-node/darwin-arm64/lib/node_modules/npm/node_modules/@npmcli/arborist/lib/file-${i}.js`
        : `managed-node/darwin-arm64/lib/node_modules/npm/node_modules/semver/ranges/min-version+build-${i}.js`
    const body = Buffer.from(String(i))
    files.push({ path, bytes: body.byteLength, sha256: createHash('sha256').update(body).digest('hex') })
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
  return {
    ...payload,
    identity: createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
  }
}

describe('lean mac arm64 runtime package contract', () => {
  it('verifies a synthetic 4835-file inventory that contains @ and + paths', async () => {
    const profile = Buffer.from('{"schema":1,"profile":"lean"}\n')
    const doc = inventory(profile)
    expect(doc.coreFiles).toHaveLength(LEAN_MAC_ARM64_CORE_FILES)
    expect(doc.coreFiles.some((file) => file.path.includes('@'))).toBe(true)
    expect(doc.coreFiles.some((file) => file.path.includes('+'))).toBe(true)
    const root = await mkdtemp(join(tmpdir(), 'metis-lean-runtime-'))
    roots.push(root)
    await writeFile(join(root, 'speech-pack-profile.json'), profile, { mode: 0o644 })
    await writeFile(join(root, 'package-inventory.json'), JSON.stringify(doc), { mode: 0o644 })
    const pending: { full: string; body: Buffer }[] = []
    const dirs = new Set<string>()
    for (const file of doc.coreFiles) {
      if (file.path === 'speech-pack-profile.json') continue
      const n = Number(file.path.match(/-(\d+)\.js$/)?.[1])
      const full = join(root, ...file.path.split('/'))
      dirs.add(dirname(full))
      pending.push({ full, body: Buffer.from(String(n)) })
    }
    await Promise.all([...dirs].map((dir) => mkdir(dir, { recursive: true })))
    const width = 64
    for (let i = 0; i < pending.length; i += width) {
      const slice = pending.slice(i, i + width)
      await Promise.all(slice.map((item) => writeFile(item.full, item.body)))
    }
    const contract = await readPackageRuntimeContract({
      resourcesRoot: root,
      compiledProfile: 'lean',
      appVersion: '2.12.1',
      platform: 'darwin',
      arch: 'arm64',
      electronVersion: '43.8.3'
    })
    expect(contract.status).toBe('verified')
    if (contract.status !== 'verified') return
    expect(contract.inventory.coreFiles).toHaveLength(LEAN_MAC_ARM64_CORE_FILES)
    expect(contract.inventory.coreFiles.some((file) => file.path.includes('@'))).toBe(true)
    expect(contract.inventory.coreFiles.some((file) => file.path.includes('+'))).toBe(true)
  })
})
