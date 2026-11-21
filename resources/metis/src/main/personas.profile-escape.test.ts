import { describe, expect, it } from 'vitest'
import { buildSystemParts } from './personas'

describe('profile text in the prompt', () => {
  it('escapes the stored job title once when building the prompt', () => {
    const parts = buildSystemParts(
      { mode: 'answer' } as never,
      'interview',
      { name: 'Ada', role: 'VP & <Head>', company: '', resume: '', jobDescription: '', notes: '' },
      undefined,
      undefined
    )
    const prompt = `${parts.cachedPrefix}\n${parts.volatile}`
    expect(prompt).toContain('VP &amp; &lt;Head&gt;')
    expect(prompt).not.toContain('VP & <Head>')
  })
})
