import { useMemo } from 'react'
import { Users } from 'lucide-react'
import type { TranscriptLine } from '@shared/ipc'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { useMeetingAttendeeNames } from '../../lib/use-meeting-attendees'

const MAX_VISIBLE = 4

export function collectReviewParticipants(
  lines: readonly Pick<TranscriptLine, 'name'>[],
  invitedAttendees: readonly string[]
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string | undefined): void => {
    const name = raw?.trim()
    if (!name || isAnonymousSpeakerName(name)) return
    const key = name.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(name)
  }
  for (const line of lines) push(line.name)
  for (const attendee of invitedAttendees) push(attendee)
  return out
}

/**
 * Compact participant chip for the Review metadata bar, combining named speakers from the transcript
 * with the Outlook invitees of the meeting just recorded. A meeting from History shows its speakers only.
 */
export function ReviewParticipantsChip({
  lines,
  isPastMeeting,
  startedAt
}: {
  lines: readonly TranscriptLine[]
  isPastMeeting?: boolean
  startedAt?: number
}): JSX.Element | null {
  const invited = useMeetingAttendeeNames(!isPastMeeting, startedAt)
  const names = useMemo(() => collectReviewParticipants(lines, invited), [lines, invited])
  if (names.length === 0) return null
  const shown = names.slice(0, MAX_VISIBLE)
  const extra = names.length - shown.length
  const label = extra > 0 ? `${shown.join(', ')} +${extra}` : shown.join(', ')
  return (
    <span
      data-review-participants=""
      className="inline-flex max-w-full items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-[color:var(--color-ink-2)]"
      title={`In this meeting: ${names.join(', ')}`}
    >
      <Users size={11} className="shrink-0 text-[color:var(--color-ink-3)]" />
      <span className="truncate">{label}</span>
    </span>
  )
}
