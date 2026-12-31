import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { BrainGraphSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'

const held = vi.hoisted(() => ({ now: false }))
vi.mock('electron')
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (held.now) throw Object.assign(new Error('held by a virus scanner'), { code: 'EPERM' })
      actual.renameSync(from, to)
    }
  }
})
vi.mock('./store', () => ({
  getSettings: () => ({}),
  getApiKey: () => '',
  hasApiKey: () => false,
  getAllowedProviders: () => null
}))

import { materializeNativeGraphFromBrain, pruneDeletedMeetingFromGraph, purgeGraphArtifacts } from './graphify'
import { writeGraph } from './brain/store'

// The map is written beside its place first. That copy names every meeting in clear text, so it must not outlive it.
describe('a map that was left half-written', () => {
  let userData: string
  let s: Settings
  const files = (): string[] => readdirSync(join(userData, 'graph')).sort()

  beforeEach(async () => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-graph-leftover-'))
    vi.mocked(app.getPath).mockImplementation((name) => (name === 'userData' ? userData : join(userData, name)))
    s = {
      graphifyEnabled: true,
      publishBrainPages: true,
      meetingsFolder: join(userData, 'meetings')
    } as Settings
    await writeGraph(s, BrainGraphSchema.parse({ nodes: [{ id: 'meeting:a', type: 'meeting', label: 'A' }] }))
    held.now = true
    await expect(materializeNativeGraphFromBrain(s)).rejects.toThrow('held by a virus scanner')
    held.now = false
    expect(files()).toHaveLength(1)
  })
  afterEach(() => rmSync(userData, { recursive: true, force: true }))

  it('is replaced by the next one', async () => {
    expect(await materializeNativeGraphFromBrain(s)).toBe(true)
    expect(files()).toEqual(['graph.html', 'graph.json'])
  })

  it('goes when the map has to go', () => {
    expect(purgeGraphArtifacts()).toBe(true)
    expect(files()).toEqual([])
  })

  it('goes when a meeting is deleted before any map was finished', async () => {
    await pruneDeletedMeetingFromGraph('a.md', s)
    expect(files()).toEqual([])
  })
})
