import { afterEach, describe, expect, it, vi } from 'vitest'
import { initialCoachState } from '@shared/live-coach/engine'
import {
  ACTION_NOTICE_MS,
  armActionNotice,
  bindCallClock,
  calendarWrapUpEnd,
  quietFromPolicy,
  requestCueAction,
  resyncedRecordingStart,
  shown,
  type NoticeClock
} from './live-coach-guards'

describe('shown', () => {
  it('changes when a hold starts or a citation appears, so the hairline and the pill repaint', () => {
    const base = initialCoachState()
    const cue = {
      id: 'c1',
      type: 'answer' as const,
      key: 'c1',
      chip: 'From memory',
      say: 'Acme renewed last spring.',
      why: 'From your notes.',
      createdAtMs: 1,
      evidenceT: null,
      priority: 55
    }
    const visible = { ...base, arbiter: { ...base.arbiter, visible: cue } }
    const held = { ...visible, arbiter: { ...visible.arbiter, pausedAtMs: 50 } }
    const cited = {
      ...visible,
      arbiter: { ...visible.arbiter, visible: { ...cue, citation: '[Kickoff, 10 Nov]' } }
    }
    expect(shown(held)).not.toBe(shown(visible))
    expect(shown(cited)).not.toBe(shown(visible))
  })
})

describe('quietFromPolicy', () => {
  it('allows cues only when the policy says allow', () => {
    expect(quietFromPolicy({ coachCue: 'allow' }, false)).toBe(false)
    expect(quietFromPolicy({ coachCue: 'hold' }, false)).toBe(true)
    expect(quietFromPolicy({}, false)).toBe(true)
    expect(quietFromPolicy(null, false)).toBe(true)
    expect(quietFromPolicy(undefined, false)).toBe(true)
    expect(quietFromPolicy({ coachCue: 'allow' }, true)).toBe(true)
  })
})

describe('calendarWrapUpEnd', () => {
  const end = 1_700_000_000_000

  it('keeps the end when this recording is that meeting and started before it', () => {
    expect(calendarWrapUpEnd(end - 60_000, { inProgress: true, plannedEndMs: end })).toBe(end)
    expect(calendarWrapUpEnd(end - 0.4, { inProgress: true, plannedEndMs: end })).toBe(end)
  })

  it('drops another meeting, a late start, and a bad end', () => {
    expect(calendarWrapUpEnd(end - 60_000, { inProgress: false, plannedEndMs: end })).toBeNull()
    expect(calendarWrapUpEnd(end, { inProgress: true, plannedEndMs: end })).toBeNull()
    expect(calendarWrapUpEnd(end + 1, { inProgress: true, plannedEndMs: end })).toBeNull()
    expect(calendarWrapUpEnd(0, { inProgress: true, plannedEndMs: end })).toBeNull()
    expect(calendarWrapUpEnd(Number.NaN, { inProgress: true, plannedEndMs: end })).toBeNull()
    expect(calendarWrapUpEnd(end - 1, { inProgress: true, plannedEndMs: null })).toBeNull()
    expect(calendarWrapUpEnd(end - 1, { inProgress: true })).toBeNull()
    expect(calendarWrapUpEnd(end - 1, { inProgress: true, plannedEndMs: Number.NaN })).toBeNull()
    expect(calendarWrapUpEnd(end - 1, { inProgress: true, plannedEndMs: Number.POSITIVE_INFINITY })).toBeNull()
    expect(calendarWrapUpEnd(0.4, { inProgress: true, plannedEndMs: end })).toBeNull()
    // Truncating the start must not put a start that is already past a fractional end back inside it.
    expect(calendarWrapUpEnd(end + 0.2, { inProgress: true, plannedEndMs: end + 0.1 })).toBeNull()
  })
})

describe('resyncedRecordingStart', () => {
  it('takes a late start only while consent is still open', () => {
    expect(resyncedRecordingStart(0, 50, 'loading')).toBe(50)
    expect(resyncedRecordingStart(10, 50, 'unset')).toBe(50)
    expect(resyncedRecordingStart(50, 50, 'loading')).toBe(50)
    expect(resyncedRecordingStart(10, 0, 'loading')).toBe(10)
    expect(resyncedRecordingStart(10, 50, 'accepted')).toBe(10)
    expect(resyncedRecordingStart(10, 50, 'refused')).toBe(10)
  })
})

describe('action notices', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('clears itself after the hold, and ignores a cue that has already gone', () => {
    vi.useFakeTimers()
    const clock: NoticeClock = { timer: null }
    const set = vi.fn()
    let still = true
    armActionNotice(clock, 'asking', () => still, set)
    expect(set).toHaveBeenCalledWith('asking')
    still = false
    vi.advanceTimersByTime(ACTION_NOTICE_MS)
    expect(set).not.toHaveBeenCalledWith(null)
  })

  it('does not send a second click, and a failed push leaves the failed notice', async () => {
    const clock: NoticeClock = { timer: null }
    const setNotice = vi.fn()
    const setAsking = vi.fn()
    const push = vi.fn(async () => ({ ok: false }))
    const cue = {
      id: 'c1',
      action: {
        connectionId: 'bidstack' as const,
        connectionLabel: 'ClickUp',
        toolName: 'clickup_create_task',
        args: { title: 'send the deck', description: '' },
        preview: 'Add to ClickUp'
      }
    }
    requestCueAction({
      cue,
      asking: false,
      clock,
      still: () => true,
      setAsking,
      setNotice,
      push,
      onSent: vi.fn()
    })
    requestCueAction({
      cue,
      asking: true,
      clock,
      still: () => true,
      setAsking,
      setNotice,
      push,
      onSent: vi.fn()
    })
    expect(push).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(setNotice).toHaveBeenCalledWith('failed')
    expect(setAsking).toHaveBeenLastCalledWith(false)
  })
})

describe('bindCallClock', () => {
  it('stays quiet when the policy read rejects, and drops a late end after the run moves on', async () => {
    let quiet = false
    let end: number | null = 99
    let run = 1
    const readQuiet = bindCallClock({
      live: () => true,
      runId: 1,
      currentRun: () => run,
      recordingStartMs: 1_000,
      readPolicy: async () => {
        throw new Error('nope')
      },
      readEnd: async () => ({ inProgress: true, plannedEndMs: 5_000 }),
      setQuiet: (next) => {
        quiet = next
      },
      setEnd: (next) => {
        end = next
      }
    })
    expect(quiet).toBe(true)
    run = 2
    await Promise.resolve()
    await Promise.resolve()
    expect(quiet).toBe(true)
    expect(end).toBe(99)
    readQuiet()
    await Promise.resolve()
    expect(quiet).toBe(true)
  })

  it('stays quiet and keeps ticking when the policy read throws before it returns a promise', () => {
    let quiet = false
    expect(() =>
      bindCallClock({
        live: () => true,
        runId: 1,
        currentRun: () => 1,
        recordingStartMs: 1_000,
        readPolicy: () => {
          throw new Error('missing')
        },
        readEnd: undefined,
        setQuiet: (next) => {
          quiet = next
        },
        setEnd: () => undefined
      })
    ).not.toThrow()
    expect(quiet).toBe(true)
  })

  it('drops the calendar end and keeps ticking when that read throws immediately', () => {
    let end: number | null = 5
    expect(() =>
      bindCallClock({
        live: () => true,
        runId: 1,
        currentRun: () => 1,
        recordingStartMs: 1_000,
        readPolicy: async () => ({ coachCue: 'allow' }),
        readEnd: () => {
          throw new Error('missing')
        },
        setQuiet: () => undefined,
        setEnd: (next) => {
          end = next
        }
      })
    ).not.toThrow()
    expect(end).toBeNull()
  })

  it('ignores a quiet allow and a calendar end that arrive after the call stops', async () => {
    let quiet = false
    let end: number | null = 4
    let live = true
    let allow: (policy: { coachCue: string }) => void = () => undefined
    let finishEnd: (detail: { inProgress: boolean; plannedEndMs: number }) => void = () => undefined
    bindCallClock({
      live: () => live,
      runId: 1,
      currentRun: () => 1,
      recordingStartMs: 1_000,
      readPolicy: () => new Promise((resolve) => (allow = resolve)),
      readEnd: () => new Promise((resolve) => (finishEnd = resolve)),
      setQuiet: (next) => {
        quiet = next
      },
      setEnd: (next) => {
        end = next
      }
    })
    expect(quiet).toBe(true)
    live = false
    allow({ coachCue: 'allow' })
    finishEnd({ inProgress: true, plannedEndMs: 9_000 })
    await Promise.resolve()
    await Promise.resolve()
    expect(quiet).toBe(true)
    expect(end).toBe(4)
  })

  it('keeps a newer allow when an older quiet read rejects late', async () => {
    let quiet = true
    let rejectFirst: (error: unknown) => void = () => undefined
    let allowSecond: (policy: { coachCue: string }) => void = () => undefined
    let calls = 0
    const readQuiet = bindCallClock({
      live: () => true,
      runId: 1,
      currentRun: () => 1,
      recordingStartMs: 1_000,
      readPolicy: () => {
        calls += 1
        if (calls === 1) return new Promise((_resolve, reject) => (rejectFirst = reject))
        return new Promise((resolve) => (allowSecond = resolve))
      },
      readEnd: undefined,
      setQuiet: (next) => {
        quiet = next
      },
      setEnd: () => undefined
    })
    readQuiet()
    allowSecond({ coachCue: 'allow' })
    await Promise.resolve()
    expect(quiet).toBe(false)
    rejectFirst(new Error('late'))
    await Promise.resolve()
    expect(quiet).toBe(false)
  })

  it('stores the end only for the matching in-progress meeting', async () => {
    let end: number | null = 1
    bindCallClock({
      live: () => true,
      runId: 3,
      currentRun: () => 3,
      recordingStartMs: 1_000,
      readPolicy: async () => ({ coachCue: 'allow' }),
      readEnd: async (key) => {
        expect(key).toBe('1000')
        return { inProgress: false, plannedEndMs: 9_000 }
      },
      setQuiet: () => undefined,
      setEnd: (next) => {
        end = next
      }
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(end).toBeNull()
  })
})
