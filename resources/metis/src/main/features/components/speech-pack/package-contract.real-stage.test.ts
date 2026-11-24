import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { inventoryCoreFiles, packageInventoryIdentity } from '../../../../../scripts/lib/package-inventory.mjs'
import { readPackageRuntimeContract } from './package-contract'

const METIS = join(fileURLToPath(new URL('.', import.meta.url)), '../../../../../')
const REAL_FILES = [
  'resources/speech-pack-fixtures/en.wav',
  'resources/ffmpeg/manifest.json',
  'resources/runtime-catalog.json',
  'resources/graphify_runner.py'
]
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function stageReal(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'metis-real-stage-'))
  roots.push(root)
  await writeFile(join(root, 'speech-pack-profile.json'), '{"schema":1,"profile":"lean"}\n')
  for (const rel of REAL_FILES) {
    const dest = join(root, rel.replace(/^resources\//, ''))
    await mkdir(dirname(dest), { recursive: true })
    await cp(join(METIS, rel), dest)
  }
  const coreFiles = await inventoryCoreFiles(root)
  const payload = {
    schema: 1,
    profile: 'lean',
    platform: 'darwin',
    arch: 'arm64',
    appVersion: '2.12.1',
    electronVersion: '43.8.3',
    sourceCommit: 'c'.repeat(40),
    coreFiles
  }
  await writeFile(
    join(root, 'package-inventory.json'),
    JSON.stringify({ ...payload, identity: packageInventoryIdentity(payload) })
  )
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

describe('real staged package files', () => {
  it('binds bundleUid from the resources owner before a listed file is read', () => {
    const src = readFileSync(new URL('./package-contract.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/const bundleUid = \(await lstat\(options\.resourcesRoot\)\)\.uid/)
    expect(src).toContain('inventoriedFileMatches(options.resourcesRoot, entry, bundleUid)')
    expect(src).toContain('readBoundedFile(full, entry.bytes, bundleUid)')
    expect(src).toMatch(/before\.uid !== bundleUid/)
  })

  it('verifies the real file list, and fails if one listed file is removed or an unlisted file is added', async () => {
    const root = await stageReal()
    await expect(readPackageRuntimeContract(options(root))).resolves.toMatchObject({ status: 'verified' })
    await rm(join(root, 'speech-pack-fixtures/en.wav'))
    await expect(readPackageRuntimeContract(options(root))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
    const extra = await stageReal()
    await writeFile(join(extra, 'unlisted-extra.txt'), 'not in the inventory')
    await expect(readPackageRuntimeContract(options(extra))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  })

  it('rejects an unlisted app.asar or signed binary in the resources root', async () => {
    const asar = await stageReal()
    await writeFile(join(asar, 'app.asar'), 'packed-app')
    await expect(readPackageRuntimeContract(options(asar))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
    const binary = await stageReal()
    await writeFile(join(binary, 'libffmpeg.dylib'), 'signed-binary')
    await expect(readPackageRuntimeContract(options(binary))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  })
})
