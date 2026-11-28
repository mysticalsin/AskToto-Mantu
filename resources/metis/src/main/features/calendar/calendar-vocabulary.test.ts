import { writeFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const diskWrites = vi.hoisted(() => [] as string[])
const audit = vi.hoisted(() => vi.fn())

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const note = (file: unknown): void => {
    diskWrites.push(String(file ?? ''))
  }
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      note(args[0])
      return actual.writeFileSync(...args)
    },
    appendFileSync: (...args: Parameters<typeof actual.appendFileSync>) => {
      note(args[0])
      return actual.appendFileSync(...args)
    }
  }
})
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/u7r-calendar-vocab' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../logger', () => ({ auditLog: audit, mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import {
  calendarVocabularyTerms,
  clearCalendarVocabulary,
  configureCalendarVocabulary,
  installCalendarVocabularyProvider,
  sanitizeAttendeeDisplayName,
  updateCalendarVocabulary
} from './calendar-vocabulary'

const NOW = Date.parse('2026-11-26T15:00:00Z')
const MIN = 60_000
const NAME = 'Priya Nair (External) <priya@contoso.example>'

function meeting(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sensitivity: 'normal',
    isCancelled: false,
    responseStatus: { response: 'accepted' },
    startMs: NOW,
    endMs: NOW + 30 * MIN,
    attendees: [{ emailAddress: { name: NAME } }],
    ...over
  }
}

describe('calendar attendee vocabulary', () => {
  beforeEach(() => {
    diskWrites.length = 0
    audit.mockClear()
    vi.stubGlobal('fetch', vi.fn())
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    clearCalendarVocabulary()
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW,
      accountKey: () => 'acct'
    })
  })

  it('cleans active-window display names and returns them when signed in with bias on', () => {
    expect(sanitizeAttendeeDisplayName(NAME)).toBe('Priya Nair')
    expect(sanitizeAttendeeDisplayName('Ann @ Acme')).toBe('Ann Acme')
    expect(sanitizeAttendeeDisplayName('!!!')).toBeNull()
    expect(sanitizeAttendeeDisplayName('A')).toBeNull()
    expect(sanitizeAttendeeDisplayName(`X${'a'.repeat(64)}`)).toBeNull()
    updateCalendarVocabulary(
      [
        meeting(),
        {
          ...meeting(),
          start: { dateTime: '2026-11-26T15:00:00Z' },
          end: { dateTime: '2026-11-26T15:30:00Z' },
          attendees: [{ emailAddress: { name: 'Lee\u0000 Chen (Guest)' } }]
        }
      ],
      NOW
    )
    expect(calendarVocabularyTerms(NOW)).toEqual(['Priya Nair', 'Lee Chen'])
    const logs = [audit, console.log, console.info, console.warn, console.error, console.debug]
      .flatMap((fn) => vi.mocked(fn).mock.calls)
      .map((args) => args.map(String).join(' '))
      .join('\n')
    expect(logs).not.toMatch(/Priya|priya@|Lee Chen/i)
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(diskWrites).toEqual([])
    expect(writeFileSync).toBeTypeOf('function')
  })

  it('drops private, confidential, cancelled, declined, and out-of-window meetings', () => {
    updateCalendarVocabulary(
      [
        meeting({ sensitivity: 'private', attendees: [{ emailAddress: { name: 'Private Person' } }] }),
        meeting({ sensitivity: 'Confidential', attendees: [{ emailAddress: { name: 'Secret Person' } }] }),
        meeting({ isCancelled: true, attendees: [{ emailAddress: { name: 'Cancelled Person' } }] }),
        meeting({
          responseStatus: { response: 'declined' },
          attendees: [{ emailAddress: { name: 'Declined Person' } }]
        }),
        meeting({
          startMs: NOW + 61 * MIN,
          endMs: NOW + 90 * MIN,
          attendees: [{ emailAddress: { name: 'Future Person' } }]
        }),
        meeting({
          startMs: NOW - 90 * MIN,
          endMs: NOW - 16 * MIN,
          attendees: [{ emailAddress: { name: 'Past Person' } }]
        }),
        meeting({
          startMs: NOW + 60 * MIN,
          endMs: NOW + 70 * MIN,
          attendees: [{ emailAddress: { name: 'Edge Future' } }]
        }),
        meeting({
          startMs: NOW - 40 * MIN,
          endMs: NOW - 15 * MIN + 1,
          attendees: [{ emailAddress: { name: 'Edge Past' } }]
        })
      ],
      NOW
    )
    expect(calendarVocabularyTerms(NOW)).toEqual(['Edge Future', 'Edge Past'])
  })

  it('returns nothing when bias is off and keeps the names for when bias turns on', () => {
    updateCalendarVocabulary([meeting()], NOW)
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: false }),
      now: () => NOW
    })
    expect(calendarVocabularyTerms(NOW)).toEqual([])
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW
    })
    expect(calendarVocabularyTerms(NOW)).toEqual(['Priya Nair'])
  })

  it('wipes cached names on sign-out so the next sign-in cannot see them', () => {
    updateCalendarVocabulary([meeting()], NOW)
    configureCalendarVocabulary({
      requireAuth: () => false,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW
    })
    expect(calendarVocabularyTerms(NOW)).toEqual([])
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW
    })
    expect(calendarVocabularyTerms(NOW)).toEqual([])
  })

  it('drops the previous account names when the signed-in account changes', () => {
    let account = 'alice'
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW,
      accountKey: () => account
    })
    updateCalendarVocabulary([meeting()], NOW)
    expect(calendarVocabularyTerms(NOW)).toEqual(['Priya Nair'])
    account = 'bob'
    expect(calendarVocabularyTerms(NOW)).toEqual([])
    updateCalendarVocabulary([meeting({ attendees: [{ emailAddress: { name: 'Bob Colleague' } }] })], NOW)
    expect(calendarVocabularyTerms(NOW)).toEqual(['Bob Colleague'])
  })

  it('wipes names when the account key cannot be read', () => {
    updateCalendarVocabulary([meeting()], NOW)
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW,
      accountKey: () => {
        throw new Error('auth unavailable')
      }
    })
    expect(calendarVocabularyTerms(NOW)).toEqual([])
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW,
      accountKey: () => 'acct'
    })
    expect(calendarVocabularyTerms(NOW)).toEqual([])
  })

  it('clears immediately and prunes expired names so they do not return', () => {
    updateCalendarVocabulary([meeting({ endMs: NOW + 10 * MIN })], NOW)
    expect(calendarVocabularyTerms(NOW + 10 * MIN)).toEqual(['Priya Nair'])
    expect(calendarVocabularyTerms(NOW + 25 * MIN)).toEqual([])
    expect(calendarVocabularyTerms(NOW + 10 * MIN)).toEqual([])
    updateCalendarVocabulary([meeting()], NOW)
    clearCalendarVocabulary()
    expect(calendarVocabularyTerms(NOW)).toEqual([])
  })

  it('keeps at most 40 unique names and the first spelling', () => {
    const events = Array.from({ length: 41 }, (_, i) =>
      meeting({ attendees: [{ emailAddress: { name: `Person ${String(i).padStart(2, '0')}` } }] })
    )
    events.push(meeting({ attendees: [{ emailAddress: { name: 'person 00' } }] }))
    updateCalendarVocabulary(events, NOW)
    const terms = calendarVocabularyTerms(NOW)
    expect(terms).toHaveLength(40)
    expect(terms[0]).toBe('Person 00')
    expect(terms).not.toContain('person 00')
    expect(terms).not.toContain('Person 40')
  })

  it('registers a read-only provider that applies the same gates', async () => {
    updateCalendarVocabulary([meeting()], NOW)
    const register = vi.fn()
    installCalendarVocabularyProvider(register)
    expect(register).toHaveBeenCalledWith('calendar-attendees', expect.any(Object))
    const provider = register.mock.calls[0][1] as { getTerms: () => Promise<string[]> }
    expect(await provider.getTerms()).toEqual(['Priya Nair'])
    configureCalendarVocabulary({
      requireAuth: () => false,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW
    })
    expect(await provider.getTerms()).toEqual([])
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => NOW
    })
    expect(await provider.getTerms()).toEqual([])
  })
})
