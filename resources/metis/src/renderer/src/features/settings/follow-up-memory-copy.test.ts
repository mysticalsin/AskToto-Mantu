import { describe, expect, it } from 'vitest'
import { followUpMemoryDesc } from './follow-up-memory-copy'

describe('follow-up memory copy', () => {
  it('keeps the meeting sentence when something can be heard', () => {
    expect(followUpMemoryDesc(false)).toBe(
      "On by default. Follow-ups can use this chat's recent answers for 10 minutes. During a live meeting, the meeting context is always kept."
    )
  })

  it('does not mention a live meeting when nothing can be heard', () => {
    const text = followUpMemoryDesc(true)
    expect(text).toBe("On by default. Follow-ups can use this chat's recent answers for 10 minutes.")
    expect(text).not.toContain('live meeting')
  })
})
