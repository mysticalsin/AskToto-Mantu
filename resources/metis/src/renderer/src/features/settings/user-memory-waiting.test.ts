import { describe, expect, it } from 'vitest'
import { userMemoryWaiting } from './UserMemorySection'

describe('what Métis remembers', () => {
  it('does not ask you to say it in a question before an AI is connected', () => {
    expect(userMemoryWaiting(false)).toBe('Nothing is remembered yet. It waits until an AI is connected.')
    expect(userMemoryWaiting(false)).not.toMatch(/remember that/)
  })

  it('keeps the question instructions once an AI can answer', () => {
    expect(userMemoryWaiting(true)).toBeNull()
  })
})
