import { createHash } from 'node:crypto'
import type { AccountEntity, DealEntity, MeetingRef, PersonEntity } from '@shared/brain'
import type { RecallStatus } from '@shared/contracts/memory-partition'
import type { Settings } from '@shared/ipc'
import { ownedByUser } from '@shared/brain-retention-filter'
import type { BriefFact, BriefInput } from '@shared/live-coach/brief'
import { excludeConfidentialFromEntity } from '../../brain/context-retention'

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
}

export type BrainBriefRead = { kind: 'ready'; input: BriefInput } | { kind: 'empty' } | { kind: 'unavailable' }

export interface BrainBriefPort {
  read(query: { meetingKey: string; title: string; orgs: readonly string[] }): Promise<BrainBriefRead>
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

const MIN_NAME_CHARS = 3
const MAX_PEOPLE_READ = 12
const MAX_DEALS_READ = 6

/** The account named by the event title or by an attendee's organisation. The longest matching name wins. */
function matchAccount(
  accounts: readonly AccountEntity[],
  title: string,
  orgs: readonly string[]
): AccountEntity | null {
  const hay = [norm(title), ...orgs.map(norm)]
  let best: { account: AccountEntity; length: number } | null = null
  for (const account of accounts) {
    for (const name of [account.name, ...account.aliases]) {
      const needle = norm(name)
      if (needle.trim().length < MIN_NAME_CHARS || !hay.some((h) => h.includes(needle))) continue
      if (!best || needle.length > best.length) best = { account, length: needle.length }
    }
  }
  return best?.account ?? null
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
    async read({ meetingKey, title, orgs }) {
      try {
        const settings = io.settings()
        if (!settings) return { kind: 'unavailable' }
        const status = await io.recallStatus(settings)
        if (status !== 'ok' && status !== 'partition-empty') return { kind: 'unavailable' }
        if (status === 'partition-empty') return { kind: 'empty' }
        const confidential = await io.confidential(settings)
        const own = io.ownOrg?.()
        const counterpartOrgs = own ? orgs.filter((o) => o.toLowerCase() !== own.toLowerCase()) : orgs
        const matched = matchAccount(await io.accounts(settings), title, counterpartOrgs)
        const account = matched ? excludeConfidentialFromEntity(matched, confidential) : null
        if (!account) return { kind: 'empty' }

        const people: PersonEntity[] = []
        for (const slug of account.people.slice(0, MAX_PEOPLE_READ)) {
          const person = await io.person(settings, slug)
          const kept = person ? excludeConfidentialFromEntity(person, confidential) : null
          if (kept) people.push(kept)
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
          people: people.map((p) => ({ name: p.name, role: p.role })),
          objections
        }
        return { kind: 'ready', input }
      } catch {
        return { kind: 'unavailable' }
      }
    }
  }
}
