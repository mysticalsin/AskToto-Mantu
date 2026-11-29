import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'
import { LIVE_COACH_FEATURE, LIVE_COACH_SETTINGS_DEFAULTS } from './live-coach-settings'
import { SETTINGS_FEATURE_MODULES, findSetting } from './settings-registry'

describe('live coach settings', () => {
  it('defaults to OFF with standard intensity when the keys are missing', () => {
    expect(Object.keys(BaseSettingsSchema.shape)).toEqual(expect.arrayContaining(['liveCoach', 'liveCoachIntensity']))
    expect(BaseSettingsSchema.shape.liveCoach.parse(undefined)).toBe(false)
    expect(BaseSettingsSchema.shape.liveCoachIntensity.parse(undefined)).toBe('standard')
    expect(LIVE_COACH_SETTINGS_DEFAULTS).toEqual({
      liveCoach: false,
      liveCoachIntensity: 'standard',
      liveCoachSources: {},
      companyIntelSources: {},
      companyIntelFeeds: [],
      companyIntelContact: '',
      preMeetingRecapExternal: true,
      preMeetingRecapInternal: false
    })
    expect((DEFAULT_SETTINGS as Record<string, unknown>).companyIntelSources).toEqual({})
    expect((DEFAULT_SETTINGS as Record<string, unknown>).liveCoachSources).toEqual({})
    expect((DEFAULT_SETTINGS as Record<string, unknown>).liveCoach).toBe(false)
    expect((DEFAULT_SETTINGS as Record<string, unknown>).liveCoachIntensity).toBe('standard')
    expect((DEFAULT_SETTINGS as Record<string, unknown>).preMeetingRecapExternal).toBe(true)
    expect((DEFAULT_SETTINGS as Record<string, unknown>).preMeetingRecapInternal).toBe(false)
  })

  it('rejects an unknown intensity and a non-boolean switch', () => {
    expect(Object.keys(BaseSettingsSchema.shape)).toContain('liveCoachIntensity')
    expect(BaseSettingsSchema.shape.liveCoachIntensity.safeParse('loud').success).toBe(false)
    expect(BaseSettingsSchema.shape.liveCoachIntensity.safeParse('calm').success).toBe(true)
    expect(BaseSettingsSchema.shape.liveCoach.safeParse('yes').success).toBe(false)
  })

  it('is registered with the settings registry', () => {
    expect(SETTINGS_FEATURE_MODULES).toContain(LIVE_COACH_FEATURE)
    expect(findSetting('liveCoach')).toMatchObject({ kind: 'boolean', default: false, owner: 'live-coach' })
    expect(findSetting('liveCoachIntensity')).toMatchObject({
      kind: 'enum',
      default: 'standard',
      options: ['calm', 'standard', 'hard']
    })
  })
})
