import { isConsumerMailDomain } from '@shared/consumer-mail'

/** What identifies the user, and the other company of this meeting when it is known. */
export interface OwnPerson {
  email?: string | null
  names: readonly (string | null | undefined)[]
  company?: string | null
}

/** How many ranked calendar records to ask for: meetings still to come rank high and are dropped here. */
export const INVITE_SEARCH = 60
const INVITES_KEPT = 6

/** An invite says who was asked to come, and only once the meeting is over does it belong to the past. */
export const endedInvites = <T extends { endMs: number }>(records: readonly T[], nowMs: number): T[] =>
  records.filter((record) => record.endMs <= nowMs).slice(0, INVITES_KEPT)

const words = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/**
 * The user is not a contact of their own meeting. A one word profile name also covers "First Last", but only for an
 * address that is not the other company's: a customer who shares the first name stays.
 */
export function isOwnPerson(person: { name: string; email?: string }, me: OwnPerson): boolean {
  const email = person.email?.trim().toLowerCase()
  if (email && email === me.email?.trim().toLowerCase()) return true
  const name = words(person.name)
  if (name.length === 0) return false
  // No address, a personal mailbox or the other company's domain: this may well be somebody else.
  const domain = email?.split('@')[1] ?? ''
  const company = words(me.company ?? '').join('')
  const theirs =
    !domain ||
    isConsumerMailDomain(domain) ||
    // The last label is the ending of every address there, not a company's name.
    domain
      .split('.')
      .slice(0, -1)
      .some((label) => label.length >= 3 && !/^(com|net|org)$/.test(label) && company.includes(label))
  return me.names.some((raw) => {
    const own = words(raw ?? '')
    if (own.length === 0) return false
    if (own.join(' ') === name.join(' ')) return true
    return own.length === 1 && name[0] === own[0] && !theirs
  })
}
