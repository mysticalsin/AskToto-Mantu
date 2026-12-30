/** Damaged settings copies can hold a profile and resume, so "Erase my data" removes them and keeps settings.json. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DATA_STORES, type DataStoreId } from '@shared/data-store-inventory'
import { createProductionErasers, type ErasureHost } from './erasers'

vi.mock('../../speaker-id-cache', () => ({ resetVoiceprintCaches: vi.fn() }))
vi.mock('../meetings', () => ({ meetingAudioBase: (dir: string) => dir }))

const ID = 'settings-damaged' as DataStoreId
let userData = ''

afterEach(() => rmSync(userData, { recursive: true, force: true }))

describe('profiles that a recovery set aside', () => {
  it('are erased whole: old chats, and on a Mac the key that opens them', async () => {
    userData = mkdtempSync(join(tmpdir(), 'metis-erase-profile-'))
    const aside = join(userData, '.metis-recovery-a1B2c3')
    mkdirSync(join(aside, 'conversations'), { recursive: true })
    writeFileSync(join(aside, 'conversations', 'legacy.bin'), 'sealed')
    writeFileSync(join(aside, 'secret-key.bin'), 'key')
    writeFileSync(join(userData, 'secret-key.bin'), 'the key in use')
    const host = { userData: () => userData, partitionId: () => 'legacy' } as unknown as ErasureHost
    const id = 'locked-profiles' as DataStoreId
    const eraser = createProductionErasers(host)[id]

    expect(DATA_STORES.find((entry) => entry.id === id)?.erase).toBe('delete')
    expect(await eraser?.present?.()).toBe(true)
    expect(await eraser?.erase()).toEqual({ outcome: 'erased', count: 1 })
    expect(await eraser?.present?.()).toBe(false)
    expect(existsSync(aside)).toBe(false)
    expect(existsSync(join(userData, 'secret-key.bin'))).toBe(true)
  })
})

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
