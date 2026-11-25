/**
 * service.ts: company intel for one meeting. Before a call it reads the calendar event once, resolves the company and
 * fetches. In the call it answers only from what that fetch cached, so it never waits on the network: a company heard
 * in the call that was not fetched yet starts a background fetch and gets an answer next time. The meeting's title and
 * attendee addresses stay in this object; only a `CompanyRef` is ever handed on.
 */
import type { CompanyRef, IntelBrief, IntelSourceStatus, IntelTestReply } from '@shared/live-coach/company-intel'
import type { IntelPipeline } from './pipeline'
import { guessDomain } from './adapters'
import { resolveCompany, validCompanyName } from './resolve'

export interface IntelMeeting {
  title: string
  /** Attendee and organiser addresses, read for their domain only. */
  attendeeDomains: readonly string[]
  participantNames?: readonly string[]
}

export interface CompanyIntelDeps {
  pipeline: Pick<IntelPipeline, 'lookup' | 'cached' | 'sources' | 'forget'> & Partial<Pick<IntelPipeline, 'failed'>>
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
    cues(request: { mentions: readonly string[] }): IntelBrief | null {
      const company = active ?? resolve(request.mentions)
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

    /** A new meeting, or the coach stopping. */
    reset(): void {
      meeting = null
      active = null
      started.clear()
    },

    /** QA: a typed company name is the whole input. */
    async test(name: string): Promise<IntelTestReply> {
      const clean = name.trim()
      if (!validCompanyName(clean)) return { kind: 'unclear', brief: null }
      const anyOn = deps.pipeline.sources().some((s) => s.allowed && !s.slot)
      if (!anyOn) return { kind: 'off', brief: null }
      const company: CompanyRef = { name: clean, domain: guessDomain(clean), country: null, ticker: null, confidence: 1 }
      const brief = await deps.pipeline.lookup(company)
      if (brief) return { kind: 'ready', brief }
      const failed = deps.pipeline.failed?.(company) ?? []
      return failed.length > 0 ? { kind: 'empty', brief: null, failed } : { kind: 'empty', brief: null }
    }
  }
}

export type CompanyIntel = ReturnType<typeof createCompanyIntel>
