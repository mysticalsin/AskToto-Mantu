import { afterEach, describe, expect, it, vi } from 'vitest'
import { startMeetingDetectPoll } from './meeting-detect-poll'

describe('meeting-detect-poll scheduler', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('polls on cadence when enabled and idle, pauses when listening or disabled, and stops cleanly', async () => {
    vi.useFakeTimers()
    let enabled = true
    let listening = false
    const poll = vi.fn()

    const handle = startMeetingDetectPoll({
      intervalMs: 5_000,
      isEnabled: () => enabled,
      isListening: () => listening,
      poll
    })

    expect(handle.isArmed()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(poll).toHaveBeenCalledTimes(2)

    // Listening starts: poll disarms cleanly
    listening = true
    handle.sync()
    expect(handle.isArmed()).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(poll).toHaveBeenCalledTimes(2)

    // Listening ends: wake() re-arms
    listening = false
    handle.wake()
    expect(handle.isArmed()).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(poll).toHaveBeenCalledTimes(3)

    // Disabled disarms
    enabled = false
    handle.sync()
    expect(handle.isArmed()).toBe(false)

    // Permanent stop prevents re-arming
    enabled = true
    handle.stop()
    handle.wake()
    expect(handle.isArmed()).toBe(false)
  })
})
