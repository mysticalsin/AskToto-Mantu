import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  inventoryCoreFiles,
  packageInventoryIdentity,
  signedPayloadPaths
} from '../../../../../scripts/lib/package-inventory.mjs'
import { packagerOwnedResources, readPackageRuntimeContract } from './package-contract'

const METIS = join(fileURLToPath(new URL('.', import.meta.url)), '../../../../../')
const REAL_FILES = [
  'resources/speech-pack-fixtures/en.wav',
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
    expect(src).toMatch(/const bundleUid = \(await lstat\(options\.resourcesRoot, \{ bigint: true \}\)\)\.uid/)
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

  it('QA blocker 2: verifies a real packaged Resources folder (stage plus the files the packager adds)', async () => {
    const root = await stageReal()
    await writeFile(join(root, 'app.asar'), 'packed-app')
    await writeFile(join(root, 'icon.icns'), 'icon')
    await mkdir(join(root, 'app.asar.unpacked', 'node_modules', 'sherpa-onnx-node'), { recursive: true })
    await writeFile(join(root, 'app.asar.unpacked', 'node_modules', 'sherpa-onnx-node', 'addon.js'), 'unpacked')
    for (const rel of signedPayloadPaths('darwin', 'arm64')) {
      await mkdir(dirname(join(root, rel)), { recursive: true })
      await writeFile(join(root, rel), 'signed-binary')
    }
    await expect(readPackageRuntimeContract(options(root))).resolves.toMatchObject({ status: 'verified' })
  })

  it('still rejects an unlisted binary, a planted file in a staged folder, or another target payload', async () => {
    for (const planted of ['libffmpeg.dylib', 'ffmpeg/darwin-x64/ffmpeg', 'skills/planted.md', 'icon.icns.bak']) {
      const root = await stageReal()
      await mkdir(dirname(join(root, planted)), { recursive: true })
      await writeFile(join(root, planted), 'not in the inventory')
      await expect(readPackageRuntimeContract(options(root)), planted).resolves.toMatchObject({
        status: 'invalid',
        reason: 'inventory-invalid'
      })
    }
  })

  it('keeps the runtime allowance equal to the packager signed-payload list', () => {
    for (const [platform, arch] of [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['win32', 'x64']
    ] as const) {
      const owned = packagerOwnedResources(platform, arch)
      for (const rel of signedPayloadPaths(platform, arch)) {
        expect(owned.has(rel), `${platform}-${arch} ${rel}`).toBe(true)
      }
    }
  })
})
