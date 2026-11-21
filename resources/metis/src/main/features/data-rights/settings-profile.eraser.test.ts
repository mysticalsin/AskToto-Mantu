import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { DATA_STORES } from '@shared/data-store-inventory'

vi.mock('electron')

const userData = { dir: '' }

beforeEach(() => {
  userData.dir = mkdtempSync(join(tmpdir(), 'metis-profile-eraser-'))
  ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
    name === 'userData' ? userData.dir : join(userData.dir, name)
  )
})

afterEach(() => {
  rmSync(userData.dir, { recursive: true, force: true })
})

describe('settings profile erasure', () => {
  it('lists name and jobTitle and clears them on the real host', async () => {
    const entry = DATA_STORES.find((row) => row.id === 'settings-profile')
    expect(entry?.label).toMatch(/name, jobTitle/)
    expect(entry?.erase).toBe('delete')
    expect(entry?.names).toEqual(['profile.name', 'jobTitle'])
    const { resetSettingsCacheForTests, setSettings, getSettings } = await import('../../store')
    const { createProductionDataRights } = await import('../../lifecycle/data-rights-host')
    resetSettingsCacheForTests()
    setSettings({
      profile: {
        name: 'Ada Example',
        role: 'Guide',
        company: 'Mantu',
        resume: 'A resume',
        jobDescription: 'Build the copilot',
        notes: 'Private note'
      }
    })
    const host = createProductionDataRights({
      artifacts: { clear: () => undefined },
      assistants: { list: async () => ({ ok: true, assistants: [] }) },
      userMemory: { list: async () => ({ status: 'ok', items: [], tombstones: 0 }) },
      dictionary: { dictionaryList: async () => ({ status: 'ok', entries: [] }) }
    }).host
    expect(host.clearSettingsProfile?.()).toBe(true)
    expect(getSettings().profile).toEqual({
      name: '',
      role: '',
      company: '',
      resume: '',
      jobDescription: '',
      notes: ''
    })
  })
})
