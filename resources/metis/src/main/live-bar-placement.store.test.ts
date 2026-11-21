import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptSecret, encryptSecret } from './secrets'
import { getSettings, resetSettingsCacheForTests, setSettings } from './store'

vi.mock('electron')

const ENC_V2 = Buffer.from('ATKENC2\n')

const CALENDAR_KEYS = {
  meetingNotifications: true,
  azureClientId: '11111111-1111-4111-8111-111111111111',
  azureTenantId: '22222222-2222-4222-8222-222222222222',
  azureAllowedDomain: 'example.invalid'
} as const

describe('live bar placement through the settings store', () => {
  let userData: string
  const settingsFile = (): string => join(userData, 'settings.json')
  const readRaw = (): Record<string, unknown> => {
    const buf = readFileSync(settingsFile())
    expect(buf.subarray(0, ENC_V2.length).equals(ENC_V2)).toBe(true)
    return JSON.parse(decryptSecret(buf.subarray(ENC_V2.length)))
  }
  const writeRaw = (raw: Record<string, unknown>): void => {
    writeFileSync(settingsFile(), Buffer.concat([ENC_V2, encryptSecret(JSON.stringify(raw))]))
  }

  beforeEach(() => {
    resetSettingsCacheForTests()
    userData = realpathSync(mkdtempSync(join(tmpdir(), 'metis-live-bar-')))
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('a fresh profile places the live bar at top center and writes nothing', () => {
    expect(existsSync(settingsFile())).toBe(false)
    expect(getSettings().overlayPlacement).toBe('top-center')
    expect(existsSync(settingsFile())).toBe(false)
  })

  it('a saved position is preserved on read and on disk', () => {
    setSettings({ overlayPlacement: 'right-edge' })
    resetSettingsCacheForTests()
    expect(getSettings().overlayPlacement).toBe('right-edge')
    expect(readRaw().overlayPlacement).toBe('right-edge')
    resetSettingsCacheForTests()
    expect(getSettings().overlayPlacement).toBe('right-edge')
    expect(readRaw().overlayPlacement).toBe('right-edge')
  })

  it('a raw profile is read with the overlay applied', () => {
    expect(existsSync(settingsFile())).toBe(false)
    expect(getSettings().overlayPlacement).toBe('top-center')
    expect(existsSync(settingsFile())).toBe(false)

    writeRaw({ overlayPlacement: 'right-edge', temperature: 0.41 })
    resetSettingsCacheForTests()
    expect(getSettings().overlayPlacement).toBe('right-edge')
    expect(getSettings().temperature).toBe(0.41)
    expect(readRaw().overlayPlacement).toBe('right-edge')

    writeRaw({ overlayPlacement: 'sideways', temperature: 0.37, autoHideOverlay: false })
    resetSettingsCacheForTests()
    const healed = getSettings()
    expect(healed.overlayPlacement).toBe('top-center')
    expect(healed.temperature).toBe(0.37)
    expect(healed.overlayLayout).toBe('bar')
    const disk = readRaw()
    expect(disk.overlayPlacement).toBe('sideways')
    expect(disk.autoHideOverlay).toBe(false)
    expect(disk).not.toHaveProperty('overlayLayout')
  })

  it('old calendar keys still read and write', () => {
    setSettings(CALENDAR_KEYS)
    resetSettingsCacheForTests()
    expect(getSettings()).toMatchObject(CALENDAR_KEYS)
    const raw = readRaw()
    expect(raw.meetingNotifications).toBe(true)
    expect(raw.azureClientId).toBe(CALENDAR_KEYS.azureClientId)
    expect(raw.azureTenantId).toBe(CALENDAR_KEYS.azureTenantId)
    expect(raw.azureAllowedDomain).toBe(CALENDAR_KEYS.azureAllowedDomain)
    expect(raw).not.toHaveProperty('calendarMeetingNotifications')
    expect(raw).not.toHaveProperty('calendarClientId')
  })
})
