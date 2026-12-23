import { beforeEach, describe, expect, it } from 'vitest'
import { cappedNotice, cappedProvider } from './capped-notice'
import { recordAuthFailure, recordExhausted, recordRateLimited, resetAllProviderHealth } from './provider-health'

const HOUR = 60 * 60 * 1000
const now = new Date(2026, 10, 15, 9, 0).getTime()

beforeEach(() => resetAllProviderHealth())

describe('cappedProvider: a provider known to be capped until a reset', () => {
  it('is the parked row for a usage limit, until its reset', () => {
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 5 * HOUR }, now)
    expect(cappedProvider('codex-cli', now + HOUR)?.until).toBe(now + 5 * HOUR)
    expect(cappedProvider('codex-cli', now + 5 * HOUR + 1)).toBeNull()
  })

  it('covers spent credit too', () => {
    recordExhausted('anthropic', 'quota-exhausted', {}, now)
    expect(cappedProvider('anthropic', now + 1000)?.reason).toBe('quota-exhausted')
  })

  it('does not cover a short rate limit or a rejected key, which stay last-resort candidates', () => {
    recordRateLimited('claude-cli', 60_000, now)
    for (let i = 0; i < 2; i++) recordAuthFailure('openai', 'HTTP 401', now)
    expect(cappedProvider('claude-cli', now + 1000)).toBeNull()
    expect(cappedProvider('openai', now + 1000)).toBeNull()
  })
})

describe('cappedNotice: one sentence naming what the person can do', () => {
  it('names the reset time and the company AI option for a usage limit', () => {
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 5 * HOUR }, now)
    const text = cappedNotice('codex-cli', 'Codex', now + HOUR) ?? ''
    expect(text).toContain('Codex')
    expect(text).toMatch(/resets ~2:00\s*(?:PM|p\.m\.)/i)
    expect(text).toMatch(/wait until then/i)
    expect(text).toMatch(/connect another AI/)
    expect(text).not.toMatch(/Anthropic|API key/)
    expect(text).not.toMatch(/[—–]/)
  })

  it('is null for a healthy provider', () => {
    expect(cappedNotice('codex-cli', 'Codex', now)).toBeNull()
  })

  it('does not re-classify as an exhaustion signal, so it can never move the stored reset', async () => {
    const { classifyExhaustion } = await import('./exhaustion')
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 5 * HOUR }, now)
    expect(classifyExhaustion(cappedNotice('codex-cli', 'Codex', now + HOUR))).toBeNull()
  })
})
