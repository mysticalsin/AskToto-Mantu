import { describe, expect, it } from 'vitest'
import { followUpMemoryDesc, keepChatsDesc } from './follow-up-memory-copy'

describe('follow-up memory copy', () => {
  it('keeps the meeting sentence when something can be heard', () => {
    expect(followUpMemoryDesc(false)).toBe(
      "On by default. Follow-ups can use this chat's recent answers for 10 minutes. During a live meeting, the meeting context is always kept."
    )
  })

  it('does not mention a live meeting when nothing can be heard', () => {
    const text = followUpMemoryDesc(true)
    expect(text).toBe(
      "On by default. Follow-ups can use this chat's recent answers for 10 minutes, once an answer exists."
    )
    expect(text).not.toContain('live meeting')
    expect(followUpMemoryDesc(null)).toBe('Checking whether a microphone or speaker is connected.')
    expect(followUpMemoryDesc(null)).not.toContain('live meeting')
  })

  it('does not say a chat is saved while the switch is off', () => {
    expect(keepChatsDesc(false)).toBe('This chat is not saved on this computer.')
    expect(keepChatsDesc(false)).not.toContain('comes back')
    expect(keepChatsDesc(true)).toBe('This chat is saved on this computer and comes back after a restart.')
  })
})
