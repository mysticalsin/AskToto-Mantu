import { describe, expect, it } from 'vitest'
import { PROVIDER_IDS } from '@shared/providers'
import { KEPT_KEY_PROVIDERS, PERSONAL_KEY_REFUSAL, personalKeyAllowed, refusePersonalKey } from './company-key-policy'

describe('company key policy', () => {
  it('keeps only the Dust workspace token', () => {
    expect([...KEPT_KEY_PROVIDERS]).toEqual(['dust'])
    expect(personalKeyAllowed('dust')).toBe(true)
  })

  it.each(PROVIDER_IDS.filter((id) => id !== 'dust'))('refuses a personal key for %s', (id) => {
    expect(personalKeyAllowed(id)).toBe(false)
  })

  it('answers a key handler with a refusal for a rejected provider and nothing for Dust', () => {
    expect(refusePersonalKey('openai')).toEqual(PERSONAL_KEY_REFUSAL)
    expect(PERSONAL_KEY_REFUSAL.ok).toBe(false)
    expect(PERSONAL_KEY_REFUSAL.error.length).toBeGreaterThan(0)
    expect(refusePersonalKey('dust')).toBeNull()
  })
})
