/** Damaged settings copies can hold a profile and resume, so "Erase my data" removes them and keeps settings.json. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DATA_STORES, type DataStoreId } from '@shared/data-store-inventory'
import { createProductionErasers, type ErasureHost } from './erasers'

vi.mock('../../speaker-id-cache', () => ({ resetVoiceprintCaches: vi.fn() }))
vi.mock('../meetings', () => ({ meetingAudioBase: (dir: string) => dir }))

const ID = 'settings-damaged' as DataStoreId
let userData = ''

afterEach(() => rmSync(userData, { recursive: true, force: true }))

describe('damaged settings copies', () => {
  it('are in the inventory as data to delete', () => {
    expect(DATA_STORES.find((entry) => entry.id === ID)?.erase).toBe('delete')
  })

  it('are erased, and the live settings file stays', async () => {
    userData = mkdtempSync(join(tmpdir(), 'metis-erase-settings-'))
    const copy = join(userData, 'settings.json.damaged-2026-01-02T03-04-05-000Z')
    writeFileSync(copy, 'profile')
    writeFileSync(join(userData, 'settings.json'), '{}')
    const host = { userData: () => userData, partitionId: () => 'legacy' } as unknown as ErasureHost
    const eraser = createProductionErasers(host)[ID]

    expect(await eraser?.present?.()).toBe(true)
    expect(await eraser?.erase()).toEqual({ outcome: 'erased', count: 1 })

    expect(existsSync(copy)).toBe(false)
    expect(existsSync(join(userData, 'settings.json'))).toBe(true)
  })
})
