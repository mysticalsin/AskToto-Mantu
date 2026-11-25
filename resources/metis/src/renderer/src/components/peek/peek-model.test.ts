import { describe, expect, it } from 'vitest'
import type { CalendarEvent, CalendarTodayResult } from '../../../../shared/ipc'
import type { QuietPolicy } from '../../../../shared/quiet-mode-settings'
import type { VoiceStateSnapshot } from '../../../../shared/voice/voice-turn'
import {
  nextCalendarItem,
  peekAriaLabel,
  peekClockReading,
  peekClockRuns,
  peekView,
  type PeekInputs
} from './peek-model'

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0)
const MIN = 60_000
const SECRET_SUBJECT = 'SENTINEL-subject-acquisition'
const SECRET_LOCATION = 'SENTINEL-location-room'
const SECRET_MESSAGE = 'SENTINEL-message-text'

const ALLOW: QuietPolicy = {
  toast: 'allow',
  sound: 'allow',
  spokenReply: 'allow',
  proactiveSuggestion: 'allow',
  autoAnswerCard: 'allow',
  coachCue: 'allow'
}

function event(startOffsetMin: number, durationMin = 30, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    subject: SECRET_SUBJECT,
    start: new Date(NOW + startOffsetMin * MIN).toISOString(),
    end: new Date(NOW + (startOffsetMin + durationMin) * MIN).toISOString(),
    allDay: false,
    location: SECRET_LOCATION,
    online: true,
    joinUrl: 'https://example.invalid/SENTINEL-join',
    attendees: 7,
    ...extra
  }
}

function calendar(...events: CalendarEvent[]): CalendarTodayResult {
  return { ok: true, events }
}

function voice(state: VoiceStateSnapshot['state']): VoiceStateSnapshot {
  return {
    revision: 1,
    state,
    turnId: 'turn-1',
    reason: null,
    message: SECRET_MESSAGE,
    enabled: true,
    shortcut: 'unavailable' as VoiceStateSnapshot['shortcut']
  }
}

function inputs(over: Partial<PeekInputs> = {}): PeekInputs {
  return {
    activity: { now: NOW },
    listening: false,
    degraded: false,
    voice: null,
    quietPolicy: null,
    calendar: null,
    now: NOW,
    ...over
  }
}

const FIXTURES: PeekInputs[] = [
  inputs(),
  inputs({ activity: { dictation: { state: 'listening', enabled: true, message: SECRET_MESSAGE }, now: NOW } }),
  inputs({ activity: { dictation: { state: 'failed', enabled: true, message: SECRET_MESSAGE }, now: NOW } }),
  inputs({ voice: voice('confirming'), listening: true }),
  inputs({ listening: true, degraded: true }),
  inputs({ calendar: calendar(event(-5)) }),
  inputs({ calendar: calendar(event(8)) }),
  inputs({ calendar: calendar(event(150)) }),
  inputs({ quietPolicy: { ...ALLOW, toast: 'defer' }, voice: voice('confirming'), calendar: calendar(event(30)) }),
  inputs({
    activity: {
      conversation: {
        state: 'listening',
        active: true,
        stopAvailable: true,
        idleExpiresAt: NOW + 2 * MIN,
        maxExpiresAt: NOW + 30 * MIN,
        message: SECRET_MESSAGE,
        enabled: true
      },
      now: NOW
    }
  })
]

describe('peekView (G52)', () => {
  it('idle when nothing is happening and no calendar', () => {
    const view = peekView(inputs())
    expect(view.primary).toEqual({ kind: 'idle' })
    expect(view.quiet).toBe(false)
    expect(view.pendingConfirms).toBe(0)
    expect(view.label).toBeNull()
  })

  it('activity wins over confirm, listening and next', () => {
    const view = peekView(
      inputs({
        activity: { dictation: { state: 'listening', enabled: true }, now: NOW },
        voice: voice('confirming'),
        listening: true,
        calendar: calendar(event(5))
      })
    )
    expect(view.primary).toMatchObject({ kind: 'activity', glyph: 'listening', source: 'dictation' })
    expect(view.pendingConfirms).toBe(1)
  })

  it('activity in a terminal hold does not take the primary slot', () => {
    const view = peekView(
      inputs({ activity: { dictation: { state: 'done', enabled: true }, now: NOW }, listening: true })
    )
    expect(view.primary).toEqual({ kind: 'listening', degraded: false })
  })

  it('confirm wins over listening when voice state is confirming', () => {
    const view = peekView(inputs({ voice: voice('confirming'), listening: true }))
    expect(view.primary).toEqual({ kind: 'confirm' })
    expect(view.pendingConfirms).toBe(1)
  })

  it('listening shows degraded when capture is degraded', () => {
    const view = peekView(inputs({ listening: true, degraded: true }))
    expect(view.primary).toEqual({ kind: 'listening', degraded: true })
    expect(view.label).toBe('Listening')
    expect(peekAriaLabel(view)).toContain('Listening, audio degraded.')
  })

  it('next item: in-progress event labels Now', () => {
    const view = peekView(inputs({ calendar: calendar(event(-10)) }))
    expect(view.primary).toMatchObject({ kind: 'next', inProgress: true })
    expect(view.label).toBe('Now')
    expect(peekAriaLabel(view)).toContain('Meeting in progress.')
  })

  it('next item: within 60 min labels "in N min", minimum 1', () => {
    expect(peekView(inputs({ calendar: calendar(event(8)) })).label).toBe('in 8 min')
    const soon = peekView(inputs({ calendar: calendar(event(0.2)) }))
    expect(soon.label).toBe('in 1 min')
    expect(peekAriaLabel(peekView(inputs({ calendar: calendar(event(8)) })))).toContain('Next meeting in 8 minutes.')
  })

  it('next item: later today labels local HH:MM', () => {
    const view = peekView(inputs({ calendar: calendar(event(150)) }))
    const expected = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(NOW + 150 * MIN)
    expect(view.label).toBe(expected)
    expect(peekAriaLabel(view)).toContain(`Next meeting at ${expected}.`)
  })

  it('next item: skips all-day, ended and unparsable events, and anything over 12 h away', () => {
    const r = calendar(
      event(-120, 30),
      event(10, 30, { allDay: true }),
      event(20, 30, { start: 'not-a-date' }),
      event(13 * 60),
      event(40)
    )
    expect(nextCalendarItem(r, NOW)).toEqual({ startsAt: NOW + 40 * MIN, inProgress: false })
    expect(nextCalendarItem(calendar(event(13 * 60)), NOW)).toBeNull()
  })

  it('next item: needsConsent or ok:false yields no item', () => {
    expect(nextCalendarItem({ ok: true, needsConsent: true, events: [event(5)] }, NOW)).toBeNull()
    expect(nextCalendarItem({ ok: false, events: [event(5)] }, NOW)).toBeNull()
    expect(nextCalendarItem(null, NOW)).toBeNull()
  })

  it('quiet badge on when any channel is not allow; off for null policy', () => {
    expect(peekView(inputs({ quietPolicy: ALLOW })).quiet).toBe(false)
    expect(peekView(inputs({ quietPolicy: { ...ALLOW, sound: 'drop' } })).quiet).toBe(true)
    expect(peekView(inputs({ quietPolicy: null })).quiet).toBe(false)
    expect(peekAriaLabel(peekView(inputs({ quietPolicy: { ...ALLOW, sound: 'drop' } })))).toContain('Quiet mode on.')
  })

  it('pending count caps display at 9+', () => {
    const view = { ...peekView(inputs({ listening: true })), pendingConfirms: 12 }
    expect(peekAriaLabel(view)).toContain('9+ confirmations waiting.')
    expect(peekView(inputs({ voice: voice('idle') })).pendingConfirms).toBe(0)
  })

  it('label never exceeds 12 characters across all fixtures', () => {
    for (const fixture of FIXTURES) {
      const label = peekView(fixture).label
      if (label !== null) expect(label.length).toBeLessThanOrEqual(12)
    }
  })

  it('never leaks subject, location, attendees or messages', () => {
    for (const fixture of FIXTURES) {
      const view = peekView(fixture)
      const text = JSON.stringify(view) + peekAriaLabel(view)
      expect(text).not.toContain('SENTINEL')
      expect(text).not.toContain('attendees')
    }
  })

  it('aria label is a full sentence starting "Show Métis."', () => {
    for (const fixture of FIXTURES) {
      const label = peekAriaLabel(peekView(fixture))
      expect(label.startsWith('Show Métis.')).toBe(true)
      expect(label.endsWith('.')).toBe(true)
      expect(label).not.toContain('—')
    }
    expect(peekAriaLabel(peekView(inputs()))).toBe('Show Métis.')
  })

  it('key changes only with primary kind, glyph or label', () => {
    const a = peekView(inputs({ listening: true }))
    const b = peekView(inputs({ listening: true, quietPolicy: { ...ALLOW, toast: 'drop' } }))
    expect(a.key).toBe(b.key)
    expect(peekView(inputs({ voice: voice('confirming') })).key).not.toBe(a.key)
  })
})

describe('peek clock (G52)', () => {
  it('the clock runs for any upcoming item, not only one inside the soon window', () => {
    expect(peekClockRuns(calendar(event(150)), NOW)).toBe(true)
    expect(peekClockRuns(calendar(event(8)), NOW)).toBe(true)
    expect(peekClockRuns(calendar(event(-10)), NOW)).toBe(true)
    expect(peekClockRuns(calendar(event(-120)), NOW)).toBe(false)
    expect(peekClockRuns(calendar(event(13 * 60)), NOW)).toBe(false)
    expect(peekClockRuns(null, NOW)).toBe(false)
  })

  it('a clock gated on its own stale reading never reaches the soon window', () => {
    const cal = calendar(event(120))
    let reading = NOW
    for (let wall = NOW; wall <= NOW + 100 * MIN; wall += 30_000) {
      if (peekClockRuns(cal, reading)) reading = wall
    }
    const view = peekView(inputs({ calendar: cal, now: reading }))
    expect(view.label).toBe('in 20 min')
    expect(peekAriaLabel(view, reading)).toContain('Next meeting in 20 minutes.')
  })

  it('only a calendar patch refreshes the clock reading', () => {
    expect(peekClockReading({ calendar: calendar(event(30)) }, NOW, NOW + 5 * MIN)).toBe(NOW + 5 * MIN)
    expect(peekClockReading({ calendar: null }, NOW, NOW + 5 * MIN)).toBe(NOW + 5 * MIN)
    expect(peekClockReading({ quietPolicy: ALLOW }, NOW, NOW + 5 * MIN)).toBe(NOW)
    expect(peekClockReading({}, NOW, NOW + 5 * MIN)).toBe(NOW)
  })

  it('a calendar reload refreshes the reading, so a next-day item shows after an idle stretch', () => {
    const today = calendar(event(-20, 30))
    const tomorrow = calendar(event(16 * 60))
    const rollover = NOW + 12 * 60 * MIN
    const end = NOW + 16 * 60 * MIN - 20 * MIN
    let reading = NOW
    let cal = today
    for (let wall = NOW; wall <= end; wall += 30_000) {
      if ((wall - NOW) % (5 * MIN) === 0) {
        cal = wall < rollover ? today : tomorrow
        reading = peekClockReading({ calendar: cal }, reading, wall)
      }
      if (peekClockRuns(cal, reading)) reading = wall
    }
    const view = peekView(inputs({ calendar: cal, now: reading }))
    expect(view.label).toBe('in 20 min')
    expect(peekAriaLabel(view, reading)).toContain('Next meeting in 20 minutes.')
  })
})
