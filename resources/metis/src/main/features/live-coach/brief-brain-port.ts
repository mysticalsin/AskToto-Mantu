import { createHash } from 'node:crypto'
import type { AccountEntity, DealEntity, MeetingRef, PersonEntity } from '@shared/brain'
import type { RecallStatus } from '@shared/contracts/memory-partition'
import type { Settings } from '@shared/ipc'
import { ownedByUser } from '@shared/brain-retention-filter'
import { citation, type BriefFact, type BriefInput } from '@shared/live-coach/brief'
import { resolveCoachAccount } from './meeting-context'
import { excludeConfidentialFromEntity } from '../../brain/context-retention'
import { renderNonNumeric } from '../../brain/publish-provenance'

/** What the brief reads from the brain. Production wires the real store; tests pass fakes. */
export interface BrainBriefIo {
  settings(): Settings | null
  recallStatus(settings: Settings): Promise<RecallStatus>
  /** One set per read: the confidential meetings that no brief may mention. */
  confidential(settings: Settings): Promise<ReadonlySet<string>>
  accounts(settings: Settings): Promise<AccountEntity[]>
  person(settings: Settings, slug: string): Promise<PersonEntity | null>
  deal(settings: Settings, slug: string): Promise<DealEntity | null>
  /** The organisation part of the signed-in user's own address; it is never the counterpart. */
  ownOrg?(): string | null
  /** Domains that belong to the signed-in organisation. Never treated as the customer. */
  ownDomains?(): readonly string[]
  /** Former account names from the brain alias map, keyed by slug. */
  aliasToAccount?(): ReadonlyMap<string, string>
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
        const matched = matchAccount(
          await io.accounts(settings),
          title,
          counterpartOrgs,
          domains,
          io.ownDomains?.() ?? [],
          io.aliasToAccount?.() ?? null
        )
        const account = matched ? excludeConfidentialFromEntity(matched, confidential) : null
        if (!account) return { kind: 'empty' }

        const people: PersonEntity[] = []
        // The exclusion clears a confidential role sidecar but leaves the plain `role` mirror, so roles are read
        // from the sidecar of the entity as stored.
        const stored = new Map<PersonEntity, PersonEntity>()
        for (const slug of account.people.slice(0, MAX_PEOPLE_READ)) {
          const person = await io.person(settings, slug)
          const kept = person ? excludeConfidentialFromEntity(person, confidential) : null
          if (person && kept) {
            people.push(kept)
            stored.set(kept, person)
          }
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
          const cited = info.sourceFile
            ? fact(value, info.sourceFile, info.date)
            : { text: value, source: 'edited by you', date: info.date || null }
          return `${value} ${citation({ ...cited, source: cited.source.slice(0, MAX_ROLE_SOURCE_CHARS) })}`
        }

        const latest = [...account.meetings].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0]
        const seen = new Set<string>()
        const commitments: BriefInput['commitments'] = []
        const personNames = new Set(people.flatMap((p) => [p.name, ...p.aliases]).map((n) => norm(n)))
        for (const c of [...people.flatMap((p) => p.commitments), ...deals.flatMap((d) => d.commitments)]) {
          const key = c.text.trim().toLowerCase()
          if (c.status !== 'open' || !c.by.trim() || seen.has(key)) continue
          seen.add(key)
          // The user's own words for themselves are yours, and a person read for this brief is theirs. Any other name
          // is kept as a fact under that name: it never becomes a question about who owes what.
          if (ownedByUser(c.by)) commitments.push({ by: 'you', fact: fact(c.text, c.meeting, c.date) })
          else if (c.by.trim().toLowerCase() === 'them' || personNames.has(norm(c.by)))
            commitments.push({ by: 'them', fact: fact(c.text, c.meeting, c.date) })
          else commitments.push({ by: 'other', fact: fact(`${c.by.trim()}: ${c.text}`, c.meeting, c.date) })
        }
        const objections: BriefFact[] = [
          ...people.flatMap((p) => p.stance_trail.filter((s) => s.kind === 'objection')),
          ...deals.flatMap((d) => d.signals.filter((s) => s.kind === 'objection'))
        ].map((s) => fact(s.statement, s.meeting))

        const input: BriefInput = {
          meetingKey,
          company: account.name,
          lastMeeting: latest ? fact(latest.title || fileLabel(latest.file), latest.file, latest.date) : null,
          commitments,
          people: people.map((p) => ({ name: p.name, role: roleOf(p) })),
          objections
        }
        return { kind: 'ready', input }
      } catch {
        return { kind: 'unavailable' }
      }
    }
  }
}
