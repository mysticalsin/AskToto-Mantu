import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { coachSwitchedOn } from './coach-gate'

describe('coachSwitchedOn', () => {
  it('is false for fresh settings and true only for an explicit yes', () => {
    expect(coachSwitchedOn(DEFAULT_SETTINGS)).toBe(false)
    expect(coachSwitchedOn({ liveCoach: false })).toBe(false)
    expect(coachSwitchedOn({ liveCoach: true })).toBe(true)
    expect(coachSwitchedOn({} as never)).toBe(false)
  })
})
