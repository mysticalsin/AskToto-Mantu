/**
 * Who was forgotten, as the calendar memory keeps it: salted hashes. They keep a later reading of the calendar from
 * bringing the person back, and tell nobody who it was.
 */
import { createHash } from 'node:crypto'
import type { AgendaMemoryAttendee } from '@shared/brain'
import { normNameKey } from './agenda-text'

/** What an event is called once its title named a forgotten person. */
export const UNNAMED_EVENT = 'Past meeting'
const MAX_NAME_WORDS = 8

export function hashSuppressedToken(salt: string, normalized: string): string {
  return createHash('sha256').update(`${salt}:${normalized}`).digest('hex')
}

/** Both by the rules of the erasure itself (forgetPersonFromAgendaMemory). */
export interface ForgottenPeople {
  attendee: (att: AgendaMemoryAttendee) => boolean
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
    attendee: ({ email = '', name = '' }) => {
      const local = normNameKey(email.split('@')[0])
      return has(email.toLowerCase()) || has(normNameKey(name)) || (local.includes(' ') && has(local))
    },
    title: (text) => {
      const addresses = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._%+'-]*@[\p{L}\p{N}.-]*[\p{L}\p{N}]/gu)
      if (addresses?.some(has)) return true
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
