import { describe, expect, it } from 'vitest'
import { decisionPayload } from './AcceptSuggestion.tsx'

describe('AcceptSuggestion payload', () => {
  const base = { entityKind: 'deal', entityId: 'acme', field: 'stage' } as const

  it('dismiss carries the value under review so the host refuses a stale dismissal', () => {
    expect(decisionPayload({ ...base, expectedValue: 'proposal' }, 'dismiss')).toEqual({
      ...base,
      decision: 'dismiss',
      expectedValue: 'proposal'
    })
  })

  it('dismiss without a known value sends none rather than guessing', () => {
    expect(decisionPayload(base, 'dismiss')).toEqual({ ...base, decision: 'dismiss' })
  })

  it('accept is unchanged: it never sends a reviewed value', () => {
    expect(decisionPayload({ ...base, expectedValue: 'proposal' }, 'accept')).toEqual({ ...base, decision: 'accept' })
  })
})
