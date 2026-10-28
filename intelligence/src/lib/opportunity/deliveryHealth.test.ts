import { describe, expect, it } from 'vitest'
import { deliveryHealth } from './deliveryHealth'
import { call } from './testkit'

const dc = (file: string, date: string, delivery: Array<{ kind: 'escalation' | 'satisfaction' | 'scope_change' | 'risk' | 'praise'; direction: 'positive' | 'negative' | 'neutral' }>, over = {}) =>
  call(file, date, { category: 'delivery', dealBid: null, delivery: delivery.map((d) => ({ ...d, statement: `${d.kind} statement`, quote: `${d.kind} quote` })), ...over })

describe('deliveryHealth', () => {
  it('reports no data without an analysed delivery call', () => {
    expect(deliveryHealth('acme', []).status).toBe('no_data')
    expect(deliveryHealth('acme', [dc('a.md', '2026-02-01', [], { status: 'not_run' })]).status).toBe('no_data')
    expect(deliveryHealth('acme', [call('s.md', '2026-02-01')]).status).toBe('no_data') // sales calls are not delivery
  })

  it('does not call an analysed call without signals healthy', () => {
    const h = deliveryHealth('acme', [dc('a.md', '2026-02-01', [])])
    expect(h.status).toBe('no_signals')
    expect(h.rule).toMatch(/not evidence of a healthy delivery/)
  })

  it('is at risk after a recent escalation, with the quote and meeting', () => {
    const h = deliveryHealth('acme', [dc('a.md', '2026-02-01', [{ kind: 'praise', direction: 'positive' }]), dc('b.md', '2026-02-08', [{ kind: 'escalation', direction: 'negative' }])])
    expect(h.status).toBe('at_risk')
    expect(h.signals.find((s) => s.kind === 'escalation')?.evidence).toMatchObject({ meeting: 'b.md', quote: 'escalation quote' })
    expect(h.counts.escalation).toBe(1)
  })

  it('an old escalation outside the last two calls only counts as a negative signal', () => {
    const calls = [dc('a.md', '2026-02-01', [{ kind: 'escalation', direction: 'negative' }]), dc('b.md', '2026-02-08', [{ kind: 'praise', direction: 'positive' }]), dc('c.md', '2026-02-15', [{ kind: 'satisfaction', direction: 'positive' }, { kind: 'praise', direction: 'positive' }])]
    expect(deliveryHealth('acme', calls).status).toBe('healthy')
  })

  it('a scope change puts the account on watch', () => {
    expect(deliveryHealth('acme', [dc('a.md', '2026-02-01', [{ kind: 'scope_change', direction: 'neutral' }, { kind: 'praise', direction: 'positive' }])]).status).toBe('watch')
  })

  it('joins by account slug and ignores other accounts', () => {
    const other = dc('x.md', '2026-02-01', [{ kind: 'escalation', direction: 'negative' }], { account: 'Globex' })
    const h = deliveryHealth('acme', [other, dc('a.md', '2026-02-02', [{ kind: 'praise', direction: 'positive' }], { account: 'ACME' })])
    expect(h).toMatchObject({ status: 'healthy', deliveryCalls: 1 })
  })
})
