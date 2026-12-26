import { afterEach, describe, expect, it, vi } from 'vitest'
import { settleWithin } from './settle-within'

afterEach(() => {
  vi.useRealTimers()
})

describe('settleWithin', () => {
  it('returns the value when the work settles first', async () => {
    await expect(settleWithin(Promise.resolve('ok'), 50, 'too late')).resolves.toBe('ok')
  })

  it('rejects with the work error when that settles before the deadline', async () => {
    await expect(settleWithin(Promise.reject(new Error('load failed')), 50, 'too late')).rejects.toThrow('load failed')
  })

  it('rejects with the deadline message when the work never settles', async () => {
    vi.useFakeTimers()
    const pending = settleWithin(new Promise<string>(() => undefined), 20, 'Recap PDF did not load.')
    const assertion = expect(pending).rejects.toThrow('Recap PDF did not load.')
    await vi.advanceTimersByTimeAsync(20)
    await assertion
  })

  it('observes a rejection that arrives after the deadline', async () => {
    vi.useFakeTimers()
    const reasons: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      reasons.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    let rejectWork: (error: Error) => void = () => undefined
    const work = new Promise<string>((_, reject) => {
      rejectWork = reject
    })
    const pending = settleWithin(work, 20, 'deadline')
    const assertion = expect(pending).rejects.toThrow('deadline')
    await vi.advanceTimersByTimeAsync(20)
    await assertion
    rejectWork(new Error('late load failure'))
    await vi.advanceTimersByTimeAsync(0)
    process.off('unhandledRejection', onUnhandled)
    expect(reasons).toEqual([])
  })
})
