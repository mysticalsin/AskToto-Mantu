import { describe, expect, it } from 'vitest'
import {
  DISMISSED_VALUES_MAX,
  EMPTY_VELOCITY,
  isDismissedSuggestion,
  mirrorProvenant,
  provenantValueKey,
  unionDismissed,
  visibleProvenantField
} from './provenance-dismiss'

describe('provenantValueKey', () => {
  it('treats amounts and velocities by their identity fields', () => {
    expect(provenantValueKey({ value: 5, currency: 'EUR', quote: 'a' })).toBe(
      provenantValueKey({ value: 5, currency: 'EUR', quote: 'b' })
    )
    expect(provenantValueKey({ value: 5, currency: 'EUR' })).not.toBe(provenantValueKey({ value: 5, currency: 'USD' }))
    expect(provenantValueKey({ signal: 's', evidence: 'e' })).not.toBe(
      provenantValueKey({ signal: 's', evidence: 'x' })
    )
    expect(provenantValueKey(undefined)).toBe(provenantValueKey(null))
  })
})

describe('dismissed suggestions', () => {
  it('hides only an extracted value that is on its own dismissed list', () => {
    expect(isDismissedSuggestion({ state: 'extracted', value: 'CFO', dismissed: ['CFO'] })).toBe(true)
    expect(isDismissedSuggestion({ value: 'CFO', dismissed: ['CFO'] })).toBe(true)
    expect(isDismissedSuggestion({ state: 'extracted', value: 'CTO', dismissed: ['CFO'] })).toBe(false)
    expect(isDismissedSuggestion({ state: 'verified', value: 'CFO', dismissed: ['CFO'] })).toBe(false)
    expect(isDismissedSuggestion(undefined)).toBe(false)
  })

  it('mirrors the schema default for a dismissed value and the value otherwise', () => {
    expect(mirrorProvenant({ state: 'extracted', value: 'CFO', dismissed: ['CFO'] }, null)).toBeNull()
    expect(mirrorProvenant({ state: 'extracted', value: 'CTO', dismissed: ['CFO'] }, null)).toBe('CTO')
    expect(
      mirrorProvenant(
        { state: 'extracted', value: { signal: 'x', evidence: 'y' }, dismissed: [{ signal: 'x', evidence: 'y' }] },
        { ...EMPTY_VELOCITY }
      )
    ).toEqual(EMPTY_VELOCITY)
  })

  it('reads a dismissed field as never extracted', () => {
    const f = { state: 'extracted', value: 'CFO', dismissed: ['CFO'] }
    expect(visibleProvenantField(f)).toBeUndefined()
    expect(visibleProvenantField({ ...f, state: 'edited' })).toEqual({ ...f, state: 'edited' })
  })

  it('a dismissed list survives a save and reload (JSON round trip) and is idempotent', () => {
    const once = unionDismissed(undefined, ['CFO'])
    const reloaded = JSON.parse(JSON.stringify({ dismissed: once })).dismissed as string[]
    expect(unionDismissed(reloaded, ['CFO'])).toEqual(['CFO'])
    expect(isDismissedSuggestion({ state: 'extracted', value: 'CFO', dismissed: reloaded })).toBe(true)
    expect(unionDismissed(undefined, undefined)).toBeUndefined()
  })

  it('caps the list and drops the oldest first', () => {
    const many = Array.from({ length: DISMISSED_VALUES_MAX + 3 }, (_, i) => `v${i}`)
    const out = unionDismissed(undefined, many)!
    expect(out).toHaveLength(DISMISSED_VALUES_MAX)
    expect(out[0]).toBe('v3')
    expect(out.at(-1)).toBe(`v${DISMISSED_VALUES_MAX + 2}`)
  })
})
