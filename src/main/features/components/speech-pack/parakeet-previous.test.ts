import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SpeechPackComponent } from './manifest'
import { PARAKEET_REVISION, PARAKEET_TDT_V3_INT8, PARAKEET_ULTRA_INT8 } from './manifest'
import { componentManifestIdentity, resolveInstalledSpeechPack } from './resolver'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const small = (version: string, text: string): SpeechPackComponent => ({
  id: 'asr.parakeet-tdt-0.6b-v3-int8',
  version,
  source: { kind: 'files', baseUrl: null },
  files: [{ path: 'model.onnx', bytes: text.length, sha256: createHash('sha256').update(text).digest('hex') }]
})

async function install(root: string, component: SpeechPackComponent, text: string): Promise<void> {
  const dir = join(root, component.id, component.version)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'model.onnx'), text)
  const manifestIdentity = componentManifestIdentity(component)
  const marker = { schema: 2, component: component.id, version: component.version, manifestIdentity }
  writeFileSync(join(root, component.id, 'active.json'), JSON.stringify(marker))
}

describe('a PC that already has the earlier Parakeet', () => {
  it('pins the rebuilt v3 for new downloads and still knows the earlier one', () => {
    expect(PARAKEET_REVISION).toBe('47ae16ffe8296c615b38407145d645adf5f9e8c0')
    expect(PARAKEET_ULTRA_INT8.version).toBe('2')
    expect(PARAKEET_TDT_V3_INT8.version).toBe('3')
  })

  it('keeps using it until the new one is installed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-parakeet-'))
    roots.push(root)
    const before = small('2', 'earlier')
    const now = small('3', 'rebuilt')
    await install(root, before, 'earlier')
    const kept = await resolveInstalledSpeechPack(root, now, before)
    expect([kept.component.version, kept.readiness.status]).toEqual(['2', 'ready'])
    await install(root, now, 'rebuilt')
    const updated = await resolveInstalledSpeechPack(root, now, before)
    expect([updated.component.version, updated.readiness.manifestIdentity]).toEqual([
      '3',
      componentManifestIdentity(now)
    ])
  })
})
