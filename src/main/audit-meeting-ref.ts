import { basename } from 'node:path'

/**
 * The only thing an audit event may say about WHICH saved meeting it concerns (Métis 2.12 G95, P-03).
 *
 * A saved meeting's file name is `<stamp>-<title slug>.md` when encryption is off, so the name carries the meeting
 * title. The audit log is kept after an erasure (hash chain, no content), so it must never hold a file name. The
 * leading date-time stamp (`2026-10-25_143005`) is written by the app from the start time and says nothing about the
 * title, yet still lets an owner correlate an event with a meeting. Anything that does not start with a stamp is
 * reported as `other`, never echoed.
 */
const STAMP = /^(\d{4}-\d{2}-\d{2}(?:_\d{4,6})?)(?=[-.]|$)/

export function auditMeetingRef(file: string): string {
  const match = STAMP.exec(basename(String(file ?? '')))
  return match ? (match[1] as string) : 'other'
}
