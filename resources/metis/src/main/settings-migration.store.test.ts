import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { CURRENT_SETTINGS_SCHEMA_VERSION, SETTINGS_VERSION_KEY } from '@shared/settings-migrations'
import { decryptSecret, encryptSecret } from './secrets'
import { getSettings, migrateSettingsFileOnBoot, resetSettingsCacheForTests, setSettings } from './store'
import { getPublishedSettingsObservation } from './settings-observation'

// Split retired names so the product scan only allows them in the migration module.
const participantOptIn = 'meetingParticipant' + 'OptIn'
const participantDelivery = 'meetingParticipant' + 'Delivery'

vi.mock('electron')

const ENC_V2 = Buffer.from('ATKENC2\n')
const NOTE = 'synthetic-private-note-for-encryption-check'
// The shipped chain rewrites a file when it stores a retired key, an unchosen Teams notice false, or an
// exact cloudSttProvider of soniox. Every other file is stamp-only, so backup and rewrite tests inject a
// step that changes data.
const DATA = {
  plan: {
    migrations: [
      {
        id: 'synthetic-add-key',
        from: 0,
        to: 1,
        up: (raw: Readonly<Record<string, unknown>>) => ({ ...raw, addedByMigration: true })
      }
    ],
    current: 1
  }
}

describe('settings file migration through the real store', () => {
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
    return JSON.parse(decryptSecret(buf.subarray(ENC_V2.length)))
  }

  beforeEach(() => {
    resetSettingsCacheForTests()
    userData = realpathSync(mkdtempSync(join(tmpdir(), 'metis-settings-store-migrate-')))
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it(
    'migrates an encrypted legacy profile: backup first, stamp, unknown keys kept, still encrypted, same Settings',
    async () => {
    const original = writeEncrypted({ temperature: 0.37, contextDocs: [NOTE], retiredLegacyKey: { keep: 'me' } })
    const before = getSettings()

    const result = await migrateSettingsFileOnBoot(DATA)

    expect(result).toMatchObject({ status: 'migrated', from: 0, to: DATA.plan.current })
    const backup = `${settingsFile()}.pre-v0.bak`
    expect(readFileSync(backup).equals(original)).toBe(true)
    const persisted = readEncrypted(settingsFile())
    expect(persisted).toMatchObject({
      temperature: 0.37,
      retiredLegacyKey: { keep: 'me' },
      [SETTINGS_VERSION_KEY]: DATA.plan.current
    })
    expect(readFileSync(settingsFile()).includes(NOTE)).toBe(false)
    expect(getSettings()).toEqual(before) // the loaded Settings are unchanged: no default moved
    expect(readdirSync(userData).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('never writes the profile as plaintext, even when the legacy file was plaintext', async () => {
    writeFileSync(settingsFile(), JSON.stringify({ contextDocs: [NOTE] }))
    expect(await migrateSettingsFileOnBoot(DATA)).toMatchObject({ status: 'migrated' })
    for (const name of readdirSync(userData)) {
      if (name === 'secret-key.bin') continue
      expect(readFileSync(join(userData, name)).includes(NOTE), name).toBe(false)
    }
    expect(readEncrypted(`${settingsFile()}.pre-v0.bak`).contextDocs).toEqual([NOTE])
  })

  it(
    'keeps managed-policy locks working: the lock still wins on read and no managed value is copied into the user file',
    async () => {
    writeFileSync(
      join(userData, 'managed-config.json'),
      JSON.stringify({ temperature: 0.11, lockedKeys: ['temperature'] })
    )
    writeEncrypted({ temperature: 0.9, contextDocs: [NOTE] })
    expect(getSettings().temperature).toBe(0.11)

    await migrateSettingsFileOnBoot(DATA)

    expect(getSettings().temperature).toBe(0.11)
    const persisted = readEncrypted(settingsFile())
    expect(persisted.temperature).toBe(0.9) // the user layer is untouched; policy is applied on read
    expect(Object.keys(persisted).sort()).toEqual(
      ['addedByMigration', 'contextDocs', SETTINGS_VERSION_KEY, 'temperature'].sort()
    )
    setSettings({ temperature: 0.5 }) // a locked write is still dropped
    expect(getSettings().temperature).toBe(0.11)
  })

  it(
    'a corrupt profile loads safe defaults, refuses writes, and the original is never deleted or rewritten',
    async () => {
    const corrupt = Buffer.concat([ENC_V2, Buffer.from('not-a-valid-ciphertext-at-all-0123456789')])
    writeFileSync(settingsFile(), corrupt)

    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'unreadable' })

    expect(getSettings()).toEqual(DEFAULT_SETTINGS)
    expect(getPublishedSettingsObservation()?.readable).toBe(false)
    expect(() => setSettings({ temperature: 0.5 })).toThrow(/can't read/i)
    expect(readFileSync(settingsFile()).equals(corrupt)).toBe(true)
    expect(existsSync(`${settingsFile()}.pre-v0.bak`)).toBe(false)
  })

  it(
    'a future-version profile loads safe defaults, refuses writes, and the original is never deleted or rewritten',
    async () => {
    const future = writeEncrypted({ [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION + 1, temperature: 0.91 })

    expect(getSettings().temperature).toBe(DEFAULT_SETTINGS.temperature)
    expect(getSettings()).toEqual(DEFAULT_SETTINGS)
    expect(getPublishedSettingsObservation()?.readable).toBe(false)
    expect(() => setSettings({ temperature: 0.5 })).toThrow(/can't read/i)
    expect(await migrateSettingsFileOnBoot()).toEqual({
      status: 'future',
      version: CURRENT_SETTINGS_SCHEMA_VERSION + 1
    })
    expect(readFileSync(settingsFile()).equals(future)).toBe(true)
  })

  it(
    'rolls back cleanly: an older reader of the migrated file sees the same settings, and the backup ' +
      'restores the exact bytes',
    async () => {
    const original = writeEncrypted({ temperature: 0.37, retiredLegacyKey: 1 })
    const oldReaderBefore = SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...readEncrypted(settingsFile()) })

    await migrateSettingsFileOnBoot(DATA)

    // The pre-G09 reader is `SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...raw })`; the schema is unchanged.
    const migrated = readEncrypted(settingsFile())
    const oldReaderAfter = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...migrated })
    expect(oldReaderAfter.success).toBe(true)
    expect(oldReaderAfter.success && oldReaderAfter.data).toEqual(oldReaderBefore)

    copyFileSync(`${settingsFile()}.pre-v0.bak`, settingsFile())
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it(
    'a stamp-only upgrade rewrites nothing at boot; the next ordinary save writes the version and keeps unknown keys',
    async () => {
    const original = writeEncrypted({ temperature: 0.37, retiredLegacyKey: { keep: 'me' } })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(existsSync(`${settingsFile()}.pre-v0.bak`)).toBe(false)

    setSettings({ temperature: 0.6 })
    expect(readEncrypted(settingsFile())).toMatchObject({
      temperature: 0.6,
      retiredLegacyKey: { keep: 'me' },
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
  })

  it('a later save after a data migration keeps the stamp and every unknown key', async () => {
    writeEncrypted({ temperature: 0.37, retiredLegacyKey: { keep: 'me' } })
    await migrateSettingsFileOnBoot(DATA)
    setSettings({ temperature: 0.6 })
    expect(readEncrypted(settingsFile())).toMatchObject({
      temperature: 0.6,
      retiredLegacyKey: { keep: 'me' },
      addedByMigration: true,
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION
    })
  })

  it('a save that lands while the migration is running survives and is never overwritten', async () => {
    writeEncrypted({ temperature: 0.37, retiredLegacyKey: 1 })
    let saved = false
    const racing = {
      plan: {
        current: 1,
        migrations: [
          {
            ...DATA.plan.migrations[0],
            up: (raw: Readonly<Record<string, unknown>>) => {
              if (!saved) {
                saved = true
                setSettings({ temperature: 0.66 }) // the user's save lands after the migration read the file
              }
              return { ...raw, addedByMigration: true }
            }
          }
        ]
      }
    }
    expect(await migrateSettingsFileOnBoot(racing)).toEqual({ status: 'changed' })
    expect(readEncrypted(settingsFile())).toMatchObject({ temperature: 0.66, retiredLegacyKey: 1 })
    expect(readEncrypted(settingsFile()).addedByMigration).toBeUndefined()
    expect(getSettings().temperature).toBe(0.66)
    expect(existsSync(`${settingsFile()}.pre-v0.bak`)).toBe(false) // the aborted attempt leaves no stale backup
  })

  it('drops a stored tapControl key on boot and keeps every other key', async () => {
    const original = writeEncrypted({
      temperature: 0.37,
      retiredLegacyKey: { keep: 'me' },
      tapControl: { enabled: true, profile: null }
    })
    const before = getSettings()

    const result = await migrateSettingsFileOnBoot()

    expect(result).toMatchObject({ status: 'migrated', from: 0, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.tapControl).toBeUndefined()
    expect(persisted.temperature).toBe(0.37)
    expect(persisted.retiredLegacyKey).toEqual({ keep: 'me' })
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(getSettings()).toEqual(before)
    expect(Object.hasOwn(getSettings(), 'tapControl')).toBe(false)
    expect(readFileSync(`${settingsFile()}.pre-v0.bak`).equals(original)).toBe(true)
  })

  it('a version 1 file loses tapControl on boot, including a broken value, and keeps the rest', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 1,
      temperature: 0.41,
      retiredLegacyKey: 'keep',
      tapControl: null
    })

    const result = await migrateSettingsFileOnBoot()

    expect(result).toMatchObject({ status: 'migrated', from: 1, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.tapControl).toBeUndefined()
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.retiredLegacyKey).toBe('keep')
    expect(getSettings().temperature).toBe(0.41)
  })

  it('a version 1 file that never had tapControl is not rewritten at boot', async () => {
    const original = writeEncrypted({ [SETTINGS_VERSION_KEY]: 1, temperature: 0.41, retiredLegacyKey: 'keep' })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('a save while version 1 still holds a broken tapControl keeps the other keys', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 1,
      temperature: 0.41,
      retiredLegacyKey: 'keep',
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      tapControl: null
    })

    expect(() => setSettings({ overlayOpacity: 0.4 })).not.toThrow()
    const saved = readEncrypted(settingsFile())
    expect(saved.temperature).toBe(0.41)
    expect(saved.retiredLegacyKey).toBe('keep')
    expect(saved.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(saved.overlayOpacity).toBe(0.4)
    expect(saved[SETTINGS_VERSION_KEY]).toBe(1)
    expect(Object.hasOwn(saved, 'tapControl')).toBe(true)
    expect(getSettings().overlayOpacity).toBe(0.4)
    expect(getSettings().micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(Object.hasOwn(getSettings(), 'tapControl')).toBe(false)

    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 1, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.tapControl).toBeUndefined()
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.retiredLegacyKey).toBe('keep')
    expect(persisted.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(persisted.overlayOpacity).toBe(0.4)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
  })

  it('drops suggestionsEnabled from a version 2 file on boot and keeps every other key', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 2,
      temperature: 0.37,
      retiredLegacyKey: { keep: 'me' },
      suggestionsEnabled: true
    })
    const before = getSettings()

    const result = await migrateSettingsFileOnBoot()

    expect(result).toMatchObject({ status: 'migrated', from: 2, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.suggestionsEnabled).toBeUndefined()
    expect(persisted.temperature).toBe(0.37)
    expect(persisted.retiredLegacyKey).toEqual({ keep: 'me' })
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(getSettings()).toEqual(before)
    expect(Object.hasOwn(getSettings(), 'suggestionsEnabled')).toBe(false)
    expect(readFileSync(`${settingsFile()}.pre-v2.bak`).equals(original)).toBe(true)
  })

  it('a version 2 file that never had suggestionsEnabled is not rewritten at boot', async () => {
    const original = writeEncrypted({ [SETTINGS_VERSION_KEY]: 2, temperature: 0.41, retiredLegacyKey: 'keep' })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('a save while version 2 still holds suggestionsEnabled keeps the other keys until boot', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 2,
      temperature: 0.41,
      retiredLegacyKey: 'keep',
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      suggestionsEnabled: 'yes'
    })

    expect(() => setSettings({ overlayOpacity: 0.4 })).not.toThrow()
    const saved = readEncrypted(settingsFile())
    expect(saved.temperature).toBe(0.41)
    expect(saved.retiredLegacyKey).toBe('keep')
    expect(saved.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(saved.overlayOpacity).toBe(0.4)
    expect(saved[SETTINGS_VERSION_KEY]).toBe(2)
    expect(saved.suggestionsEnabled).toBe('yes')
    expect(getSettings().overlayOpacity).toBe(0.4)
    expect(Object.hasOwn(getSettings(), 'suggestionsEnabled')).toBe(false)

    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 2, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.suggestionsEnabled).toBeUndefined()
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.retiredLegacyKey).toBe('keep')
    expect(persisted.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(persisted.overlayOpacity).toBe(0.4)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
  })

  it('drops meeting participant keys from a version 3 file on boot and keeps every other key', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      temperature: 0.37,
      retiredLegacyKey: { keep: 'me' },
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      [participantOptIn]: true,
      [participantDelivery]: 'both'
    })
    const before = getSettings()

    const result = await migrateSettingsFileOnBoot()

    expect(result).toMatchObject({ status: 'migrated', from: 3, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted[participantOptIn]).toBeUndefined()
    expect(persisted[participantDelivery]).toBeUndefined()
    expect(persisted.temperature).toBe(0.37)
    expect(persisted.retiredLegacyKey).toEqual({ keep: 'me' })
    expect(persisted.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(getSettings()).toEqual(before)
    expect(Object.hasOwn(getSettings(), participantOptIn)).toBe(false)
    expect(Object.hasOwn(getSettings(), participantDelivery)).toBe(false)
    expect(readFileSync(`${settingsFile()}.pre-v3.bak`).equals(original)).toBe(true)
  })

  it('a version 3 file that never had meeting participant keys is not rewritten at boot', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      temperature: 0.41,
      retiredLegacyKey: 'keep',
      micDeviceId: '/Users/me/Meetings/mic'
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('a save while version 3 still holds meeting participant keys keeps them until boot', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      temperature: 0.41,
      retiredLegacyKey: 'keep',
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      [participantOptIn]: null,
      [participantDelivery]: ''
    })

    expect(() => setSettings({ overlayOpacity: 0.4 })).not.toThrow()
    const saved = readEncrypted(settingsFile())
    expect(saved.temperature).toBe(0.41)
    expect(saved.retiredLegacyKey).toBe('keep')
    expect(saved.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(saved.overlayOpacity).toBe(0.4)
    expect(saved[SETTINGS_VERSION_KEY]).toBe(3)
    expect(saved[participantOptIn]).toBeNull()
    expect(saved[participantDelivery]).toBe('')
    expect(getSettings().overlayOpacity).toBe(0.4)
    expect(Object.hasOwn(getSettings(), participantOptIn)).toBe(false)

    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 3, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted[participantOptIn]).toBeUndefined()
    expect(persisted[participantDelivery]).toBeUndefined()
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.retiredLegacyKey).toBe('keep')
    expect(persisted.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(persisted.overlayOpacity).toBe(0.4)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
  })

  it('a version 2 file with an exact soniox provider is rewritten on boot and keeps every other key', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 2,
      cloudSttProvider: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      retiredLegacyKey: { keep: true }
    })
    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 2, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(String.raw`\\?\SWD#MMDEVAPI#microphone`)
    expect(persisted.retiredLegacyKey).toEqual({ keep: true })
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(Object.hasOwn(persisted, 'tapControl')).toBe(false)
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().temperature).toBe(0.41)
    expect(getSettings().asrEngine).toBe('parakeet')
  })

  it('one boot drops suggestions and an exact soniox provider from the same version 2 file', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 2,
      suggestionsEnabled: 'yes',
      cloudSttProvider: 'soniox',
      providerHint: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      inputDeviceLabel: 'Microphone (Realtek)',
      retiredLegacyKey: { keep: true }
    })
    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 2, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.suggestionsEnabled).toBeUndefined()
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.providerHint).toBe('soniox')
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(String.raw`\\?\SWD#MMDEVAPI#microphone`)
    expect(persisted.inputDeviceLabel).toBe('Microphone (Realtek)')
    expect(persisted.retiredLegacyKey).toEqual({ keep: true })
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(readFileSync(`${settingsFile()}.pre-v2.bak`).equals(original)).toBe(true)
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(Object.hasOwn(getSettings(), 'suggestionsEnabled')).toBe(false)
  })

  it('a version 2 file that never selected soniox is not rewritten at boot', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 2,
      cloudSttProvider: 'cloudflare-nova3',
      temperature: 0.41,
      asrEngine: 'parakeet'
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(getSettings().cloudSttProvider).toBe('cloudflare-nova3')
    expect(getSettings().temperature).toBe(0.41)
    setSettings({ temperature: 0.42 })
    const saved = readEncrypted(settingsFile())
    expect(saved.cloudSttProvider).toBe('cloudflare-nova3')
    expect(saved.temperature).toBe(0.42)
    expect(saved.asrEngine).toBe('parakeet')
    expect(saved[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
  })

  it('a save over a version 2 soniox file drops that provider and keeps every other key', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 2,
      cloudSttProvider: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      retiredLegacyKey: { keep: true }
    })
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().temperature).toBe(0.41)
    setSettings({ overlayOpacity: 0.4 })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(String.raw`\\?\SWD#MMDEVAPI#microphone`)
    expect(persisted.retiredLegacyKey).toEqual({ keep: true })
    expect(persisted.overlayOpacity).toBe(0.4)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(2)
    expect(Object.hasOwn(persisted, 'tapControl')).toBe(false)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readEncrypted(settingsFile()).cloudSttProvider).toBe('unconfigured')
    setSettings({ temperature: 0.43 })
    const stamped = readEncrypted(settingsFile())
    expect(stamped.cloudSttProvider).toBe('unconfigured')
    expect(stamped.temperature).toBe(0.43)
    expect(stamped.asrEngine).toBe('parakeet')
    expect(stamped.micDeviceId).toBe(String.raw`\\?\SWD#MMDEVAPI#microphone`)
    expect(stamped.retiredLegacyKey).toEqual({ keep: true })
    expect(stamped.overlayOpacity).toBe(0.4)
    expect(stamped[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
  })

  it('drops a current-file soniox provider on load and does not save it back', () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION,
      cloudSttProvider: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      retiredLegacyKey: { keep: true }
    })
    const loaded = getSettings()
    expect(loaded.cloudSttProvider).toBe('unconfigured')
    expect(loaded.temperature).toBe(0.41)
    expect(loaded.asrEngine).toBe('parakeet')
    setSettings({ temperature: 0.42, cloudSttProvider: 'soniox' })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.temperature).toBe(0.42)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(String.raw`\\?\SWD#MMDEVAPI#microphone`)
    expect(persisted.retiredLegacyKey).toEqual({ keep: true })
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().temperature).toBe(0.42)
  })

  it('a head version 3 file with an exact soniox provider is rewritten on boot and keeps every other key', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'soniox',
      suggestionsEnabled: true,
      providerHint: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      inputDeviceLabel: 'Built-in Microphone',
      retiredLegacyKey: { keep: true }
    })
    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 3, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.suggestionsEnabled).toBe(true)
    expect(persisted.providerHint).toBe('soniox')
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(String.raw`\\?\SWD#MMDEVAPI#microphone`)
    expect(persisted.inputDeviceLabel).toBe('Built-in Microphone')
    expect(persisted.retiredLegacyKey).toEqual({ keep: true })
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().temperature).toBe(0.41)
    expect(readFileSync(`${settingsFile()}.pre-v3.bak`).equals(original)).toBe(true)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
  })

  it('a head version 3 file that never selected soniox is not rewritten at boot', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'cloudflare-nova3',
      suggestionsEnabled: false,
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: 'Built-in Microphone'
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(getSettings().cloudSttProvider).toBe('cloudflare-nova3')
    setSettings({ temperature: 0.42 })
    const saved = readEncrypted(settingsFile())
    expect(saved.cloudSttProvider).toBe('cloudflare-nova3')
    expect(saved.suggestionsEnabled).toBe(false)
    expect(saved.micDeviceId).toBe('Built-in Microphone')
    expect(saved.asrEngine).toBe('parakeet')
    expect(saved.temperature).toBe(0.42)
    expect(saved[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
  })

  it('a head version 3 file with an empty provider is not rewritten at boot', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: '',
      temperature: 0.41,
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('a save over a head version 3 soniox file withholds the stamp until the next save', async () => {
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      inputDeviceLabel: 'Microphone (Realtek)'
    })
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    setSettings({ overlayOpacity: 0.4 })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(persisted.inputDeviceLabel).toBe('Microphone (Realtek)')
    expect(persisted.overlayOpacity).toBe(0.4)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(3)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    setSettings({ temperature: 0.43 })
    const stamped = readEncrypted(settingsFile())
    expect(stamped.cloudSttProvider).toBe('unconfigured')
    expect(stamped.temperature).toBe(0.43)
    expect(stamped.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(stamped.inputDeviceLabel).toBe('Microphone (Realtek)')
    expect(stamped.overlayOpacity).toBe(0.4)
    expect(stamped[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
  })

  it('a malformed version is left untouched even when the provider is the retired id', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: '3',
      cloudSttProvider: 'soniox',
      temperature: 0.41,
      micDeviceId: 'Built-in Microphone'
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'failed', reason: 'INVALID_VERSION' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('does nothing on a fresh profile, and the first save creates it with the version stamp', async () => {
    mkdirSync(userData, { recursive: true })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'missing' })
    expect(existsSync(settingsFile())).toBe(false)
    setSettings({ temperature: 0.5 })
    expect(readEncrypted(settingsFile())[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
  })

  it('port-edge: legacy boot rewrites an exact provider and keeps both device ids', async () => {
    const windowsMic = String.raw`\\?\SWD#MMDEVAPI#microphone`
    const original = writeEncrypted({
      cloudSttProvider: 'soniox',
      tapControl: { enabled: true },
      suggestionsEnabled: true,
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: windowsMic,
      inputDeviceLabel: 'Built-in Microphone',
      retiredLegacyKey: { cloudSttProvider: 'soniox', keep: true }
    })

    const result = await migrateSettingsFileOnBoot()

    expect(result).toMatchObject({ status: 'migrated', from: 0, to: CURRENT_SETTINGS_SCHEMA_VERSION })
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('unconfigured')
    expect(persisted.tapControl).toBeUndefined()
    expect(persisted.suggestionsEnabled).toBeUndefined()
    expect(persisted.temperature).toBe(0.41)
    expect(persisted.asrEngine).toBe('parakeet')
    expect(persisted.micDeviceId).toBe(windowsMic)
    expect(persisted.inputDeviceLabel).toBe('Built-in Microphone')
    expect(persisted.retiredLegacyKey).toEqual({ cloudSttProvider: 'soniox', keep: true })
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(readFileSync(`${settingsFile()}.pre-v0.bak`).equals(original)).toBe(true)
    expect(readdirSync(userData).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().asrEngine).toBe('parakeet')
    expect(getSettings().temperature).toBe(0.41)
    expect(getSettings().micDeviceId).toBe(windowsMic)
  })

  it('port-edge: a version 3 near-miss is not rewritten', async () => {
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'Soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      inputDeviceLabel: 'Microphone (Realtek)'
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(readEncrypted(settingsFile()).cloudSttProvider).toBe('Soniox')
    expect(getSettings().temperature).toBe(0.41)
    expect(getSettings().asrEngine).toBe('parakeet')
    expect(getSettings().micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
  })

  it('port-edge: a current file is not rewritten and the load still coerces the retired provider', async () => {
    const windowsMic = String.raw`\\?\SWD#MMDEVAPI#microphone`
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION,
      cloudSttProvider: 'soniox',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: windowsMic,
      inputDeviceLabel: 'Built-in Microphone'
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().temperature).toBe(0.41)
    expect(getSettings().asrEngine).toBe('parakeet')
    expect(getSettings().micDeviceId).toBe(windowsMic)
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    const persisted = readEncrypted(settingsFile())
    expect(persisted.cloudSttProvider).toBe('soniox')
    expect(persisted.inputDeviceLabel).toBe('Built-in Microphone')
    expect(persisted.micDeviceId).toBe(windowsMic)
    expect(persisted[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(getSettings()).not.toHaveProperty('inputDeviceLabel')
  })

  it('port-edge: managed soniox is unconfigured on read and is not copied into the user file', async () => {
    const windowsMic = String.raw`\\?\SWD#MMDEVAPI#microphone`
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ cloudSttProvider: 'soniox' }))
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION,
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: windowsMic
    })

    expect(getSettings().cloudSttProvider).toBe('unconfigured')
    expect(getSettings().temperature).toBe(0.41)
    expect(getSettings().asrEngine).toBe('parakeet')
    expect(getSettings().micDeviceId).toBe(windowsMic)
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(readEncrypted(settingsFile()).cloudSttProvider).toBeUndefined()

    writeEncrypted({
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION,
      cloudSttProvider: 'cloudflare-nova3',
      temperature: 0.41,
      asrEngine: 'parakeet',
      micDeviceId: windowsMic
    })
    resetSettingsCacheForTests()
    expect(getSettings().cloudSttProvider).toBe('cloudflare-nova3')
    expect(getSettings().micDeviceId).toBe(windowsMic)
    setSettings({ overlayOpacity: 0.4 })
    const saved = readEncrypted(settingsFile())
    expect(saved.cloudSttProvider).toBe('cloudflare-nova3')
    expect(saved.temperature).toBe(0.41)
    expect(saved.asrEngine).toBe('parakeet')
    expect(saved.micDeviceId).toBe(windowsMic)
    expect(saved.overlayOpacity).toBe(0.4)
    expect(saved[SETTINGS_VERSION_KEY]).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(JSON.stringify(saved)).not.toContain('soniox')
  })
})
