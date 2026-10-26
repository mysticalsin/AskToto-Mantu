import { describe, expect, it } from 'vitest'
import { buildDeliveryPackages } from './delivery'
import type { Recipient } from './delivery'

const notes = { overview: 'o', keyPoints: [], actionItems: [] }
const base = { meetingKey: 'm1:k', title: 'Sync', notes, markdown: '# Sync\n' }
const r = (over: Partial<Recipient> & { userId: string }): Recipient => ({
  enrolled: true,
  delivery: 'vault',
  ...over
})

describe('delivery packages', () => {
  it('builds vault and email packages per channel preference', () => {
    const pk = buildDeliveryPackages({
      ...base,
      recipients: [
        r({ userId: 'u1', delivery: 'vault' }),
        r({ userId: 'u2', delivery: 'email', email: 'ben@example.test' }),
        r({ userId: 'u3', delivery: 'both', email: 'cleo@example.test' })
      ]
    })
    expect(pk.map((p) => `${p.userId}:${p.channel}`)).toEqual(['u1:vault', 'u2:email', 'u3:vault', 'u3:email'])
    expect(pk.find((p) => p.userId === 'u2')?.to).toBe('ben@example.test')
    expect(pk.find((p) => p.channel === 'vault')?.to).toBeUndefined()
  })

  it('gives nothing to non-enrolled recipients, delivery none, duplicates, or email without an address', () => {
    const pk = buildDeliveryPackages({
      ...base,
      recipients: [
        r({ userId: 'x1', enrolled: false }),
        r({ userId: 'x2', delivery: 'none' }),
        r({ userId: 'x3', delivery: 'email' }),
        r({ userId: 'u1' }),
        r({ userId: 'u1' })
      ]
    })
    expect(pk.map((p) => p.userId)).toEqual(['u1'])
  })

  it('never carries private context', () => {
    const pk = buildDeliveryPackages({
      ...base,
      recipients: [r({ userId: 'u1', delivery: 'both', email: 'a@example.test', privateContext: 'SECRET-PRIVATE-NOTE' })]
    })
    expect(JSON.stringify(pk)).not.toContain('SECRET-PRIVATE-NOTE')
    expect(pk).toHaveLength(2)
  })
})
