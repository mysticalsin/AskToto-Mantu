import { describe, expect, it, vi } from 'vitest'
import { clearedCoachFeed } from '@shared/coach-session'
import { applyCoachSignOut } from './apply-sign-out'

describe('AC-3: renderer coach clears on sign-out', () => {
  it('clears the answer, replaces the feed, and shuts the hover', () => {
    const clearAnswer = vi.fn()
    const setFeed = vi.fn()
    const shut = vi.fn()
    const next = applyCoachSignOut(
      {
        answer: { text: 'prior-owner answer' },
        feed: { listening: true, lines: [{ text: 'hello' }] },
        hoverOpen: true
      },
      { clearAnswer, setFeed, shut }
    )

    expect(clearAnswer).toHaveBeenCalledTimes(1)
    expect(setFeed).toHaveBeenCalledWith(clearedCoachFeed())
    expect(shut).toHaveBeenCalledTimes(1)
    expect(next.answer).toBeNull()
    expect(next.hoverOpen).toBe(false)
    expect(next.feed.listening).toBe(false)
  })

  it('still shuts the hover when clearing the answer throws', () => {
    const setFeed = vi.fn()
    const shut = vi.fn()
    expect(() =>
      applyCoachSignOut(
        { answer: { text: 'prior' }, feed: { listening: true, lines: [] }, hoverOpen: true },
        {
          clearAnswer: () => {
            throw new Error('ask gone')
          },
          setFeed,
          shut
        }
      )
    ).not.toThrow()
    expect(setFeed).toHaveBeenCalledWith(clearedCoachFeed())
    expect(shut).toHaveBeenCalledTimes(1)
  })
})
