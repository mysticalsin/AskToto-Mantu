/**
 * service.ts: company intel for one meeting. Before a call it reads the calendar event once, resolves the company and
 * fetches. In the call it answers only from what that fetch cached, so it never waits on the network: a company heard
 * in the call that was not fetched yet starts a background fetch and gets an answer next time. The meeting's title and
 * attendee addresses stay in this object; only a `CompanyRef` is ever handed on.
 */
import type { CompanyRef, IntelBrief, IntelSourceStatus, IntelTestReply } from '@shared/live-coach/company-intel'
import type { IntelPipeline } from './pipeline'
import { guessDomain } from './adapters'
import { isCompanyMention } from '@shared/live-coach/company-intel'
import { resolveCompany, validCompanyName } from './resolve'

export interface IntelMeeting {
  /** The calendar start the coach's consent key is made from: what ties a held brief to its meeting. */
  startMs: number
  title: string
  /** Attendee and organiser addresses, read for their domain only. */
  attendeeDomains: readonly string[]
  participantNames?: readonly string[]
}

export interface CompanyIntelDeps {
  pipeline: Pick<IntelPipeline, 'lookup' | 'cached' | 'sources' | 'forget'> & Partial<Pick<IntelPipeline, 'failed' | 'needsContact' | 'timedOut'>>
  /** The owner's own organisation domains: never the company. */
  ownDomains(): string[]
}

export function createCompanyIntel(deps: CompanyIntelDeps) {
  let meeting: IntelMeeting | null = null
  let active: CompanyRef | null = null
  const started = new Set<string>()

  const resolve = (mentions: readonly string[]): CompanyRef | null =>
    meeting ? resolveCompany({ title: meeting.title, attendeeDomains: meeting.attendeeDomains, ownDomains: deps.ownDomains(), participantNames: meeting.participantNames ?? [], mentions }) : null

  return {
    sources(): IntelSourceStatus[] {
      return deps.pipeline.sources()
    },

    /** Before the call: resolve and fetch. Null when the company is unclear or nothing is on. */
    async prefetch(next: IntelMeeting): Promise<IntelBrief | null> {
      meeting = next
      started.clear()
      active = resolve([])
      return active ? deps.pipeline.lookup(active) : null
    },

    /** In the call: what is cached, now. Never waits and never fails. */
    cues(request: { meetingStartedAt: number; mentions: readonly string[] }): IntelBrief | null {
      // Only the meeting that was prefetched: another call (an ad-hoc Listen, the next one) never reads its brief.
      if (!meeting || Math.trunc(meeting.startMs) !== Math.trunc(request.meetingStartedAt)) return null
      // A name from the page counts only in the form the page's own extractor makes (a legal ending): nothing else.
      const company = active ?? resolve(request.mentions.filter(isCompanyMention))
      if (!company) return null
      const held = deps.pipeline.cached(company)
      if (held) return held
      const key = company.name.toLowerCase()
      if (!started.has(key)) {
        started.add(key)
        void deps.pipeline.lookup(company).catch(() => undefined)
      }
      return null
    },

    /** Before the call: what the pre-call fetch cached for the next meeting. No call. */
    held(): IntelBrief | null {
      return active ? deps.pipeline.cached(active) : null
    },

    /** Sign-out, a changed owner, or the coach stopping: the meeting, the company and everything fetched for it go. */
    reset(): void {
      meeting = null
      active = null
      started.clear()
      deps.pipeline.forget()
    },

    /** A recording ended: what was held for that meeting goes. A later meeting's prefetch stays. */
    end(meetingStartedAt: number | null): void {
      if (meeting && meetingStartedAt !== null && Math.trunc(meeting.startMs) === Math.trunc(meetingStartedAt)) this.reset()
    },

    /** QA: a typed company name is the whole input. */
    async test(name: string): Promise<IntelTestReply> {
      const clean = name.trim()
      if (!validCompanyName(clean)) return { kind: 'unclear', brief: null }
      const anyOn = deps.pipeline.sources().some((s) => s.allowed && !s.slot)
      if (!anyOn) return { kind: 'off', brief: null }
      const company: CompanyRef = { name: clean, domain: guessDomain(clean), country: null, ticker: null, confidence: 1 }
      const brief = await deps.pipeline.lookup(company)
      if (brief) return { kind: 'ready', brief, ...(deps.pipeline.needsContact?.() === true ? { needsContact: true } : {}) }
      const failed = deps.pipeline.failed?.(company) ?? []
      const timedOut = deps.pipeline.timedOut?.(company) === true
      const needsContact = deps.pipeline.needsContact?.() === true
      return { kind: 'empty', brief: null, ...(failed.length > 0 ? { failed } : {}), ...(timedOut ? { timedOut: true } : {}), ...(needsContact ? { needsContact } : {}) }
    }
  }
}

export type CompanyIntel = ReturnType<typeof createCompanyIntel>
