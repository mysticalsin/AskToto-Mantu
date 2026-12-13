import { describe, expect, it } from 'vitest'
import { MODIFIER_BITS } from './voice/modifier-mask'
import { DEFAULT_VOICE_ACTIONS_SETTINGS, VoiceActionsSettingsSchema, voiceChordMask } from './voice-actions-settings'
import {
  CustomSpokenRuleSchema,
  DICTATION_HUD_STYLES,
  DICTATION_RELEASE_DEFAULT_ON,
  DictationHudStyleSchema,
  DictationSettingsSchema,
  resolveDictationAllowPaste,
  resolveDictationChordMask,
  resolveDictationEnabled,
  resolveDictationLatch
} from './dictation-options'

describe('dictation insert mode', () => {
  it('defaults to auto, and a profile saved without it loads as auto', () => {
    expect(DEFAULT_VOICE_ACTIONS_SETTINGS.dictation.insertMode).toBe('auto')
    expect(VoiceActionsSettingsSchema.parse({ dictation: {} }).dictation.insertMode).toBe('auto')
  })

  it('only the explicit type mode forbids a paste fallback', () => {
    const fresh = DEFAULT_VOICE_ACTIONS_SETTINGS.dictation
    expect(resolveDictationAllowPaste(fresh)).toBe(true)
    expect(resolveDictationAllowPaste(undefined)).toBe(true)
    expect(resolveDictationAllowPaste({ ...fresh, insertMode: 'type' })).toBe(false)
  })

  it('refuses a mode it does not know', () => {
    expect(VoiceActionsSettingsSchema.safeParse({ dictation: { insertMode: 'clipboard' } }).success).toBe(false)
  })
})

describe('dictation settings (G22)', () => {
  it('a profile saved before dictation existed loads with the dictation defaults', () => {
    const parsed = VoiceActionsSettingsSchema.parse({
      enabled: true,
      holdChord: DEFAULT_VOICE_ACTIONS_SETTINGS.holdChord
    })
    expect(parsed.dictation).toEqual(DEFAULT_VOICE_ACTIONS_SETTINGS.dictation)
    expect(parsed.dictation.enabled).toBeNull()
  })

  it('is ON in release and QA builds by default, an explicit choice always wins', () => {
    expect(DICTATION_RELEASE_DEFAULT_ON).toBe(true)
    const fresh = DEFAULT_VOICE_ACTIONS_SETTINGS.dictation
    expect(resolveDictationEnabled(fresh, { qaIdentity: false })).toBe(true)
    expect(resolveDictationEnabled(fresh, { qaIdentity: true })).toBe(true)
    expect(resolveDictationEnabled({ ...fresh, enabled: true }, { qaIdentity: false })).toBe(true)
    expect(resolveDictationEnabled({ ...fresh, enabled: false }, { qaIdentity: true })).toBe(false)
    expect(resolveDictationEnabled(fresh, { qaIdentity: false, releaseDefaultOn: false })).toBe(false)
    expect(resolveDictationEnabled(undefined, { qaIdentity: false })).toBe(true)
  })

  it('dictation is independent of the voice actions switch', () => {
    const stored = { ...DEFAULT_VOICE_ACTIONS_SETTINGS, enabled: false }
    expect(resolveDictationEnabled(stored.dictation, { qaIdentity: true })).toBe(true)
  })

  it('defaults to Control+Fn on macOS (hold, or double-tap to latch) and a PROPOSED Left Ctrl + Left Alt on Windows', () => {
    const stored = DEFAULT_VOICE_ACTIONS_SETTINGS
    expect(resolveDictationChordMask(stored, 'darwin', 0)).toBe(MODIFIER_BITS.leftControl | MODIFIER_BITS.fn)
    expect(resolveDictationChordMask(stored, 'win32', 0)).toBe(MODIFIER_BITS.leftControl | MODIFIER_BITS.leftAlt)
    expect(resolveDictationChordMask(stored, 'linux', 0)).toBe(0)
  })

  it('the chord is configurable per platform', () => {
    const stored = VoiceActionsSettingsSchema.parse({
      dictation: { chord: { mac: ['rightControl', 'fn'], win: ['leftControl', 'leftShift', 'leftAlt'] } }
    })
    expect(resolveDictationChordMask(stored, 'darwin', 0)).toBe(MODIFIER_BITS.rightControl | MODIFIER_BITS.fn)
    expect(resolveDictationChordMask(stored, 'win32', 0)).toBe(
      MODIFIER_BITS.leftControl | MODIFIER_BITS.leftShift | MODIFIER_BITS.leftAlt
    )
  })

  it('rejects an unknown token or an empty chord', () => {
    expect(
      VoiceActionsSettingsSchema.safeParse({ dictation: { chord: { mac: ['capslock'], win: ['leftControl'] } } })
        .success
    ).toBe(false)
    expect(
      VoiceActionsSettingsSchema.safeParse({ dictation: { chord: { mac: [], win: ['leftControl'] } } }).success
    ).toBe(false)
  })

  it('a chord equal to the voice hold chord resolves to no chord at all (never two features on one hold)', () => {
    const voiceMask = voiceChordMask(['leftControl', 'fn'])
    expect(resolveDictationChordMask(DEFAULT_VOICE_ACTIONS_SETTINGS, 'darwin', voiceMask)).toBe(0)
  })

  it('the double-tap latch is on by default (the hands-free dictation gesture) and can be turned off', () => {
    expect(resolveDictationLatch(DEFAULT_VOICE_ACTIONS_SETTINGS.dictation)).toBe(true)
    expect(
      resolveDictationLatch(VoiceActionsSettingsSchema.parse({ dictation: { handsFreeLatch: false } }).dictation)
    ).toBe(false)
  })

  it('the dictation language is auto by default and accepts a language tag, nothing else (G25)', () => {
    expect(DEFAULT_VOICE_ACTIONS_SETTINGS.dictation.language).toBe('auto')
    expect(VoiceActionsSettingsSchema.parse({ dictation: {} }).dictation.language).toBe('auto')
    for (const language of ['auto', 'en', 'zh-TW', 'pt-BR', 'yue'])
      expect(VoiceActionsSettingsSchema.parse({ dictation: { language } }).dictation.language).toBe(language)
    for (const language of ['', 'English', 'e', 'en_US', 'zh-', 'en us'])
      expect(VoiceActionsSettingsSchema.safeParse({ dictation: { language } }).success).toBe(false)
  })

  it('migrates retired HUD styles (notch, chamfer, edge) safely to pill and preserves Track A defaults', () => {
    expect(DICTATION_HUD_STYLES).toEqual(['pill', 'caret', 'glass', 'slit', 'circle', 'sliver', 'pip'])
    for (const retired of ['notch', 'chamfer', 'edge']) {
      expect(DictationHudStyleSchema.safeParse(retired).success).toBe(false)
      const migrated = DictationSettingsSchema.parse({
        hudStyle: retired,
        hudEdgeSide: 'left',
        meetingEdgeDock: true,
        meetingNotchEars: true
      })
      expect(migrated.hudStyle).toBe('pill')
    }

    const parsed = DictationSettingsSchema.parse({})
    expect(parsed.hudStyle).toBe('pill')
    expect(parsed.fastStreamingPreDecode).toBe(true)
    expect(parsed.continuousHotMic).toBe(false)
    expect(parsed.factGuardedPolish).toBe(false)
    expect(parsed.customSpokenRules).toEqual([])

    const custom = DictationSettingsSchema.parse({
      hudStyle: 'glass',
      fastStreamingPreDecode: false,
      continuousHotMic: true,
      factGuardedPolish: true,
      customSpokenRules: [{ id: 'r1', spoken: 'q four', written: 'Q4', enabled: true }]
    })
    expect(custom.hudStyle).toBe('glass')
    expect(custom.fastStreamingPreDecode).toBe(false)
    expect(custom.continuousHotMic).toBe(true)
    expect(custom.factGuardedPolish).toBe(true)
    expect(custom.customSpokenRules).toEqual([{ id: 'r1', spoken: 'q four', written: 'Q4', enabled: true }])
    expect(CustomSpokenRuleSchema.safeParse({ id: '', spoken: 'a', written: 'b' }).success).toBe(false)
  })
})
