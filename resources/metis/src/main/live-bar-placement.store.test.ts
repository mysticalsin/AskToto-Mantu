import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptSecret } from './secrets'
import { getSettings, resetSettingsCacheForTests, setSettings } from './store'

vi.mock('electron')

const ENC_V2 = Buffer.from('ATKENC2\n')
const STORE = readFileSync(join(__dirname, 'store.ts'), 'utf8')
const MEETINGS = readFileSync(join(__dirname, '../renderer/src/features/settings/MeetingsTab.tsx'), 'utf8')
const CALENDAR = readFileSync(join(__dirname, '../renderer/src/features/settings/CalendarTab.tsx'), 'utf8')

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
    expect(STORE.includes('applyReadTimeOverlay(raw)')).toBe(true)
  })

  it('a saved position is preserved on read and on disk', () => {
    setSettings({ overlayPlacement: 'right-edge' })
    resetSettingsCacheForTests()
    expect(getSettings().overlayPlacement).toBe('right-edge')
    expect(readRaw().overlayPlacement).toBe('right-edge')
    resetSettingsCacheForTests()
    expect(getSettings().overlayPlacement).toBe('right-edge')
    expect(readRaw().overlayPlacement).toBe('right-edge')
    expect(STORE.includes('applyReadTimeOverlay(raw)')).toBe(true)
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
    for (const key of Object.keys(CALENDAR_KEYS)) expect(CALENDAR.includes(key), key).toBe(true)
    expect(MEETINGS.includes('<CalendarTab')).toBe(true)
  })
})
