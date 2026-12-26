import { describe, expect, it } from 'vitest'
import { adminIntelContact } from './contact'

describe('the SEC contact address', () => {
  it('is read from the admin policy, trimmed', () => {
    expect(adminIntelContact(() => JSON.stringify({ companyIntelContact: ' it@example.org ' }))).toBe('it@example.org')
  })
  it('is empty without a policy, with junk, or with anything that is not a plain address', () => {
    expect(adminIntelContact(() => null)).toBe('')
    expect(adminIntelContact(() => 'not json')).toBe('')
    expect(adminIntelContact(() => JSON.stringify({ other: 1 }))).toBe('')
    expect(adminIntelContact(() => JSON.stringify({ companyIntelContact: 'Name <a@b.co>' }))).toBe('')
    expect(adminIntelContact(() => JSON.stringify({ companyIntelContact: 5 }))).toBe('')
    expect(adminIntelContact(() => { throw new Error('unreadable') })).toBe('')
  })
})
