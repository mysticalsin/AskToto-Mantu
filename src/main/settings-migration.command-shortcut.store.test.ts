import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CURRENT_SETTINGS_SCHEMA_VERSION, SETTINGS_VERSION_KEY } from '@shared/settings-migrations'
import { decryptSecret, encryptSecret } from './secrets'
import { getSettings, migrateSettingsFileOnBoot, resetSettingsCacheForTests } from './store'

vi.mock('electron')

const ENC_V2 = Buffer.from('ATKENC2\n')

describe('retired command shortcut through the real store', () => {
  let userData: string
  const settingsFile = (): string => join(userData, 'settings.json')
  const writeEncrypted = (raw: Record<string, unknown>): Buffer => {
    const bytes = Buffer.concat([ENC_V2, encryptSecret(JSON.stringify(raw))])
    writeFileSync(settingsFile(), bytes)
    return bytes
  }
  const readEncrypted = (path: string): Record<string, unknown> => {
    const buf = readFileSync(path)
    expect(buf.subarray(0, ENC_V2.length).equals(ENC_V2), path).toBe(true)
    return JSON.parse(decryptSecret(buf.subarray(ENC_V2.length))) as Record<string, unknown>
  }

  beforeEach(() => {
    resetSettingsCacheForTests()
    userData = realpathSync(mkdtempSync(join(tmpdir(), 'metis-command-shortcut-store-')))
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('drops shortcuts.metis-command from a version 3 file and keeps the other shortcuts', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      temperature: 0.22,
      retiredLegacyKey: 'keep',
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      shortcuts: {
        ask: 'CommandOrControl+Shift+Return',
        'metis-command': 'Alt+Shift+9',
        capture: ''
      }
    })
    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 3, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.shortcuts).toEqual({
      ask: 'CommandOrControl+Shift+Return',
      capture: ''
    })
    expect(persisted.temperature).toBe(0.22)
    expect(persisted.retiredLegacyKey).toBe('keep')
    expect(persisted.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(getSettings().shortcuts).toEqual({
      ask: 'CommandOrControl+Shift+Return',
      capture: ''
    })
    expect(readFileSync(`${settingsFile()}.pre-v3.bak`).equals(original)).toBe(true)
  })

  it('does not rewrite a version 3 file that has no command shortcut', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      temperature: 0.22,
      shortcuts: { ask: 'CommandOrControl+Shift+Return' }
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('drops shortcuts.metis-command from a version 5 file and backs that version up', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 5,
      teamsChatNotice: false,
      temperature: 0.22,
      shortcuts: { ask: 'Alt+A', 'metis-command': 'Alt+Shift+9' }
    })
    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 5, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.shortcuts).toEqual({ ask: 'Alt+A' })
    expect(persisted.teamsChatNotice).toBe(false)
    expect(persisted.temperature).toBe(0.22)
    expect(readFileSync(`${settingsFile()}.pre-v5.bak`).equals(original)).toBe(true)
  })
})
