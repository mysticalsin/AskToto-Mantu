import { describe, expect, it } from 'vitest'
import {
  SPEAKER_IDENTITY_IPC,
  SpeakerDeleteProfileRequestSchema,
  SpeakerRenameRequestSchema,
  SpeakerSuggestionsRequestSchema,
  validateSpeakerName
} from './speaker-identity-ipc'

const live = { kind: 'live', startedAt: 1_700_000_000_000 } as const
const rename = (over: Record<string, unknown> = {}): unknown => ({
  scope: live,
  from: 'Speaker 2',
  to: 'Jane Doe',
  remember: false,
  ...over
})

describe('speaker identity channels', () => {
  it('names seven channels under one prefix', () => {
    expect(Object.values(SPEAKER_IDENTITY_IPC)).toHaveLength(7)
    for (const channel of Object.values(SPEAKER_IDENTITY_IPC)) expect(channel).toMatch(/^speaker-identity:/)
  })
})

describe('validateSpeakerName', () => {
  it('cleans whitespace and keeps accents', () => {
    expect(validateSpeakerName('  Jane   Doe ')).toBe('Jane Doe')
    expect(validateSpeakerName('Zoë Müller-Åkesson')).toBe('Zoë Müller-Åkesson')
  })

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['too long', 'x'.repeat(81)],
    ['a session label', 'Speaker 4'],
    ['a session label in other case', 'speaker 12'],
    ['an unknown label', 'Unknown speaker 1'],
    ['the overlap label', 'Overlapping speakers'],
    ['a side of the call', 'You'],
    ['the other side', 'them'],
    ['the reserved operator profile', '__operator__'],
    ['a control character', 'Jane\u0007Doe'],
    ['a newline', 'Jane\nDoe'],
    ['a guess suffix', 'Jane Doe (not sure)']
  ])('refuses %s', (_label, name) => {
    expect(validateSpeakerName(name)).toBeNull()
  })

  it('accepts exactly 80 characters', () => {
    expect(validateSpeakerName('x'.repeat(80))).toBe('x'.repeat(80))
  })
})

describe('SpeakerRenameRequestSchema', () => {
  it('accepts a live and a saved scope', () => {
    expect(SpeakerRenameRequestSchema.safeParse(rename()).success).toBe(true)
    expect(
      SpeakerRenameRequestSchema.safeParse(rename({ scope: { kind: 'saved', file: '2026-11-01-sync.md' } })).success
    ).toBe(true)
  })

  it.each([
    ['an extra key', { extra: 1 }],
    ['an extra key inside the scope', { scope: { ...live, extra: 1 } }],
    ['an empty name', { to: '' }],
    ['81 characters', { to: 'x'.repeat(81) }],
    ['a session label', { to: 'Speaker 4' }],
    ['the operator profile', { to: '__operator__' }],
    ['a control character', { to: 'Jane\u0000Doe' }],
    ['a non-integer start', { scope: { kind: 'live', startedAt: 1.5 } }],
    ['a missing remember flag', { remember: undefined }],
    ['an empty from', { from: '' }]
  ])('rejects %s', (_label, over) => {
    expect(SpeakerRenameRequestSchema.safeParse(rename(over)).success).toBe(false)
  })

  it('accepts a name with accents', () => {
    expect(SpeakerRenameRequestSchema.safeParse(rename({ to: 'Élodie Brûlé' })).success).toBe(true)
  })
})

describe('the other request schemas', () => {
  it('suggestions take a scope and nothing else', () => {
    expect(SpeakerSuggestionsRequestSchema.safeParse({ scope: live }).success).toBe(true)
    expect(SpeakerSuggestionsRequestSchema.safeParse({ scope: live, extra: true }).success).toBe(false)
    expect(SpeakerSuggestionsRequestSchema.safeParse({}).success).toBe(false)
  })

  it('delete takes one name and nothing else', () => {
    expect(SpeakerDeleteProfileRequestSchema.safeParse({ name: 'Jane Doe' }).success).toBe(true)
    expect(SpeakerDeleteProfileRequestSchema.safeParse({ name: '' }).success).toBe(false)
    expect(SpeakerDeleteProfileRequestSchema.safeParse({ name: 'Jane', extra: 1 }).success).toBe(false)
  })
})
