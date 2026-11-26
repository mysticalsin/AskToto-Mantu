import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'
import { BrainRetentionSettingSchema, BRAIN_RETENTION_FEATURE } from './brain-retention-settings'
import { SETTINGS_FEATURE_MODULES } from './settings-registry'
import { resolveBrainRetentionPolicy } from './brain-retention-policy'

describe('brainRetention setting (typed in S4)', () => {
  it('is part of the real settings schema with an empty default, owned by its own feature module', () => {
    expect(DEFAULT_SETTINGS.brainRetention).toEqual({})
    expect(BaseSettingsSchema.shape.brainRetention).toBeDefined()
    expect(SETTINGS_FEATURE_MODULES).toContain(BRAIN_RETENTION_FEATURE)
  })

  it('keeps valid tightening values and strips everything else', () => {
    expect(
      BrainRetentionSettingSchema.parse({
        recruitingRetentionMonths: 6,
        brainRetentionMonths: 12,
        opportunityPass: false,
        coaching: false,
        extra: 'x'
      })
    ).toEqual({ recruitingRetentionMonths: 6, brainRetentionMonths: 12, opportunityPass: false, coaching: false })
  })

  it('never fails settings load on a bad value: it falls back to "not set" per field', () => {
    expect(
      BrainRetentionSettingSchema.parse({
        brainRetentionMonths: 99,
        recruitingRetentionMonths: 'six',
        coaching: true,
        opportunityPass: 0
      })
    ).toEqual({})
    expect(BrainRetentionSettingSchema.parse('nonsense')).toEqual({})
    expect(BrainRetentionSettingSchema.parse(null)).toEqual({})
    // through the real schema's own field, so a bad value can never fail the whole settings file
    const parsed = BaseSettingsSchema.shape.brainRetention.safeParse({ brainRetentionMonths: 500 })
    expect(parsed.success && parsed.data).toEqual({})
    expect(BaseSettingsSchema.shape.brainRetention.parse(undefined)).toEqual({})
  })

  it('the typed value can only tighten the effective policy', () => {
    const typed = BrainRetentionSettingSchema.parse({ brainRetentionMonths: 6, coaching: false })
    const p = resolveBrainRetentionPolicy(typed)
    expect(p).toMatchObject({
      brainRetentionMonths: 6,
      coaching: false,
      opportunityPass: true,
      confidential: 'exclude'
    })
    // a literal true can never be stored, so the settings cannot switch a feature back on either
    expect(BrainRetentionSettingSchema.parse({ coaching: true })).toEqual({})
  })
})
