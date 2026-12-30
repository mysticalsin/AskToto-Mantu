import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../test-helpers/hook-runtime'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { UpcomingSection } from './UpcomingSection'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const NOW = new Date(2026, 10, 19, 15, 0)

/** Today, in the form Microsoft gives it: the local time without a zone. */
const event = (subject: string, start: string, end: string, allDay = false): CalendarEvent => ({
  subject,
  start: `2026-11-19T${start}:00.0000000`,
  end: `2026-11-19T${end}:00.0000000`,
  allDay,
  online: false,
  attendees: 0
})

/** The open list. It answers with what it shows, one entry per row. */
async function open(events: CalendarEvent[]): Promise<() => Promise<string[]>> {
  const result: CalendarTodayResult = { ok: true, events }
  vi.stubGlobal('window', { toto: { getSettings: async () => ({}), calendarToday: async () => result } })
  const m = mountComponent(UpcomingSection, {})
  await m.settle()
  return async () => {
    await m.settle()
    const shown = m.all().flatMap((el) => (el.props.ev ? [(el.props.ev as CalendarEvent).subject] : []))
    if (!shown.length) expect(m.text()).toContain('No upcoming events today.')
    return shown
  }
}
const rows = async (events: CalendarEvent[]): Promise<string[]> => (await open(events))()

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
    expect(await rows(day)).toEqual(['Running now', 'Fabrikam check in'])
  })

  it('gives a whole-day event no place that a meeting needs', async () => {
    const wholeDay = event('Company day', '00:00', '00:00', true)
    const meetings = [event('One', '15:30', '16:00'), event('Two', '16:00', '16:30'), event('Three', '17:00', '17:30')]
    expect(await rows([wholeDay, ...meetings])).toEqual(['One', 'Two', 'Three'])
    expect(await rows([wholeDay, meetings[0]])).toEqual(['One', 'Company day'])
  })

  it('lets a meeting go when it ends while History stays open', async () => {
    const shown = await open([event('Running now', '14:30', '15:30'), event('Fabrikam check in', '16:00', '16:30')])
    expect(await shown()).toEqual(['Running now', 'Fabrikam check in'])
    vi.advanceTimersByTime(31 * 60_000)
    expect(await shown()).toEqual(['Fabrikam check in'])
  })

  it('shows the new day after midnight while History stays open', async () => {
    const shown = await open([event('Company day', '00:00', '00:00', true)])
    expect(await shown()).toEqual(['Company day'])
    const tomorrow = {
      ...event('Kick-off', '09:00', '10:00'),
      start: '2026-11-20T09:00:00',
      end: '2026-11-20T10:00:00'
    }
    vi.stubGlobal('window', {
      toto: { getSettings: async () => ({}), calendarToday: async () => ({ ok: true, events: [tomorrow] }) }
    })
    vi.advanceTimersByTime(8 * 60 * 60_000)
    expect(await shown()).toEqual(['Company day'])
    vi.advanceTimersByTime(61 * 60_000)
    expect(await shown()).toEqual(['Kick-off'])
  })

  it('says so when the day is over', async () => {
    expect(await rows([event('Stand-up', '09:00', '09:15')])).toEqual([])
  })
})
