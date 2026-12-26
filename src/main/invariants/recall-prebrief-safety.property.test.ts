import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { ExternalPreBriefPayloadSchema } from '@shared/external-prebrief'
import type { CalendarEvent } from '@shared/ipc'
import { classifyExternalMeeting, type ExternalMeetingInfo } from '@shared/mantu-domains'
import {
  buildTwoTierRecallBlock,
  fuseTwoPassRrf,
  recencyNudge,
  scoreRecallCandidate,
  type TwoTierRecallEntry
} from '../brain/recall-ranking'
import {
  buildExternalPreBrief,
  externalPreBriefNotice,
  externalPreBriefNotificationText,
  PUBLIC_EMAIL_DOMAINS
} from '../calendar/external-prebrief'

const labelSegmentArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/).filter((s) => !s.endsWith('-'))
const validExternalDomainArb = fc
  .tuple(labelSegmentArb, fc.constantFrom('com', 'io', 'fr', 'de', 'co.uk', 'com.au', 'org.uk', 'net'))
  .map(([org, tld]) => `${org}.${tld}`)
// A consumer mail domain (me.com, gmail.com) is a valid external domain that names no company.
const companyDomainArb = validExternalDomainArb.filter((domain) => !PUBLIC_EMAIL_DOMAINS.has(domain))

/** The company name the pre-brief shows for one external guest, with no subject and no Brain context. */
async function companyForGuestAt(domain: string): Promise<string | null> {
  return (await briefForGuestAt(domain))?.company ?? null
}

/** The pre-brief for one external guest with no Brain context, or null when the address is not external. */
async function briefForGuestAt(domain: string, subject = '') {
  const ev: CalendarEvent = {
    subject,
    start: '2026-12-01T15:00:00.000Z',
    end: '2026-12-01T15:30:00.000Z',
    allDay: false,
    online: true,
    attendees: 1,
    attendeeList: [{ name: 'Guest', email: `guest@${domain}` }]
  }
  const info = classifyExternalMeeting(ev.attendeeList)
  if (!info.isExternal) return null
  return buildExternalPreBrief(
    ev,
    info,
    async () => ({ kind: 'unavailable' }),
    Date.parse('2026-12-01T14:55:00.000Z'),
    null
  )
}

describe('recall ranking and external pre-brief safety invariants (fast-check)', () => {
  it('buildExternalPreBrief produces finite bounded minutesUntil [0, 60] and valid schema across arbitrary inputs', async () => {
    const startIsoArb = fc.oneof(
      fc
        .integer({ min: Date.parse('2020-01-01T00:00:00Z'), max: Date.parse('2035-01-01T00:00:00Z') })
        .map((ms) => new Date(ms).toISOString()),
      fc.constant(''),
      fc.constant('not-a-date'),
      fc.string({ minLength: 0, maxLength: 30 })
    )
    const nowMsArb = fc.oneof(
      fc.integer({ min: Date.parse('2020-01-01T00:00:00Z'), max: Date.parse('2035-01-01T00:00:00Z') }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY)
    )
    const domainInputArb = fc.oneof(
      validExternalDomainArb,
      fc.constant('barclays.co.uk'),
      fc.constant('gmail.com'),
      fc.constant('m\u00fcller-gmbh.de'),
      fc.constant(''),
      fc.constant('   '),
      fc.constant('---.com'),
      fc.unicodeString({ minLength: 0, maxLength: 40 })
    )

    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 0, maxLength: 100 }),
        startIsoArb,
        nowMsArb,
        fc.array(domainInputArb, { maxLength: 6 }),
        fc.boolean(),
        async (subject, start, nowMs, domains, loaderThrows) => {
          const ev: CalendarEvent = {
            subject,
            start,
            end: start,
            allDay: false,
            online: true,
            attendees: domains.length,
            attendeeList: []
          }
          const externalInfo: ExternalMeetingInfo = {
            isExternal: domains.length > 0,
            externalAttendees: domains
              .filter((d) => d.trim().length > 0)
              .slice(0, 4)
              .map((domain, i) => ({
                name: `Contact ${i}`,
                email: `contact${i}@${domain.trim()}`,
                domain
              })),
            externalDomains: domains
          }
          const loadContext = async () => {
            if (loaderThrows) throw new Error('simulated disk error')
            return { kind: 'unavailable' as const }
          }

          const payload = await buildExternalPreBrief(ev, externalInfo, loadContext, nowMs, null)

          expect(ExternalPreBriefPayloadSchema.safeParse(payload).success).toBe(true)
          expect(Number.isFinite(payload.minutesUntil)).toBe(true)
          expect(payload.minutesUntil).toBeGreaterThanOrEqual(0)
          expect(payload.minutesUntil).toBeLessThanOrEqual(60)
          expect(payload.company.length).toBeGreaterThan(0)
          expect(typeof externalPreBriefNotificationText(payload)).toBe('string')
        }
      ),
      { numRuns: 250 }
    )
  })

  it('domainToLabel via buildExternalPreBrief never returns empty for valid external domains and handles ccTLDs', async () => {
    await fc.assert(
      fc.asyncProperty(companyDomainArb, async (domain) => {
        const company = await companyForGuestAt(domain)
        fc.pre(company !== null)

        expect(company?.trim().length).toBeGreaterThan(0)
        expect(company).not.toBe('External contact')
      }),
      { numRuns: 250 }
    )
  })

  it.each([...PUBLIC_EMAIL_DOMAINS])('names no company after the consumer mail domain %s', async (domain) => {
    expect(await companyForGuestAt(domain)).toBe('External contact')
    // The meeting subject is never passed off as the company, and the notice still names the meeting.
    const brief = (await briefForGuestAt(domain, 'Northwind kickoff'))!
    expect(brief.company).toBe('External contact')
    expect(brief.subject).toBe('Northwind kickoff')
    expect(externalPreBriefNotice(brief).title).toMatch(/^Northwind kickoff in \d+ min$/)
  })

  it('recencyNudge is always finite and strictly bounded to [0.9, 1.1]', () => {
    const isoDateArb = fc.oneof(
      fc.constant(undefined),
      fc.constant(''),
      fc.constant('invalid-date'),
      fc
        .tuple(fc.integer({ min: 1990, max: 2040 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }))
        .map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
    )

    fc.assert(
      fc.property(
        isoDateArb,
        fc.oneof(
          fc.integer({ min: 0, max: Date.parse('2040-01-01T00:00:00Z') }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY)
        ),
        fc.oneof(fc.double({ min: -10, max: 365, noNaN: true }), fc.constant(Number.NaN)),
        (date, nowMs, halfLife) => {
          const mult = recencyNudge(date, nowMs, halfLife)
          expect(Number.isFinite(mult)).toBe(true)
          expect(mult).toBeGreaterThanOrEqual(0.9 - 1e-12)
          expect(mult).toBeLessThanOrEqual(1.1 + 1e-12)
        }
      ),
      { numRuns: 400 }
    )
  })

  it('scoreRecallCandidate, fuseTwoPassRrf, and buildTwoTierRecallBlock are deterministic, finite, and respect caps', () => {
    const tokenPool = [
      'airbus',
      'pricing',
      'tarif',
      'renewal',
      'renouvellement',
      'gdpr',
      'rgpd',
      'risk',
      'risque',
      'deadline',
      'echeance',
      'scope',
      'approval',
      'claire'
    ] as const

    const candidateArb = fc.record({
      id: fc.stringMatching(/^cand-[a-z0-9]{2,8}$/),
      textNorm: fc
        .array(fc.constantFrom(...tokenPool, 'meeting', 'notes', 'summary'), { maxLength: 10 })
        .map((w) => w.join(' ')),
      subjectNorm: fc.constantFrom('', 'airbus', 'claire', 'acme', 'pricing'),
      date: fc.constantFrom('', '2026-12-01', '2026-09-15', '2025-01-01', 'bad-date')
    })

    fc.assert(
      fc.property(
        fc.uniqueArray(candidateArb, { minLength: 0, maxLength: 16, selector: (c) => c.id }),
        fc.array(fc.constantFrom(...tokenPool), { minLength: 0, maxLength: 6 }),
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 120, max: 1200 }),
        (candidates, rawTokens, maxOriginals, maxSummaries, maxChars) => {
          const fixedNow = Date.parse('2026-12-09T12:00:00Z')
          const scoredA = candidates.map((c) => {
            const s = scoreRecallCandidate({
              textNorm: c.textNorm,
              subjectNorm: c.subjectNorm,
              rawTokens,
              date: c.date,
              nowMs: fixedNow
            })
            expect(Number.isFinite(s.score)).toBe(true)
            expect(s.score).toBeGreaterThanOrEqual(0)
            expect(s.distinctCoverage).toBeGreaterThanOrEqual(0)
            expect(s.distinctCoverage).toBeLessThanOrEqual(1)
            return { id: c.id, ...s }
          })

          // Order invariance: reversing input order must yield identical ranked IDs.
          const rankedForward = fuseTwoPassRrf(scoredA)
          const rankedReverse = fuseTwoPassRrf([...scoredA].reverse())
          expect(rankedForward.map((r) => r.id)).toEqual(rankedReverse.map((r) => r.id))
          for (const item of rankedForward) {
            expect(Number.isFinite(item.rrfScore)).toBe(true)
            expect(item.rrfScore).toBeGreaterThan(0)
          }

          // Two-tier budget & top-K cap invariants
          const entries: TwoTierRecallEntry[] = rankedForward.map((r, idx) => ({
            id: r.id,
            tier: idx % 2 === 0 ? 'original' : 'summary',
            line: `Receipt ${r.id} score ${r.score} details for recall`
          }))
          const blockRes = buildTwoTierRecallBlock(entries, {
            maxChars,
            maxOriginals,
            maxSummaries
          })
          expect(blockRes.originals.length).toBeLessThanOrEqual(maxOriginals)
          expect(blockRes.summaries.length).toBeLessThanOrEqual(maxSummaries)
          expect(blockRes.block.length).toBeLessThanOrEqual(maxChars)
        }
      ),
      { numRuns: 300 }
    )
  })

  it('regression: buildExternalPreBrief handles non-finite nowMs and whitespace domains without throwing', async () => {
    const emptyEv: CalendarEvent = {
      subject: '',
      start: '',
      end: '',
      allDay: false,
      online: true,
      attendees: 0,
      attendeeList: []
    }
    const p1 = await buildExternalPreBrief(
      emptyEv,
      { isExternal: false, externalAttendees: [], externalDomains: [] },
      async () => ({ kind: 'unavailable' }),
      Number.POSITIVE_INFINITY,
      null
    )
    expect(ExternalPreBriefPayloadSchema.safeParse(p1).success).toBe(true)
    expect(Number.isFinite(p1.minutesUntil)).toBe(true)

    const p2 = await buildExternalPreBrief(
      { ...emptyEv, start: 'not-a-date' },
      { isExternal: true, externalAttendees: [], externalDomains: ['   '] },
      async () => ({ kind: 'unavailable' }),
      Number.NaN,
      null
    )
    expect(ExternalPreBriefPayloadSchema.safeParse(p2).success).toBe(true)
    expect(p2.company).toBe('External contact')
  })

  it('regression: recencyNudge returns finite neutral 1 on non-finite nowMs or halfLifeDays', () => {
    expect(recencyNudge('1990-01-01', Number.POSITIVE_INFINITY, Number.NaN)).toBe(1)
    expect(recencyNudge('2026-12-01', Number.NaN, 60)).toBe(1)
    const validNow = Date.parse('2026-12-09T12:00:00Z')
    const res = recencyNudge('2026-12-01', validNow, Number.NaN)
    expect(Number.isFinite(res)).toBe(true)
    expect(res).toBeGreaterThanOrEqual(0.9)
    expect(res).toBeLessThanOrEqual(1.1)
  })
})
