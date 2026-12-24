import { afterAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { BrainGraphSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'

vi.mock('electron')
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: vi.fn(actual.existsSync) }
})
vi.mock('./store', () => ({
  getSettings: () => ({}),
  getApiKey: () => '',
  hasApiKey: () => false,
  getAllowedProviders: () => null
}))

import { materializeNativeGraphFromBrain, purgeGraphArtifacts } from './graphify'
import { writeGraph } from './brain/store'
import { answerFromMemory } from './infra/storage/known-files'

// The window's settings question runs the purge several times a second while publishing is off.
describe('purgeGraphArtifacts in the running app', () => {
  const userData = mkdtempSync(join(tmpdir(), 'asktoto-purge-memory-'))
  ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
    name === 'userData' ? userData : join(userData, name)
  )
  afterAll(() => rmSync(userData, { recursive: true, force: true }))

  it('asks the disk once while nothing is there, and still removes what the app writes afterwards', async () => {
    answerFromMemory()
    expect(purgeGraphArtifacts()).toBe(false)
    vi.mocked(existsSync).mockClear()
    for (let i = 0; i < 20; i++) expect(purgeGraphArtifacts()).toBe(false)
    expect(existsSync).not.toHaveBeenCalled()

    const s = {
      graphifyEnabled: true,
      publishBrainPages: true,
      meetingsFolder: join(userData, 'meetings')
    } as Settings
    await writeGraph(s, BrainGraphSchema.parse({ nodes: [{ id: 'meeting:a', type: 'meeting', label: 'A' }] }))
    expect(await materializeNativeGraphFromBrain(s)).toBe(true)
    expect(purgeGraphArtifacts()).toBe(true)
    expect(purgeGraphArtifacts()).toBe(false)
  })
})
