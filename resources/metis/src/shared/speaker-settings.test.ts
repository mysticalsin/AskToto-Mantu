import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SPEAKER_ID_SETTINGS,
  OWNER_VOICE_CONSENT_VERSION,
  SpeakerIdSettingsSchema,
  effectiveSpeakerPolicy
} from './speaker-settings'

describe('speaker identification settings', () => {
  it('defaults to identification on, no consent, Voice memory off', () => {
    expect(DEFAULT_SPEAKER_ID_SETTINGS).toEqual({
      enabled: true,
      saveVoiceprints: false,
      voiceMemory: false,
      ownerVoice: { consent: 'none', at: null, textVersion: null }
    })
  })

  it('a value stored before the owner voice fields existed parses with consent none and Voice memory off', () => {
    expect(SpeakerIdSettingsSchema.parse({ enabled: false, saveVoiceprints: true })).toEqual({
      enabled: false,
      saveVoiceprints: true,
      voiceMemory: false,
      ownerVoice: { consent: 'none', at: null, textVersion: null }
    })
  })

  it('records a grant with the time and the version of the text the user agreed to', () => {
    const parsed = SpeakerIdSettingsSchema.parse({
      ownerVoice: { consent: 'granted', at: 1_700_000_000_000, textVersion: OWNER_VOICE_CONSENT_VERSION }
    })
    expect(parsed.ownerVoice).toEqual({ consent: 'granted', at: 1_700_000_000_000, textVersion: '2026-11-19.1' })
  })

  it('refuses a consent state that is not none, granted or revoked', () => {
    expect(SpeakerIdSettingsSchema.safeParse({ ownerVoice: { consent: 'yes' } }).success).toBe(false)
  })
})

describe('effectiveSpeakerPolicy', () => {
  const granted = SpeakerIdSettingsSchema.parse({
    voiceMemory: true,
    ownerVoice: { consent: 'granted', at: 1, textVersion: OWNER_VOICE_CONSENT_VERSION }
  })

  it('reads the user own choices when nothing is managed', () => {
    expect(effectiveSpeakerPolicy(granted, false)).toEqual({ ownerVoiceConsented: true, voiceMemory: true })
    expect(effectiveSpeakerPolicy(DEFAULT_SPEAKER_ID_SETTINGS, false)).toEqual({
      ownerVoiceConsented: false,
      voiceMemory: false
    })
  })

  it('a revoked consent is not consent', () => {
    const revoked = SpeakerIdSettingsSchema.parse({ ownerVoice: { consent: 'revoked', at: 2, textVersion: null } })
    expect(effectiveSpeakerPolicy(revoked, false).ownerVoiceConsented).toBe(false)
  })

  it('a managed policy can hold both off but never grant: a managed granted is read as none', () => {
    expect(effectiveSpeakerPolicy(granted, true)).toEqual({ ownerVoiceConsented: false, voiceMemory: false })
  })
})
