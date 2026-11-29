import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aliasMeetingSend,
  armMeetingSend,
  declineArmedMeetingSends,
  meetingSendAgreed,
  meetingSendChoice,
  meetingSendDeclined,
  reloadMeetingSendConsentFromDisk,
  setMeetingSendChoice,
  setMeetingSendConsentPathForTests
} from '../meeting-send-consent'

describe('meeting send grant persistence', () => {
  let file = ''

  afterEach(() => {
    setMeetingSendConsentPathForTests(null)
  })

  function fresh(): void {
    const dir = mkdtempSync(join(tmpdir(), 'metis-consent-'))
    file = join(dir, 'meeting-send-consent.json')
    setMeetingSendConsentPathForTests(file)
  }

  it('keeps Agree and Don\'t send across a re-read, and leaves other meetings alone', () => {
    fresh()
    expect(meetingSendAgreed('meeting-a')).toBe(false)
    expect(meetingSendChoice('')).toBe(null)
    setMeetingSendChoice('meeting-a', 'agree')
    setMeetingSendChoice('meeting-b', 'decline')
    reloadMeetingSendConsentFromDisk()
    expect(meetingSendAgreed('meeting-a')).toBe(true)
    expect(meetingSendDeclined('meeting-b')).toBe(true)
    expect(meetingSendAgreed('meeting-b')).toBe(false)
    expect(meetingSendAgreed('meeting-c')).toBe(false)
  })

  it('treats quit of an armed meeting as a durable Don\'t send', () => {
    fresh()
    armMeetingSend('live-9')
    expect(declineArmedMeetingSends()).toEqual(['live-9'])
    reloadMeetingSendConsentFromDisk()
    expect(meetingSendChoice('live-9')).toBe('decline')
    expect(meetingSendAgreed('live-9')).toBe(false)
  })

  it('shares one grant between the live start id and the saved file', () => {
    fresh()
    setMeetingSendChoice('100', 'agree')
    aliasMeetingSend('100', '100-notes.md')
    reloadMeetingSendConsentFromDisk()
    expect(meetingSendAgreed('100-notes.md')).toBe(true)
    expect(meetingSendAgreed('other.md')).toBe(false)
  })
})
