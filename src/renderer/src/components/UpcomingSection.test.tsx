import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../test-helpers/hook-runtime'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { SIGN_IN_TO_ENABLE } from '@shared/sso-onboarding'
import { SIGN_IN_INDEX_COPY } from '../lib/intelligence-update'
import { UpcomingSection } from './UpcomingSection'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const NOW = new Date(2026, 10, 19, 15, 0)
const HOUR = 60 * 60_000

/** An event in the form Microsoft gives it: the local time without a zone. */
const event = (subject: string, start: string, end: string, allDay = false, day = '2026-11-19'): CalendarEvent => ({
  subject,
  start: `${day}T${start}:00.0000000`,
  end: `${day}T${end}:00.0000000`,
  allDay,
  online: false,
  attendees: 0
})
const holds = (...events: CalendarEvent[]): CalendarTodayResult => ({ ok: true, events })
const UNREACHABLE: CalendarTodayResult = { ok: false, error: 'Calendar unavailable, try again.' }

/** The open list. The calendar gives these answers one after the other, and then the last one again. */
async function open(...answers: CalendarTodayResult[]) {
  let asked = 0
  const calendarToday = async (): Promise<CalendarTodayResult> => answers[Math.min(asked++, answers.length - 1)]
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const shell = Object.assign(new EventTarget(), { toto: { getSettings: async () => ({}), calendarToday } })
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', shell)
  const m = mountComponent(UpcomingSection, {})
  await m.settle()
  return {
    asked: () => asked,
    backOnline: () => shell.dispatchEvent(new Event('online')),
    toFront: () => shell.dispatchEvent(new Event('focus')),
    look: (visibilityState: 'visible' | 'hidden') => {
      page.visibilityState = visibilityState
      page.dispatchEvent(new Event('visibilitychange'))
    },
    canRefresh: () => m.all().some((el) => el.props['aria-label'] === 'Refresh calendar'),
    text: async (): Promise<string> => {
      await m.settle()
      return m.text()
    },
    /** One entry per row. */
    rows: async (): Promise<string[]> => {
      await m.settle()
      const shown = m.all().flatMap((el) => (el.props.ev ? [(el.props.ev as CalendarEvent).subject] : []))
      if (!shown.length) expect(m.text()).toContain('No upcoming events today.')
      return shown
    }
  }
}
const rows = async (...events: CalendarEvent[]): Promise<string[]> => (await open(holds(...events))).rows()

describe('Upcoming in History', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows what is still to come, not the first events of the day', async () => {
    const day = [
      event('Stand-up', '09:00', '09:15'),
      event('Northwind review', '10:00', '11:00'),
      event('Lunch', '12:00', '13:00'),
      event('Running now', '14:30', '15:30'),
      event('Fabrikam check in', '16:00', '16:30')
    ]
    expect(await rows(...day)).toEqual(['Running now', 'Fabrikam check in'])
  })

  it('gives a whole-day event no place that a meeting needs', async () => {
    const wholeDay = event('Company day', '00:00', '00:00', true)
    const meetings = [event('One', '15:30', '16:00'), event('Two', '16:00', '16:30'), event('Three', '17:00', '17:30')]
    expect(await rows(wholeDay, ...meetings)).toEqual(['One', 'Two', 'Three'])
    expect(await rows(wholeDay, meetings[0])).toEqual(['One', 'Company day'])
  })

  it('lets a meeting go when it ends while History stays open', async () => {
    const list = await open(holds(event('Running now', '14:30', '15:30'), event('Fabrikam check in', '16:00', '16:30')))
    expect(await list.rows()).toEqual(['Running now', 'Fabrikam check in'])
    vi.advanceTimersByTime(HOUR / 2 + 60_000)
    expect(await list.rows()).toEqual(['Fabrikam check in'])
    expect(list.asked()).toBe(1)
  })

  it('reads the new day after midnight while History stays open, until the calendar answers', async () => {
    const tomorrow = holds(event('Kick-off', '09:00', '10:00', false, '2026-11-20'))
    const list = await open(holds(event('Company day', '00:00', '00:00', true)), UNREACHABLE, tomorrow)
    vi.advanceTimersByTime(8 * HOUR)
    expect(await list.rows()).toEqual(['Company day'])
    expect(list.asked()).toBe(1)
    vi.advanceTimersByTime(HOUR)
    expect(await list.text()).toContain('Calendar unavailable')
    vi.advanceTimersByTime(30_000)
    expect(await list.rows()).toEqual(['Kick-off'])
    vi.advanceTimersByTime(HOUR)
    expect(await list.rows()).toEqual(['Kick-off'])
    expect(list.asked()).toBe(3)
  })

  it('does not go on asking after midnight when the calendar is not connected any more', async () => {
    const list = await open(holds(event('Company day', '00:00', '00:00', true)), { ok: false, needsConsent: true })
    vi.advanceTimersByTime(9 * HOUR)
    expect(await list.text()).toContain('Connect your calendar')
    vi.advanceTimersByTime(HOUR)
    expect(await list.text()).toContain('Connect your calendar')
    expect(list.asked()).toBe(2)
  })

  it('asks to connect only a calendar that is not connected', async () => {
    const away = await open(UNREACHABLE)
    expect(await away.text()).toContain('Calendar unavailable')
    expect(await away.text()).not.toContain('Connect your calendar')
    expect(away.canRefresh()).toBe(true)
    expect(await (await open({ ok: false, needsConsent: true })).text()).toContain('Connect your calendar')
    const signedOut = await open({ ok: false, error: SIGN_IN_INDEX_COPY })
    expect(await signedOut.text()).toContain('Connect your calendar')
    const without = await open({ ok: false, error: SIGN_IN_TO_ENABLE })
    expect(await without.text()).toContain(SIGN_IN_TO_ENABLE)
    expect(without.canRefresh()).toBe(false)
  })

  it('looks again when the computer is back online or the page is looked at again', async () => {
    const day = holds(event('Fabrikam check in', '16:00', '16:30'))
    const online = await open(UNREACHABLE, day)
    online.backOnline()
    expect(await online.rows()).toEqual(['Fabrikam check in'])
    // An answered list is not asked again.
    online.backOnline()
    online.look('visible')
    expect(online.asked()).toBe(2)

    const seen = await open(UNREACHABLE, day)
    seen.look('hidden')
    seen.backOnline()
    expect(seen.asked()).toBe(1)
    seen.look('visible')
    expect(await seen.rows()).toEqual(['Fabrikam check in'])
  })

  // The overlay stays "visible" behind another app, so no visibility change arrives when the person comes back.
  it('looks again when its window comes back to the front, once', async () => {
    const list = await open(UNREACHABLE, holds(event('Fabrikam check in', '16:00', '16:30')))
    list.toFront()
    list.look('visible')
    expect(await list.rows()).toEqual(['Fabrikam check in'])
    list.toFront()
    expect(list.asked()).toBe(2)
  })

  it('says so when the day is over', async () => {
    expect(await rows(event('Stand-up', '09:00', '09:15'))).toEqual([])
  })
})
