import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@shared/ipc'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import type { ExternalMeetingInfo } from '@shared/mantu-domains'
import { installScreenShareReader } from '../quiet-policy'
import {
  buildExternalPreBrief,
  EXTERNAL_PREBRIEF_TIMEOUT_MS,
  externalPreBriefNotice,
  externalPreBriefNotificationText
} from './external-prebrief'

const NOW = Date.parse('2026-11-30T14:55:00.000Z')
const START_ISO = '2026-11-30T15:00:00.000Z'

const EVENT: CalendarEvent = {
  subject: 'Acme Cloud Architecture Review',
  start: START_ISO,
  end: '2026-11-30T15:45:00.000Z',
  allDay: false,
  online: true,
  attendees: 3,
  attendeeList: [
    { name: 'Tony', email: 'tony@amaris.com' },
    { name: 'Alice Martin', email: 'alice@acme.com' },
    { name: 'Bob Chen', email: 'bob@acme.com' }
  ]
}

const EXTERNAL_INFO: ExternalMeetingInfo = {
  isExternal: true,
  externalAttendees: [
    { name: 'Alice Martin', email: 'alice@acme.com', domain: 'acme.com' },
    { name: 'Bob Chen', email: 'bob@acme.com', domain: 'acme.com' }
  ],
  externalDomains: ['acme.com']
}

const READY_CONTEXT: CoachMeetingContext = {
  kind: 'ready',
  company: 'Acme Corp',
  accountId: 'acme-corp',
  people: [
    { name: 'alice martin', role: 'VP Engineering' },
    { name: 'Dan Silva', role: 'Procurement' }
  ],
  deals: [
    { name: 'Cloud Migration', stage: 'Proposal' },
    { name: 'Data Platform', stage: 'Discovery' },
    { name: 'Third Deal', stage: 'Qualify' }
  ],
  meetings: [
    {
      date: '2026-11-18',
      recap: 'Reviewed security milestones and target Q1 cutover.',
      followUps: ['Send updated SOW', 'Share SOC2 report', 'Confirm sandbox dates']
    },
    {
      date: '2026-11-04',
      recap: 'Initial scoping workshop.',
      followUps: []
    }
  ],
  wins: [
    { text: 'Delivered 40% faster deployment for a similar bank.', source: 'FinTech Case' },
    { text: 'Second win ignored.', source: 'Other' }
  ],
  news: [],
  newsGap: null
}

describe('buildExternalPreBrief', () => {
  it('names no meeting title on the card or its notice while the screen is shared', async () => {
    installScreenShareReader(() => ({ available: true, state: 'sharing' }))
    try {
      // With no account in the brain the company is guessed from the title's own words.
      const guessed: CoachMeetingContext = { kind: 'none', company: 'Acme Cloud', line: 'No history', newsGap: null }
      const payload = await buildExternalPreBrief(EVENT, EXTERNAL_INFO, async () => guessed, NOW)
      expect(payload.subject).toBe('A meeting')
      expect(payload.company).toBe('Acme')
      expect(payload.fallbackLine).not.toContain('Acme Cloud')
      expect(externalPreBriefNotice(payload).title).toBe('Acme in 5 min')
    } finally {
      installScreenShareReader(null)
    }
  })

  it('merges external attendees with Brain roles, top 2 deals, latest meeting + 2 follow-ups, and 1 win', async () => {
    const loadContext = vi.fn(async () => READY_CONTEXT)
    const payload = await buildExternalPreBrief(EVENT, EXTERNAL_INFO, loadContext, NOW)

    expect(loadContext).toHaveBeenCalledTimes(1)
    expect(payload).toEqual({
      meetingKey: `${EVENT.subject}@${EVENT.start}`,
      subject: 'Acme Cloud Architecture Review',
      startIso: START_ISO,
      minutesUntil: 5,
      company: 'Acme Corp',
      externalDomains: ['acme.com'],
      attendees: [
        { name: 'Alice Martin', role: 'VP Engineering', domain: 'acme.com' },
        { name: 'Bob Chen', role: null, domain: 'acme.com' }
      ],
      deals: [
        { name: 'Cloud Migration', stage: 'Proposal' },
        { name: 'Data Platform', stage: 'Discovery' }
      ],
      lastMeeting: {
        date: '2026-11-18',
        recap: 'Reviewed security milestones and target Q1 cutover.',
        followUps: ['Send updated SOW', 'Share SOC2 report']
      },
      win: 'Delivered 40% faster deployment for a similar bank.',
      fallbackLine: null,
      suggestedTemplate: { id: 'topics', name: 'Topics' },
      filingTarget: null,
      recentMemos: []
    })
  })

  it('returns a crisp first-meeting fallback when Brain has no prior history', async () => {
    const loadContext = vi.fn(
      async (): Promise<CoachMeetingContext> => ({
        kind: 'none',
        company: 'Acme',
        line: 'No history with Acme yet',
        newsGap: null
      })
    )
    const payload = await buildExternalPreBrief(EVENT, EXTERNAL_INFO, loadContext, NOW)
    expect(payload.company).toBe('Acme')
    expect(payload.deals).toEqual([])
    expect(payload.lastMeeting).toBeNull()
    expect(payload.win).toBeNull()
    expect(payload.fallbackLine).toBe('First tracked meeting with Acme')
    expect(payload.attendees).toEqual([
      { name: 'Alice Martin', role: null, domain: 'acme.com' },
      { name: 'Bob Chen', role: null, domain: 'acme.com' }
    ])
  })

  it('recovers gracefully when loadContext throws or exceeds the 1500 ms budget', async () => {
    const throwing = await buildExternalPreBrief(
      EVENT,
      EXTERNAL_INFO,
      async () => {
        throw new Error('disk busy')
      },
      NOW
    )
    expect(throwing.company).toBe('Acme')
    expect(throwing.fallbackLine).toBeNull()

    vi.useFakeTimers()
    try {
      const stalled = buildExternalPreBrief(EVENT, EXTERNAL_INFO, () => new Promise<CoachMeetingContext>(() => {}), NOW)
      await vi.advanceTimersByTimeAsync(EXTERNAL_PREBRIEF_TIMEOUT_MS + 10)
      const result = await stalled
      expect(result.company).toBe('Acme')
      expect(result.fallbackLine).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('externalPreBriefNotificationText', () => {
  it('formats a concise 2-line OS notification body with people and top deal or fallback', async () => {
    const ready = await buildExternalPreBrief(EVENT, EXTERNAL_INFO, async () => READY_CONTEXT, NOW)
    expect(externalPreBriefNotificationText(ready)).toBe(
      'With Alice Martin (VP Engineering), Bob Chen\nOpen deal: Cloud Migration (Proposal)'
    )

    const fresh = await buildExternalPreBrief(EVENT, EXTERNAL_INFO, async () => ({ kind: 'empty', newsGap: null }), NOW)
    expect(externalPreBriefNotificationText(fresh)).toBe('With Alice Martin, Bob Chen\nFirst tracked meeting with Acme')
  })
})
