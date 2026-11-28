/**
 * History's list request as the user sees it: a spinner, the rows, the empty state, or a degraded banner.
 *
 * Invariants:
 *   - The spinner shows only while a request is 'loading', and a request still unanswered after
 *     HISTORY_DEGRADED_MS turns 'slow': the list never spins indefinitely.
 *   - 'slow' and 'failed' keep the rows already on screen and explain the gap in a banner; only an answered
 *     request ('ready') may say there are no meetings.
 *   - A late 'slow' never overrides an answer that already arrived.
 */
import type { MeetingSummary } from '@shared/ipc'
import { END_MEETING_LABEL } from '@shared/meeting-labels'

export const HISTORY_DEGRADED_MS = 2000

export type ListPhase = 'loading' | 'slow' | 'failed' | 'ready'
export type ListEvent = 'request' | 'slow' | 'answered' | 'failed'

export function nextListPhase(phase: ListPhase, event: ListEvent): ListPhase {
  switch (event) {
    case 'request':
      return 'loading'
    case 'slow':
      return phase === 'loading' ? 'slow' : phase
    case 'answered':
      return 'ready'
    case 'failed':
      return 'failed'
  }
}

/** Calls `onSlow` once HISTORY_DEGRADED_MS pass; the returned cancel is for a request that settled first. */
export function armSlowNotice(onSlow: () => void, ms = HISTORY_DEGRADED_MS): () => void {
  const timer = setTimeout(onSlow, ms)
  return () => clearTimeout(timer)
}

/** True when the resolved meetings folder is a OneDrive root. Any other path, including an unknown one, is not. */
export function meetingsFolderIsOneDrive(folder: string | null | undefined): boolean {
  if (!folder) return false
  return /(?:^|[\\/])OneDrive(?:Commercial|[\\/.\- ]|$)/i.test(folder)
}

/** The slow-list sentence. Names OneDrive only when that is the folder being read. */
export function historyLoadSlowMessage(folder: string | null | undefined): string {
  const place = meetingsFolderIsOneDrive(folder) ? 'OneDrive' : 'The meetings folder'
  return `${place} is slow to answer. Meetings appear here as soon as it does.`
}

/** The failed-list sentence. Names OneDrive only when that is the folder being read. */
export function historyLoadFailedMessage(folder: string | null | undefined): string {
  const place = meetingsFolderIsOneDrive(folder) ? 'OneDrive' : 'the meetings folder'
  return `Could not load your meetings. Check that ${place} is reachable, then retry.`
}

/** The line shown in place of the list: a search with no hits, or no saved meetings at all.
 *  `canListen` is false only after this computer reports no microphone. Unknown stays on the button.
 *  `noSpeaker` is known only once the device list has arrived. */
export function emptyHistoryCopy(query: string, canListen: boolean | null = null, noSpeaker = false): string {
  if (query.trim()) return 'No matching meetings.'
  if (canListen === false && noSpeaker) return 'No meetings saved yet. No microphone or speaker was found.'
  if (canListen === false) return 'No meetings saved yet. Connect a microphone, then choose Start listening.'
  return `No meetings saved yet. Start listening, then choose ${END_MEETING_LABEL}.`
}

/** An empty time-saved or write-up card. Unknown devices keep the ordinary invitation. */
export function emptyMeetingInvite(
  surface: 'writeup' | 'saved',
  canListen: boolean | null = null,
  noSpeaker = false
): string {
  if (canListen === false && noSpeaker) {
    return surface === 'writeup'
      ? 'No microphone or speaker was found, so there is no meeting write-up to estimate.'
      : 'No microphone or speaker was found, so there is no time saved to show.'
  }
  if (canListen === false) {
    return surface === 'writeup'
      ? 'Connect a microphone, then summarize a meeting. The write-up estimate shows up here.'
      : 'Connect a microphone, then summarize a meeting to see the time you save.'
  }
  return surface === 'writeup'
    ? 'Summarize your first meeting and the write-up estimate shows up here.'
    : 'Summarize your first meeting to see the time you save.'
}

/** What the list area shows: 'blank' leaves it to the banner rather than claim there are no meetings. */
export type ListBody = 'spinner' | 'rows' | 'empty' | 'blank'

/** The wait under History. A typed query is a search. The first load is not. */
export function historyListWait(query: string): string {
  return query.trim() ? 'Searching' : 'Checking whether any meeting is saved.'
}

export function listBody(phase: ListPhase, rowCount: number): ListBody {
  if (phase === 'loading') return 'spinner'
  if (rowCount > 0) return 'rows'
  return phase === 'ready' ? 'empty' : 'blank'
}

export interface DegradedBanner {
  kind: 'slow' | 'failed' | 'unavailable'
  message: string
  /** Offer Retry: a new request can help (it cannot while the current one is still out). */
  retry: boolean
}

export function degradedBanner(
  phase: ListPhase,
  rows: readonly Pick<MeetingSummary, 'unavailable'>[],
  folder: string | null | undefined = null
): DegradedBanner | null {
  if (phase === 'slow') {
    return {
      kind: 'slow',
      message: historyLoadSlowMessage(folder),
      retry: false
    }
  }
  if (phase === 'failed') {
    return {
      kind: 'failed',
      message: historyLoadFailedMessage(folder),
      retry: true
    }
  }
  if (phase !== 'ready') return null
  const unavailable = rows.filter((row) => row.unavailable).length
  if (unavailable === 0) return null
  return {
    kind: 'unavailable',
    message: `${unavailable === 1 ? '1 meeting' : `${unavailable} meetings`} could not be read right now.`,
    retry: true
  }
}
