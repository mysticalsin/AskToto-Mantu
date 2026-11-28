import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from './ipc'
import { ASR_SPOKEN_LANGUAGES_MAX, DEFAULT_ASR_SETTINGS, asrSpokenLanguagesSchema } from './asr-settings'

describe('asrSpokenLanguages setting', () => {
  it('defaults to an empty list, meaning auto and unrestricted', () => {
    expect(ASR_SPOKEN_LANGUAGES_MAX).toBe(12)
    expect(DEFAULT_ASR_SETTINGS.asrSpokenLanguages).toEqual([])
    expect(DEFAULT_SETTINGS.asrSpokenLanguages).toEqual([])
    const { asrSpokenLanguages: _omitted, ...rest } = DEFAULT_SETTINGS
    expect(SettingsSchema.parse(rest).asrSpokenLanguages).toEqual([])
    expect(asrSpokenLanguagesSchema.parse(undefined)).toEqual([])
  })

  it('trims entries, rejects short or huge strings, and caps the list at 12', () => {
    expect(asrSpokenLanguagesSchema.parse(['  English  ', 'French'])).toEqual(['English', 'French'])
    expect(asrSpokenLanguagesSchema.safeParse(['A']).success).toBe(false)
    expect(asrSpokenLanguagesSchema.safeParse(['x'.repeat(41)]).success).toBe(false)
    expect(asrSpokenLanguagesSchema.safeParse(Array.from({ length: 13 }, () => 'English')).success).toBe(false)
    const twelve = Array.from({ length: 12 }, (_, i) => `Lang${i}u`)
    expect(asrSpokenLanguagesSchema.parse(twelve)).toEqual(twelve)
  })
})
