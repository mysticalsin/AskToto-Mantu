import { describe, expect, it } from 'vitest'
import { applyCoachSignOut, clearCoachSession, clearedCoachFeed, coachRegenActive } from './coach-session'

/**
 * T1131-039 — a signed-out coach must not keep the previous owner's answer, and regen must not
 * keep firing because `feed.listening` stayed true while the hover was open.
 */
describe('AC-3: session state resets on sign-out', () => {
  const prior = {
    answer: { text: 'prior-owner answer' },
    feed: {
      listening: true,
      mode: 'sales',
      company: 'Northwind',
      pastMeeting: 'last quarter',
      lines: [{ speaker: 'A', text: 'hello', provisional: false }]
    },
    hoverOpen: true
  }

  it('drops the answer and the feed and shuts hover so regen stops', () => {
    expect(coachRegenActive(prior)).toBe(true)

    const next = clearCoachSession(prior)

    expect(next.answer).toBeNull()
    expect(next.feed).toEqual(clearedCoachFeed())
    expect(next.feed.listening).toBe(false)
    expect(next.feed.lines).toEqual([])
    expect(next.hoverOpen).toBe(false)
    expect(coachRegenActive(next)).toBe(false)
    expect(next.feed.lines).not.toBe(prior.feed.lines)
    expect(prior.answer.text).toBe('prior-owner answer')
  })

  it('does not treat a still-listening feed as clear', () => {
    expect(coachRegenActive({ hoverOpen: true, feed: { listening: true, lines: [] } })).toBe(true)
    expect(coachRegenActive({ hoverOpen: false, feed: clearedCoachFeed() })).toBe(false)
    expect(coachRegenActive({ hoverOpen: true, feed: {} })).toBe(false)
    expect(coachRegenActive({ hoverOpen: true, feed: { listening: false } })).toBe(false)
  })

  it('a second clear on an already reset view stays reset', () => {
    const once = clearCoachSession(prior)
    const twice = clearCoachSession(once)
    expect(twice).toEqual({ answer: null, feed: clearedCoachFeed(), hoverOpen: false })
    expect(coachRegenActive(twice)).toBe(false)
  })

  it('applyCoachSignOut still shuts when one effect throws', () => {
    let fed = false
    let shut = false
    expect(() =>
      applyCoachSignOut(prior, {
        clearAnswer: () => {
          throw new Error('ask already gone')
        },
        setFeed: () => {
          fed = true
        },
        shut: () => {
          shut = true
        }
      })
    ).not.toThrow()
    expect(fed).toBe(true)
    expect(shut).toBe(true)
  })
})
