import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, PublicSettingsSchema, SettingsSchema } from '@shared/ipc'
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  SETTINGS_MIGRATIONS,
  SETTINGS_VERSION_KEY,
  planSettingsMigration,
  stampSettingsVersion
} from '@shared/settings-migrations'
import { findSetting } from '@shared/settings-registry'
import { TEAMS_NOTICE_TEXT, teamsNoticeCardMessage } from '@shared/teams-chat-notice'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => 'tok') }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { decryptSecret, encryptSecret } from './secrets'
import { getSettings, migrateSettingsFileOnBoot, resetSettingsCacheForTests, setSettings } from './store'
import { tellTeamsMeetingChat, type TeamsNoticeDeps } from './teams-meeting-notice'

// Owner rule (Tony, 2026-11-24): the Teams notice is on unless the user turns it off.
const NOTICE = 'Métis is recording this call.'
const MARKER = 'teamsChatNoticeSetByUser'
const ENC_V2 = Buffer.from('ATKENC2\n')
const read = (...parts: string[]): string => readFileSync(join(__dirname, ...parts), 'utf8')

function migrated(
  raw: Record<string, unknown>
): Extract<ReturnType<typeof planSettingsMigration>, { status: 'migrate' }> {
  const plan = planSettingsMigration(raw)
  expect(plan.status).toBe('migrate')
  if (plan.status !== 'migrate') throw new Error('expected a migration')
  return plan
}

function productionMarkerWrites(root: string): string[] {
  const hits: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue
        walk(path)
        continue
      }
      if (!entry.name.endsWith('ts') && !entry.name.endsWith('tsx')) continue
      const text = readFileSync(path, 'utf8')
      if (!text.includes(`${MARKER}: true`)) continue
      if (text.includes("from 'vitest'") || text.includes('from "vitest"')) continue
      hits.push(path)
    }
  }
  walk(root)
  return hits
}

describe('Teams chat notice is on by default', () => {
  it('is on for a new profile, in the schema, and in the registry', () => {
    expect(TEAMS_NOTICE_TEXT).toBe(NOTICE)
    expect(teamsNoticeCardMessage('abc').body.content).toContain(NOTICE)
    const { teamsChatNotice, teamsChatNoticeSetByUser, ...rest } = DEFAULT_SETTINGS
    expect(teamsChatNotice).toBe(true)
    expect(teamsChatNoticeSetByUser).toBe(false)
    expect(rest).not.toHaveProperty('teamsChatNotice')
    expect(rest).not.toHaveProperty(MARKER)
    expect(BaseSettingsSchema.shape.teamsChatNotice.parse(undefined)).toBe(true)
    expect(BaseSettingsSchema.shape.teamsChatNotice.parse(false)).toBe(false)
    expect(BaseSettingsSchema.shape.teamsChatNoticeSetByUser.parse(undefined)).toBe(false)
    expect(BaseSettingsSchema.shape.teamsChatNoticeSetByUser.parse(true)).toBe(true)
    expect(SettingsSchema.parse(rest).teamsChatNotice).toBe(true)
    const publicRest = {
      ...rest,
      hasApiKey: false,
      providerReady: false,
      visionReady: false,
      hasKeys: {},
      hasEncryption: true,
      resolvedMeetingsFolder: ''
    }
    expect(PublicSettingsSchema.parse(publicRest).teamsChatNotice).toBe(true)
    expect(findSetting('teamsChatNotice')).toMatchObject({ kind: 'boolean', default: true })
    expect(findSetting(MARKER)).toMatchObject({ kind: 'boolean', default: false, mainOnly: false })
  })

  it('posts nothing unless Listen passes an actual true', async () => {
    const index = read('index.ts')
    const calls = index.match(/tellTeamsMeetingChat\([^)]*\)/g) ?? []
    expect(calls).toEqual(['tellTeamsMeetingChat(s.teamsChatNotice)'])
    expect(index).not.toContain(MARKER)
    const deps = (): TeamsNoticeDeps => ({
      now: () => Date.now(),
      getToken: vi.fn(async () => 'tok'),
      fetch: vi.fn() as unknown as typeof fetch,
      log: vi.fn()
    })
    for (const value of [false, undefined, null, 'true', 1, 0, '', 'false'] as unknown[]) {
      const notice = deps()
      expect(await tellTeamsMeetingChat(value as boolean, notice), String(value)).toBe('off')
      expect(notice.getToken).not.toHaveBeenCalled()
      expect(notice.fetch).not.toHaveBeenCalled()
    }
  })

  it('Settings says the notice is on by default, shows the posted line, and only the toggle records a choice', () => {
    const tab = read('..', 'renderer', 'src', 'features', 'settings', 'CalendarTab.tsx')
    expect(tab).toContain("from '@shared/teams-chat-notice'")
    expect(tab).toContain('${TEAMS_NOTICE_TEXT}')
    expect(tab).toContain('On by default')
    expect(tab).not.toContain('Off by default')
    expect(tab).toContain(`patch({ teamsChatNotice: v, ${MARKER}: true })`)
    expect(tab).not.toContain('patch({ teamsChatNotice: v })')
    const hits = productionMarkerWrites(join(__dirname, '..'))
    expect(hits).toHaveLength(1)
    const writer = readFileSync(hits[0], 'utf8')
    expect(writer).toContain('Tell the Teams meeting chat')
    expect(writer).toContain('On by default')
  })
})

describe('teams notice migration', () => {
  it('drops an unmarked stored false on the way to the current version so the default turns it on', () => {
    const windowsMic = String.raw`\\.\usb#vid_046d`
    const macMic = '/Users/me/Meetings/mic-id'
    const unmarked = { temperature: 0.2, teamsChatNotice: false, micDeviceId: windowsMic, keep: { mac: macMic } }
    const frozen = Object.freeze({ ...unmarked })
    const plan = migrated(frozen)
    expect(plan.to).toBe(9)
    expect(plan.applied).toContain('teams-notice-default-on')
    expect(plan.applied).toContain('drop-retired-soniox-provider')
    expect(plan.applied).toContain('drop-metis-command-shortcut')
    expect(plan.applied.at(-1)).toBe('drop-plane-clickup')
    expect(plan.changesData).toBe(true)
    expect(plan.raw).not.toHaveProperty('teamsChatNotice')
    expect(plan.raw).not.toHaveProperty(MARKER)
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...plan.raw }).teamsChatNotice).toBe(true)
    expect(plan.raw.temperature).toBe(0.2)
    expect(plan.raw.micDeviceId).toBe(windowsMic)
    expect(plan.raw.keep).toEqual({ mac: macMic })
    expect(frozen).toEqual(unmarked)
    expect(CURRENT_SETTINGS_SCHEMA_VERSION).toBe(9)
    expect(SETTINGS_MIGRATIONS.find((step) => step.id === 'teams-notice-default-on')).toMatchObject({
      id: 'teams-notice-default-on',
      from: 4,
      to: 5,
      removes: ['teamsChatNotice']
    })
    expect(SETTINGS_MIGRATIONS.find((step) => step.id === 'drop-retired-soniox-provider')).toMatchObject({
      id: 'drop-retired-soniox-provider',
      from: 5,
      to: 6
    })
    expect(SETTINGS_MIGRATIONS.find((step) => step.id === 'drop-metis-command-shortcut')).toMatchObject({
      id: 'drop-metis-command-shortcut',
      from: 6,
      to: 7
    })
    expect(SETTINGS_MIGRATIONS.find((step) => step.id === 'drop-home-bounds')).toMatchObject({
      id: 'drop-home-bounds',
      from: 7,
      to: 8,
      removes: ['homeBoundsByDisplay']
    })
    expect(SETTINGS_MIGRATIONS.at(-1)).toMatchObject({
      id: 'drop-plane-clickup',
      from: 8,
      to: 9,
      removes: ['clickupClientId', 'planeClientId']
    })

    const alreadyOn = migrated({ teamsChatNotice: true, micDeviceId: macMic })
    expect(alreadyOn.changesData).toBe(false)
    expect(alreadyOn.raw.teamsChatNotice).toBe(true)
    expect(alreadyOn.raw).not.toHaveProperty(MARKER)
    expect(alreadyOn.raw.micDeviceId).toBe(macMic)

    const chosenOn = migrated({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: true,
      [MARKER]: true,
      micDeviceId: windowsMic
    })
    expect(chosenOn.changesData).toBe(false)
    expect(chosenOn.raw.teamsChatNotice).toBe(true)
    expect(chosenOn.raw[MARKER]).toBe(true)
    expect(chosenOn.raw.micDeviceId).toBe(windowsMic)

    const versionless = {
      teamsChatNotice: false,
      temperature: 0.2,
      micDeviceId: windowsMic,
      keep: { mac: macMic }
    }
    const fromZero = migrated(versionless)
    expect(fromZero.from).toBe(0)
    expect(fromZero.applied).toEqual([
      'stamp-schema-version',
      'drop-desk-tap-control',
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(fromZero.raw).not.toHaveProperty('teamsChatNotice')
    expect(fromZero.raw.temperature).toBe(0.2)
    expect(fromZero.raw.micDeviceId).toBe(windowsMic)
    expect(fromZero.raw.keep).toEqual({ mac: macMic })
    expect(versionless.teamsChatNotice).toBe(false)
  })

  it('keeps an explicit off, and does not treat a missing or non-boolean value as that choice', () => {
    const explicit = migrated({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: false,
      [MARKER]: true,
      temperature: 0.2
    })
    expect(explicit.changesData).toBe(false)
    expect(explicit.raw.teamsChatNotice).toBe(false)
    expect(explicit.raw[MARKER]).toBe(true)
    expect(explicit.raw.temperature).toBe(0.2)
    const stamped = stampSettingsVersion(
      { [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: false, [MARKER]: true },
      { [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: false, [MARKER]: true, overlayOpacity: 0.4 }
    )
    expect(stamped).toMatchObject({
      [SETTINGS_VERSION_KEY]: 9,
      teamsChatNotice: false,
      [MARKER]: true,
      overlayOpacity: 0.4
    })

    const absent = migrated({ temperature: 0.2, teamsChatNoticeExtra: false })
    expect(absent.changesData).toBe(false)
    expect(absent.raw.teamsChatNotice).toBeUndefined()
    expect(absent.raw.teamsChatNoticeExtra).toBe(false)
    expect(stampSettingsVersion({ temperature: 0.2 }, { temperature: 0.3 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: 9,
      temperature: 0.3
    })

    for (const bogus of [null, 'false', 0, 1, '', 'true', [], {}]) {
      const plan = migrated({ teamsChatNotice: bogus, temperature: 0.2 })
      expect(plan.changesData, JSON.stringify(bogus)).toBe(false)
      expect(plan.raw.teamsChatNotice).toEqual(bogus)
    }
    const nan = migrated({ teamsChatNotice: Number.NaN, temperature: 0.2 })
    expect(nan.changesData).toBe(false)
    expect(Number.isNaN(nan.raw.teamsChatNotice)).toBe(true)
    for (const marker of ['true', 1, false, null, 'yes', [], {}]) {
      const plan = migrated({ teamsChatNotice: false, [MARKER]: marker, temperature: 0.2 })
      expect(plan.changesData, JSON.stringify(marker)).toBe(true)
      expect(plan.raw, JSON.stringify(marker)).not.toHaveProperty('teamsChatNotice')
      expect(plan.raw[MARKER]).toEqual(marker)
      expect(plan.raw.temperature).toBe(0.2)
    }
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 'five', teamsChatNotice: false })).toEqual({
      status: 'invalid',
      reason: 'BAD_VERSION'
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 9, teamsChatNotice: false })).toEqual({
      status: 'current'
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 10, teamsChatNotice: false })).toEqual({
      status: 'future',
      version: 10
    })
    const passedNotice = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 5, teamsChatNotice: false })
    expect(passedNotice.status).toBe('migrate')
    if (passedNotice.status === 'migrate') {
      expect(passedNotice.changesData).toBe(false)
      expect(passedNotice.applied).toEqual([
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(passedNotice.raw.teamsChatNotice).toBe(false)
      expect(passedNotice.to).toBe(9)
    }
    const versionSixNotice = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 6,
      teamsChatNotice: false
    })
    expect(versionSixNotice.status).toBe('migrate')
    if (versionSixNotice.status === 'migrate') {
      expect(versionSixNotice.changesData).toBe(false)
      expect(versionSixNotice.applied).toEqual([
        'drop-metis-command-shortcut',
        'drop-home-bounds',
        'drop-plane-clickup'
      ])
      expect(versionSixNotice.raw.teamsChatNotice).toBe(false)
      expect(versionSixNotice.to).toBe(9)
    }
    const atEightNotice = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 8, teamsChatNotice: false })
    expect(atEightNotice).toMatchObject({
      status: 'migrate',
      applied: ['drop-plane-clickup'],
      changesData: false,
      to: 9
    })
    if (atEightNotice.status === 'migrate') expect(atEightNotice.raw.teamsChatNotice).toBe(false)
  })
})

describe('teams notice migration through the store', () => {
  let userData: string
  const settingsFile = (): string => join(userData, 'settings.json')
  const writeEncrypted = (raw: Record<string, unknown>): Buffer => {
    const bytes = Buffer.concat([ENC_V2, encryptSecret(JSON.stringify(raw))])
    writeFileSync(settingsFile(), bytes)
    return bytes
  }
  const readEncrypted = (path = settingsFile()): Record<string, unknown> => {
    const buf = readFileSync(path)
    expect(buf.subarray(0, ENC_V2.length).equals(ENC_V2), path).toBe(true)
    return JSON.parse(decryptSecret(buf.subarray(ENC_V2.length))) as Record<string, unknown>
  }

  beforeEach(() => {
    resetSettingsCacheForTests()
    userData = realpathSync(mkdtempSync(join(tmpdir(), 'metis-teams-notice-')))
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('a new profile is on, and an unrelated save does not store the default over a later managed value', async () => {
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'missing' })
    expect(getSettings().teamsChatNotice).toBe(true)
    expect(getSettings().teamsChatNoticeSetByUser).toBe(false)
    setSettings({ temperature: 0.2 })
    const saved = readEncrypted()
    expect(saved.teamsChatNotice).toBeUndefined()
    expect(saved[MARKER]).toBeUndefined()
    expect(saved[SETTINGS_VERSION_KEY]).toBe(9)
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(true)
  })

  it('an explicit off survives a restart and a later migration', async () => {
    setSettings({ temperature: 0.2 })
    const off = setSettings({ teamsChatNotice: false, teamsChatNoticeSetByUser: true })
    expect(off.teamsChatNotice).toBe(false)
    expect(off.teamsChatNoticeSetByUser).toBe(true)
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(false)
    expect(readEncrypted()).toMatchObject({ teamsChatNotice: false, [MARKER]: true, [SETTINGS_VERSION_KEY]: 9 })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(false)
    expect(readEncrypted().teamsChatNotice).toBe(false)
  })

  it('a stored false with no marker becomes true on boot, and the backup keeps the old bytes', async () => {
    const windowsMic = String.raw`\\.\usb#vid_046d`
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: false,
      temperature: 0.2,
      micDeviceId: windowsMic
    })
    const result = await migrateSettingsFileOnBoot()
    expect(result).toMatchObject({ status: 'migrated', from: 4, to: 9 })
    expect(readFileSync(`${settingsFile()}.pre-v4.bak`).equals(original)).toBe(true)
    expect(readEncrypted()).toMatchObject({
      temperature: 0.2,
      micDeviceId: windowsMic,
      [SETTINGS_VERSION_KEY]: 9
    })
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readEncrypted()).not.toHaveProperty(MARKER)
    expect(getSettings().teamsChatNotice).toBe(true)
    expect(getSettings().teamsChatNoticeSetByUser).toBe(false)
    setSettings({ temperature: 0.21 })
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(true)
  })

  it('an explicit off written before boot migration is not turned back on', async () => {
    const macMic = '/Users/me/Meetings/mic-id'
    writeEncrypted({ [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: false, temperature: 0.2, micDeviceId: macMic })
    setSettings({ teamsChatNotice: false, teamsChatNoticeSetByUser: true })
    const saved = readEncrypted()
    expect(saved.teamsChatNotice).toBe(false)
    expect(saved[MARKER]).toBe(true)
    expect(saved[SETTINGS_VERSION_KEY]).toBe(4)
    expect(saved.micDeviceId).toBe(macMic)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readEncrypted().teamsChatNotice).toBe(false)
    expect(getSettings().teamsChatNotice).toBe(false)
    setSettings({ temperature: 0.21 })
    expect(readEncrypted()).toMatchObject({
      teamsChatNotice: false,
      [MARKER]: true,
      temperature: 0.21,
      micDeviceId: macMic,
      [SETTINGS_VERSION_KEY]: 9
    })
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(false)
  })

  it('a managed off wins, and the managed file is never rewritten', async () => {
    const managedPath = join(userData, 'managed-config.json')
    const managed = JSON.stringify({ teamsChatNotice: false, lockedKeys: ['teamsChatNotice'] })
    writeFileSync(managedPath, managed)
    const original = writeEncrypted({ [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: false, temperature: 0.25 })
    expect(getSettings().teamsChatNotice).toBe(false)

    const result = await migrateSettingsFileOnBoot()

    expect(result).toMatchObject({ status: 'migrated', from: 4, to: 9 })
    expect(readFileSync(managedPath, 'utf8')).toBe(managed)
    expect(readFileSync(`${settingsFile()}.pre-v4.bak`).equals(original)).toBe(true)
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readEncrypted()).not.toHaveProperty(MARKER)
    expect(getSettings().teamsChatNotice).toBe(false)
    setSettings({ teamsChatNotice: true, teamsChatNoticeSetByUser: true })
    expect(getSettings().teamsChatNotice).toBe(false)
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readEncrypted()[MARKER]).toBe(true)
    expect(readFileSync(managedPath, 'utf8')).toBe(managed)
  })

  it('a managed default stays in force when the user file never stored the notice', async () => {
    const managedPath = join(userData, 'managed-config.json')
    const managed = JSON.stringify({ teamsChatNotice: false })
    writeFileSync(managedPath, managed)
    const original = writeEncrypted({ [SETTINGS_VERSION_KEY]: 4, temperature: 0.25 })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(readFileSync(managedPath, 'utf8')).toBe(managed)
    expect(getSettings().teamsChatNotice).toBe(false)
    setSettings({ temperature: 0.3 })
    const saved = readEncrypted()
    expect(saved.teamsChatNotice).toBeUndefined()
    expect(saved[SETTINGS_VERSION_KEY]).toBe(9)
    expect(saved.temperature).toBe(0.3)
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(false)
    expect(readFileSync(managedPath, 'utf8')).toBe(managed)
  })

  it('a managed on wins over an explicit user off', async () => {
    writeFileSync(
      join(userData, 'managed-config.json'),
      JSON.stringify({ teamsChatNotice: true, lockedKeys: ['teamsChatNotice'] })
    )
    writeEncrypted({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: false,
      [MARKER]: true,
      temperature: 0.2
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(getSettings().teamsChatNotice).toBe(true)
    expect(readEncrypted().teamsChatNotice).toBe(false)
    expect(readEncrypted()[MARKER]).toBe(true)
    setSettings({ teamsChatNotice: false, teamsChatNoticeSetByUser: true })
    expect(getSettings().teamsChatNotice).toBe(true)
    expect(readEncrypted().teamsChatNotice).toBe(false)
  })

  it('an unlocked managed off still wins over an unchosen stored false, and a chosen on still wins', async () => {
    const managedPath = join(userData, 'managed-config.json')
    const managedOff = JSON.stringify({ teamsChatNotice: false })
    writeFileSync(managedPath, managedOff)
    const windowsMic = String.raw`\\.\usb#vid_046d`
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: false,
      temperature: 0.25,
      micDeviceId: windowsMic
    })
    expect(await migrateSettingsFileOnBoot()).toMatchObject({ status: 'migrated', from: 4, to: 9 })
    expect(readFileSync(managedPath, 'utf8')).toBe(managedOff)
    expect(readFileSync(`${settingsFile()}.pre-v4.bak`).equals(original)).toBe(true)
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readEncrypted().micDeviceId).toBe(windowsMic)
    expect(getSettings().teamsChatNotice).toBe(false)
    setSettings({ temperature: 0.26 })
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readFileSync(managedPath, 'utf8')).toBe(managedOff)
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(false)

    resetSettingsCacheForTests()
    rmSync(settingsFile(), { force: true })
    rmSync(`${settingsFile()}.pre-v4.bak`, { force: true })
    const managedStillOff = JSON.stringify({ teamsChatNotice: false })
    writeFileSync(managedPath, managedStillOff)
    writeEncrypted({ [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: true, temperature: 0.2 })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readEncrypted().teamsChatNotice).toBe(true)
    expect(getSettings().teamsChatNotice).toBe(true)
    expect(readFileSync(managedPath, 'utf8')).toBe(managedStillOff)
  })

  it('a locked managed off beats a stored on, and the managed file stays byte for byte', async () => {
    const managedPath = join(userData, 'managed-config.json')
    const managed = JSON.stringify({ teamsChatNotice: false, lockedKeys: ['teamsChatNotice'] })
    writeFileSync(managedPath, managed)
    const macMic = '/Users/me/Meetings/mic-id'
    const original = writeEncrypted({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: true,
      temperature: 0.2,
      micDeviceId: macMic
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(original)).toBe(true)
    expect(readFileSync(managedPath, 'utf8')).toBe(managed)
    expect(getSettings().teamsChatNotice).toBe(false)
    expect(readEncrypted().teamsChatNotice).toBe(true)
    expect(readEncrypted().micDeviceId).toBe(macMic)
  })

  it('an explicit off, then on, survives a second boot', async () => {
    setSettings({ teamsChatNotice: false, teamsChatNoticeSetByUser: true })
    expect(getSettings().teamsChatNotice).toBe(false)
    const on = setSettings({ teamsChatNotice: true, teamsChatNoticeSetByUser: true })
    expect(on.teamsChatNotice).toBe(true)
    expect(on.teamsChatNoticeSetByUser).toBe(true)
    expect(readEncrypted()).toMatchObject({
      teamsChatNotice: true,
      [MARKER]: true,
      [SETTINGS_VERSION_KEY]: 9
    })
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'current' })
    resetSettingsCacheForTests()
    expect(getSettings().teamsChatNotice).toBe(true)
    expect(getSettings().teamsChatNoticeSetByUser).toBe(true)
  })

  it('an unrelated save before boot leaves the unchosen false for the migration to drop', async () => {
    const macMic = '/Users/me/Meetings/mic-id'
    writeEncrypted({ [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: false, temperature: 0.2, micDeviceId: macMic })
    setSettings({ temperature: 0.22 })
    const mid = readEncrypted()
    expect(mid.teamsChatNotice).toBe(false)
    expect(mid[MARKER]).toBeUndefined()
    expect(mid[SETTINGS_VERSION_KEY]).toBe(4)
    expect(mid.temperature).toBe(0.22)
    expect(mid.micDeviceId).toBe(macMic)
    expect(await migrateSettingsFileOnBoot()).toMatchObject({ status: 'migrated', from: 4, to: 9 })
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readEncrypted().temperature).toBe(0.22)
    expect(readEncrypted().micDeviceId).toBe(macMic)
    expect(getSettings().teamsChatNotice).toBe(true)
  })

  it('leaves a corrupt file untouched and migrates a plaintext unchosen false', async () => {
    const garbage = Buffer.from('ATKENC2\nnot-json')
    writeFileSync(settingsFile(), garbage)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'unreadable' })
    expect(readFileSync(settingsFile()).equals(garbage)).toBe(true)
    expect(existsSync(`${settingsFile()}.pre-v4.bak`)).toBe(false)

    const empty = Buffer.alloc(0)
    writeFileSync(settingsFile(), empty)
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'unreadable' })
    expect(readFileSync(settingsFile()).equals(empty)).toBe(true)

    const primitive = Buffer.from('true')
    writeFileSync(settingsFile(), primitive)
    // A JSON boolean has no settings keys. The plan is stamp-only, so boot leaves the bytes alone.
    expect(await migrateSettingsFileOnBoot()).toEqual({ status: 'deferred' })
    expect(readFileSync(settingsFile()).equals(primitive)).toBe(true)

    const plain = Buffer.from(
      JSON.stringify({
        [SETTINGS_VERSION_KEY]: 4,
        teamsChatNotice: false,
        temperature: 0.2,
        micDeviceId: String.raw`\\.\usb#vid_046d`
      })
    )
    writeFileSync(settingsFile(), plain)
    expect(await migrateSettingsFileOnBoot()).toMatchObject({ status: 'migrated', from: 4, to: 9 })
    const backup = readFileSync(`${settingsFile()}.pre-v4.bak`)
    expect(backup.subarray(0, ENC_V2.length).equals(ENC_V2)).toBe(true)
    expect(backup.equals(plain)).toBe(false)
    const backed = JSON.parse(decryptSecret(backup.subarray(ENC_V2.length))) as Record<string, unknown>
    expect(backed.teamsChatNotice).toBe(false)
    expect(backed.temperature).toBe(0.2)
    expect(readFileSync(settingsFile()).subarray(0, ENC_V2.length).equals(ENC_V2)).toBe(true)
    expect(readEncrypted()).not.toHaveProperty('teamsChatNotice')
    expect(readEncrypted().temperature).toBe(0.2)
    expect(getSettings().teamsChatNotice).toBe(true)
  })
})

// Owner 2026-11-26: a new profile posts the notice. An explicit false stays off.

describe('Teams chat notice is on for a new profile', () => {
  it('is on for a new profile and in the schema default', () => {
    expect(DEFAULT_SETTINGS.teamsChatNotice).toBe(true)
    expect(BaseSettingsSchema.shape.teamsChatNotice.parse(undefined)).toBe(true)
  })

  it('turns on only when the saved key is absent, and keeps an explicit false', () => {
    const { teamsChatNotice: _absent, ...saved } = DEFAULT_SETTINGS
    expect(SettingsSchema.parse(saved).teamsChatNotice).toBe(true)
    expect(BaseSettingsSchema.parse(saved).teamsChatNotice).toBe(true)
    const storedOff = { ...DEFAULT_SETTINGS, teamsChatNotice: false }
    expect(SettingsSchema.parse(storedOff).teamsChatNotice).toBe(false)
    expect(SettingsSchema.parse({ ...saved, teamsChatNotice: false }).teamsChatNotice).toBe(false)
  })

  it.each([false, undefined, null, 'true', 1] as unknown[])(
    'posts nothing and asks for no token when the setting is %j',
    async (value) => {
      const deps: TeamsNoticeDeps = {
        now: () => Date.now(),
        getToken: vi.fn(async () => 'tok'),
        fetch: vi.fn() as unknown as typeof fetch,
        log: vi.fn()
      }
      expect(await tellTeamsMeetingChat(value as boolean, deps)).toBe('off')
      expect(deps.getToken).not.toHaveBeenCalled()
      expect(deps.fetch).not.toHaveBeenCalled()
    }
  )

  it('Listen start passes the saved setting, never a literal', () => {
    const index = read('index.ts')
    const calls = index.match(/tellTeamsMeetingChat\([^)]*\)/g) ?? []
    expect(calls).toEqual(['tellTeamsMeetingChat(s.teamsChatNotice)'])
  })

  it('Settings shows the exact line that is posted, says it is on by default, and the toggle records the choice', () => {
    const tab = read('..', 'renderer', 'src', 'features', 'settings', 'CalendarTab.tsx')
    expect(tab).toContain("from '@shared/teams-chat-notice'")
    expect(tab).toContain('${TEAMS_NOTICE_TEXT}')
    expect(tab).toContain('On by default.')
    expect(tab).not.toContain('Off by default.')
    expect(tab).toContain(`patch({ teamsChatNotice: v, ${MARKER}: true })`)
    expect(TEAMS_NOTICE_TEXT).toBe('Métis is recording this call.')
    expect(tab).not.toContain('take notes in this meeting')
  })
})
