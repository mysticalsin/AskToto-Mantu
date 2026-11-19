import type { AccountEntity, BrainIndex, PersonEntity } from '@shared/brain'
import { AccountEntitySchema, PersonEntitySchema } from '@shared/brain'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import type { CalendarEventWithSensitivity } from '../../calendar'

/** What a seed writes through. Production passes the real brain store of the profile the app was launched with. */
export interface BrainSeedIo {
  writeAccount(slug: string, account: AccountEntity): Promise<void>
  writePerson(slug: string, person: PersonEntity): Promise<void>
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
    stance_trail: [{ meeting: FILE, kind: 'objection', statement: 'Worried the rollout will slow the support team' }]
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

/**
 * Writes the fixture into the brain store `io` points at, and nothing else. `acme-account-confidential` writes the same
 * account with its meeting file marked confidential, which is how QA checks the exclusion. Returns false on any failure.
 */
export async function seedBrainFixture(fixture: QaBrainFixture, io: BrainSeedIo): Promise<boolean> {
  try {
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
