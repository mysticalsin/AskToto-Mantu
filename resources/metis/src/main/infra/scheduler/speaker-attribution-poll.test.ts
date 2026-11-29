import { afterEach, describe, expect, it, vi } from 'vitest'
import { startSpeakerAttributionPoll } from './speaker-attribution-poll'

afterEach(() => {
  vi.useRealTimers()
})

describe('speaker attribution poll', () => {
  it('ticks on the interval and stops when asked', () => {
    vi.useFakeTimers()
    const ticks: number[] = []
    const stop = startSpeakerAttributionPoll(() => {
      ticks.push(1)
    }, 1_000)
    vi.advanceTimersByTime(2_500)
    expect(ticks).toEqual([1, 1])
    stop()
    vi.advanceTimersByTime(2_000)
    expect(ticks).toEqual([1, 1])
  })

  it('reads the delay after each tick and treats a bad delay as one second', () => {
    vi.useFakeTimers()
    const ticks: number[] = []
    let ms = 1_000
    const stop = startSpeakerAttributionPoll(() => {
      ticks.push(ms)
      ms = ticks.length === 1 ? 5_000 : 15_000
    }, () => ms)
    vi.advanceTimersByTime(1_000)
    expect(ticks).toEqual([1_000])
    vi.advanceTimersByTime(4_999)
    expect(ticks).toEqual([1_000])
    vi.advanceTimersByTime(1)
    expect(ticks).toEqual([1_000, 5_000])
    stop()
  })

  it('does not spin when the delay is zero or throws', () => {
    vi.useFakeTimers()
    const ticks: number[] = []
    let blow = true
    const stop = startSpeakerAttributionPoll(() => {
      ticks.push(1)
    }, () => {
      if (blow) {
        blow = false
        throw new Error('delay failed')
      }
      return 0
    })
    vi.advanceTimersByTime(2_500)
    expect(ticks).toEqual([1, 1])
    stop()
    vi.advanceTimersByTime(5_000)
    expect(ticks).toEqual([1, 1])
  })

  it('waits for an async tick before arming the next one', async () => {
    vi.useFakeTimers()
    let release: () => void = () => undefined
    const ticks: number[] = []
    const stop = startSpeakerAttributionPoll(() => {
      ticks.push(ticks.length + 1)
      return new Promise<void>((resolve) => {
        release = resolve
      })
    }, () => (ticks.length === 1 ? 5_000 : 1_000))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ticks).toEqual([1])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ticks).toEqual([1])
    release()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(ticks).toEqual([1])
    await vi.advanceTimersByTimeAsync(1)
    expect(ticks).toEqual([1, 2])
    stop()
  })

  it('does not arm again after stop while a tick is still running', async () => {
    vi.useFakeTimers()
    let release: () => void = () => undefined
    let ticks = 0
    const stop = startSpeakerAttributionPoll(() => {
      ticks += 1
      return new Promise<void>((resolve) => {
        release = resolve
      })
    }, 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ticks).toBe(1)
    stop()
    release()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ticks).toBe(1)
  })
})
