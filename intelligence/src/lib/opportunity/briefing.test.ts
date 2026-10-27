import { describe, expect, it } from 'vitest'
import { buildBrief } from './briefing'
import { call, commitment, dealStub, objection } from './testkit'

const deal = dealStub({ commitments: [commitment({ text: 'Send the SOW', by: 'you' }), commitment({ text: 'Share the org chart', by: 'Dana' }), commitment({ status: 'kept', text: 'done' })] })
const full = { decision_makers: [{ role: 'CFO', stance: 'economic_buyer', quote: 'cfo signs' }], criteria: [{ statement: 'Price', quote: 'q' }], timeline: null, budget: null, pain: null, metrics: null }

describe('buildBrief', () => {
  it('keeps the latest state of each objection thread and drops the resolved ones', () => {
    const b = buildBrief(
      deal,
      [
        call('a.md', '2026-01-01', { objections: [objection('price', 'open', 'too dear'), objection('security', 'open', 'need SOC2')] }),
        call('b.md', '2026-01-10', { objections: [objection('price', 'resolved')] })
      ],
      []
    )
    expect(b.openObjections.map((o) => o.category)).toEqual(['security'])
    expect(b.openObjections[0].evidence).toMatchObject({ meeting: 'a.md', quote: 'need SOC2' })
  })

  it('splits open commitments by owner', () => {
    const b = buildBrief(deal, [call('a.md', '2026-01-01')], [])
    expect(b.yourCommitments.map((c) => c.text)).toEqual(['Send the SOW'])
    expect(b.theirCommitments.map((c) => c.text)).toEqual(['Share the org chart'])
  })

  it('lists stakeholders by role and contacts by name and role only', () => {
    const b = buildBrief(deal, [call('a.md', '2026-01-01', { decision: full })], [{ name: 'Dana Example', role: 'COO' }])
    expect(b.roles).toEqual([{ role: 'CFO', stance: 'economic_buyer', evidence: expect.objectContaining({ meeting: 'a.md' }) }])
    expect(b.contacts).toEqual([{ name: 'Dana Example', role: 'COO' }])
  })

  it('asks for the missing pieces of the decision picture, each with its reason', () => {
    const b = buildBrief(deal, [call('a.md', '2026-01-01', { decision: full, nextSteps: [] })], [])
    const qs = b.questions.map((q) => q.question)
    expect(qs.some((q) => /by when/i.test(q))).toBe(true)
    expect(qs.some((q) => /funded/i.test(q))).toBe(true)
    expect(qs.some((q) => /who signs off/i.test(q))).toBe(false) // the economic buyer is known
    expect(qs.some((q) => /next meeting/i.test(q))).toBe(true)
    expect(b.questions.every((q) => q.because.length > 10)).toBe(true)
  })

  it('does not invent decision-process gaps when only the lean (local) pass ran', () => {
    const b = buildBrief(deal, [call('a.md', '2026-01-01', { status: 'lean', tier: 'lean' })], [])
    expect(b.pictureAttempted).toBe(false)
    expect(b.questions.some((q) => /funded|by when|compare the options/.test(q.question))).toBe(false)
  })

  it('is honest when nothing was analysed', () => {
    const b = buildBrief(dealStub(), [call('a.md', '2026-01-01', { status: 'not_run' })], [])
    expect(b).toMatchObject({ analysedCalls: 0, totalCalls: 1, openObjections: [], roles: [], competitors: [] })
    expect(b.lastCall?.file).toBe('a.md')
  })

  it('mentions a competitor that is still in play and leaves out a dismissed one', () => {
    const b = buildBrief(
      deal,
      [call('a.md', '2026-01-01', { competitors: [{ name: 'Rivalsoft', context: '', position: 'evaluating', quote: 'we look at Rivalsoft' }, { name: 'Oldco', context: '', position: 'dismissed', quote: 'no' }] })],
      []
    )
    expect(b.competitors.map((c) => c.name)).toEqual(['Rivalsoft'])
    expect(b.questions.some((q) => q.question.includes('Rivalsoft'))).toBe(true)
  })

  it('caps the question list', () => {
    const many = Array.from({ length: 12 }, (_, i) => objection(`cat${i}`, 'open'))
    expect(buildBrief(deal, [call('a.md', '2026-01-01', { objections: many })], []).questions.length).toBeLessThanOrEqual(8)
  })
})
