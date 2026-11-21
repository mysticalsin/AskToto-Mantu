import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'

describe('meetingAutoRecord setting', () => {
  it('is off by default in the defaults block', () => {
    expect(DEFAULT_SETTINGS.meetingAutoRecord).toBe(false)
  })

  it('is off for an existing install whose saved settings do not have the key', () => {
    const { meetingAutoRecord: _omitted, ...saved } = DEFAULT_SETTINGS
    expect(BaseSettingsSchema.parse(saved).meetingAutoRecord).toBe(false)
  })

  it('keeps an explicit on', () => {
    expect(BaseSettingsSchema.parse({ ...DEFAULT_SETTINGS, meetingAutoRecord: true }).meetingAutoRecord).toBe(true)
  })

  it('keeps an explicit off', () => {
    expect(BaseSettingsSchema.parse({ ...DEFAULT_SETTINGS, meetingAutoRecord: false }).meetingAutoRecord).toBe(false)
  })
})
