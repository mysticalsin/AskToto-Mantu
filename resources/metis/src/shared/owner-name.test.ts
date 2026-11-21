import { describe, expect, it } from 'vitest'
import { OWNER_FALLBACK_LABEL, ownerDisplayName, ownerIdentity, ownerLabel } from './owner-name'
import { transcriptDisplayName } from './speaker-names'

describe('owner name', () => {
  it('owner name comes from the typed profile name, falling back to You', () => {
    expect(ownerDisplayName({ profile: { name: '  Tony Ray  ' } })).toBe('Tony Ray')
    expect(ownerDisplayName({ profile: { name: '   ' } })).toBeNull()
    expect(ownerDisplayName({ profile: { name: '' } })).toBeNull()
    expect(ownerDisplayName({ profile: null })).toBeNull()
    expect(ownerDisplayName({})).toBeNull()
    expect(ownerLabel({ profile: { name: 'Tony Ray' } })).toBe('Tony Ray')
    expect(ownerLabel({ profile: { name: ' ' } })).toBe(OWNER_FALLBACK_LABEL)
    expect(OWNER_FALLBACK_LABEL).toBe('You')
  })

  it('names the owner for attendee matching from the typed name, with the email from the sign-in', () => {
    expect(ownerIdentity({ profile: { name: ' Tony Ray ' } }, { email: 'tony@example.test' })).toEqual({
      name: 'Tony Ray',
      email: 'tony@example.test'
    })
    expect(ownerIdentity({ profile: { name: '' } }, { email: null })).toEqual({})
  })

  it('a mic line with no name shows the typed name, else You', () => {
    const line = { speaker: 'you' } as const
    expect(transcriptDisplayName(line, { youLabel: ownerLabel({ profile: { name: 'Tony Ray' } }) })).toBe('Tony Ray')
    expect(transcriptDisplayName(line, { youLabel: ownerLabel({}) })).toBe('You')
  })
})
