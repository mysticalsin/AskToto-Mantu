import { describe, expect, it } from 'vitest'
import { DATA_STORES } from '@shared/data-store-inventory'
import { createProductionErasers, type ErasureHost } from './erasers'

describe('settings profile erasure', () => {
  it('lists name and jobTitle and clears them', async () => {
    const entry = DATA_STORES.find((row) => row.id === 'settings-profile')
    expect(entry?.label).toMatch(/name, jobTitle/)
    expect(entry?.erase).toBe('delete')
    expect(entry?.names).toEqual(['profile.name', 'jobTitle'])
    let cleared = false
    const host = {
      clearSettingsProfile: () => {
        cleared = true
        return true
      },
      settingsProfilePresent: () => true
    } as unknown as ErasureHost
    const eraser = createProductionErasers(host)['settings-profile']
    expect(await eraser?.present?.()).toBe(true)
    expect(await eraser?.erase()).toEqual({ outcome: 'erased' })
    expect(cleared).toBe(true)
  })
})
