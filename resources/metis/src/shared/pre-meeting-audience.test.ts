import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'
import { meetingIsExternal, recapWanted } from './pre-meeting-audience'

describe('pre-meeting audience', () => {
  it('MEETINGS-AC-21: external reminders default on and internal reminders default off', () => {
    expect(BaseSettingsSchema.shape.preMeetingRecapExternal.parse(undefined)).toBe(true)
    expect(BaseSettingsSchema.shape.preMeetingRecapInternal.parse(undefined)).toBe(false)
    expect(DEFAULT_SETTINGS.preMeetingRecapExternal).toBe(true)
    expect(DEFAULT_SETTINGS.preMeetingRecapInternal).toBe(false)
    expect(DEFAULT_SETTINGS.liveCoach).toBe(false)
  })

  it('treats a meeting as external until a company domain is saved', () => {
    expect(meetingIsExternal(['acme.example'], '')).toBe(true)
    expect(meetingIsExternal(['acme.example'], '   ')).toBe(true)
    expect(meetingIsExternal(undefined, null)).toBe(true)
  })

  it('is external when an attendee domain is not the saved company domain', () => {
    expect(meetingIsExternal(['acme.example', 'guest.example'], 'acme.example')).toBe(true)
    expect(meetingIsExternal(['ACME.example'], 'acme.example')).toBe(false)
  })

  it('is external when no attendee domain is known, and internal only when every domain matches', () => {
    expect(meetingIsExternal([], 'acme.example')).toBe(true)
    expect(meetingIsExternal(['acme.example', 'acme.example'], 'acme.example')).toBe(false)
  })

  it('shows the recap for external meetings by default and hides internal ones', () => {
    const fresh = {
      preMeetingRecapExternal: DEFAULT_SETTINGS.preMeetingRecapExternal,
      preMeetingRecapInternal: DEFAULT_SETTINGS.preMeetingRecapInternal
    }
    expect(recapWanted(true, fresh)).toBe(true)
    expect(recapWanted(false, fresh)).toBe(false)
    expect(recapWanted(false, { ...fresh, preMeetingRecapInternal: true })).toBe(true)
    expect(recapWanted(true, { ...fresh, preMeetingRecapExternal: false })).toBe(false)
  })
})
