import { describe, expect, it } from 'vitest'
import { autoRecordMeetingsDesc } from './auto-record-copy'

describe('auto record meetings copy', () => {
  it('says a signed-in calendar can start a recording', () => {
    expect(autoRecordMeetingsDesc({ signedIn: true, savedOn: false })).toBe(
      'Starts recording when a calendar meeting begins.'
    )
  })

  it('does not say a recording starts before Microsoft sign-in is set up', () => {
    expect(autoRecordMeetingsDesc({ signedIn: false, savedOn: false })).toBe(
      'This stays off until Microsoft sign-in is set up below.'
    )
    expect(autoRecordMeetingsDesc({ signedIn: false, savedOn: true })).toBe(
      'This cannot start until Microsoft sign-in is set up below.'
    )
    for (const text of [
      autoRecordMeetingsDesc({ signedIn: false, savedOn: false }),
      autoRecordMeetingsDesc({ signedIn: false, savedOn: true }),
      autoRecordMeetingsDesc({ signedIn: null, savedOn: false }),
      autoRecordMeetingsDesc({ signedIn: true, savedOn: true })
    ]) {
      expect(text).not.toMatch(/[\u2013\u2014]/)
    }
  })
})
