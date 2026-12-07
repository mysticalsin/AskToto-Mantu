import { describe, expect, it } from 'vitest'
import { createLatestTicket } from './latest-ticket'

describe('createLatestTicket', () => {
  it('only the most recently issued ticket stays current', () => {
    const ticket = createLatestTicket()
    const first = ticket.next()
    expect(first()).toBe(true)
    const second = ticket.next()
    expect(first()).toBe(false)
    expect(second()).toBe(true)
  })

  it('discards an older enumerateDevices result that resolves after a newer one', async () => {
    const ticket = createLatestTicket()
    const applied: string[] = []
    const run = async (label: string, delayMs: number): Promise<void> => {
      const isCurrent = ticket.next()
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (isCurrent()) applied.push(label)
    }
    await Promise.all([run('stale', 20), run('fresh', 1)])
    expect(applied).toEqual(['fresh'])
  })
})
