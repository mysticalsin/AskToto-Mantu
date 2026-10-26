import type { MeetingNotes } from './notes'

export type DeliveryPref = 'email' | 'vault' | 'both' | 'none'
export interface Recipient {
  userId: string
  /** Verified address; required for the email channel. */
  email?: string
  /** Signed opt-in. A roster member who never enrolled is not a Recipient at all. */
  enrolled: boolean
  delivery: DeliveryPref
  /**
   * Private Métis context the recipient's own app may have attached. It is accepted so callers can pass their
   * whole record, and it is NEVER copied into a package (shared content only).
   */
  privateContext?: string
}
export interface DeliveryPackage {
  userId: string
  channel: 'email' | 'vault'
  meetingKey: string
  to?: string
  subject: string
  /** Shared content only: notes (overview, key points, action items) plus the markdown export. */
  body: { notes: MeetingNotes; markdown: string }
}

export function buildDeliveryPackages(input: {
  meetingKey: string
  title: string
  notes: MeetingNotes
  markdown: string
  recipients: Recipient[]
}): DeliveryPackage[] {
  const out: DeliveryPackage[] = []
  const seen = new Set<string>()
  for (const r of input.recipients) {
    if (!r.enrolled || r.delivery === 'none' || seen.has(r.userId)) continue
    seen.add(r.userId)
    const base = {
      userId: r.userId,
      meetingKey: input.meetingKey,
      subject: `Notes: ${input.title}`,
      body: { notes: input.notes, markdown: input.markdown }
    }
    if (r.delivery === 'vault' || r.delivery === 'both') out.push({ ...base, channel: 'vault' })
    if ((r.delivery === 'email' || r.delivery === 'both') && r.email) {
      out.push({ ...base, channel: 'email', to: r.email })
    }
  }
  return out
}
