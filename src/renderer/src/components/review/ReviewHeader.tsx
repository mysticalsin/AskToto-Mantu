import { X } from 'lucide-react'
import type { TranscriptLine } from '@shared/ipc'
import { formatDuration } from './review-format'
import { ReviewParticipantsChip } from './ReviewParticipants'
import { TalkShareChip } from './TalkShareChip'

export interface ReviewHeaderProps {
  meetingMeta?: { title: string; date: string }
  durationSec: number
  speakerCountLabel: string
  speechLines: readonly TranscriptLine[]
  talkLines: readonly TranscriptLine[]
  isPastMeeting: boolean
  startedAt?: number
  carefulNote?: string | null
  onClose?: () => void
}

/**
 * Top bar of the Review panel: optional meeting title/date, metadata pills
 * (duration, speaker count, participants, talk share), and a visible top-right
 * close ("X") button so users can always dismiss the summary cleanly.
 */
export function ReviewHeader({
  meetingMeta,
  durationSec,
  speakerCountLabel,
  speechLines,
  talkLines,
  isPastMeeting,
  startedAt,
  carefulNote,
  onClose
}: ReviewHeaderProps): JSX.Element {
  const closeButton = onClose ? (
    <button
      type="button"
      data-review-close=""
      aria-label={isPastMeeting ? 'Close review' : 'Close summary'}
      title={isPastMeeting ? 'Close review (Esc)' : 'Close summary (Esc)'}
      onClick={onClose}
      className="no-drag focus-ring ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--color-hair-soft)] bg-white/[0.05] text-[color:var(--color-ink-2)] transition-colors hover:bg-white/[0.12] hover:text-[color:var(--color-ink)]"
    >
      <X size={13} strokeWidth={2.2} />
    </button>
  ) : null

  return (
    <>
      {meetingMeta && (
        <div className="mb-0.5 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div
              className="font-ui text-[15px] font-semibold text-[color:var(--color-ink)]"
              aria-label="Review meeting title"
            >
              {meetingMeta.title}
            </div>
            <div className="mt-0.5 text-[12px] text-[color:var(--color-ink-3)]">{meetingMeta.date}</div>
          </div>
          {closeButton}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[color:var(--color-ink-2)]">
        {durationSec > 0 && (
          <span className="rounded-full bg-white/[0.06] px-2 py-0.5">Duration {formatDuration(durationSec)}</span>
        )}
        <span className="rounded-full bg-white/[0.06] px-2 py-0.5">{speakerCountLabel}</span>
        <ReviewParticipantsChip lines={speechLines} isPastMeeting={isPastMeeting} startedAt={startedAt} />
        <TalkShareChip lines={talkLines} />
        {carefulNote && <span className="text-[color:var(--color-ink-3)]">{carefulNote}</span>}
        {!meetingMeta && closeButton}
      </div>
    </>
  )
}
