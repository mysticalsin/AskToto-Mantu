import { describe, expect, it } from 'vitest'
import { userMemoryGate, userMemoryWaiting } from './UserMemorySection'

describe('what Métis remembers', () => {
  it('does not ask you to say it in a question before an AI is connected', () => {
    expect(userMemoryWaiting(false)).toBe('Nothing is remembered yet. It waits until an AI is connected.')
    expect(userMemoryWaiting(false)).not.toMatch(/remember that/)
  })

  it('does not say sign-in is required before the memory list loads', () => {
    expect(userMemoryGate(null, false)).toBe('Checking whether anything is remembered.')
    expect(userMemoryGate(null, false)).not.toContain('signed in')
    expect(userMemoryGate({ status: 'unavailable' }, false)).toContain('signed in')
    expect(userMemoryGate({ status: 'ok' }, false)).toBe(userMemoryWaiting(false))
  })

  it('keeps the question instructions once an AI can answer', () => {
    expect(userMemoryWaiting(true)).toBeNull()
  })
})
