import { describe, expect, it, vi } from 'vitest'
import { EVENT_LEAD_MS, MAX_SUGGESTIONS, suggestAttendees, type CalendarEventSpan } from './attendee-suggestions'
import { createGraphAttendeeEvents } from './graph-attendee-events'

const AT = Date.parse('2026-11-02T15:00:00Z')
const event = (names: Array<string | { name?: string; address?: string }>, over: Partial<CalendarEventSpan> = {}) => ({
  start: AT - 60_000,
  end: AT + 3_600_000,
  attendees: names.map((n) => (typeof n === 'string' ? { name: n } : n)),
  ...over
})
const operator = { name: 'Tony Operator', email: 'tony@example.com' }

describe('attendee suggestions', () => {
  it('returns the attendees of the one running event, without the operator', async () => {
    const result = await suggestAttendees(
      {
        eventsAt: async () => [
          event(['Jane Doe', 'Tony Operator', { name: 'T. O.', address: 'TONY@example.com' }, 'Alex Test'])
        ],
        operator: () => operator
      },
      AT
    )
    expect(result).toEqual({ source: 'calendar', names: ['Jane Doe', 'Alex Test'] })
  })

  it('answers none for two overlapping events', async () => {
    const result = await suggestAttendees(
      { eventsAt: async () => [event(['Jane Doe']), event(['Alex Test'])], operator: () => operator },
      AT
    )
    expect(result).toEqual({ source: 'none', names: [] })
  })

  it('answers none when no event was running, or the calendar is unreadable, without throwing', async () => {
    const none = { source: 'none', names: [] }
    expect(await suggestAttendees({ eventsAt: async () => [], operator: () => operator }, AT)).toEqual(none)
    expect(
      await suggestAttendees(
        {
          eventsAt: async () => [event(['Jane Doe'], { start: AT + EVENT_LEAD_MS + 1, end: AT + EVENT_LEAD_MS + 20 })],
          operator: () => operator
        },
        AT
      )
    ).toEqual(none)
    expect(await suggestAttendees({ eventsAt: async () => null, operator: () => operator }, AT)).toEqual(none)
    expect(
      await suggestAttendees(
        {
          eventsAt: async () => {
            throw new Error('token failure')
          },
          operator: () => operator
        },
        AT
      )
    ).toEqual(none)
  })

  it('dedupes, strips control characters, drops names that cannot be a person, and caps at 20', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `Person ${String.fromCharCode(65 + (i % 26))}${i}`)
    const result = await suggestAttendees(
      {
        eventsAt: async () => [event(['jane  doe', 'Jane\u0007Doe', 'Jane Doe', 'Speaker 3', 'You', '', ...many])],
        operator: () => ({})
      },
      AT
    )
    expect(result.names[0]).toBe('jane doe')
    expect(result.names.filter((n) => n.toLowerCase() === 'jane doe')).toHaveLength(1)
    expect(result.names).not.toContain('Speaker 3')
    expect(result.names).not.toContain('You')
    expect(result.names).toHaveLength(MAX_SUGGESTIONS)
    expect(new Set(result.names.map((n) => n.toLowerCase())).size).toBe(result.names.length)
  })

  it('uses the one event that starts a few minutes after the meeting was started', async () => {
    const soon = event(['Jane Doe'], { start: AT + EVENT_LEAD_MS - 1000, end: AT + 3_600_000 })
    expect(await suggestAttendees({ eventsAt: async () => [soon], operator: () => operator }, AT)).toEqual({
      source: 'calendar',
      names: ['Jane Doe']
    })
  })

  it('prefers the event that is running over one that is about to start, and answers none for two upcoming ones', async () => {
    const running = event(['Jane Doe'])
    const next = event(['Alex Test'], { start: AT + 60_000, end: AT + 3_600_000 })
    expect(await suggestAttendees({ eventsAt: async () => [next, running], operator: () => operator }, AT)).toEqual({
      source: 'calendar',
      names: ['Jane Doe']
    })
    expect(await suggestAttendees({ eventsAt: async () => [next, next], operator: () => operator }, AT)).toEqual({
      source: 'none',
      names: []
    })
  })

  it('answers none when the only attendee is the operator', async () => {
    expect(
      await suggestAttendees({ eventsAt: async () => [event(['Tony Operator'])], operator: () => operator }, AT)
    ).toEqual({ source: 'none', names: [] })
  })
})

describe('the Graph source', () => {
  const response = (value: unknown, ok = true) => ({ ok, json: async () => ({ value }) }) as unknown as Response

  it('reads UTC wall time, skips rooms, and asks for nothing wider than the event at that instant', async () => {
    const fetchMock = vi.fn(async () =>
      response([
        {
          start: { dateTime: '2026-11-02T14:30:00.0000000' },
          end: { dateTime: '2026-11-02T16:00:00.0000000' },
          attendees: [
            { type: 'required', emailAddress: { name: 'Jane Doe', address: 'jane@example.com' } },
            { type: 'resource', emailAddress: { name: 'Room 4', address: 'room4@example.com' } }
          ]
        }
      ])
    )
    const eventsAt = createGraphAttendeeEvents({ token: async () => 'tok', fetch: fetchMock as never })
    const spans = await eventsAt(AT)
    expect(spans).toEqual([
      {
        start: Date.parse('2026-11-02T14:30:00Z'),
        end: Date.parse('2026-11-02T16:00:00Z'),
        attendees: [{ name: 'Jane Doe', address: 'jane@example.com' }]
      }
    ])
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/me/calendarView?startDateTime=2026-11-02T15%3A00%3A00.000Z')
    expect(url).toContain('$select=start,end,attendees')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('includes the organizer, who is often not in the attendee list, and looks a few minutes ahead', async () => {
    const fetchMock = vi.fn(async () =>
      response([
        {
          start: { dateTime: '2026-11-02T15:02:00.0000000' },
          end: { dateTime: '2026-11-02T16:00:00.0000000' },
          organizer: { emailAddress: { name: 'Olive Organizer', address: 'olive@example.com' } },
          attendees: [{ type: 'required', emailAddress: { name: 'Jane Doe', address: 'jane@example.com' } }]
        }
      ])
    )
    const spans = await createGraphAttendeeEvents({ token: async () => 'tok', fetch: fetchMock as never })(AT)
    expect(spans?.[0].attendees.map((a) => a.name)).toEqual(['Olive Organizer', 'Jane Doe'])
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url).toContain('organizer')
    expect(url).toContain(`endDateTime=${encodeURIComponent(new Date(AT + EVENT_LEAD_MS).toISOString())}`)
  })

  it('answers null without a token or on a failed response', async () => {
    const fetchMock = vi.fn(async () => response([], false))
    expect(await createGraphAttendeeEvents({ token: async () => null, fetch: fetchMock as never })(AT)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await createGraphAttendeeEvents({ token: async () => 'tok', fetch: fetchMock as never })(AT)).toBeNull()
  })

  it('ignores events with unreadable times', async () => {
    const fetchMock = vi.fn(async () => response([{ start: {}, end: {}, attendees: [] }]))
    expect(await createGraphAttendeeEvents({ token: async () => 'tok', fetch: fetchMock as never })(AT)).toEqual([])
  })
})
