import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'

describe('meetingNotifications setting', () => {
  it('is on by default in the defaults block', () => {
    expect(DEFAULT_SETTINGS.meetingNotifications).toBe(true)
  })

  it('is on for an existing install whose saved settings do not have the key', () => {
    const { meetingNotifications: _omitted, ...saved } = DEFAULT_SETTINGS
    expect(BaseSettingsSchema.parse(saved).meetingNotifications).toBe(true)
  })

  it('keeps an explicit off', () => {
    expect(BaseSettingsSchema.parse({ ...DEFAULT_SETTINGS, meetingNotifications: false }).meetingNotifications).toBe(
      false
    )
  })
})
