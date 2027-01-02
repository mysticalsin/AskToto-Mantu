import { describe, expect, it } from 'vitest'
import { CALL_TYPE_SUBTYPES, callTypeChoices, callTypeText, canonicalCallTypeLabel } from './call-type-catalog'

describe('call type catalog', () => {
  it('writes the label with its source', () => {
    expect(callTypeText({ category: 'sales', subtype: 'negotiation', source: 'calendar' })).toBe(
      'Sales · Negotiation (from the title or invite)'
    )
    expect(callTypeText({ category: 'recruiting', source: 'user' })).toBe('Recruiting (set by you)')
    expect(callTypeText({ category: 'delivery', subtype: 'status', source: 'model' })).toBe(
      'Delivery · Status (model guess)'
    )
  })
  it('an unclassified meeting reads as a call to action', () => {
    expect(callTypeText({ category: 'unknown', source: 'model' })).toBe('Needs a call type')
    expect(callTypeText({ category: 'personal', source: 'model', needsClassification: true })).toBe('Needs a call type')
  })
  it('offers every category and subtype exactly once, never unknown', () => {
    const values = callTypeChoices().map((c) => c.value)
    expect(new Set(values).size).toBe(values.length)
    expect(values).not.toContain('unknown')
    for (const [cat, subs] of Object.entries(CALL_TYPE_SUBTYPES)) {
      if (cat === 'unknown') continue
      expect(values).toContain(cat)
      for (const sub of subs) expect(values).toContain(`${cat}/${sub}`)
    }
  })
  it('canonicalises only closed-vocabulary labels', () => {
    expect(canonicalCallTypeLabel(' Sales/Negotiation ')).toBe('sales/negotiation')
    expect(canonicalCallTypeLabel('sales')).toBe('sales')
    for (const bad of ['unknown', 'sales/bogus', 'sales/demo/x', '', 'x', 4, null, undefined])
      expect(canonicalCallTypeLabel(bad)).toBeNull()
  })
})
