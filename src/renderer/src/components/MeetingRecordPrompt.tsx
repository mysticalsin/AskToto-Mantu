import { useEffect } from 'react'
import { CalendarClock, Mic, X } from 'lucide-react'
import { MEETING_RECORD_PROMPT_TTL_MS, type MeetingRecordPromptPayload } from '@shared/meeting-record-prompt'

export interface MeetingRecordPromptProps {
  payload: MeetingRecordPromptPayload | null
  listening: boolean
  onRecord: () => void
  onDismiss: () => void
}

/**
 * Compact floating prompt shown above the bar when a calendar meeting starts while
 * "Auto record meetings" is OFF. Offers one-click Record or Not now, and clears as soon
 * as recording begins or after 2 minutes.
 */
export function MeetingRecordPrompt({
  payload,
  listening,
  onRecord,
  onDismiss
}: MeetingRecordPromptProps): JSX.Element | null {
  useEffect(() => {
    if (!payload) return
    if (listening) {
      onDismiss()
      return
    }
    const timer = window.setTimeout(onDismiss, MEETING_RECORD_PROMPT_TTL_MS)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onDismiss()
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [payload, listening, onDismiss])

  if (!payload || listening) return null

  return (
    <div
      role="dialog"
      aria-label="Record meeting prompt"
      data-meeting-record-prompt=""
      className="no-drag glass-strong pointer-events-auto mx-auto mb-2 flex w-full max-w-[540px] items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-[var(--color-hair-strong)] px-3.5 py-2.5 shadow-[var(--shadow-float)]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[color:var(--color-accent-text)]">
          <CalendarClock size={14} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="m-0 truncate text-[12.5px] font-semibold text-[color:var(--color-ink)]">{payload.subject}</p>
          <p className="m-0 text-[11.5px] text-[color:var(--color-ink-2)]">Meeting starting now. Record this call?</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-meeting-record-accept=""
          // Listening may start only from a marked click (preload).
          data-metis-meeting-start=""
          onClick={onRecord}
          className="cl-focus inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent)] px-3 py-1.5 text-[12px] font-semibold text-[color:var(--color-ink)] transition-opacity hover:opacity-90"
        >
          <Mic size={12} aria-hidden="true" />
          <span>Record</span>
        </button>
        <button
          type="button"
          data-meeting-record-dismiss=""
          onClick={onDismiss}
          className="cl-focus inline-flex items-center rounded-full border border-[var(--color-hair)] bg-[var(--color-muted)] px-2.5 py-1.5 text-[12px] font-medium text-[color:var(--color-ink-2)] transition-colors hover:text-[color:var(--color-ink)]"
        >
          Not now
        </button>
        <button
          type="button"
          aria-label="Dismiss meeting record prompt"
          onClick={onDismiss}
          className="cl-focus inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-ink-3)] hover:bg-[var(--color-muted)] hover:text-[color:var(--color-ink)]"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
