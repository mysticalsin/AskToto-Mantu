import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import type { SettingsObservation } from '../../settings-observation'
import { meetingAudioAllowed } from './meeting-audio-policy'

const observe = (over: Record<string, unknown> = {}, readable = true): SettingsObservation =>
  ({ readable, settings: { ...DEFAULT_SETTINGS, ...over } }) as unknown as SettingsObservation

describe('meeting audio policy', () => {
  it('is on by default', () => {
    expect(meetingAudioAllowed(observe())).toBe(true)
  })

  it('is off when the person turned it off', () => {
    expect(meetingAudioAllowed(observe({ keepMeetingAudioForCarefulPass: false }))).toBe(false)
  })

  it('fails closed when settings are missing or unreadable', () => {
    expect(meetingAudioAllowed(null)).toBe(false)
    expect(meetingAudioAllowed(observe({}, false))).toBe(false)
  })
})
