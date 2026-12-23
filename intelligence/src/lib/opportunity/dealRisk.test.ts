import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assessDeal, RISK_HIGH_AT } from './dealRisk'
import { call, commitment, dealStub, moment, objection } from './testkit'

const NOW = Date.parse('2026-03-01T00:00:00Z')
const nextStep = { step: 'Demo', owner: 'both' as const, date: 'Friday', agreed: true, quote: 'see you Friday' }
const healthy = (date: string) => call(`${date}.md`, date, { nextSteps: [nextStep], decision: { decision_makers: [{ role: 'CFO', stance: 'economic_buyer', quote: 'cfo signs' }], criteria: [], timeline: null, budget: null, pain: null, metrics: null } })
const meetings = (...d: string[]) => d.map((date) => ({ file: `${date}.md`, date, title: '' }))

describe('assessDeal', () => {
  it('has no assessment for a closed deal', () => {
    expect(assessDeal(dealStub({ outcome: 'won' }), [healthy('2026-02-27')], NOW)).toMatchObject({ level: 'closed', action: null })
  })

  it('is unknown, and says why, when no call was analysed', () => {
    const r = assessDeal(dealStub(), [call('a.md', '2026-02-27', { status: 'not_run' })], NOW)
    expect(r.level).toBe('unknown')
    expect(r.action?.id).toBe('no-evidence')
    expect(r).toMatchObject({ analysedCalls: 0, totalCalls: 1, factors: [] })
  })

  it('is low with a dated next step, a known buyer and recent contact, and keeps momentum', () => {
    const r = assessDeal(dealStub({ meetings: meetings('2026-02-27') }), [healthy('2026-02-27')], NOW)
    expect(r.level).toBe('low')
    expect(r.factors).toEqual([])
    expect(r.action?.id).toBe('momentum')
    expect(r.action?.rule).toMatch(/none of rules 1 to 6/)
  })

  it('missing next step comes first and cites the rule and the call date', () => {
    const c = call('a.md', '2026-02-20', { nextSteps: [{ ...nextStep, agreed: false, quote: 'maybe later' }], objections: [objection('price', 'open', 'too pricey')] })
    const r = assessDeal(dealStub({ meetings: meetings('2026-02-20') }), [c], NOW)
    expect(r.action).toMatchObject({ id: 'next-step' })
    expect(r.action?.rule).toContain('2026-02-20')
    expect(r.action?.evidence[0]).toMatchObject({ meeting: 'a.md', quote: 'maybe later' })
  })

  it('names the open objection when the next step is fine', () => {
    const c = { ...healthy('2026-02-27'), objections: [objection('security', 'open', 'we need SOC2')] }
    const r = assessDeal(dealStub({ meetings: meetings('2026-02-27') }), [c], NOW)
    expect(r.action).toMatchObject({ id: 'objection' })
    expect(r.action?.action).toContain('security')
    expect(r.factors.find((f) => f.id === 'objections')).toMatchObject({ points: 2 })
    expect(r.factors[0].evidence[0].quote).toBe('we need SOC2')
  })

  it('adds up to a high level and every factor explains its rule', () => {
    const c = call('a.md', '2026-01-20', {
      objections: [objection('price', 'open'), objection('timing', 'open')],
      competitors: [{ name: 'Rivalsoft', context: '', position: 'preferred', quote: 'we prefer them' }],
      signals: [{ kind: 'risk', statement: 'a', strength: 'high', quote: 'qa' }, { kind: 'risk', statement: 'b', strength: 'high', quote: 'qb' }]
    })
    const r = assessDeal(dealStub({ win_likelihood_band: 'concerning', meetings: meetings('2026-01-20'), commitments: [commitment({ status: 'broken' })] }), [c], NOW)
    expect(r.level).toBe('high')
    expect(r.points).toBeGreaterThanOrEqual(RISK_HIGH_AT)
    for (const f of r.factors) {
      expect(f.rule.length).toBeGreaterThan(20)
      expect(f.points).toBeGreaterThan(0)
    }
    expect(r.points).toBe(r.factors.reduce((n, f) => n + f.points, 0))
  })

  it('does not infer an absent economic buyer from a lean (local-model) run', () => {
    const lean = call('a.md', '2026-02-27', { status: 'lean', tier: 'lean', nextSteps: [nextStep] })
    const r = assessDeal(dealStub({ meetings: meetings('2026-02-27') }), [lean], NOW)
    expect(r.factors.find((f) => f.id === 'economic-buyer')).toBeUndefined()
  })

  it('suggests your own open commitment, then re-engagement', () => {
    const base = healthy('2026-02-27')
    const mine = assessDeal(dealStub({ meetings: meetings('2026-02-27'), commitments: [commitment({ text: 'Send the SOW' })] }), [base], NOW)
    expect(mine.action).toMatchObject({ id: 'commitment' })
    const quiet = assessDeal(dealStub({ meetings: meetings('2026-02-10') }), [healthy('2026-02-10')], NOW)
    expect(quiet.factors.find((f) => f.id === 'quiet')?.points).toBe(1)
    expect(quiet.action).toMatchObject({ id: 'quiet' })
  })

  it('only judges the user conduct fields it was given: coaching moments never change a deal level', () => {
    const a = assessDeal(dealStub({ meetings: meetings('2026-02-27') }), [healthy('2026-02-27')], NOW)
    const b = assessDeal(dealStub({ meetings: meetings('2026-02-27') }), [{ ...healthy('2026-02-27'), moments: [moment('listening', 'q')] }], NOW)
    expect(b.level).toBe(a.level)
  })
})

describe('the reason reads as words', () => {
  it('carries no rule number and no raw date', () => {
    const source = readFileSync(resolve(__dirname, 'dealRisk.ts'), 'utf8')
    expect(source).not.toMatch(/['`]Rule \d/)
    expect(source).not.toMatch(/\$\{latest\.date\}/)
  })
})
