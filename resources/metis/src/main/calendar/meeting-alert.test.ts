import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { createMeetingAlert, meetingAlertBody, type MeetingAlertDeps } from './meeting-alert'

function event(subject: string, startMs: number): CalendarEvent {
  return { subject, start: new Date(startMs).toISOString(), allDay: false, attendees: 0 } as unknown as CalendarEvent
}

function harness(over: Partial<MeetingAlertDeps> = {}) {
  let now = 1_700_000_000_000
  let authed = true
  let gen = 1
  const notify = vi.fn()
  const fetchToday = vi.fn<(tz: string) => Promise<CalendarTodayResult>>()
  const deps: MeetingAlertDeps = {
    now: () => now,
    enabled: () => true,
    requireAuth: () => authed,
    authGeneration: () => gen,
    denyIfLimited: () => false,
    timeZone: () => 'UTC',
    fetchToday,
    notify,
    warn: vi.fn(),
    ...over
  }
  return {
    tick: createMeetingAlert(deps),
    notify,
    fetchToday,
    advance: (ms: number) => {
      now += ms
    },
    at: (ms: number) => now + ms,
    signOut: () => {
      authed = false
      gen += 1
    },
    signIn: () => {
      authed = true
      gen += 1
    }
  }
}

describe('meetingAlertBody (D2-9, D9-5)', () => {
  it('states the real remaining time instead of a fixed minute', () => {
    expect(meetingAlertBody('Sync', 45_000)).toBe('Sync starts in less than a minute')
    expect(meetingAlertBody('Sync', 59_999)).toBe('Sync starts in less than a minute')
  })

  it('says starting now at 5 s or less, including an event that already began', () => {
    expect(meetingAlertBody('Sync', 5_000)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', 0)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', -20_000)).toBe('Sync is starting now')
  })
})

describe('createMeetingAlert', () => {
  it('notifies once for an event inside its 60 s window and carries the body', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
    await h.tick()
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Sync starts in less than a minute')
  })

  it('does nothing when disabled, signed out or rate limited', async () => {
    for (const over of [{ enabled: () => false }, { requireAuth: () => false }, { denyIfLimited: () => true }]) {
      const h = harness(over)
      h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
      await h.tick()
      expect(h.fetchToday).not.toHaveBeenCalled()
      expect(h.notify).not.toHaveBeenCalled()
    }
  })

  it('backs off for five minutes after a consent failure, then tries again', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: false, needsConsent: true })
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 9; i += 1) {
      h.advance(30_000)
      await h.tick()
    }
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(30_001)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it('backs off after a thrown or error result too', async () => {
    const h = harness()
    h.fetchToday.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ok: false, error: 'x' })
    await expect(h.tick()).resolves.toBeUndefined()
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('reuses a warm 30 s cache instead of calling Graph again', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(10_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })
})

describe('createMeetingAlert owner binding (T44)', () => {
  it('drops an agenda that lands after sign-out and announces nothing from it', async () => {
    const h = harness()
    let settle!: (r: CalendarTodayResult) => void
    h.fetchToday.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve
        })
    )
    const pending = h.tick()
    h.signOut()
    settle({ ok: true, events: [event('Quarterly numbers', h.at(45_000))] })
    await pending
    expect(h.notify).not.toHaveBeenCalled()
    h.signIn()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.advance(1_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('does not serve the warm cache once signed out', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(75_000))] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    h.signOut()
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it("a new owner gets a fresh fetch, not the previous owner's 30 s cache", async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(10_000)
    h.signOut()
    h.signIn()
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it("a new owner is not held by the previous owner's back-off", async () => {
    const h = harness()
    h.fetchToday.mockResolvedValueOnce({ ok: false, needsConsent: true }).mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(30_000)
    h.signOut()
    h.signIn()
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it('a new owner starts with a clean edge trigger and dedupe', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    h.signOut()
    h.signIn()
    h.advance(5_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(2)
  })

  it('a fetch that fails after an owner switch does not back off the next owner', async () => {
    const h = harness()
    let fail!: (e: Error) => void
    h.fetchToday.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        })
    )
    const pending = h.tick()
    h.signOut()
    h.signIn()
    fail(new Error('network'))
    await expect(pending).resolves.toBeUndefined()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.advance(1_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })
})
