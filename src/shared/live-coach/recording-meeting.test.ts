import { describe, expect, it } from 'vitest'
import { recordingIsThatMeeting } from './consent'

const START = 1_800_000_000_000
const MINUTE = 60_000

describe('which calendar meeting a recording is timed by', () => {
  it('takes a recording started around the calendar start', () => {
    expect(recordingIsThatMeeting(String(START + 90_000), String(START))).toBe(true)
    expect(recordingIsThatMeeting(String(START - 9 * MINUTE), String(START))).toBe(true)
  })

  it('leaves a recording started well away from it alone', () => {
    expect(recordingIsThatMeeting(String(START + 11 * MINUTE), String(START))).toBe(false)
    expect(recordingIsThatMeeting('manual', String(START))).toBe(false)
  })
})
