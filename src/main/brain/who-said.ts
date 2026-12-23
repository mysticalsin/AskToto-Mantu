/**
 * Who said something is read from the saved speaker labels, never guessed. A person gets a statement only when
 * every line holding its quote carries their name, and the user is never filed as one of their own contacts.
 */
import type { Settings } from '@shared/ipc'
import { ownedByUser } from '@shared/brain-retention-filter'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import type { PersonEntity } from '@shared/brain'
import { readPerson } from './store'

export interface SpeakerLine {
  mine: boolean
  /** The other-side name the transcript gives this line, '' when it gives none. */
  name: string
  text: string
}

const LINE = /^\*\*\[\d\d:\d\d:\d\d(?:\.\d{1,3})?\] (Them|You|Speaker(?: \d+)?)(?: \(([^)]*)\))?:\*\* (.+)$/gm

const fold = (value: string): string =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()

const first = (folded: string): string => folded.split(' ')[0]
const oneWord = (folded: string): boolean => !folded.includes(' ')

export function speakerLines(transcript: string): SpeakerLine[] {
  return [...transcript.matchAll(LINE)].map(([, label, name, text]) => {
    const mine = label === 'You'
    const named = !mine && name && !isAnonymousSpeakerName(name) ? name.trim() : ''
    return { mine, name: named, text: fold(text) }
  })
}

/** Whether `name` is the user. A line carrying that name on the other side proves a namesake instead. */
export function isUser(name: string, userName: string, lines: readonly SpeakerLine[] = []): boolean {
  const who = fold(name)
  const user = fold(userName)
  if (!who || !user) return false
  // Another side speaker with this name, or this first name in a fuller one, may well be who is meant.
  const namesake = (label: string): boolean => label === who || (oneWord(who) && label !== user && first(label) === who)
  if (lines.some((l) => namesake(fold(l.name)))) return false
  return who === user || (oneWord(who) && who === first(user))
}

/**
 * Each promise under one owner word: the user's as 'you'. In a teammate's meeting (`team` is their folder label)
 * 'you' is that teammate, never the user.
 */
export function ownPromiseOwners<T extends { by: string }>(
  list: readonly T[],
  userName: string,
  lines: readonly SpeakerLine[],
  team: string
): T[] {
  return list.map((c) => {
    const by = ownedByUser(c.by) ? team || 'you' : c.by
    return { ...c, by: isUser(by, userName, lines) ? 'you' : by }
  })
}

/** A stored entry that is the user's own: earlier versions filed the user as a contact. Hidden, never deleted. */
export function isUsersEntry(person: { name: string; namesake?: boolean }, s: Settings): boolean {
  return !person.namesake && isUser(person.name, s.profile?.name ?? '')
}

/**
 * The user's own stored entry as it may be read: its promises are real and stay, under no contact's name. Nothing
 * else in it is shown. Null when it holds none.
 */
export function ownLedger(person: PersonEntity): (PersonEntity & { own: true }) | null {
  if (!person.commitments.length) return null
  return {
    ...person,
    own: true,
    name: `Your own name: ${person.name}`,
    aliases: [],
    role: null,
    account: null,
    role_provenance: undefined,
    org_provenance: undefined,
    quotes: [],
    stance_trail: []
  }
}

/** A stored person to show or publish: null for a missing one and for the user's own entry. */
export function readContact(s: Settings, id: string): PersonEntity | null {
  const person = readPerson(s, id)
  return person && !isUsersEntry(person, s) ? person : null
}

/** The one name on every line that holds the quote, or '' when the transcript does not settle it. */
export function spokenBy(quote: string, lines: readonly SpeakerLine[]): string {
  const said = fold(quote).replace(/[\s.!?…,;:"'»«-]+$/u, '')
  if (said.length < 8) return ''
  const holding = lines.filter((l) => l.text.includes(said))
  const names = new Set(holding.map((l) => (l.mine ? '' : l.name)))
  return names.size === 1 ? [...names][0] : ''
}

/** Whether a line's label names this participant. A first name alone counts only when one participant has it. */
export function namesPerson(label: string, person: string, everyone: readonly string[]): boolean {
  const a = fold(label)
  const b = fold(person)
  if (!a) return false
  if (a === b) return true
  if (!(oneWord(a) || oneWord(b)) || first(a) !== first(b)) return false
  return everyone.filter((n) => first(fold(n)) === first(a)).length === 1
}
