import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DealDecision } from '@shared/brain-decision'
import {
  REASON_MAX,
  RESULT_OPTIONS,
  buildDecisionInput,
  currentDecisionFor,
  decisionAgreesWithOutcome,
  emptyDecisionForm,
  formFromDecision,
  localDay,
  reasonCharsLeft,
  validateDecisionForm,
  type DecisionFormState
} from './deal-decision-form'

const stored: DealDecision = {
  result: 'killed',
  decided_on: '2026-10-20',
  opened_on: '2026-09-01',
  reason_category: 'price',
  reason: 'Budget frozen',
  evidence: ['a.md'],
  at: '2026-10-20T10:00:00.000Z'
}

const filled = (over: Partial<DecisionFormState> = {}): DecisionFormState => ({
  ...emptyDecisionForm('2026-11-05'),
  result: 'lost',
  category: 'price',
  reason: '  Too expensive  ',
  ...over
})

describe('localDay', () => {
  const realTz = process.env.TZ
  // Pin a zone west of UTC so the local day and the UTC day differ for the instants below, on any machine.
  beforeAll(() => {
    process.env.TZ = 'America/Toronto'
  })
  afterAll(() => {
    if (realTz === undefined) delete process.env.TZ
    else process.env.TZ = realTz
  })

  it('uses the local calendar day, not the UTC one', () => {
    const lateEvening = new Date('2026-11-06T03:30:00Z') // 22:30 on the 5th in Toronto, already the 6th in UTC
    expect(lateEvening.toISOString().slice(0, 10)).toBe('2026-11-06')
    expect(localDay(lateEvening)).toBe('2026-11-05')
    const justAfterMidnight = new Date('2026-01-02T05:05:00Z') // 00:05 on the 2nd in Toronto
    expect(localDay(justAfterMidnight)).toBe('2026-01-02')
  })
})

describe('labels', () => {
  it('has a human label for every result', () => {
    expect(RESULT_OPTIONS.map((r) => r.value)).toEqual(['won', 'lost', 'killed', 'no_bid'])
    expect(RESULT_OPTIONS.map((r) => r.label)).toEqual(['Won', 'Lost', 'Killed', 'No-bid'])
  })
})

describe('emptyDecisionForm', () => {
  it('defaults the decided date to today and leaves the rest unset', () => {
    expect(emptyDecisionForm('2026-11-05')).toEqual({
      result: '',
      decidedOn: '2026-11-05',
      openedOn: '',
      category: '',
      reason: '',
      evidence: []
    })
  })
})

describe('decisionAgreesWithOutcome', () => {
  it('maps won to won and lost, killed, no_bid to lost', () => {
    expect(decisionAgreesWithOutcome('won', 'won')).toBe(true)
    expect(decisionAgreesWithOutcome('won', 'lost')).toBe(false)
    for (const r of ['lost', 'killed', 'no_bid'] as const) {
      expect(decisionAgreesWithOutcome(r, 'lost')).toBe(true)
      expect(decisionAgreesWithOutcome(r, 'won')).toBe(false)
      expect(decisionAgreesWithOutcome(r, 'open')).toBe(false)
    }
  })
})

describe('currentDecisionFor', () => {
  it('returns the decision by deal id only while the outcome agrees', () => {
    expect(currentDecisionFor({ id: 'big', outcome: 'lost' }, { big: stored })).toBe(stored)
    expect(currentDecisionFor({ id: 'big', outcome: 'won' }, { big: stored })).toBeUndefined()
    expect(currentDecisionFor({ id: 'big', outcome: 'open' }, { big: stored })).toBeUndefined()
  })
  it('is undefined with no id, no match or no decisions map', () => {
    expect(currentDecisionFor({ id: '', outcome: 'lost' }, { '': stored })).toBeUndefined()
    expect(currentDecisionFor({ id: 'x', outcome: 'lost' }, { big: stored })).toBeUndefined()
    expect(currentDecisionFor({ id: 'big', outcome: 'lost' }, undefined)).toBeUndefined()
  })
})

describe('formFromDecision', () => {
  it('prefills every field', () => {
    expect(formFromDecision(stored, '2026-11-05')).toEqual({
      result: 'killed',
      decidedOn: '2026-10-20',
      openedOn: '2026-09-01',
      category: 'price',
      reason: 'Budget frozen',
      evidence: ['a.md']
    })
  })
  it('falls back to an empty form (today) when there is no decision', () => {
    expect(formFromDecision(undefined, '2026-11-05')).toEqual(emptyDecisionForm('2026-11-05'))
  })
})

describe('buildDecisionInput', () => {
  it('trims the reason and drops an empty opened date', () => {
    expect(buildDecisionInput(filled())).toEqual({
      result: 'lost',
      decided_on: '2026-11-05',
      reason_category: 'price',
      reason: 'Too expensive',
      evidence: []
    })
  })
  it('keeps opened date and cited meetings', () => {
    const input = buildDecisionInput(filled({ openedOn: '2026-10-01', evidence: ['m1.md'] }))
    expect(input).toMatchObject({ opened_on: '2026-10-01', evidence: ['m1.md'] })
  })
})

describe('validateDecisionForm', () => {
  it('accepts a complete form and returns the payload', () => {
    const v = validateDecisionForm(filled())
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.input.reason).toBe('Too expensive')
  })
  it('rejects a missing result or category', () => {
    expect(validateDecisionForm(filled({ result: '' })).ok).toBe(false)
    expect(validateDecisionForm(filled({ category: '' })).ok).toBe(false)
  })
  it('rejects a blank or over-long reason', () => {
    expect(validateDecisionForm(filled({ reason: '   ' })).ok).toBe(false)
    expect(validateDecisionForm(filled({ reason: 'x'.repeat(REASON_MAX + 1) })).ok).toBe(false)
    expect(validateDecisionForm(filled({ reason: 'x'.repeat(REASON_MAX) })).ok).toBe(true)
  })
  it('rejects an opened date after the decided date with the schema message', () => {
    const v = validateDecisionForm(filled({ openedOn: '2026-12-01' }))
    expect(v).toEqual({ ok: false, error: 'The opened date cannot be after the decided date.' })
  })
  describe('future dates, with an injected clock', () => {
    const now = new Date(2026, 10, 5, 23, 30) // local 2026-11-05
    it('accepts today and tomorrow (a time-zone difference) but not the day after', () => {
      expect(validateDecisionForm(filled({ decidedOn: '2026-11-05' }), now).ok).toBe(true)
      expect(validateDecisionForm(filled({ decidedOn: '2026-11-06' }), now).ok).toBe(true)
      expect(validateDecisionForm(filled({ decidedOn: '2026-11-07' }), now)).toEqual({
        ok: false,
        error: 'The decided date cannot be in the future.'
      })
    })
    it('rejects a future opened date (it can only follow a future decided date)', () => {
      const v = validateDecisionForm(filled({ decidedOn: '2026-11-08', openedOn: '2026-11-07' }), now)
      expect(v).toEqual({ ok: false, error: 'The decided date cannot be in the future.' })
    })
  })
  it('rejects an impossible calendar date', () => {
    expect(validateDecisionForm(filled({ decidedOn: '2026-02-30' })).ok).toBe(false)
    expect(validateDecisionForm(filled({ decidedOn: '' })).ok).toBe(false)
  })
})

describe('reasonCharsLeft', () => {
  it('counts down from 500 and goes negative when over', () => {
    expect(reasonCharsLeft('')).toBe(500)
    expect(reasonCharsLeft('abc')).toBe(497)
    expect(reasonCharsLeft('x'.repeat(502))).toBe(-2)
  })
})
