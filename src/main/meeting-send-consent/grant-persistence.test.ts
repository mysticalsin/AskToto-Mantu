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

  it("keeps Agree and Don't send across a re-read, and leaves other meetings alone", async () => {
    fresh()
    expect(meetingSendAgreed('meeting-a')).toBe(false)
    expect(meetingSendChoice('')).toBe(null)
    await setMeetingSendChoice('meeting-a', 'agree')
    await setMeetingSendChoice('meeting-b', 'decline')
    await reloadMeetingSendConsentFromDisk()
    expect(meetingSendAgreed('meeting-a')).toBe(true)
    expect(meetingSendDeclined('meeting-b')).toBe(true)
    expect(meetingSendAgreed('meeting-b')).toBe(false)
    expect(meetingSendAgreed('meeting-c')).toBe(false)
  })

  it("treats quit of an armed meeting as a durable Don't send", async () => {
    fresh()
    armMeetingSend('live-9')
    expect(await declineArmedMeetingSends()).toEqual(['live-9'])
    await reloadMeetingSendConsentFromDisk()
    expect(meetingSendChoice('live-9')).toBe('decline')
    expect(meetingSendAgreed('live-9')).toBe(false)
  })

  it('shares one grant between the live start id and the saved file', async () => {
    fresh()
    await setMeetingSendChoice('100', 'agree')
    await aliasMeetingSend('100', '100-notes.md')
    await reloadMeetingSendConsentFromDisk()
    expect(meetingSendAgreed('100-notes.md')).toBe(true)
    expect(meetingSendAgreed('other.md')).toBe(false)
  })
})
