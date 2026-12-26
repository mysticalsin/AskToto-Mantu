import { describe, expect, it, vi } from 'vitest'
import { inspectFactPreservation, polishWithFactGuard, verifyFactPreservation } from './fact-guarded-polish'

describe('fact-guarded-polish: verifyFactPreservation', () => {
  it('accepts grammatical cleanup when every factual entity is preserved', () => {
    const orig =
      'hi Marie, we closed $1,250 and 500 EUR at 15% on March 12 for Amaris ExCom, see https://mantu.com/q4 or mail tony@amaris.com'
    const polished =
      'Hi Marie, we closed $1,250 and 500 EUR at 15% on March 12 for Amaris ExCom. See https://mantu.com/q4 or mail tony@amaris.com.'
    expect(verifyFactPreservation(orig, polished)).toBe(true)
  })

  it('rejects any mutation to numbers, currencies, percentages, dates, URLs, emails, or proper nouns', () => {
    expect(inspectFactPreservation('Pay 15 dollars today', 'Pay 50 dollars today')).toEqual({
      ok: false,
      reason: 'numbers'
    })
    expect(inspectFactPreservation('Budget is $1,200 now', 'Budget is €1,200 now')).toEqual({
      ok: false,
      reason: 'currencies'
    })
    expect(inspectFactPreservation('Margin rose 12.5% this quarter', 'Margin rose 12% this quarter')).toEqual({
      ok: false,
      reason: 'percentages'
    })
    expect(inspectFactPreservation('Launch on 2026-12-08 sharp', 'Launch on 2026-12-09 sharp')).toEqual({
      ok: false,
      reason: 'dates'
    })
    expect(inspectFactPreservation('See https://mantu.com/a', 'See https://mantu.com/b')).toEqual({
      ok: false,
      reason: 'urls'
    })
    expect(inspectFactPreservation('Email ada@amaris.com now', 'Email eva@amaris.com now')).toEqual({
      ok: false,
      reason: 'emails'
    })
    expect(inspectFactPreservation('Send this to Amaris ExCom', 'Send this to Amarys ExCom')).toEqual({
      ok: false,
      reason: 'proper-nouns'
    })
    expect(inspectFactPreservation('Use MEDDPICC on Q4 deals', 'Use meddpicc on Q4 deals')).toEqual({
      ok: false,
      reason: 'proper-nouns'
    })
  })
})

describe('fact-guarded-polish: polishWithFactGuard', () => {
  it('runs only when enabled and surface is polished', async () => {
    const invoke = vi.fn(async () => 'Polished output.')
    expect(await polishWithFactGuard('hello world', 'clean', invoke, 500)).toBe('hello world')
    expect(await polishWithFactGuard('hello world', 'verbatim', invoke, 500)).toBe('hello world')
    expect(await polishWithFactGuard('hello world', 'polished', invoke, 500, { enabled: false })).toBe('hello world')
    expect(invoke).not.toHaveBeenCalled()

    const out = await polishWithFactGuard('we ship on March 12 for Amaris', 'polished', async () => {
      return 'We ship on March 12 for Amaris.'
    })
    expect(out).toBe('We ship on March 12 for Amaris.')
  })

  it('falls back deterministically on fact drift, LLM throw, or timeout', async () => {
    const input = 'Invoice Amaris $4,500 on 2026-12-08'
    // Fact drift
    const drifted = await polishWithFactGuard(input, 'polished', async () => 'Invoice Amaris $4,800 on 2026-12-08.')
    expect(drifted).toBe(input)

    // Error
    const errored = await polishWithFactGuard(input, 'polished', async () => {
      throw new Error('offline')
    })
    expect(errored).toBe(input)

    // Timeout
    vi.useFakeTimers()
    try {
      const slow = polishWithFactGuard(
        input,
        'polished',
        () =>
          new Promise<string>((resolve) => setTimeout(() => resolve('Invoice Amaris $4,500 on 2026-12-08.'), 5_000)),
        250
      )
      await vi.advanceTimersByTimeAsync(250)
      expect(await slow).toBe(input)
    } finally {
      vi.useRealTimers()
    }
  })

  it('strips assistant preambles before applying the fact guard', async () => {
    const input = 'Send the Q4 summary to Marie'
    const out = await polishWithFactGuard(
      input,
      'polished',
      async () => 'Here is the polished text: Send the Q4 summary to Marie.'
    )
    expect(out).toBe('Send the Q4 summary to Marie.')
  })
})
