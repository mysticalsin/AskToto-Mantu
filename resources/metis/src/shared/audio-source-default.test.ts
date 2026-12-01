import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, PublicSettingsSchema, SettingsSchema } from './ipc'
import { findSetting } from './settings-registry'

function stored(value: unknown, present: boolean): Record<string, unknown> {
  const raw: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  if (present) raw.audioSource = value
  else delete raw.audioSource
  return raw
}

function parsed(value: unknown, present = true): string {
  return BaseSettingsSchema.parse(stored(value, present)).audioSource
}

function label(value: unknown): string {
  if (typeof value === 'number' && Number.isNaN(value)) return 'NaN'
  if (value === Infinity) return 'Infinity'
  if (value === -Infinity) return '-Infinity'
  if (typeof value === 'string') return JSON.stringify(value)
  return `${typeof value}:${JSON.stringify(value)}`
}

const PUBLIC_EXTRAS = {
  hasApiKey: false,
  providerReady: false,
  visionReady: false,
  hasKeys: {},
  hasEncryption: true,
  resolvedMeetingsFolder: ''
}

describe('meeting audio capture is on for a new install', () => {
  it('treats a missing audioSource key as both in stored, schema, and public settings', () => {
    expect(parsed(undefined, false)).toBe('both')
    expect(BaseSettingsSchema.shape.audioSource.parse(undefined)).toBe('both')
    expect(SettingsSchema.parse(stored(undefined, false)).audioSource).toBe('both')
    expect(PublicSettingsSchema.parse({ ...stored(undefined, false), ...PUBLIC_EXTRAS }).audioSource).toBe('both')
    expect(DEFAULT_SETTINGS.audioSource).toBe('both')
    expect(findSetting('audioSource')).toMatchObject({
      kind: 'enum',
      default: 'both',
      owner: 'core',
      options: ['mic', 'system', 'both']
    })
    expect(findSetting('keepMeetingAudioForCarefulPass')?.default).toBe(true)
  })

  it('treats an explicit undefined the same as a missing key', () => {
    expect(parsed(undefined, true)).toBe('both')
    expect(SettingsSchema.parse(stored(undefined, true)).audioSource).toBe('both')
  })

  it('keeps an explicit mic, system, or both choice', () => {
    expect(parsed('mic')).toBe('mic')
    expect(parsed('system')).toBe('system')
    expect(parsed('both')).toBe('both')
    expect(BaseSettingsSchema.shape.audioSource.parse('mic')).toBe('mic')
    expect(SettingsSchema.parse(stored('mic', true)).audioSource).toBe('mic')
    expect(parsed(parsed('mic'))).toBe('mic')
    expect(parsed(parsed('system'))).toBe('system')
  })

  it('rejects null, blank, and malformed values so a bad patch cannot replace a saved mic', () => {
    const bad: unknown[] = [
      null,
      '',
      ' ',
      '  ',
      '\n',
      '\t',
      'WRONG',
      'MIC',
      'Mic',
      'off',
      'none',
      'false',
      'both ',
      ' both',
      'mic ',
      ' mic',
      'system ',
      0,
      1,
      -1,
      false,
      true,
      NaN,
      Infinity,
      -Infinity,
      [],
      {}
    ]
    for (const value of bad) {
      const field = BaseSettingsSchema.shape.audioSource.safeParse(value)
      expect(field.success, label(value)).toBe(false)
      expect(SettingsSchema.safeParse(stored(value, true)).success, label(value)).toBe(false)
    }
    expect(SettingsSchema.parse(stored('mic', true)).audioSource).toBe('mic')
  })
})
