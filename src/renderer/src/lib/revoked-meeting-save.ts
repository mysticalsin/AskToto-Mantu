import { useEffect, useRef, useState } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import { TRANSCRIPT_SAVED_SUFFIX, revokeReasonAllowsSave } from './listen-notes'

type Ref<T> = { current: T }

/** The one meeting ownership the App holds, read at call time so a stale effect can never save a successor. */
export type RevokedSaveOwnership = {
  meetingStartRef: Ref<number>
  discardedMeetingRef: Ref<string | null>
  discardPendingOwnerRef: Ref<string | null>
  claimedSavesRef: Ref<Set<string>>
  savedRef: Ref<string>
}

export type RevokedMeetingEnd = { reason: string; startedAt: number }

/** A cut meeting taken off the screen until the account it belongs to is back. Memory only. */
export type HeldMeeting = { account: string; startedAt: number; lines: TranscriptLine[] }

export type AccountChange = {
  held: Ref<HeldMeeting[]>
  getLines: () => TranscriptLine[]
  /** Clears the screen and every save path of the meeting on it. */
  retire: () => void
  preserveDraft: (startedAt: number) => Promise<unknown>
  save: (lines: TranscriptLine[], startedAt: number, recap: string) => Promise<string | null>
}

async function saveReturned(
  { held, save }: Partial<AccountChange>,
  ownership: RevokedSaveOwnership,
  account: string
): Promise<void> {
  if (!held || !save) return
  const mine = held.current.filter((m) => m.account === account)
  held.current = held.current.filter((m) => m.account !== account)
  for (const meeting of mine) {
    // `setAside` closed every save path while another account was in. Its own account is back and the screen is
    // long cleared, so the mark is lifted or the save below would be refused.
    if (ownership.discardedMeetingRef.current === String(meeting.startedAt))
      ownership.discardedMeetingRef.current = null
    const path = await save(meeting.lines, meeting.startedAt, '').catch(() => null)
    if (!path) held.current.push(meeting) // tried again at the next sign-in
  }
}

/**
 * Another account signed in while a cut meeting is still on screen. Its draft stays on disk, its lines are held for
 * the first account, and the meeting is marked discarded before the screen is cleared, so New meeting, Save, Log out
 * and quit cannot store it under this account. With no known first account the draft is all that is kept.
 */
function setAside(input: Partial<AccountChange>, ownership: RevokedSaveOwnership, first: string | null, at: number) {
  const ownerId = String(at)
  const durable = ownership.claimedSavesRef.current.has(ownerId) || ownership.savedRef.current === ownerId
  const discarded = ownership.discardedMeetingRef.current === ownerId
  if (first && !durable && !discarded && input.held && input.getLines) {
    input.held.current.push({ account: first, startedAt: at, lines: [...input.getLines()] })
  }
  void input.preserveDraft?.(at).catch(() => undefined)
  ownership.discardedMeetingRef.current = ownerId
  input.retire?.()
}

/**
 * Save the transcript of a meeting that main force-ended (lock, sleep), exactly once (D2-6).
 * Resolves to the owner id only after `persist` settled AND the transcript is durably claimed or saved, so
 * the banner never says "saved" ahead of the save. A sign-in that ended cannot save (it would throw
 * 'Not signed in.'), so that meeting waits for the same account to sign in again. A discarded owner is never
 * resurrected, and a successor meeting is never touched.
 */
export async function saveRevokedMeeting(
  input: Partial<AccountChange> & {
    ended: RevokedMeetingEnd | null
    lineCount: number
    handled: Ref<string | null>
    ownership: RevokedSaveOwnership
    persist: () => Promise<void>
    /** The signed-in email now, null while signed out; and the one that was signed in during the meeting. */
    account?: string | null
    meetingAccount?: string | null
  }
): Promise<string | null> {
  const { ended, ownership } = input
  if (input.account != null) await saveReturned(input, input.ownership, input.account)
  if (!ended || input.lineCount === 0) return null
  const otherAccount =
    input.account != null && input.meetingAccount !== undefined && input.account !== input.meetingAccount
  if (otherAccount && String(ownership.meetingStartRef.current) === String(ended.startedAt)) {
    setAside(input, ownership, input.meetingAccount ?? null, ended.startedAt)
    return null
  }
  const bySignIn = !revokeReasonAllowsSave(ended.reason)
  if (bySignIn && (input.account == null || input.account !== input.meetingAccount)) return null
  const ownerId = String(ended.startedAt)
  if (input.handled.current === ownerId || String(ownership.meetingStartRef.current) !== ownerId) return null
  if (ownership.discardedMeetingRef.current === ownerId || ownership.discardPendingOwnerRef.current === ownerId)
    return null
  input.handled.current = ownerId
  const durable = (): boolean =>
    ownership.claimedSavesRef.current.has(ownerId) || ownership.savedRef.current === ownerId
  if (bySignIn && durable()) return ownerId // saved before the sign-in ended
  try {
    await input.persist()
  } catch {
    return null
  }
  if (durable()) return ownerId
  if (bySignIn) input.handled.current = null // the sign-in was not really back yet: try again at the next one
  return null
}

/** Appends the saved note to the live banner once the revoke-time save resolved for that exact meeting. */
export function errorWithSavedNote(
  error: string | null,
  ended: RevokedMeetingEnd | null,
  savedOwner: string | null
): string | null {
  return error && ended && savedOwner === String(ended.startedAt) ? `${error}${TRANSCRIPT_SAVED_SUFFIX}` : error
}

/** Runs the revoke-time save when Listen reports a forced end; returns the banner text to display. */
export function useRevokedMeetingSave(
  listen: {
    endedBy: RevokedMeetingEnd | null
    lines: readonly unknown[]
    getLines: () => TranscriptLine[]
    error: string | null
    auth?: { signedIn?: boolean; email?: string } | null
  },
  ownership: RevokedSaveOwnership,
  actions: { persist: () => Promise<void> } & Pick<AccountChange, 'retire' | 'save'>
): string | null {
  const handled = useRef<string | null>(null)
  const held = useRef<HeldMeeting[]>([])
  const latest = useRef({ ownership, actions, getLines: listen.getLines })
  latest.current = { ownership, actions, getLines: listen.getLines }
  const [savedOwner, setSavedOwner] = useState<string | null>(null)
  const { endedBy } = listen
  const lineCount = listen.lines.length
  const account = listen.auth?.signedIn ? (listen.auth.email ?? '') : null
  const meetingAccount = useRef<string | null>(null)
  if (!endedBy && account !== null) meetingAccount.current = account
  useEffect(() => {
    void saveRevokedMeeting({
      ended: endedBy,
      lineCount,
      handled,
      ownership: latest.current.ownership,
      persist: () => latest.current.actions.persist(),
      held,
      getLines: () => latest.current.getLines(),
      retire: () => latest.current.actions.retire(),
      preserveDraft: (startedAt) => window.toto.preserveDraftTranscript(startedAt),
      save: (lines, startedAt, recap) => latest.current.actions.save(lines, startedAt, recap),
      account,
      meetingAccount: meetingAccount.current
    }).then((owner) => {
      if (owner) setSavedOwner(owner)
    })
  }, [endedBy, lineCount, account])
  return errorWithSavedNote(listen.error, endedBy, savedOwner)
}
