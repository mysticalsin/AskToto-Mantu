import { describe, expect, it } from 'vitest'

// Loaded by name so this file still compiles where the module does not exist yet.
const modulePath = './failover-order'
const { failoverOrder } = await import(modulePath)

const at = (order: string[], id: string): number => order.indexOf(id)

describe('failoverOrder', () => {
  it('puts the cheaper ready provider first when the person set no order', () => {
    const order = failoverOrder({ userOrder: [], cliFirst: false })
    expect(at(order, 'groq')).toBeLessThan(at(order, 'openai'))
    // Haiku 5.5 lists below DeepSeek Flash, and both below Grok.
    expect(at(order, 'anthropic')).toBeLessThan(at(order, 'deepseek'))
    expect(at(order, 'openai')).toBeLessThan(at(order, 'deepseek'))
    expect(at(order, 'anthropic')).toBeLessThan(at(order, 'grok'))
  })

  it("the person's own order wins, then the rest cheapest first", () => {
    const order = failoverOrder({ userOrder: ['anthropic', 'openai', 'anthropic', 'retired'], cliFirst: true })
    expect(order.slice(0, 2)).toEqual(['anthropic', 'openai'])
    expect(order).not.toContain('retired')
    expect(order.filter((p: string) => p === 'anthropic').length).toBe(1)
    expect(at(order, 'deepseek')).toBeGreaterThan(1)
  })

  it('a CLI-first profile keeps CLI providers ahead of metered APIs', () => {
    const order = failoverOrder({ userOrder: [], cliFirst: true })
    expect(order[0]).toMatch(/-cli$/)
  })
})
