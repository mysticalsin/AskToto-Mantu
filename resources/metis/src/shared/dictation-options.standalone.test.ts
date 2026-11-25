import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DICTATION_SETTINGS,
  DictationSettingsSchema,
  resolveDictationKeepWarm,
  resolveDictationToggle
} from './dictation-options'

describe('standalone dictation options', () => {
  it('toggle mode and the warm microphone are off by default', () => {
    expect(DEFAULT_DICTATION_SETTINGS.toggleMode).toBe(false)
    expect(DEFAULT_DICTATION_SETTINGS.keepMicWarm).toBe(false)
    expect(resolveDictationToggle(undefined)).toBe(false)
    expect(resolveDictationKeepWarm(undefined)).toBe(false)
  })

  it('settings saved before these options existed load with them off', () => {
    const parsed = DictationSettingsSchema.parse({ enabled: true, language: 'en' })
    expect(parsed.toggleMode).toBe(false)
    expect(parsed.keepMicWarm).toBe(false)
  })

  it('an explicit choice wins', () => {
    const parsed = DictationSettingsSchema.parse({ toggleMode: true, keepMicWarm: true })
    expect(resolveDictationToggle(parsed)).toBe(true)
    expect(resolveDictationKeepWarm(parsed)).toBe(true)
  })
})
