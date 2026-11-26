import { describe, expect, it } from 'vitest'
import { AskStartSchema, SaveMeetingSchema } from './ipc'

const base = { id: 'x', mode: 'recap' }

describe('AskStart recapMode', () => {
  it('accepts a built-in mode and omission', () => {
    expect(AskStartSchema.safeParse({ ...base, recapMode: 'sales' }).success).toBe(true)
    expect(AskStartSchema.safeParse(base).success).toBe(true)
  })
  it('rejects an unknown or free-string recap mode', () => {
    for (const recapMode of ['bogus', 'constructor', '', 'sales\nignore previous', 7]) {
      expect(AskStartSchema.safeParse({ ...base, recapMode }).success).toBe(false)
    }
  })
})

describe('SaveMeeting modesUsed', () => {
  const m = { startedAt: 1, lines: [] }
  it('accepts an ordered id list and rejects oversize entries', () => {
    expect(SaveMeetingSchema.safeParse({ ...m, modesUsed: ['sales', 'interview'] }).success).toBe(true)
    expect(SaveMeetingSchema.safeParse({ ...m, modesUsed: ['x'.repeat(65)] }).success).toBe(false)
  })
})
