import { describe, expect, it } from 'vitest'
import { COMPANY_AI_OFFLINE, companyAiAllowanceUsed, operatorAskFailureCopy } from './company-ai-copy'

const RESET_AT = Date.UTC(2026, 10, 19, 0, 0, 0)
const timeOf = (t: number): string => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

describe('company AI copy', () => {
  it('uses the exact offline sentence', () => {
    expect(COMPANY_AI_OFFLINE).toBe(
      'Company AI is offline. Your transcript and notes are saved; try again when you are back online.'
    )
  })

  it('names the local reset time when the allowance is used', () => {
    expect(companyAiAllowanceUsed(RESET_AT)).toBe(
      `Today's company AI allowance is used. It resets at ${timeOf(RESET_AT)}.`
    )
  })

  it.each([
    [null],
    [Number.NaN],
    [0],
    [-5],
    [Number.POSITIVE_INFINITY]
  ])('never invents a reset time (%s)', (resetAt) => {
    expect(companyAiAllowanceUsed(resetAt)).toBe("Today's company AI allowance is used.")
  })

  describe('operatorAskFailureCopy', () => {
    it('maps a spent meter to the allowance sentence', () => {
      expect(
        operatorAskFailureCopy({ status: 429, body: { error: 'meter_exhausted', meter: { resetAt: RESET_AT } } })
      ).toBe(`Today's company AI allowance is used. It resets at ${timeOf(RESET_AT)}.`)
    })

    it('drops the time when the spent meter carries no reset', () => {
      expect(operatorAskFailureCopy({ status: 429, body: { error: 'meter_exhausted' } })).toBe(
        "Today's company AI allowance is used."
      )
    })

    it('maps a thrown fetch and gateway statuses to the offline sentence', () => {
      expect(operatorAskFailureCopy({ status: null, thrown: true })).toBe(COMPANY_AI_OFFLINE)
      for (const status of [502, 503, 504]) {
        expect(operatorAskFailureCopy({ status })).toBe(COMPANY_AI_OFFLINE)
      }
    })

    it('leaves every other failure to its existing sentence', () => {
      expect(operatorAskFailureCopy({ status: 429, body: { error: 'rate_limited' } })).toBeNull()
      expect(operatorAskFailureCopy({ status: 429, body: null })).toBeNull()
      expect(operatorAskFailureCopy({ status: 403 })).toBeNull()
      expect(operatorAskFailureCopy({ status: 401, body: { error: 'seat_not_approved' } })).toBeNull()
      expect(operatorAskFailureCopy({ status: 500 })).toBeNull()
    })
  })
})
