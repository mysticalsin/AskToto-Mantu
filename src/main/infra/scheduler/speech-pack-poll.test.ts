import { afterEach, describe, expect, it, vi } from 'vitest'
import { startSpeechPackPoll } from './speech-pack-poll'

afterEach(() => {
  vi.useRealTimers()
})

describe('startSpeechPackPoll', () => {
  it('arms no timer and never ticks while idle', async () => {
    vi.useFakeTimers()
    const refresh = vi.fn()
    const poll = startSpeechPackPoll(refresh, () => false)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).not.toHaveBeenCalled()
    poll.stop()
  })

  it('ticks every second while busy and stops itself once nothing is left to watch', async () => {
    vi.useFakeTimers()
    let busy = true
    const refresh = vi.fn()
    const poll = startSpeechPackPoll(refresh, () => busy)
    await vi.advanceTimersByTimeAsync(2000)
    expect(refresh).toHaveBeenCalledTimes(2)

    busy = false
    await vi.advanceTimersByTimeAsync(1000) // the last tick runs, sees idle and disarms
    expect(refresh).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    poll.stop()
  })

  it('wake() restarts the poll only when something is running', async () => {
    vi.useFakeTimers()
    let busy = false
    const refresh = vi.fn()
    const poll = startSpeechPackPoll(refresh, () => busy)
    poll.wake()
    expect(vi.getTimerCount()).toBe(0)

    busy = true
    poll.wake()
    poll.wake() // a second wake must not stack a second timer
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).toHaveBeenCalledTimes(1)
    poll.stop()
  })

  it('stop() cancels the timer for good, even if wake() is called later', async () => {
    vi.useFakeTimers()
    const refresh = vi.fn()
    const poll = startSpeechPackPoll(refresh, () => true)
    expect(vi.getTimerCount()).toBe(1)
    poll.stop()
    expect(vi.getTimerCount()).toBe(0)
    poll.wake()
    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).not.toHaveBeenCalled()
  })
})
