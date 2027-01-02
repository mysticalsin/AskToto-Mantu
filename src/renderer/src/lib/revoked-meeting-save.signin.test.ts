/** A meeting cut off by the end of a sign-in is saved once the same account has signed in again. */
import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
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
  const lines = ['one', 'two', 'three'].map((text) => ({ text })) as unknown as TranscriptLine[]
  const held = { current: [] as { account: string; startedAt: number; lines: TranscriptLine[] }[] }
  const retire = vi.fn()
  const preserveDraft = vi.fn(async () => {})
  const save = vi.fn(
    async (_lines: TranscriptLine[], _startedAt: number, _recap: string) => '/meetings/cut.md' as string | null
  )
  const input = {
    held,
    getLines: () => lines,
    retire,
    preserveDraft,
    save,
    ended: { reason, startedAt: 100 },
    lineCount: 3,
    handled: { current: null as string | null },
    ownership,
    persist,
    account,
    meetingAccount: OWNER
  }
  return { input, persist, claimed, held, retire, preserveDraft, save, lines, ownership }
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

  it('leaves the screen when another account signs in, and no save path can take it', async () => {
    const { input, persist, retire, preserveDraft, save, ownership } = meeting('auth-revoked', 'other@example.com')
    retire.mockImplementation(() => expect(ownership.discardedMeetingRef.current).toBe('100'))

    await saveRevokedMeeting(input)

    expect(preserveDraft).toHaveBeenCalledWith(100)
    expect(retire).toHaveBeenCalledTimes(1)
    expect(persist).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('is saved when its own account comes back', async () => {
    const { input, save, lines, held, ownership } = meeting('auth-revoked', 'other@example.com')
    // As the app's save does: a meeting marked discarded is refused.
    save.mockImplementation(async (_lines, startedAt) =>
      ownership.discardedMeetingRef.current === String(startedAt) ? null : '/meetings/cut.md'
    )
    await saveRevokedMeeting(input)

    await saveRevokedMeeting({ ...input, ended: null, lineCount: 0, account: OWNER })
    await saveRevokedMeeting({ ...input, ended: null, lineCount: 0, account: OWNER })

    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(lines, 100, '')
    expect(held.current).toEqual([])
  })

  it('is taken off the screen and never held when no account can be named', async () => {
    const { input, retire, held } = meeting('auth-revoked', 'other@example.com')

    await saveRevokedMeeting({ ...input, meetingAccount: null })

    expect(retire).toHaveBeenCalledTimes(1)
    expect(held.current).toEqual([])
  })
})
