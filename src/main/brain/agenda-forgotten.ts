/**
 * Who was forgotten, as the calendar memory keeps it: salted hashes. They keep a later reading of the calendar from
 * bringing the person back, and tell nobody who it was.
 */
import { createHash } from 'node:crypto'
import type { AgendaMemoryAttendee } from '@shared/brain'
import { normNameKey } from './agenda-text'

/** What an event is called once its title named a forgotten person. */
export const UNNAMED_EVENT = 'Past meeting'
const MAX_NAME_WORDS = 6

export function hashSuppressedToken(salt: string, normalized: string): string {
  return createHash('sha256').update(`${salt}:${normalized}`).digest('hex')
}

export interface ForgottenPeople {
  attendee: (att: AgendaMemoryAttendee) => boolean
  /** By the rule of the erasure itself: whole words, four characters at least. */
  title: (text: string) => boolean
}

/** Null while nobody was forgotten. */
export function forgottenPeople(store: {
  suppressed_salt?: string
  suppressed_hashes?: string[]
}): ForgottenPeople | null {
  const { suppressed_salt: salt, suppressed_hashes: hashes } = store
  if (!salt || !hashes?.length) return null
  const kept = new Set(hashes)
  const has = (text: string): boolean => text.length > 0 && kept.has(hashSuppressedToken(salt, text))
  return {
    attendee: ({ email, name }) => has(email?.toLowerCase() ?? '') || has(normNameKey(name ?? '')),
    title: (text) => {
      if ((text.toLowerCase().match(/[^\s<>(),;:]+@[^\s<>(),;:]+/g) ?? []).some(has)) return true
      const words = normNameKey(text).split(' ')
      for (let from = 0; from < words.length; from += 1) {
        for (let to = from + 1; to <= Math.min(words.length, from + MAX_NAME_WORDS); to += 1) {
          const name = words.slice(from, to).join(' ')
          if (name.length >= 4 && has(name)) return true
        }
      }
      return false
    }
  }
}
