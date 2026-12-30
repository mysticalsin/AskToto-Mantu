import { afterAll, expect, it, vi } from 'vitest'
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

import { materializeNativeGraphFromBrain } from './graphify'
import { writeGraph } from './brain/store'

const userData = mkdtempSync(join(tmpdir(), 'asktoto-graph-leftover-'))
afterAll(() => rmSync(userData, { recursive: true, force: true }))

it('leaves no readable copy of the graph behind when the file cannot be put in place', async () => {
  vi.mocked(app.getPath).mockImplementation((name) => (name === 'userData' ? userData : join(userData, name)))
  const s = {
    graphifyEnabled: true,
    publishBrainPages: true,
    meetingsFolder: join(userData, 'meetings')
  } as Settings
  await writeGraph(s, BrainGraphSchema.parse({ nodes: [{ id: 'meeting:a', type: 'meeting', label: 'A' }] }))
  held.now = true
  await expect(materializeNativeGraphFromBrain(s)).rejects.toThrow('held by a virus scanner')
  expect(readdirSync(join(userData, 'graph'))).toEqual([])
})
