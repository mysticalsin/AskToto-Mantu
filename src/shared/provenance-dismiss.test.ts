import { describe, expect, it } from 'vitest'
import {
  DISMISSED_VALUES_MAX,
  EMPTY_VELOCITY,
  isDismissFingerprint,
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

const FP = 'fp1:0123456789abcdef01234567'

describe('dismissed suggestions (a derived marker, never the raw value)', () => {
  it('hides only an extracted value the host marked suppressed', () => {
    expect(isDismissedSuggestion({ state: 'extracted', value: 'CFO', suppressed: true })).toBe(true)
    expect(isDismissedSuggestion({ value: 'CFO', suppressed: true })).toBe(true)
    expect(isDismissedSuggestion({ state: 'extracted', value: 'CTO' })).toBe(false)
    expect(isDismissedSuggestion({ state: 'verified', value: 'CFO', suppressed: true })).toBe(false)
    expect(isDismissedSuggestion(undefined)).toBe(false)
  })

  it('a fingerprint list alone never hides a value: the reader cannot match it without the salt', () => {
    expect(isDismissedSuggestion({ state: 'extracted', value: 'CFO', dismissed: [FP] })).toBe(false)
  })

  it('mirrors the schema default for a suppressed value and the value otherwise', () => {
    expect(mirrorProvenant({ state: 'extracted', value: 'CFO', suppressed: true }, null)).toBeNull()
    expect(mirrorProvenant({ state: 'extracted', value: 'CTO', dismissed: [FP] }, null)).toBe('CTO')
    expect(
      mirrorProvenant(
        { state: 'extracted', value: { signal: 'x', evidence: 'y' }, suppressed: true },
        {
          ...EMPTY_VELOCITY
        }
      )
    ).toEqual(EMPTY_VELOCITY)
  })

  it('reads a suppressed field as never extracted', () => {
    const f = { state: 'extracted', value: 'CFO', suppressed: true }
    expect(visibleProvenantField(f)).toBeUndefined()
    expect(visibleProvenantField({ ...f, state: 'edited' })).toEqual({ ...f, state: 'edited' })
  })

  it('a fingerprint list survives a JSON round trip, is idempotent and is recognised as a fingerprint', () => {
    const once = unionDismissed(undefined, [FP])
    const reloaded = JSON.parse(JSON.stringify({ dismissed: once })).dismissed as string[]
    expect(unionDismissed(reloaded, [FP])).toEqual([FP])
    expect(unionDismissed(undefined, undefined)).toBeUndefined()
    expect(isDismissFingerprint(FP)).toBe(true)
    expect(isDismissFingerprint('CFO')).toBe(false)
    expect(isDismissFingerprint(5)).toBe(false)
  })

  it('caps the list and drops the oldest first', () => {
    const many = Array.from({ length: DISMISSED_VALUES_MAX + 3 }, (_, i) => `v${i}`)
    const out = unionDismissed(undefined, many)!
    expect(out).toHaveLength(DISMISSED_VALUES_MAX)
    expect(out[0]).toBe('v3')
    expect(out.at(-1)).toBe(`v${DISMISSED_VALUES_MAX + 2}`)
  })
})
