import { describe, expect, it, vi } from 'vitest'
import { COACH_BRIEF_LEAD_MS, COACH_BRIEF_TICK_MS, startCoachBriefSchedule } from './coach-brief-schedule'

const START = 1_700_000_000_000

function fake(options: { meetingStartMs: number | null; enabled?: boolean }) {
  const clock = { now: START }
  let tick: (() => void) | null = null
  const cleared = vi.fn()
  const onDue = vi.fn()
  const next = vi.fn(async () =>
    options.meetingStartMs === null
      ? null
      : { meetingKey: String(options.meetingStartMs), startMs: options.meetingStartMs }
  )
  const stop = startCoachBriefSchedule({
    enabled: () => options.enabled ?? true,
    next,
    onDue,
    now: () => clock.now,
    setIntervalFn: ((handler: () => void) => {
      tick = handler
      return { unref() {} } as unknown as ReturnType<typeof setInterval>
    }) as never,
    clearIntervalFn: cleared
  })
  /** Advances the fake clock by one tick period and lets the async tick finish. */
  const advance = async (ms = COACH_BRIEF_TICK_MS): Promise<void> => {
    clock.now += ms
    tick?.()
    for (let n = 0; n < 5; n++) await Promise.resolve()
  }
  return { advance, onDue, next, stop, cleared }
}

describe('pre-call brief schedule', () => {
  it('fires once at T-5 and never again for the same meeting', async () => {
    const meetingStartMs = START + 7 * 60_000
    const { advance, onDue } = fake({ meetingStartMs })
    await advance() // T-6
    expect(onDue).not.toHaveBeenCalled()
    await advance() // T-5
    expect(onDue).toHaveBeenCalledTimes(1)
    expect(onDue).toHaveBeenCalledWith(String(meetingStartMs))
    for (let minute = 0; minute < 4; minute++) await advance()
    expect(onDue).toHaveBeenCalledTimes(1)
    expect(COACH_BRIEF_LEAD_MS).toBe(5 * 60_000)
  })

  it('does not fire for a meeting that already started', async () => {
    const { advance, onDue } = fake({ meetingStartMs: START - 1 })
    await advance()
    expect(onDue).not.toHaveBeenCalled()
  })

  it('does not fire when the meeting is more than five minutes away', async () => {
    const { advance, onDue } = fake({ meetingStartMs: START + COACH_BRIEF_LEAD_MS + 5 * COACH_BRIEF_TICK_MS })
    await advance()
    expect(onDue).not.toHaveBeenCalled()
  })

  it('does not remember a meeting the reminder skipped, so a later yes still fires once', async () => {
    const clock = { now: START }
    let tick: (() => void) | null = null
    const onDue = vi.fn()
    let allow = false
    startCoachBriefSchedule({
      enabled: () => true,
      next: async () => ({ meetingKey: 'meet-1', startMs: START + 4 * 60_000, external: false }),
      remind: () => allow,
      onDue,
      now: () => clock.now,
      setIntervalFn: ((handler: () => void) => {
        tick = handler
        return { unref() {} } as unknown as ReturnType<typeof setInterval>
      }) as never,
      clearIntervalFn: () => undefined
    })
    clock.now += COACH_BRIEF_TICK_MS
    tick?.()
    for (let n = 0; n < 5; n++) await Promise.resolve()
    expect(onDue).not.toHaveBeenCalled()
    allow = true
    clock.now += COACH_BRIEF_TICK_MS
    tick?.()
    for (let n = 0; n < 5; n++) await Promise.resolve()
    expect(onDue).toHaveBeenCalledTimes(1)
    expect(onDue).toHaveBeenCalledWith('meet-1')
  })

  it('asks nothing while coaching is off', async () => {
    const { advance, onDue, next } = fake({ meetingStartMs: START + 5 * 60_000, enabled: false })
    await advance()
    expect(next).not.toHaveBeenCalled()
    expect(onDue).not.toHaveBeenCalled()
  })

  it('keeps ticking after a failing run, and the disposer clears the timer once', async () => {
    const { advance, onDue, stop, cleared } = fake({ meetingStartMs: START + 5 * 60_000 })
    onDue.mockRejectedValueOnce(new Error('boom'))
    await advance()
    expect(onDue).toHaveBeenCalledTimes(1)
    stop()
    stop()
    expect(cleared).toHaveBeenCalledTimes(1)
  })
})
