/** A meeting cut off by the end of a sign-in is saved once the same account has signed in again. */
import { describe, expect, it, vi } from 'vitest'
import { saveRevokedMeeting } from './revoked-meeting-save'

const OWNER = 'user@example.com'

function meeting(reason: string, account: string | null) {
  const claimed = new Set<string>()
  const ownership = {
    meetingStartRef: { current: 100 },
    discardedMeetingRef: { current: null as string | null },
    discardPendingOwnerRef: { current: null as string | null },
    claimedSavesRef: { current: claimed },
    savedRef: { current: '' }
  }
  const persist = vi.fn(async () => {
    claimed.add('100')
  })
  const input = {
    ended: { reason, startedAt: 100 },
    lineCount: 3,
    handled: { current: null as string | null },
    ownership,
    persist,
    account,
    meetingAccount: OWNER
  }
  return { input, persist, claimed }
}

describe('meeting ended by the sign-in', () => {
  for (const reason of ['auth-revoked', 'sign-out']) {
    it(`${reason}: waits while signed out, then saves once`, async () => {
      const { input, persist } = meeting(reason, null)
      expect(await saveRevokedMeeting(input)).toBeNull()
      expect(persist).not.toHaveBeenCalled()

      const signedIn = { ...input, account: OWNER }
      expect(await saveRevokedMeeting(signedIn)).toBe('100')
      await saveRevokedMeeting(signedIn)
      expect(persist).toHaveBeenCalledTimes(1)
    })
  }

  it('is not saved under another account', async () => {
    const { input, persist } = meeting('auth-revoked', 'other@example.com')

    expect(await saveRevokedMeeting(input)).toBeNull()

    expect(persist).not.toHaveBeenCalled()
  })

  it('is tried again at the next sign-in when the save failed', async () => {
    const { input, claimed } = meeting('auth-revoked', OWNER)
    const persist = vi.fn(async () => {
      if (persist.mock.calls.length > 1) claimed.add('100')
    })

    expect(await saveRevokedMeeting({ ...input, persist })).toBeNull()
    expect(await saveRevokedMeeting({ ...input, persist })).toBe('100')
  })

  it('does not save again what was saved before the sign-out', async () => {
    const { input, persist, claimed } = meeting('sign-out', OWNER)
    claimed.add('100')

    await saveRevokedMeeting(input)

    expect(persist).not.toHaveBeenCalled()
  })
})
