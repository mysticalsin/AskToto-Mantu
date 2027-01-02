/** What a calendar notice may say. An OS notification sits on top of whatever is on screen. */
import { readScreenShareSignal } from '../quiet-policy'

/** A "starting now" notice held by quiet mode is dropped once it is this old. */
export const MEETING_NOTICE_HOLD_MS = 10 * 60_000

/** The app's own events carry `isPrivate`, rows straight from Graph their `sensitivity`. */
interface Marked {
  isPrivate?: boolean
  sensitivity?: unknown
}

export function isPrivateOrConfidential(ev: Marked): boolean {
  if (ev.isPrivate === true) return true
  const { sensitivity } = ev
  if (typeof sensitivity !== 'string') return false
  const normalized = sensitivity.trim().toLowerCase()
  return normalized === 'private' || normalized === 'confidential'
}

/**
 * A private title is never written into a notice: the OS reports no share signal today, so it cannot wait for one.
 * While a share is reported, no title at all.
 */
export function noticeSubject(ev: Marked & { subject: string }): string {
  if (isPrivateOrConfidential(ev)) return 'A private meeting'
  const share = readScreenShareSignal()
  return share.available && share.state !== 'not-sharing' ? 'A meeting' : ev.subject
}
