import { describe, expect, it } from 'vitest'
import { COMPANY_AI_OFFLINE, companyAiAllowanceUsed, companyExhaustionCopy } from '@shared/company-ai-copy'
import { classifyExhaustion } from './exhaustion'

const RESET_AT = Date.UTC(2026, 10, 19, 14, 30)
const NO_ADVICE = /add another provider|add credit|switch providers|settings/i

describe('a limit on the company hop never tells the seat to add a provider', () => {
  it('a bare Operator 429 rate_limited still classifies as exhaustion, so the copy must not follow the provider wording', () => {
    expect(classifyExhaustion('rate_limited', 429)).not.toBeNull()
    const copy = companyExhaustionCopy('rate_limited', null)
    expect(copy).toBe(companyAiAllowanceUsed(null))
    expect(copy).not.toMatch(NO_ADVICE)
  })

  it('a spent cap or credit message reads as the allowance sentence, with the reset time when one is known', () => {
    for (const message of ['usage limit reached', 'insufficient_quota: out of credit']) {
      expect(classifyExhaustion(message, 429)).not.toBeNull()
      const copy = companyExhaustionCopy(message, RESET_AT)
      expect(copy).toBe(companyAiAllowanceUsed(RESET_AT))
      expect(copy).not.toMatch(NO_ADVICE)
    }
  })

  it('a sentence the company route already produced stands unchanged', () => {
    expect(companyExhaustionCopy(COMPANY_AI_OFFLINE, null)).toBe(COMPANY_AI_OFFLINE)
    const allowance = companyAiAllowanceUsed(RESET_AT)
    expect(companyExhaustionCopy(allowance, RESET_AT + 1)).toBe(allowance)
    expect(companyExhaustionCopy(companyAiAllowanceUsed(null), RESET_AT)).toBe(companyAiAllowanceUsed(null))
  })
})
