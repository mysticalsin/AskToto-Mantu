import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withTimeout } from './with-timeout'

describe('withTimeout', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('rejects naming the label after the deadline', async () => {
    const never = new Promise<string>(() => {})
    const p = withTimeout(never, 8000, 'intelligence.getData')
    const assertion = expect(p).rejects.toThrow('intelligence.getData timed out after 8000ms')
    await vi.advanceTimersByTimeAsync(8000)
    await assertion
  })

  it('does not reject before the deadline', async () => {
    const never = new Promise<string>(() => {})
    let settled = false
    withTimeout(never, 8000, 'x').then(() => (settled = true), () => (settled = true))
    await vi.advanceTimersByTimeAsync(7999)
    expect(settled).toBe(false)
  })

  it('passes a fast result through and clears the timer', async () => {
    const result = await withTimeout(Promise.resolve('ok'), 8000, 'x')
    expect(result).toBe('ok')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('passes a fast rejection through and clears the timer', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 8000, 'x')).rejects.toThrow('boom')
    expect(vi.getTimerCount()).toBe(0)
  })
})
