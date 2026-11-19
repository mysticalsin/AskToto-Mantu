import { describe, expect, it, vi } from 'vitest'
import type { CalendarEventWithSensitivity } from '../../calendar'
import { COUNTERPART_REFRESH_MS, createCounterpartSource, isRestricted } from './counterpart'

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
})
