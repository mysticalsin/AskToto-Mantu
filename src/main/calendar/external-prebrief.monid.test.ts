import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@shared/ipc'
import type { ExternalMeetingInfo } from '@shared/mantu-domains'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { buildExternalPreBrief, setExternalPreBriefEnricher } from './external-prebrief'

const SAMPLE_EVENT: CalendarEvent = {
  subject: 'Acme Cloud Architecture Review',
  start: '2026-12-12T15:05:00.000Z',
  end: '2026-12-12T15:45:00.000Z',
  allDay: false,
  location: 'Teams',
  attendees: 2,
  online: true,
  joinUrl: 'https://teams.microsoft.com/l/meetup-join/example'
}

const EXTERNAL_INFO: ExternalMeetingInfo = {
  isExternal: true,
  externalDomains: ['acme.com'],
  externalAttendees: [
    { name: 'Alice Martin', email: 'alice@acme.com', domain: 'acme.com' },
    { name: 'Bob Chen', email: 'bob@acme.com', domain: 'acme.com' }
  ]
}

const MONID_RESULT: MonidMeetingPrepResult = {
  ok: true,
  subject: SAMPLE_EVENT.subject,
  generatedAtIso: '2026-12-12T15:00:00.000Z',
  estimatedCostUsd: 0.0152,
  company: {
    name: 'Acme Corporation',
    domain: 'acme.com',
    industry: 'Cloud Software',
    tagline: 'Enterprise cloud',
    description: 'Cloud platform',
    headquarters: 'Paris, France',
    employeeCount: 2450,
    companySize: '1K-5K',
    followers: 42000,
    ticker: 'ACME',
    linkedinSlug: 'acme-corp',
    linkedinUrl: 'https://www.linkedin.com/company/acme-corp',
    techStack: ['sap', 'salesforce', 'azure', 'kubernetes'],
    specialties: ['Cloud', 'AI'],
    recentPosts: [
      {
        text: 'Announcing European AI center',
        url: 'https://www.linkedin.com/feed/update/1',
        publishedAt: '2026-12-01',
        reactions: 120
      }
    ],
    sources: ['hunterio/combined/find', 'litescrape/linkedin/company'],
    cached: false
  },
  people: [
    {
      name: 'Alice Martin',
      headline: 'VP Engineering at Acme Corporation',
      title: 'VP Engineering',
      company: 'Acme Corporation',
      seniority: 'VP',
      department: 'Engineering',
      location: 'Paris, France',
      summary: 'Platform leader',
      linkedinUrl: 'https://www.linkedin.com/in/alice-martin',
      followerCount: 5400,
      tenureStart: 'Jan 2023',
      pastRoles: [{ title: 'Director of Cloud', company: 'Beta Tech', period: '2019 to 2022' }],
      education: ['Ecole Polytechnique'],
      recentPosts: [],
      sources: ['ploid/linkedin/profile'],
      cached: false
    },
    {
      name: 'Bob Chen',
      headline: 'Principal Architect at Acme Corporation',
      title: 'Principal Architect',
      company: 'Acme Corporation',
      seniority: 'Senior',
      department: 'Architecture',
      location: 'Lyon, France',
      summary: null,
      linkedinUrl: 'https://www.linkedin.com/in/bob-chen',
      followerCount: 1200,
      tenureStart: 'Mar 2024',
      pastRoles: [],
      education: [],
      recentPosts: [],
      sources: ['ploid/linkedin/profile'],
      cached: false
    }
  ]
}

afterEach(() => {
  setExternalPreBriefEnricher(null)
})

describe('buildExternalPreBrief with Monid 360 enrichment', () => {
  it('merges Monid attendee snapshots and company 360 while preserving local Brain role precedence', async () => {
    const loadContext = vi.fn(async () => ({
      kind: 'ready' as const,
      company: 'Acme',
      accountId: 'acme',
      people: [{ name: 'Alice Martin', role: 'Executive Sponsor (Brain)' }],
      deals: [{ name: 'Cloud Migration', stage: 'Proposal' }],
      meetings: [],
      wins: [],
      news: [],
      newsGap: null
    }))
    const enricher = vi.fn(async () => MONID_RESULT)

    const payload = await buildExternalPreBrief(
      SAMPLE_EVENT,
      EXTERNAL_INFO,
      loadContext,
      Date.parse('2026-12-12T15:00:00.000Z'),
      enricher
    )

    expect(enricher).toHaveBeenCalledTimes(1)
    expect(payload.company).toBe('Acme Corporation')
    expect(payload.attendees[0]?.role).toBe('Executive Sponsor (Brain)')
    expect(payload.attendees[0]?.headline).toBe('VP Engineering at Acme Corporation')
    expect(payload.attendees[0]?.seniority).toBe('VP')
    expect(payload.attendees[0]?.linkedinUrl).toBe('https://www.linkedin.com/in/alice-martin')
    expect(payload.attendees[0]?.pastRole).toBe('Director of Cloud at Beta Tech')
    // Bob had no Brain role, so Monid fills it in cleanly.
    expect(payload.attendees[1]?.role).toBe('Principal Architect')
    expect(payload.companySnapshot).toEqual({
      industry: 'Cloud Software',
      companySize: '2,450 employees',
      headquarters: 'Paris, France',
      linkedinUrl: 'https://www.linkedin.com/company/acme-corp',
      techStack: ['sap', 'salesforce', 'azure', 'kubernetes'],
      latestPost: 'Announcing European AI center'
    })
  })

  it('degrades cleanly to on-device Brain recap when Monid enricher throws or returns null', async () => {
    const loadContext = vi.fn(async () => ({ kind: 'unavailable' as const }))
    const failingEnricher = vi.fn(async () => {
      throw new Error('network down')
    })

    const payload = await buildExternalPreBrief(
      SAMPLE_EVENT,
      EXTERNAL_INFO,
      loadContext,
      Date.parse('2026-12-12T15:00:00.000Z'),
      failingEnricher
    )

    expect(payload.company).toBe('Acme')
    expect(payload.companySnapshot).toBeUndefined()
    expect(payload.fallbackLine).toBeNull()
  })

  it('uses registered enricher when attached and stays strictly on-device when cleared', async () => {
    const loadContext = vi.fn(async () => ({ kind: 'unavailable' as const }))
    const enricher = vi.fn(async () => MONID_RESULT)
    setExternalPreBriefEnricher(enricher)

    const enriched = await buildExternalPreBrief(
      SAMPLE_EVENT,
      EXTERNAL_INFO,
      loadContext,
      Date.parse('2026-12-12T15:00:00.000Z')
    )
    expect(enriched.companySnapshot?.industry).toBe('Cloud Software')

    setExternalPreBriefEnricher(null)
    const localOnly = await buildExternalPreBrief(
      SAMPLE_EVENT,
      EXTERNAL_INFO,
      loadContext,
      Date.parse('2026-12-12T15:00:00.000Z')
    )
    expect(localOnly.companySnapshot).toBeUndefined()
    expect(enricher).toHaveBeenCalledTimes(1)
  })
})

describe('what an outside lookup is given', () => {
  it('gets the domain name, never a company guessed from words of the subject', async () => {
    const asked: string[] = []
    const payload = await buildExternalPreBrief(
      { ...SAMPLE_EVENT, subject: 'Acme renewal pricing problem' },
      EXTERNAL_INFO,
      async () => ({ kind: 'none', company: 'Acme renewal pricing', line: 'No history yet', newsGap: null }),
      Date.parse('2026-12-12T14:55:00.000Z'),
      async (_ev, _info, company) => {
        asked.push(company)
        return null
      }
    )
    expect(asked).toEqual(['Acme'])
    expect(payload.company).toBe('Acme renewal pricing')
  })
})
