import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiRowStatus } from '../components/OnboardingExperience'
import {
  aiProbeMsLeft,
  beginAiProbeBudget,
  endAiProbeBudget,
  raceWithBudget,
  settleAiRowStatus
} from './onboarding-setup-rows'

describe('bounded Métis AI probe', () => {
  afterEach(() => {
    if (typeof endAiProbeBudget === 'function') endAiProbeBudget()
    vi.useRealTimers()
  })

  it('resolves a hung probe to null when the budget elapses, and drops the timer', async () => {
    vi.useFakeTimers()
    const raced = raceWithBudget(new Promise<string>(() => undefined), 8_000)
    await vi.advanceTimersByTimeAsync(7_999)
    let settled = false
    void raced.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(raced).resolves.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns a fast probe and does not leave its timer armed', async () => {
    vi.useFakeTimers()
    await expect(raceWithBudget(Promise.resolve({ ok: true }), 8_000)).resolves.toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('turns a rejected probe into null instead of hanging the row', async () => {
    vi.useFakeTimers()
    const rejected = Promise.reject(new Error('probe down'))
    void rejected.catch(() => undefined)
    await expect(raceWithBudget(rejected, 8_000)).resolves.toBeNull()
  })

  it('stops the settings grace once the 8s probe clock has expired', async () => {
    vi.useFakeTimers()
    beginAiProbeBudget()
    await vi.advanceTimersByTimeAsync(8_000)
    const started = Date.now()
    const out = await settleAiRowStatus(() => null, aiRowStatus)
    expect(Date.now() - started).toBe(0)
    expect(out.state).toBe('action')
    expect(out.detail).toMatch(/not available/i)
    expect(aiProbeMsLeft()).toBe(0)
  })

  it('still waits out a short settings grace when the probe clock has time left', async () => {
    vi.useFakeTimers()
    beginAiProbeBudget()
    let reads = 0
    const pending = settleAiRowStatus(() => {
      reads += 1
      return reads > 4 ? { providerReady: false, provider: 'cloudflare' as const } : null
    }, aiRowStatus)
    await vi.advanceTimersByTimeAsync(2_000)
    const out = await pending
    expect(out).toEqual({ state: 'action', detail: 'not configured yet' })
    expect(reads).toBeGreaterThan(4)
  })

  it('treats a spent or negative budget as already elapsed and drops the timer', async () => {
    vi.useFakeTimers()
    const spent = raceWithBudget(new Promise<string>(() => undefined), 0)
    await vi.advanceTimersByTimeAsync(0)
    await expect(spent).resolves.toBeNull()
    const negative = raceWithBudget(new Promise<string>(() => undefined), -5)
    await vi.advanceTimersByTimeAsync(0)
    await expect(negative).resolves.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a second begin replaces an expired clock instead of stacking it', async () => {
    vi.useFakeTimers()
    beginAiProbeBudget()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(aiProbeMsLeft()).toBe(0)
    beginAiProbeBudget()
    expect(aiProbeMsLeft()).toBe(8_000)
  })

  it('returns a full 8s budget after 6s already elapsed on the previous clock', async () => {
    vi.useFakeTimers()
    beginAiProbeBudget()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(aiProbeMsLeft()).toBe(2_000)
    const budget = beginAiProbeBudget()
    expect(budget).toBe(8_000)
    expect(aiProbeMsLeft()).toBe(8_000)
    const raced = raceWithBudget(
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('kept'), 7_999)
      }),
      budget
    )
    await vi.advanceTimersByTimeAsync(7_999)
    await expect(raced).resolves.toBe('kept')
    expect(vi.getTimerCount()).toBe(0)
  })
})
