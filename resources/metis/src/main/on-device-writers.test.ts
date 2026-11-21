// The on-device choice can only go from held to not held. Every writer of the retired keys coerces them off,
// so a send that passed its check cannot be followed by a flip to on-device while it is in flight.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { migrateSettingsFileOnBoot, readUserRaw, resetSettingsCacheForTests, setSettings } from './store'
import { onDeviceKeysHeldNow } from './on-device-intent'
import { ON_DEVICE_CHOICES, writeStoredProfile } from './brain/__fixtures__/stored-on-device-profile'

vi.mock('electron')

/** The on-device choice, shaped as a full settings patch a writer might attempt. */
const ATTEMPTS = {
  routingMode: { routingMode: 'local' },
  localLlm: {
    localLlm: {
      enabled: true,
      modelId: 'qwen3.5-0.8b',
      useFor: { suggest: true, summary: true, vision: true },
      fallback: true
    }
  },
  brainConsolidation: { brainConsolidation: { enabled: true, maxPassesPerDay: 2, preferLocal: true } }
} as const

describe('the retired on-device keys can only go from held to not held', () => {
  let userData: string

  beforeEach(() => {
    resetSettingsCacheForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-on-device-writers-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    vi.restoreAllMocks()
  })

  for (const [key, patch] of Object.entries(ATTEMPTS)) {
    it(`setSettings (the settings:set write) persists the safe value for ${key}`, () => {
      writeStoredProfile(userData, {})
      expect(onDeviceKeysHeldNow()).toEqual([])

      setSettings(patch as Parameters<typeof setSettings>[0])

      expect(onDeviceKeysHeldNow()).toEqual([])
      expect(readUserRaw()).not.toMatchObject(patch)
    })

    it(`setSettings clears a held ${key} when the write attempts it again`, () => {
      writeStoredProfile(userData, patch)
      expect(onDeviceKeysHeldNow()).toEqual([key])

      setSettings(patch as Parameters<typeof setSettings>[0])

      expect(onDeviceKeysHeldNow()).toEqual([])
    })

    it(`a managed policy that pins ${key} on-device does not hold it, locked or not`, () => {
      writeStoredProfile(userData, {})
      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ ...patch, lockedKeys: [key] }))
      expect(onDeviceKeysHeldNow()).toEqual([])

      writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ ...patch }))
      expect(onDeviceKeysHeldNow()).toEqual([])
    })
  }

  it('an unrelated write leaves a held choice held and never adds another key', () => {
    writeStoredProfile(userData, ON_DEVICE_CHOICES['local routing'])

    setSettings({ temperature: 0.4 })

    expect(onDeviceKeysHeldNow()).toEqual(['routingMode'])
  })

  it('the boot migration neither adds nor removes an on-device choice', async () => {
    writeStoredProfile(userData, {})
    await migrateSettingsFileOnBoot()
    expect(onDeviceKeysHeldNow()).toEqual([])

    writeStoredProfile(userData, ON_DEVICE_CHOICES['on-device consolidation'])
    await migrateSettingsFileOnBoot()
    expect(onDeviceKeysHeldNow()).toEqual(['brainConsolidation'])
  })
})
