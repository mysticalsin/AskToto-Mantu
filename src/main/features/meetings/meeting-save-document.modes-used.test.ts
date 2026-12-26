import { describe, expect, it } from 'vitest'
import { modesUsedFrontmatter } from './meeting-save-document'

describe('modesUsed frontmatter', () => {
  it('is ordered, deduplicated, ids only', () => {
    expect(modesUsedFrontmatter(['sales', 'interview', 'sales', 'a"b\nc: d'])).toEqual([
      'modesUsed: [sales, interview, abcd]'
    ])
  })
  it('is absent when no modes were recorded', () => {
    expect(modesUsedFrontmatter(['recruiting', 'interview', 'negotiation'])).toEqual([
      'modesUsed: [interview, sales]'
    ])
    expect(modesUsedFrontmatter(undefined)).toEqual([])
    expect(modesUsedFrontmatter([])).toEqual([])
  })
})
