/**
 * Loop 11. The panel fills the work area, and coach copy never prints a raw mode id.
 */
import { describe, expect, it } from 'vitest'
import { coachWindowBounds } from '@shared/coach-edge'
import { coachNextFrom } from '../features/live-coach/coach-next'

const RAW_MODES = [
  'general',
  'sales',
  'recruiting',
  'interview',
  'proposal',
  'cold-call',
  'meeting',
  'negotiation',
  'presentation',
  'support'
]

describe('the coach fills the work area', () => {
  it('spans from below the top bar to near the bottom', () => {
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const coach = coachWindowBounds(display, 'open', 111)
    expect(coach.y).toBe(123)
    expect(coach.y + coach.height).toBe(880)
    expect(coach.height).toBeGreaterThan((900 * 2) / 3)
  })
})

describe('coach copy and cards', () => {
  it('never renders a raw mode id', () => {
    for (const mode of RAW_MODES) {
      const card = coachNextFrom({ mode })
      const text = JSON.stringify(card)
      expect(text, mode).not.toMatch(new RegExp(`\\b${mode}\\b`, 'i'))
    }
  })

  it('shows three or four proactive cards on the new-account fallback', () => {
    const card = coachNextFrom({ mode: 'general' })
    expect(card).not.toBeNull()
    const cards = card && 'cards' in card ? card.cards : []
    expect(cards.length).toBeGreaterThanOrEqual(3)
    expect(cards.length).toBeLessThanOrEqual(4)
    expect(cards.some((item) => item.role === 'ask')).toBe(true)
    expect(cards.some((item) => item.role === 'know')).toBe(true)
    expect(cards.every((item) => item.source.length > 0)).toBe(true)
  })
})
