import { describe, expect, it } from 'vitest'
import { coachDay } from '@shared/live-coach/coach-day'
import { endedInvites, isOwnPerson } from './past-invites'

const HOUR = 3_600_000

describe('what a calendar invite may claim', () => {
  it('counts only meetings that are over, so the meeting under way is not a past one', () => {
    const now = 1_800_000_000_000
    const rec = (subject: string, endMs: number) => ({ subject, endMs })
    expect(endedInvites([rec('past', now - HOUR), rec('now', now + HOUR)], now).map((r) => r.subject)).toEqual(['past'])
  })

  it('knows the user by address, by full name, and by a one word profile name outside the other company', () => {
    const me = { email: 'alex@initech.example', names: ['Alex'], company: 'Northwind' }
    expect(isOwnPerson({ name: 'Someone', email: 'ALEX@initech.example' }, me)).toBe(true)
    expect(isOwnPerson({ name: 'alex' }, me)).toBe(true)
    expect(isOwnPerson({ name: 'Alex Martin', email: 'alex.martin@fabrikam.example' }, me)).toBe(true)
    expect(isOwnPerson({ name: 'Alex Chen', email: 'alex.chen@northwind.example' }, me)).toBe(false)
    expect(isOwnPerson({ name: 'Alex Chen' }, me)).toBe(false)
    expect(isOwnPerson({ name: 'Tom Baker', email: 'tom@fabrikam.example' }, me)).toBe(false)
    expect(isOwnPerson({ name: 'Alex Morgan' }, { names: ['Alex Martin'] })).toBe(false)
  })

  it('writes a day, not a timestamp', () => {
    expect(coachDay('2026-11-10')).toBe('2026-11-10')
    expect(coachDay('2026-11-10T15:00:00.000Z')).toBe('2026-11-10')
    expect(coachDay('undated')).toBe('undated')
  })
})
