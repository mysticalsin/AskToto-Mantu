import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ProviderId } from './providers'
import {
  COMPANY_AI_OFFLINE,
  companyAiAllowanceUsed,
  companyFailureSkips,
  operatorAskFailureCopy
} from './company-ai-copy'

// 2026-11-19 00:00 UTC is 7:00 PM on 2026-11-18 in Toronto (UTC-5): the time is local, not UTC.
const RESET_AT = Date.UTC(2026, 10, 19, 0, 0, 0)
const LOCAL_TIME = /7:00\sPM/

describe('company AI copy', () => {
  const savedTz = process.env.TZ
  beforeAll(() => {
    process.env.TZ = 'America/Toronto'
  })
  afterAll(() => {
    if (savedTz === undefined) delete process.env.TZ
    else process.env.TZ = savedTz
  })

  it('uses the exact offline sentence', () => {
    expect(COMPANY_AI_OFFLINE).toBe(
      'Company AI is offline. Your transcript and notes are saved; try again when you are back online.'
    )
  })

  it('names the local reset time when the allowance is used', () => {
    const copy = companyAiAllowanceUsed(RESET_AT)
    expect(copy).toMatch(/^Today's company AI allowance is used\. It resets at /)
    expect(copy).toMatch(LOCAL_TIME)
    expect(copy).not.toMatch(/12:00/)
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
      const copy = operatorAskFailureCopy({
        status: 429,
        body: { error: 'meter_exhausted', meter: { resetAt: RESET_AT } }
      })
      expect(copy).toMatch(/^Today's company AI allowance is used\. It resets at /)
      expect(copy).toMatch(LOCAL_TIME)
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

    it('treats a gateway status with a body that is not an Operator error reply as offline', () => {
      expect(operatorAskFailureCopy({ status: 503, body: {} })).toBe(COMPANY_AI_OFFLINE)
      expect(operatorAskFailureCopy({ status: 502, body: { error: 7 } })).toBe(COMPANY_AI_OFFLINE)
      expect(operatorAskFailureCopy({ status: 504, body: null })).toBe(COMPANY_AI_OFFLINE)
    })

    it('keeps the message of an Operator 502 provider-refused reply: the admin must fix it, not the network', () => {
      expect(
        operatorAskFailureCopy({
          status: 502,
          body: { ok: false, error: 'Provider refused (upstream 401: invalid key)' }
        })
      ).toBeNull()
    })

    it('keeps the message of an Operator 503 "cannot issue a use" reply', () => {
      expect(
        operatorAskFailureCopy({ status: 503, body: { ok: false, error: 'Operator cannot issue a use' } })
      ).toBeNull()
    })

    it('leaves every other failure to its existing sentence', () => {
      expect(operatorAskFailureCopy({ status: 429, body: { error: 'rate_limited' } })).toBeNull()
      expect(operatorAskFailureCopy({ status: 429, body: null })).toBeNull()
      expect(operatorAskFailureCopy({ status: 403 })).toBeNull()
      expect(operatorAskFailureCopy({ status: 401, body: { error: 'seat_not_approved' } })).toBeNull()
      expect(operatorAskFailureCopy({ status: 500 })).toBeNull()
    })
  })

  describe('companyFailureSkips', () => {
    const none = (_p: ProviderId): string => ''
    const funded = ['cloudflare', 'openai']

    it('skips every Operator-funded provider after the offline sentence', () => {
      expect(companyFailureSkips(COMPANY_AI_OFFLINE, funded, none)).toEqual(['cloudflare', 'openai'])
    })

    it('skips every Operator-funded provider after the allowance sentence, with or without a time', () => {
      expect(companyFailureSkips(companyAiAllowanceUsed(RESET_AT), funded, none)).toEqual(['cloudflare', 'openai'])
      expect(companyFailureSkips(companyAiAllowanceUsed(null), funded, none)).toEqual(['cloudflare', 'openai'])
    })

    it('leaves a provider the seat holds its own key for, so a personal backup can still take over', () => {
      const ownKey = (p: ProviderId): string => (p === 'openai' ? 'sk-synthetic' : '')
      expect(companyFailureSkips(COMPANY_AI_OFFLINE, funded, ownKey)).toEqual(['cloudflare'])
    })

    it('ignores ids that are not providers', () => {
      expect(companyFailureSkips(COMPANY_AI_OFFLINE, ['cloudflare', 'not-a-provider'], none)).toEqual(['cloudflare'])
    })

    it('skips nothing for any other failure', () => {
      expect(companyFailureSkips('seat_not_approved', funded, none)).toEqual([])
      expect(companyFailureSkips('Connection issue', funded, none)).toEqual([])
    })
  })
})
