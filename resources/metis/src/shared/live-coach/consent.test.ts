import { describe, expect, it } from 'vitest'
import {
  ConsentGetRequestSchema,
  ConsentReplySchema,
  ConsentSetRequestSchema,
  coachMayRun,
  meetingKeyOf
} from './consent'

describe('coachMayRun', () => {
  it('lets the coach run only after an explicit yes', () => {
    expect(coachMayRun('accepted')).toBe(true)
    expect(coachMayRun('unset')).toBe(false)
    expect(coachMayRun('refused')).toBe(false)
  })
})

describe('meetingKeyOf', () => {
  it('is the start time as whole milliseconds', () => {
    expect(meetingKeyOf(1_700_000_000_000)).toBe('1700000000000')
    expect(meetingKeyOf(1_700_000_000_000.9)).toBe('1700000000000')
  })
})

describe('consent payloads', () => {
  it('accept only a numeric meeting key and no extra fields', () => {
    expect(ConsentGetRequestSchema.safeParse({ meetingKey: '1700000000000' }).success).toBe(true)
    expect(ConsentGetRequestSchema.safeParse({ meetingKey: 'abc' }).success).toBe(false)
    expect(ConsentGetRequestSchema.safeParse({ meetingKey: '1', extra: true }).success).toBe(false)
  })

  it('a set request names accepted or refused, never unset', () => {
    expect(ConsentSetRequestSchema.safeParse({ meetingKey: '1', state: 'accepted' }).success).toBe(true)
    expect(ConsentSetRequestSchema.safeParse({ meetingKey: '1', state: 'refused' }).success).toBe(true)
    expect(ConsentSetRequestSchema.safeParse({ meetingKey: '1', state: 'unset' }).success).toBe(false)
  })

  it('a reply carries one of the three states', () => {
    expect(ConsentReplySchema.safeParse({ state: 'unset' }).success).toBe(true)
    expect(ConsentReplySchema.safeParse({ state: 'yes' }).success).toBe(false)
  })
})
