import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  declineOpenMeetingSend,
  meetingFileId,
  meetingSendAgreed,
  meetingSendDeclined,
  noteMeetingSendChoice,
  noteMeetingSendChoices,
  setOpenMeetingSendId
} from './meeting-send-consent'

describe('meetingFileId', () => {
  it('takes the basename of a Unix meeting path', () => {
    expect(meetingFileId('/Users/x/Meetings/100-notes.md')).toBe('100-notes.md')
  })

  it('takes the basename of a Windows meeting path', () => {
    expect(meetingFileId('C:\\Users\\x\\Meetings\\100-notes.md')).toBe('100-notes.md')
  })

  it('falls back to startedAt when the file is null or undefined', () => {
    expect(meetingFileId(null, 1_700_000_000_000)).toBe('1700000000000')
    expect(meetingFileId(undefined, 1_700_000_000_000)).toBe('1700000000000')
  })

  it('returns an empty id when there is no file and no startedAt', () => {
    expect(meetingFileId()).toBe('')
    expect(meetingFileId(null)).toBe('')
    expect(meetingFileId(undefined, null)).toBe('')
  })
})

describe('in-memory meeting send choices', () => {
  it('ignores empty ids', () => {
    noteMeetingSendChoice('', 'agree')
    noteMeetingSendChoices(['', ''], 'decline')
    expect(meetingSendAgreed('')).toBe(false)
    expect(meetingSendDeclined('')).toBe(false)
  })

  it('records agree and decline, and switching replaces the other set', () => {
    noteMeetingSendChoice('switch-a', 'agree')
    expect(meetingSendAgreed('switch-a')).toBe(true)
    expect(meetingSendDeclined('switch-a')).toBe(false)

    noteMeetingSendChoice('switch-a', 'decline')
    expect(meetingSendAgreed('switch-a')).toBe(false)
    expect(meetingSendDeclined('switch-a')).toBe(true)

    noteMeetingSendChoice('switch-a', 'agree')
    expect(meetingSendAgreed('switch-a')).toBe(true)
    expect(meetingSendDeclined('switch-a')).toBe(false)
  })

  it('applies noteMeetingSendChoices to every id', () => {
    noteMeetingSendChoices(['batch-a', 'batch-b'], 'agree')
    expect(meetingSendAgreed('batch-a')).toBe(true)
    expect(meetingSendAgreed('batch-b')).toBe(true)
    expect(meetingSendDeclined('batch-a')).toBe(false)

    noteMeetingSendChoices(['batch-a', 'batch-b'], 'decline')
    expect(meetingSendDeclined('batch-a')).toBe(true)
    expect(meetingSendDeclined('batch-b')).toBe(true)
    expect(meetingSendAgreed('batch-a')).toBe(false)
  })
})

describe('declineOpenMeetingSend', () => {
  const write = vi.fn(async () => undefined)

  beforeEach(() => {
    write.mockClear()
    vi.stubGlobal('window', { toto: { meetingSendConsentWrite: write } })
  })

  afterEach(() => {
    setOpenMeetingSendId(null)
    vi.unstubAllGlobals()
  })

  it('marks the open meeting declined and writes a durable Do not send', () => {
    setOpenMeetingSendId('live-9')
    declineOpenMeetingSend()
    expect(meetingSendDeclined('live-9')).toBe(true)
    expect(meetingSendAgreed('live-9')).toBe(false)
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith({ id: 'live-9', choice: 'decline' })
  })

  it('is a no-op on a second call once the open meeting is already declined', () => {
    setOpenMeetingSendId('live-already-declined')
    declineOpenMeetingSend()
    expect(write).toHaveBeenCalledTimes(1)
    setOpenMeetingSendId('live-already-declined')
    declineOpenMeetingSend()
    expect(write).toHaveBeenCalledTimes(1)
    expect(meetingSendDeclined('live-already-declined')).toBe(true)
    expect(meetingSendAgreed('live-already-declined')).toBe(false)
  })

  it('does not overwrite an existing Agree or write Decline', () => {
    noteMeetingSendChoice('live-already-agreed', 'agree')
    setOpenMeetingSendId('live-already-agreed')
    declineOpenMeetingSend()
    expect(meetingSendAgreed('live-already-agreed')).toBe(true)
    expect(meetingSendDeclined('live-already-agreed')).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
})
