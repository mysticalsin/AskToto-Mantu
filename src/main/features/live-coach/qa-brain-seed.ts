import type { AccountEntity, BrainIndex, DealEntity, PersonEntity } from '@shared/brain'
import { AccountEntitySchema, DealEntitySchema, PersonEntitySchema } from '@shared/brain'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import type { CalendarEventWithSensitivity } from '../../calendar'

/** What a seed writes through. Production passes the real brain store of the profile the app was launched with. */
export interface BrainSeedIo {
  writeAccount(slug: string, account: AccountEntity): Promise<void>
  writePerson(slug: string, person: PersonEntity): Promise<void>
  /** Northwind writes one open deal. Older fixtures leave this unset. */
  writeDeal?(slug: string, deal: DealEntity): Promise<void>
  /** The saved meeting itself, so a confidential mark on it is what the brief's exclusion reads. */
  writeMeeting(file: string, markdown: string): Promise<void>
  readIndex(): Promise<BrainIndex>
  writeIndex(index: BrainIndex): Promise<void>
}

const FILE = '2026-11-10-acme-kickoff.md'
const TITLE = 'Acme kickoff'
const DATE = '2026-11-10'
const MEETING = { file: FILE, date: DATE, title: TITLE }

const meetingMarkdown = (confidential: boolean): string =>
  `---\ntitle: ${TITLE}\ndate: ${DATE}\n${confidential ? 'confidential: true\n' : ''}---\n\nSynthetic meeting used by the QA harness.\n`

/**
 * One account, two people, one past meeting with two open commitments (one each side) and one objection. Synthetic:
 * the names belong to no real company or person.
 */
export function acmeEntities(): { account: AccountEntity; people: Record<string, PersonEntity> } {
  const account = AccountEntitySchema.parse({
    id: 'acme-corp',
    name: 'Acme Corp',
    aliases: ['Acme'],
    people: ['dana-reyes', 'lee-chen'],
    meetings: [MEETING]
  })
  const dana = PersonEntitySchema.parse({
    id: 'dana-reyes',
    name: 'Dana Reyes',
    role: 'VP Operations',
    role_provenance: { value: 'VP Operations', source_file: FILE, date: DATE },
    account: 'Acme Corp',
    meetings: [MEETING],
    commitments: [{ text: 'Send the security questionnaire', by: 'them', date: DATE, meeting: FILE, status: 'open' }],
    stance_trail: [
      { meeting: FILE, kind: 'objection', statement: 'Worried the rollout will slow the support team', said: true }
    ]
  })
  const lee = PersonEntitySchema.parse({
    id: 'lee-chen',
    name: 'Lee Chen',
    role: 'IT Director',
    role_provenance: { value: 'IT Director', source_file: FILE, date: DATE },
    account: 'Acme Corp',
    meetings: [MEETING],
    commitments: [{ text: 'Send the pricing proposal', by: 'you', date: DATE, meeting: FILE, status: 'open' }]
  })
  return { account, people: { 'dana-reyes': dana, 'lee-chen': lee } }
}

/** The calendar the harness stands in with: the account's meeting, a few minutes away, not restricted. */
export function acmeCalendar(nowMs: number): CalendarEventWithSensitivity[] {
  const startMs = nowMs + 8 * 60_000
  return [
    {
      subject: 'Acme weekly sync',
      startMs,
      endMs: startMs + 30 * 60_000,
      allDay: false,
      sensitivity: 'normal',
      attendeeOrgs: []
    }
  ]
}

const NW_KICKOFF = '2026-09-14-northwind-kickoff.md'
const NW_PRICING = '2026-10-20-northwind-pricing.md'

/** Fictional account used only by the QA harness. No real company, person or deal. */
export function northwindEntities(): {
  account: AccountEntity
  people: Record<string, PersonEntity>
  deal: DealEntity
} {
  const kickoff = { file: NW_KICKOFF, date: '2026-09-14', title: 'Kickoff: warehouse pilot agreed' }
  const pricing = { file: NW_PRICING, date: '2026-10-20', title: 'Pricing review: security questionnaire still open' }
  const account = AccountEntitySchema.parse({
    id: 'northwind-example',
    name: 'Northwind Example',
    aliases: ['Northwind', 'northwind.example'],
    sector: 'logistics',
    people: ['avery-quinn', 'sam-ortiz'],
    deals: ['warehouse-pilot'],
    meetings: [kickoff, pricing],
    win_reasons: [
      {
        statement: 'A regional distributor cut receiving time after the same pilot.',
        quote: '',
        meeting: NW_KICKOFF
      }
    ]
  })
  const avery = PersonEntitySchema.parse({
    id: 'avery-quinn',
    name: 'Avery Quinn',
    role: 'Operations Lead',
    role_provenance: { value: 'Operations Lead', source_file: NW_KICKOFF, date: '2026-09-14' },
    account: 'Northwind Example',
    meetings: [kickoff],
    commitments: [{ text: 'Send the pilot scope', by: 'them', date: '2026-09-14', meeting: NW_KICKOFF, status: 'open' }]
  })
  const sam = PersonEntitySchema.parse({
    id: 'sam-ortiz',
    name: 'Sam Ortiz',
    role: 'Finance Partner',
    role_provenance: { value: 'Finance Partner', source_file: NW_PRICING, date: '2026-10-20' },
    account: 'Northwind Example',
    meetings: [pricing],
    commitments: [{ text: 'Send the pricing note', by: 'you', date: '2026-10-20', meeting: NW_PRICING, status: 'open' }]
  })
  const deal = DealEntitySchema.parse({
    id: 'warehouse-pilot',
    name: 'Warehouse pilot',
    account: 'Northwind Example',
    stage: 'Proposal',
    outcome: 'open',
    meetings: [kickoff]
  })
  return { account, people: { 'avery-quinn': avery, 'sam-ortiz': sam }, deal }
}

/** The harness calendar for Northwind Example: the company is in the title and one attendee uses its domain. */
export function northwindCalendar(nowMs: number): CalendarEventWithSensitivity[] {
  const startMs = nowMs + 8 * 60_000
  return [
    {
      subject: 'Northwind Example quarterly review',
      startMs,
      endMs: startMs + 30 * 60_000,
      allDay: false,
      sensitivity: 'normal',
      attendeeOrgs: ['northwind'],
      attendeeDomains: ['northwind.example']
    }
  ]
}

/**
 * Writes the fixture into the brain store `io` points at, and nothing else. `acme-account-confidential` writes the same
 * account with its meeting file marked confidential, which is how QA checks the exclusion. Returns false on any failure.
 */
export async function seedBrainFixture(fixture: QaBrainFixture, io: BrainSeedIo): Promise<boolean> {
  try {
    if (fixture === 'northwind-example') {
      if (!io.writeDeal) return false
      const { account, people, deal } = northwindEntities()
      await io.writeMeeting(NW_KICKOFF, '---\ntitle: Kickoff\ndate: 2026-09-14\n---\n\nSynthetic kickoff.\n')
      await io.writeMeeting(NW_PRICING, '---\ntitle: Pricing\ndate: 2026-10-20\n---\n\nSynthetic pricing review.\n')
      for (const [slug, person] of Object.entries(people)) await io.writePerson(slug, person)
      await io.writeDeal('warehouse-pilot', deal)
      await io.writeAccount('northwind-example', account)
      const index = await io.readIndex()
      const at = Date.now()
      await io.writeIndex({
        ...index,
        ingested: {
          ...index.ingested,
          [NW_KICKOFF]: { at, ok: true },
          [NW_PRICING]: { at, ok: true }
        },
        revision: index.revision + 1
      })
      return true
    }
    const { account, people } = acmeEntities()
    await io.writeMeeting(FILE, meetingMarkdown(fixture === 'acme-account-confidential'))
    for (const [slug, person] of Object.entries(people)) await io.writePerson(slug, person)
    await io.writeAccount('acme-corp', account)
    const index = await io.readIndex()
    await io.writeIndex({
      ...index,
      ingested: { ...index.ingested, [FILE]: { at: Date.now(), ok: true } },
      revision: index.revision + 1
    })
    return true
  } catch {
    return false
  }
}
