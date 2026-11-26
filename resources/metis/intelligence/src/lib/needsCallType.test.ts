import { describe, expect, it } from 'vitest'
import { needingHeadline, needingRows } from './needsCallType'

describe('needing a call type', () => {
  it('lists only unclassified meetings, newest first, undated last', () => {
    const rows = needingRows({
      'a.md': { category: 'sales', source: 'user' },
      'b.md': { category: 'unknown', source: 'model', needsClassification: true, date: '2026-10-01' },
      'c.md': { category: 'unknown', source: 'model', needsClassification: true, date: '2026-10-05' },
      'd.md': { category: 'personal', source: 'model', needsClassification: true }
    })
    expect(rows.map((r) => r.file)).toEqual(['c.md', 'b.md', 'd.md'])
  })
  it('reads naturally for one and many', () => {
    expect(needingHeadline(1)).toBe('1 meeting needs a call type')
    expect(needingHeadline(3)).toBe('3 meetings need a call type')
  })
})
