import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'

const PATCH_KEYS = ['audioSource', 'recordingConsent', 'requireConsentIndicator'] as const

type BareField = { safeParse: (value: unknown) => { success: boolean; data?: unknown } }

function bare(field: unknown): BareField {
  const withDefault = field as { removeDefault?: () => BareField }
  if (typeof withDefault.removeDefault !== 'function') throw new Error('field has no schema default')
  return withDefault.removeDefault()
}

function partialPatch(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    const value = input[key]
    if (value === undefined) continue
    const parsed = bare(BaseSettingsSchema.shape[key]).safeParse(value)
    if (parsed.success) out[key] = parsed.data
  }
  return out
}

const GARBAGE = [null, '', ' ', 'WRONG', 'BOTH', 'Both', 'MIC', 'mic ', 'off', 'yes', 0, 1, false, true, [], {}]
const GARBAGE_BOOL = [null, '', 'false', 'true', 0, 1, [], {}]

describe('listen settings defaults', () => {
  it('INV-50 absent audioSource becomes both only through the schema default', () => {
    expect(BaseSettingsSchema.shape.audioSource.parse(undefined)).toBe('both')
    expect(BaseSettingsSchema.shape.recordingConsent.parse(undefined)).toBe(false)
    expect(BaseSettingsSchema.shape.requireConsentIndicator.parse(undefined)).toBe(true)
    expect(DEFAULT_SETTINGS.audioSource).toBe('both')
    expect(DEFAULT_SETTINGS.recordingConsent).toBe(false)
    expect(DEFAULT_SETTINGS.requireConsentIndicator).toBe(true)
    const { audioSource: _audio, recordingConsent: _consent, requireConsentIndicator: _indicator, ...rest } =
      DEFAULT_SETTINGS
    const parsed = BaseSettingsSchema.parse(rest)
    expect(parsed.audioSource).toBe('both')
    expect(parsed.recordingConsent).toBe(false)
    expect(parsed.requireConsentIndicator).toBe(true)
  })

  it('INV-50 a partial patch never invents audioSource, checked to bound 12', () => {
    expect(partialPatch({})).not.toHaveProperty('audioSource')
    expect(partialPatch({ audioSource: undefined })).not.toHaveProperty('audioSource')
    expect(partialPatch({ temperature: 0.4 })).not.toHaveProperty('audioSource')
    expect(partialPatch({ audioSource: 'mic' })).toEqual({ audioSource: 'mic' })
    expect(partialPatch({ audioSource: 'system' })).toEqual({ audioSource: 'system' })
    expect(partialPatch({ audioSource: 'both' })).toEqual({ audioSource: 'both' })
    expect(bare(BaseSettingsSchema.shape.audioSource).safeParse(undefined).success).toBe(false)
    for (const value of GARBAGE) {
      const patched = partialPatch({ audioSource: value })
      expect(patched, JSON.stringify(value)).not.toHaveProperty('audioSource')
      expect(BaseSettingsSchema.shape.audioSource.safeParse(value).success, JSON.stringify(value)).toBe(false)
    }
    expect(partialPatch({ recordingConsent: undefined })).not.toHaveProperty('recordingConsent')
    expect(partialPatch({ requireConsentIndicator: undefined })).not.toHaveProperty('requireConsentIndicator')
    expect(partialPatch({ recordingConsent: false })).toEqual({ recordingConsent: false })
    expect(partialPatch({ recordingConsent: true })).toEqual({ recordingConsent: true })
    expect(partialPatch({ requireConsentIndicator: true })).toEqual({ requireConsentIndicator: true })
    expect(partialPatch({ requireConsentIndicator: false })).toEqual({ requireConsentIndicator: false })
    for (const value of GARBAGE_BOOL) {
      const label = JSON.stringify(value)
      expect(partialPatch({ recordingConsent: value }), label).not.toHaveProperty('recordingConsent')
      expect(partialPatch({ requireConsentIndicator: value }), label).not.toHaveProperty('requireConsentIndicator')
    }
    expect(BaseSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, audioSource: 'WRONG' }).success).toBe(false)
    expect(BaseSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, audioSource: 'BOTH' }).success).toBe(false)
    const explicit = BaseSettingsSchema.parse({ ...DEFAULT_SETTINGS, audioSource: 'mic' })
    expect(explicit.audioSource).toBe('mic')
    expect(explicit.recordingConsent).toBe(false)
    expect(explicit.requireConsentIndicator).toBe(true)
  })
})
