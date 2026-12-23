import { describe, expect, it } from 'vitest'
import { plainSnippet } from './history-snippet'

describe('search result snippets', () => {
  it('show words, not Markdown', () => {
    const raw = '# Weekly sync\n\n## Full transcript\n\n**[19:33:11] You:** Northwind asked for `v2` pricing.'
    expect(plainSnippet(raw)).toBe('Weekly sync Full transcript [19:33:11] You: Northwind asked for v2 pricing.')
  })

  it('cleans a slice that starts inside a bold label', () => {
    expect(plainSnippet('You:** Contoso confirmed')).toBe('You: Contoso confirmed')
  })
})
