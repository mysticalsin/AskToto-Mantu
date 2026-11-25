import { describe, expect, it } from 'vitest'
import type { ChatTurn } from './ipc'
import { ASK_HISTORY_MAX_CHARS, ASK_HISTORY_TURN_MAX_CHARS, boundAskHistory } from './ask-history'

const turn = (role: ChatTurn['role'], content: string): ChatTurn => ({ role, content })

describe('boundAskHistory', () => {
  it('keeps a short conversation whole and in order', () => {
    const h = [turn('user', 'Show a Python function.'), turn('assistant', 'def f(): pass'), turn('user', 'Shorter')]
    expect(boundAskHistory(h)).toEqual(h)
  })

  it('trims newest-first: the oldest turns go when the budget is spent', () => {
    const h = [turn('user', 'a'.repeat(40)), turn('assistant', 'b'.repeat(40)), turn('user', 'c'.repeat(40))]
    const out = boundAskHistory(h, { maxChars: 90 })
    expect(out.map((t) => t.content[0])).toEqual(['b', 'c'])
  })

  it('never keeps an older turn once a newer one no longer fits (no holes in the middle)', () => {
    const h = [turn('user', 'a'.repeat(10)), turn('assistant', 'b'.repeat(80)), turn('user', 'c'.repeat(10))]
    const out = boundAskHistory(h, { maxChars: 50, turnMaxChars: 100 })
    expect(out.map((t) => t.content[0])).toEqual(['c'])
  })

  it('clips one very long turn to its opening and stays inside the total budget', () => {
    const long = 'x'.repeat(ASK_HISTORY_TURN_MAX_CHARS * 3)
    const out = boundAskHistory([turn('assistant', long)])
    expect(out).toHaveLength(1)
    expect(out[0].content.length).toBeLessThanOrEqual(ASK_HISTORY_TURN_MAX_CHARS + 3)
    const many = Array.from({ length: 50 }, (_, i) => turn(i % 2 ? 'assistant' : 'user', 'y'.repeat(1_000)))
    const total = boundAskHistory(many).reduce((n, t) => n + t.content.length, 0)
    expect(total).toBeLessThanOrEqual(ASK_HISTORY_MAX_CHARS)
  })

  it('redacts every kept turn with the given function and does not mutate its input', () => {
    const h = [turn('user', 'key sk-live-AAAAAAAAAAAAAAAAAAAAAAAA'), turn('assistant', 'ok')]
    const out = boundAskHistory(h, { redact: (t) => t.replace(/sk-live-\w+/g, '[redacted]') })
    expect(out[0].content).toBe('key [redacted]')
    expect(h[0].content).toContain('sk-live-')
  })

  it('an empty history stays empty', () => {
    expect(boundAskHistory([])).toEqual([])
  })
})
