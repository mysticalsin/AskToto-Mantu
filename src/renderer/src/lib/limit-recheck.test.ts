import { describe, expect, it } from 'vitest'
import { shouldRecheckOnFocus, RECHECK_AFTER_MS } from './limit-recheck'

describe('re-check parked providers on app focus', () => {
  it('only after more than five minutes away, and never twice in a row', () => {
    expect(RECHECK_AFTER_MS).toBe(5 * 60 * 1000)
    expect(shouldRecheckOnFocus(0, RECHECK_AFTER_MS)).toBe(false)
    expect(shouldRecheckOnFocus(0, RECHECK_AFTER_MS + 1)).toBe(true)
    expect(shouldRecheckOnFocus(1_000_000, 1_000_000 + 1000)).toBe(false)
  })
})
