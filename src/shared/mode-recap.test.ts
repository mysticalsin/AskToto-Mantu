import { describe, expect, it } from 'vitest'
import { CONVERSATION_MODES } from './ipc'
import { MODE_RECAP_LAYOUTS, recapLayoutFor, recapLayoutHeadings, splitRecapSections } from './mode-recap'

describe('MODE_RECAP_LAYOUTS', () => {
  it('ships a layout for every built-in mode', () => {
    expect(Object.keys(MODE_RECAP_LAYOUTS).sort()).toEqual([...CONVERSATION_MODES].sort())
  })

  it('sales vs interview vs meeting have different heading sets', () => {
    const sales = recapLayoutHeadings('sales')
    const interview = recapLayoutHeadings('interview')
    const meeting = recapLayoutHeadings('meeting')
    expect(sales).toContain('## What the seller must know:')
    expect(sales).toContain('## Next steps:')
    expect(interview).toContain('## Questions and answers:')
    expect(interview).not.toContain('## Ratings:')
    expect(meeting).toContain('## Decisions:')
    expect(recapLayoutHeadings('recruiting').join()).toBe(interview.join())
    expect(sales.join()).not.toBe(interview.join())
    expect(sales.join()).not.toBe(meeting.join())
    expect(interview.join()).not.toBe(meeting.join())
  })

  it('unknown modes fall back to general, not sales', () => {
    expect(recapLayoutFor('custom-foo')).toBe(MODE_RECAP_LAYOUTS.general)
  })

  it.each(['__proto__', 'constructor', 'toString'])('uses the general layout for inherited property mode %s (MQA-325)', (mode) => {
    expect(recapLayoutFor(mode)).toBe(MODE_RECAP_LAYOUTS.general)
    expect(recapLayoutHeadings(mode)).toEqual(recapLayoutHeadings('general'))
  })
})

describe('splitRecapSections', () => {
  it('splits sales markdown into seller-focused cards', () => {
    const parts = splitRecapSections('## What the seller must know:\nHold the 15th.\n\n## Next steps:\n- Write today')
    expect(parts.map((p) => p.heading)).toEqual(['What the seller must know', 'Next steps'])
    expect(parts[0].body).toMatch(/15th/)
  })
})
