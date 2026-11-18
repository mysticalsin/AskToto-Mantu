import { describe, expect, it } from 'vitest'
import { COMPANY_AI_OFFLINE, companyAiAllowanceUsed } from '@shared/company-ai-copy'
import { classifyExhaustion } from './exhaustion'
import { isTransient } from './retry'
import { isAuthFailure } from './provider-health'

// The retry, exhaustion and auth matchers sniff message text. The two company sentences must stay
// invisible to them, so the seat neither retries in place nor swaps the sentence for a provider one.
describe('company AI sentences against the message matchers', () => {
  it.each([
    ['offline', COMPANY_AI_OFFLINE],
    ['allowance with a time', companyAiAllowanceUsed(Date.UTC(2026, 10, 19))],
    ['allowance alone', companyAiAllowanceUsed(null)]
  ])('%s sentence matches no matcher and has no em dash', (_name, sentence) => {
    expect(sentence.length).toBeGreaterThan(0)
    expect(classifyExhaustion(sentence)).toBeNull()
    expect(isTransient(sentence)).toBe(false)
    expect(isAuthFailure(sentence)).toBe(false)
    expect(sentence).not.toContain('—')
  })
})
