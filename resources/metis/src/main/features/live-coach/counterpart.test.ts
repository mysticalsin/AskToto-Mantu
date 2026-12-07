import { describe, expect, it, vi } from 'vitest'
import type { CalendarEventWithSensitivity } from '../../calendar'
import { COUNTERPART_REFRESH_MS, createCounterpartSource, EARLY_JOIN_MS, isRestricted } from './counterpart'

const NOW = 1_700_000_000_000
const event = (over: Partial<CalendarEventWithSensitivity> = {}): CalendarEventWithSensitivity => ({
  subject: 'Acme weekly sync',
  startMs: NOW + 8 * 60_000,
  endMs: NOW + 38 * 60_000,
  allDay: false,
  sensitivity: 'normal',
  attendeeOrgs: ['acme'],
  ...over
})

describe('counterpart source', () => {
  it('picks the earliest meeting that has not ended, keyed by its start time', async () => {
    const source = createCounterpartSource({
      events: async () => [
        event({ subject: 'Later', startMs: NOW + 3_600_000, endMs: NOW + 5_400_000 }),
        event({ subject: 'Over', startMs: NOW - 3_600_000, endMs: NOW - 1_800_000 }),
        event()
      ]
    })
    expect(await source.next(NOW)).toEqual({
      meetingKey: String(NOW + 8 * 60_000),
      title: 'Acme weekly sync',
      startMs: NOW + 8 * 60_000,
      endMs: NOW + 38 * 60_000,
      orgs: ['acme'],
      restricted: false
    })
  })

  it('skips all-day events', async () => {
    const source = createCounterpartSource({ events: async () => [event({ allDay: true })] })
    expect(await source.next(NOW)).toBeNull()
  })

  it.each([
    ['private', true],
    ['confidential', true],
    ['normal', false],
    ['personal', false],
    [null, false]
  ])('sensitivity %s is restricted: %s', async (sensitivity, restricted) => {
    expect(isRestricted(sensitivity)).toBe(restricted)
    const source = createCounterpartSource({ events: async () => [event({ sensitivity })] })
    expect((await source.next(NOW))?.restricted).toBe(restricted)
  })

  it('an unreadable calendar is no meeting', async () => {
    expect(await createCounterpartSource({ events: async () => null }).next(NOW)).toBeNull()
  })

  it('reads the calendar at most once in the refresh window', async () => {
    const events = vi.fn(async () => [event()])
    const source = createCounterpartSource({ events })
    await source.next(NOW)
    await source.next(NOW + 60_000)
    expect(events).toHaveBeenCalledTimes(1)
    await source.next(NOW + COUNTERPART_REFRESH_MS)
    expect(events).toHaveBeenCalledTimes(2)
  })

  describe('back-to-back meetings', () => {
    const current = event({ subject: 'Running now', startMs: NOW - 20 * 60_000, endMs: NOW + 10 * 60_000 })
    const following = event({ subject: 'Next up', startMs: NOW + 10 * 60_000, endMs: NOW + 40 * 60_000 })

    it('the next meeting is the first one that has not started, not the one in progress', async () => {
      const source = createCounterpartSource({ events: async () => [current, following] })
      expect((await source.next(NOW))?.title).toBe('Next up')
      expect((await source.next(NOW, { inProgress: true }))?.title).toBe('Next up')
    })

    it('a meeting that starts exactly now is in progress, not next', async () => {
      const starting = event({ subject: 'Starting', startMs: NOW, endMs: NOW + 30 * 60_000 })
      const source = createCounterpartSource({ events: async () => [starting, following] })
      expect((await source.next(NOW))?.title).toBe('Next up')
    })

    it('with nothing else ahead, the timer sees no meeting and an on-demand ask falls back to the current one', async () => {
      const source = createCounterpartSource({ events: async () => [current] })
      expect(await source.next(NOW)).toBeNull()
      expect((await source.next(NOW, { inProgress: true }))?.title).toBe('Running now')
    })
  })

  describe('meetings under way', () => {
    const titles = async (events: CalendarEventWithSensitivity[], at = NOW): Promise<string[]> =>
      (await createCounterpartSource({ events: async () => events }).underWay(at)).map((c) => c.title)

    it('lists the meeting that has started and not ended, and none that are over or far ahead', async () => {
      const running = event({ subject: 'Running', startMs: NOW - 20 * 60_000, endMs: NOW + 10 * 60_000 })
      const over = event({ subject: 'Over', startMs: NOW - 60 * 60_000, endMs: NOW - 30 * 60_000 })
      const later = event({ subject: 'Later', startMs: NOW + 8 * 60_000 })
      expect(await titles([over, running, later])).toEqual(['Running'])
    })

    it('a meeting that ended exactly now is over, so a back-to-back call is not the earlier one', async () => {
      const first = event({ subject: 'First', startMs: NOW - 30 * 60_000, endMs: NOW })
      const second = event({ subject: 'Second', startMs: NOW, endMs: NOW + 30 * 60_000 })
      expect(await titles([first, second])).toEqual(['Second'])
    })

    it('counts a meeting that starts within the early-join window, and not one just outside it', async () => {
      const soon = event({ subject: 'Soon', startMs: NOW + EARLY_JOIN_MS })
      const notYet = event({ subject: 'Not yet', startMs: NOW + EARLY_JOIN_MS + 1 })
      expect(await titles([soon, notYet])).toEqual(['Soon'])
    })

    it('skips all-day events and keeps the restricted flag', async () => {
      const allDay = event({ subject: 'Day', allDay: true, startMs: NOW - 60_000 })
      const secret = event({ subject: 'Secret', startMs: NOW - 60_000, sensitivity: 'confidential' })
      const found = await createCounterpartSource({ events: async () => [allDay, secret] }).underWay(NOW)
      expect(found.map((c) => [c.title, c.restricted])).toEqual([['Secret', true]])
    })

    it('an unreadable calendar is no meeting', async () => {
      expect(await createCounterpartSource({ events: async () => null }).underWay(NOW)).toEqual([])
    })
  })

  it('carries the calendar end so a live call can time its wrap-up', async () => {
    const source = createCounterpartSource({ events: async () => [event()] })
    expect((await source.next(NOW))?.endMs).toBe(NOW + 38 * 60_000)
    const running = event({ subject: 'Running', startMs: NOW - 20 * 60_000, endMs: NOW + 10 * 60_000 })
    const under = await createCounterpartSource({ events: async () => [running] }).underWay(NOW)
    expect(under[0]?.endMs).toBe(NOW + 10 * 60_000)
  })

  it('carries the attendee domains when the calendar has them, and nothing otherwise', async () => {
    const withDomains = createCounterpartSource({
      events: async () => [{ ...event({ subject: 'Acme intro', startMs: NOW + 60_000, endMs: NOW + 120_000 }), attendeeDomains: ['acme.com'] }]
    })
    expect((await withDomains.next(NOW))?.domains).toEqual(['acme.com'])
    expect(await createCounterpartSource({ events: async () => [event({ startMs: NOW + 60_000, endMs: NOW + 120_000 })] }).next(NOW)).not.toHaveProperty('domains')
  })
})
