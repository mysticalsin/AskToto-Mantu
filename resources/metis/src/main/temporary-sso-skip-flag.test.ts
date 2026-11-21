import { describe, expect, it } from 'vitest'
import { temporarySkipAdmits } from './auth-enforcement'

describe('temporary skip flag', () => {
  it('a false flag does not admit a skipped seat', () => {
    expect(temporarySkipAdmits('skipped', false)).toBe(false)
    expect(temporarySkipAdmits('skipped', true)).toBe(true)
    expect(temporarySkipAdmits('signedOut', true)).toBe(false)
  })
})
