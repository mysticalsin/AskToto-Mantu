import { isInternalMantuDomain } from '@shared/mantu-domains'
import { createHash } from 'node:crypto'
import type { AccountEntity, DealEntity, MeetingRef, PersonEntity } from '@shared/brain'
import type { RecallStatus } from '@shared/contracts/memory-partition'
import type { Settings } from '@shared/ipc'
import { ownedByUser } from '@shared/brain-retention-filter'
import { citation, type BriefFact, type BriefInput } from '@shared/live-coach/brief'
import { coachDay } from '@shared/live-coach/coach-day'
import { resolveCoachAccount } from './meeting-context'
import { endedInvites, isOwnPerson } from './past-invites'
import { isUsersEntry } from '../../brain/who-said'
import { excludeConfidentialFromEntity } from '../../brain/context-retention'
import { renderNonNumeric, sourcelessLabel } from '../../brain/publish-provenance'
import type { AgendaMemoryRecord } from '@shared/brain'

/** What the brief reads from the brain. Production wires the real store; tests pass fakes. */
export interface BrainBriefIo {
  settings(): Settings | null
  recallStatus(settings: Settings): Promise<RecallStatus>
  /** One set per read: the confidential meetings that no brief may mention. */
  confidential(settings: Settings): Promise<ReadonlySet<string>>
  accounts(settings: Settings): Promise<AccountEntity[]>
  person(settings: Settings, slug: string): Promise<PersonEntity | null>
  deal(settings: Settings, slug: string): Promise<DealEntity | null>
  /** People no company was ever said for. */
  unplaced?(settings: Settings): Promise<PersonEntity[]>
  /** The organisation part of the signed-in user's own address; it is never the counterpart. */
  ownOrg?(): string | null
  /** The user's own address and names, so they are never listed as a contact. */
  self?(): { email?: string; names: readonly (string | undefined)[] }
  /** Domains that belong to the signed-in organisation. Never treated as the customer. */
  ownDomains?(): readonly string[]
  /** Former account names from the brain alias map, keyed by slug. */
  aliasToAccount?(settings: Settings): Promise<ReadonlyMap<string, string>>
  /** Past agenda meetings matching this upcoming call (names, emails, dates, covered topics). */
  agendaHistory?(
    settings: Settings,
    query: { title: string; orgs: readonly string[]; domains: readonly string[]; confidential: ReadonlySet<string> }
  ): readonly AgendaMemoryRecord[]
}

export type BrainBriefRead = { kind: 'ready'; input: BriefInput } | { kind: 'empty' } | { kind: 'unavailable' }

export interface BrainBriefPort {
  read(query: {
    meetingKey: string
    title: string
    orgs: readonly string[]
    domains?: readonly string[]
  }): Promise<BrainBriefRead>
  /**
   * What a saved brief is stored under: the recall status and a digest of the confidential set, so either changing
   * makes the saved brief stale. Null when the brain cannot answer for the verified owner.
   */
  guard(): Promise<string | null>
}

const norm = (text: string): string =>
  ` ${text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `

const MAX_PEOPLE_READ = 12
const MAX_DEALS_READ = 6
// A role and its citation share one line of at most 160 characters in the brief, so neither part is cut by it.
const MAX_ROLE_CHARS = 60
const MAX_ROLE_SOURCE_CHARS = 60

/** The account named by the title, an attendee organisation, a domain, or the alias map. */
function matchAccount(
  accounts: readonly AccountEntity[],
  title: string,
  orgs: readonly string[],
  domains: readonly string[],
  ownDomains: readonly string[],
  aliasToAccount: ReadonlyMap<string, string> | null
): AccountEntity | null {
  const hit = resolveCoachAccount(
    accounts.map((account) => ({
      id: account.id,
      name: account.name,
      aliases: account.aliases,
      sector: account.sector
    })),
    { title, orgs, domains, ownDomains },
    aliasToAccount
  )
  return hit ? (accounts.find((account) => account.id === hit.id) ?? null) : null
}

const fileLabel = (file: string): string => file.replace(/\.md$/i, '')

/**
 * Reads the brief's facts for one meeting. The order is the privacy rule: only the verified owner's partition (G19:
 * recall status `ok` or `partition-empty`), then one confidential set, then every entity through the confidential
 * exclusion before a single fact is taken from it. A failure anywhere is `unavailable`, never a partial brief.
 */
export function createBrainBriefPort(io: BrainBriefIo): BrainBriefPort {
  return {
    async guard() {
      try {
        const settings = io.settings()
        if (!settings) return null
        const status = await io.recallStatus(settings)
        if (status !== 'ok' && status !== 'partition-empty') return null
        const files = [...(await io.confidential(settings))].sort()
        return `${status}:${createHash('sha256').update(JSON.stringify(files)).digest('hex')}`
      } catch {
        return null
      }
    },
    async read({ meetingKey, title, orgs, domains = [] }) {
      try {
        const settings = io.settings()
        if (!settings) return { kind: 'unavailable' }
        const status = await io.recallStatus(settings)
        if (status !== 'ok' && status !== 'partition-empty') return { kind: 'unavailable' }
        if (status === 'partition-empty') return { kind: 'empty' }
        const confidential = await io.confidential(settings)
        const own = io.ownOrg?.()
        const counterpartOrgs = own ? orgs.filter((o) => o.toLowerCase() !== own.toLowerCase()) : orgs
        const formerNames = (await io.aliasToAccount?.(settings)) ?? null
        const matched = matchAccount(
          await io.accounts(settings),
          title,
          counterpartOrgs,
          domains,
          io.ownDomains?.() ?? [],
          formerNames
        )
        const account = matched ? excludeConfidentialFromEntity(matched, confidential) : null
        const ownDomains = (io.ownDomains?.() ?? []).map((d) => d.toLowerCase())
        const agendaHits = endedInvites(
          io.agendaHistory?.(settings, {
            title,
            orgs: counterpartOrgs,
            domains,
            confidential
          }) ?? [],
          Date.now()
        )
        const self = io.self?.() ?? { names: [] }
        const me = { ...self, company: account?.name ?? counterpartOrgs[0] }
        const isOwnAttendee = (email?: string): boolean => {
          if (!email) return false
          const dom = email.split('@')[1]?.toLowerCase() ?? ''
          return isInternalMantuDomain(dom, ownDomains)
        }
        const buildAgendaPeople = (existingNames: Set<string>): Array<{ name: string; role: string | null }> => {
          const stats = new Map<string, { name: string; email?: string; count: number; lastDate: string }>()
          for (const rec of agendaHits) {
            for (const att of rec.attendees) {
              if (isOwnAttendee(att.email) || isOwnPerson({ name: att.name ?? '', email: att.email }, me)) continue
              const display = (att.name || att.email || '').trim()
              if (!display) continue
              const key = norm(display)
              if (existingNames.has(key)) continue
              const prev = stats.get(key)
              if (!prev) {
                stats.set(key, { name: display, email: att.email, count: 1, lastDate: rec.date })
              } else {
                prev.count += 1
                if (!prev.email && att.email) prev.email = att.email
                if (rec.date > prev.lastDate) prev.lastDate = rec.date
              }
            }
          }
          return [...stats.values()].slice(0, 6).map((p) => {
            const parts: string[] = []
            if (p.email && p.email !== p.name) parts.push(p.email)
            parts.push(p.count > 1 ? `invited ${p.count}x, last ${p.lastDate}` : `last invited ${p.lastDate}`)
            return { name: p.name, role: parts.join(' · ').slice(0, 140) }
          })
        }

        if (!account) {
          if (agendaHits.length === 0) return { kind: 'empty' }
          const latestAgenda = agendaHits[0]
          const companyLabel =
            counterpartOrgs[0]?.replace(/^\w/, (c) => c.toUpperCase()) ||
            latestAgenda.orgs[0]?.replace(/^\w/, (c) => c.toUpperCase()) ||
            title.slice(0, 60)
          const coveredText =
            latestAgenda.coveredSummary ||
            (latestAgenda.coveredTopics?.length ? `Covered: ${latestAgenda.coveredTopics.join(', ')}` : '') ||
            latestAgenda.subject
          return {
            kind: 'ready',
            input: {
              meetingKey,
              company: companyLabel,
              lastMeeting: {
                text: coveredText.slice(0, 140),
                source: latestAgenda.subject.slice(0, MAX_ROLE_SOURCE_CHARS),
                date: latestAgenda.date
              },
              commitments: [],
              people: buildAgendaPeople(new Set()),
              objections: []
            }
          }
        }

        const people: PersonEntity[] = []
        // The exclusion clears a confidential role sidecar but leaves the plain `role` mirror, so roles are read
        // from the sidecar of the entity as stored.
        const stored = new Map<PersonEntity, PersonEntity>()
        const ownPromises: PersonEntity['commitments'] = [] // promises an earlier version filed under the user's name
        for (const slug of account.people.slice(0, MAX_PEOPLE_READ)) {
          const person = await io.person(settings, slug)
          const kept = person ? excludeConfidentialFromEntity(person, confidential) : null
          if (person && kept && !isOwnPerson(kept, me)) {
            people.push(kept)
            stored.set(kept, person)
          } else if (kept && isUsersEntry(kept, settings)) ownPromises.push(...kept.commitments)
        }
        // Promises made in this account's meetings by someone whose company was never said.
        const unstated: PersonEntity['commitments'] = []
        const here = new Set(account.meetings.map((m) => m.file))
        for (const person of (await io.unplaced?.(settings)) ?? []) {
          if (person.account || !person.meetings.some((m) => here.has(m.file))) continue
          const kept = excludeConfidentialFromEntity(person, confidential)
          if (!kept) continue
          const made = kept.commitments.filter((c) => here.has(c.meeting))
          if (isUsersEntry(kept, settings)) ownPromises.push(...made)
          else if (!isOwnPerson(kept, me)) unstated.push(...made)
        }
        const deals: DealEntity[] = []
        for (const slug of account.deals.slice(0, MAX_DEALS_READ)) {
          const deal = await io.deal(settings, slug)
          const kept = deal ? excludeConfidentialFromEntity(deal, confidential) : null
          if (kept) deals.push(kept)
        }

        const refs = new Map<string, MeetingRef>()
        for (const ref of [
          ...account.meetings,
          ...people.flatMap((p) => p.meetings),
          ...deals.flatMap((d) => d.meetings)
        ])
          refs.set(ref.file, ref)
        const fact = (text: string, file: string, date?: string): BriefFact => {
          const ref = refs.get(file)
          return { text, source: ref?.title || fileLabel(file), date: date || ref?.date || null }
        }

        /** The role that renders under the provenance rules, with its meeting and date; null when none does. */
        const roleOf = (person: PersonEntity): string | null => {
          const info = renderNonNumeric(stored.get(person)?.role_provenance, new Set(confidential))
          const value = info.value?.replace(/\s+/g, ' ').trim().slice(0, MAX_ROLE_CHARS)
          if (!info.renders || !value) return null
          const cited =
            info.sourceFile === 'monid-linkedin'
              ? { text: value, source: 'LinkedIn, not confirmed', date: info.date || null }
              : info.sourceFile
                ? fact(value, info.sourceFile, info.date)
                : { text: value, source: sourcelessLabel(info.typed), date: info.date || null }
          return `${value} ${citation({ ...cited, source: cited.source.slice(0, MAX_ROLE_SOURCE_CHARS) })}`
        }

        const latest = [...account.meetings].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0]
        const seen = new Set<string>()
        const commitments: BriefInput['commitments'] = []
        const personNames = new Set(people.flatMap((p) => [p.name, ...p.aliases]).map((n) => norm(n)))
        for (const c of [
          ...ownPromises,
          ...people.flatMap((p) => p.commitments),
          ...unstated,
          ...deals.flatMap((d) => d.commitments)
        ]) {
          const key = c.text.trim().toLowerCase()
          if (c.status !== 'open' || !c.by.trim() || seen.has(key)) continue
          seen.add(key)
          // The user's own words for themselves are yours, and a person read for this brief is theirs. Any other name
          // is kept as a fact under that name: it never becomes a question about who owes what.
          if (ownedByUser(c.by)) commitments.push({ by: 'you', fact: fact(c.text, c.meeting, c.date) })
          else if (c.by.trim().toLowerCase() === 'them' || personNames.has(norm(c.by)))
            commitments.push({ by: 'them', fact: fact(c.text, c.meeting, c.date) })
          else {
            // The mark goes before the text: a long line is cut at its end.
            const who = unstated.includes(c) ? `${c.by.trim()} (company not stated)` : c.by.trim()
            commitments.push({ by: 'other', fact: fact(`${who}: ${c.text}`, c.meeting, c.date) })
          }
        }
        const objections: BriefFact[] = [
          ...people.flatMap((p) => p.stance_trail.filter((s) => s.said && s.kind === 'objection')),
          ...deals.flatMap((d) => d.signals.filter((s) => s.kind === 'objection'))
        ].map((s) => fact(s.statement, s.meeting))

        const latestAgenda = agendaHits[0]
        const latestAccountDate = latest?.date ?? ''
        const lastMeeting: BriefFact | null =
          latestAgenda && (!latest || latestAgenda.date > coachDay(latestAccountDate))
            ? {
                text: (
                  latestAgenda.coveredSummary ||
                  (latestAgenda.coveredTopics?.length
                    ? `${latestAgenda.subject} — ${latestAgenda.coveredTopics.join(', ')}`
                    : latestAgenda.subject)
                ).slice(0, 140),
                source: latestAgenda.subject.slice(0, MAX_ROLE_SOURCE_CHARS),
                date: latestAgenda.date
              }
            : latest
              ? fact(latest.title || fileLabel(latest.file), latest.file, latest.date)
              : null

        // Enrich matched Brain people with email/last-met from agenda when role is absent, plus add any agenda-only attendees.
        const agendaEmailByName = new Map<string, { email?: string; count: number; lastDate: string }>()
        for (const rec of agendaHits) {
          for (const att of rec.attendees) {
            if (!att.name) continue
            const k = norm(att.name)
            const prev = agendaEmailByName.get(k)
            if (!prev) agendaEmailByName.set(k, { email: att.email, count: 1, lastDate: rec.date })
            else {
              prev.count += 1
              if (!prev.email && att.email) prev.email = att.email
              if (rec.date > prev.lastDate) prev.lastDate = rec.date
            }
          }
        }
        const enrichedPeople = people.map((p) => {
          const baseRole = roleOf(p)
          const ag = agendaEmailByName.get(norm(p.name))
          if (!ag) return { name: p.name, role: baseRole }
          const agSuffix = [ag.email, ag.count > 1 ? `${ag.count}x` : `last ${ag.lastDate}`].filter(Boolean).join(' · ')
          if (!baseRole) return { name: p.name, role: agSuffix.slice(0, 140) || null }
          if (ag.email && !baseRole.includes(ag.email)) {
            return { name: p.name, role: `${baseRole} · ${ag.email}`.slice(0, 160) }
          }
          return { name: p.name, role: baseRole }
        })
        const extraAgendaPeople = buildAgendaPeople(personNames)

        const input: BriefInput = {
          meetingKey,
          company: account.name,
          lastMeeting,
          commitments,
          people: [...enrichedPeople, ...extraAgendaPeople].slice(0, MAX_PEOPLE_READ),
          objections
        }
        return { kind: 'ready', input }
      } catch {
        return { kind: 'unavailable' }
      }
    }
  }
}
