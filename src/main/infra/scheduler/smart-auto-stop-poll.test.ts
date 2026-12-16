import { afterEach, describe, expect, it, vi } from 'vitest'
import { startSmartAutoStopPoll } from './smart-auto-stop-poll'

describe('smart-auto-stop-poll scheduler', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('arms only while enabled and listening, disarms when idle or disabled, and stops cleanly', async () => {
    vi.useFakeTimers()
    let enabled = true
    let listening = false
    const poll = vi.fn()

    const handle = startSmartAutoStopPoll({
      intervalMs: 5_000,
      isEnabled: () => enabled,
      isListening: () => listening,
      poll
    })

    // Idle at boot: stays disarmed
    expect(handle.isArmed()).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(poll).not.toHaveBeenCalled()

    // Listening starts: arms and polls on cadence
    listening = true
    handle.sync()
    expect(handle.isArmed()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(poll).toHaveBeenCalledTimes(2)

    // Disabling Smart Auto-Stop disarms immediately even while listening
    enabled = false
    handle.sync()
    expect(handle.isArmed()).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(poll).toHaveBeenCalledTimes(2)

    // Re-enabling while listening re-arms
    enabled = true
    handle.wake()
    expect(handle.isArmed()).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(poll).toHaveBeenCalledTimes(3)

    // Listening ends: disarms
    listening = false
    handle.sync()
    expect(handle.isArmed()).toBe(false)

    // Permanent stop prevents re-arming
    listening = true
    handle.stop()
    handle.wake()
    expect(handle.isArmed()).toBe(false)
  })
})
