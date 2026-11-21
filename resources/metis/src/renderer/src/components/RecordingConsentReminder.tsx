import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Mic, X } from 'lucide-react'
import { bannerClaimsListening, consentBannerTitle, deriveListenPhase } from '@shared/listen-phase'
import {
  AUTO_DISMISS_MS,
  PRE_CAPTURE_CONSENT_BODY,
  PRE_CAPTURE_CONSENT_TITLE,
  shouldShowConsentReminder
} from '../lib/consent'

export interface RecordingConsentReminderProps {
  listening: boolean
  /** Start was requested and is waiting for this banner before capture opens. */
  requested?: boolean
  lastReminderAt: number
  requireIndicator: boolean
  /** Explicit yes. This is the only control that may start capture. */
  onAcknowledge: () => void
  /** Explicit no. Aborts the pending start. */
  onDecline: () => void
  /** Leave the pending start without recording. */
  onCancel: () => void
  /** Hide a reminder that is already showing during capture. Does not start capture. */
  onReminderSeen?: () => void
  /** The start was refused. The banner must not say that Métis is listening. */
  startFailed?: boolean
  /** Reports whether the banner is currently on-screen, so the parent can size the window to fit it
   *  only while it is actually visible (it auto-dismisses, or stays for the whole session). */
  onOpenChange?: (open: boolean) => void
}

export function RecordingConsentReminder({
  listening,
  requested = false,
  lastReminderAt,
  requireIndicator,
  onAcknowledge,
  onDecline,
  onCancel,
  onReminderSeen,
  onOpenChange,
  startFailed = false
}: RecordingConsentReminderProps): JSX.Element | null {
  const preCapture = requested && !listening
  const failed = startFailed && !listening && !requested
  const [open, setOpen] = useState(preCapture || failed)
  const acknowledgeRef = useRef<HTMLButtonElement>(null)
  const seenRef = useRef(onReminderSeen)
  seenRef.current = onReminderSeen
  const openChangeRef = useRef(onOpenChange)
  openChangeRef.current = onOpenChange
  // Mirror the banner's visibility up to the parent whenever it flips (drives the minimized-pill widen).
  // useLayoutEffect (not useEffect) so the parent's width state updates before paint, avoiding a
  // squeeze-then-snap flicker when the banner appears while minimized to the control pill.
  useLayoutEffect(() => {
    openChangeRef.current?.(open)
    if (open && preCapture) acknowledgeRef.current?.focus()
  }, [open, preCapture])

  useEffect(() => {
    if (!listening && !requested && !failed) {
      setOpen(false)
      return
    }
    if (failed) {
      setOpen(true)
      return
    }
    // Before capture the banner stays until Acknowledge, Decline, or Cancel. The timer must not
    // start recording, and it must not run at all while the start is still waiting.
    if (preCapture) {
      setOpen(true)
      return
    }
    if (shouldShowConsentReminder(Date.now(), lastReminderAt, requireIndicator)) {
      setOpen(true)
      // In "require indicator" mode the banner is meant to stay up for the whole session. Do NOT arm the
      // auto-dismiss timer: hiding it would patch lastReminderAt, which re-runs this effect and re-arms
      // the timer, an unbounded settings-write loop (~every 6s) that also re-registers global shortcuts.
      if (requireIndicator && listening) return
      const t = setTimeout(() => {
        setOpen(false)
        seenRef.current?.()
      }, AUTO_DISMISS_MS)
      return () => clearTimeout(t)
    }
  }, [listening, requested, preCapture, failed, lastReminderAt, requireIndicator])

  if (!open) return null
  const phase = deriveListenPhase({
    consentPending: preCapture,
    admitting: false,
    admitted: listening,
    failed
  })
  return (
    <div
      role={preCapture ? 'alertdialog' : 'status'}
      aria-modal={preCapture ? true : undefined}
      aria-labelledby={preCapture ? 'consent-acknowledge-title' : undefined}
      aria-live={preCapture ? undefined : 'polite'}
      aria-atomic="true"
      className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5"
    >
      <div className="flex items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-danger-soft)]">
          <Mic size={14} className="text-[var(--color-danger)]" />
        </div>
        <div className="min-w-0 flex-1">
          <div id="consent-acknowledge-title" className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
            {phase === 'awaiting-consent' ? PRE_CAPTURE_CONSENT_TITLE : consentBannerTitle(phase)}
          </div>
          <div className="text-[11px] leading-snug text-[color:var(--color-ink-2)]">
            {bannerClaimsListening(phase)
              ? 'You’re recording other participants. Make sure everyone has consented.'
              : PRE_CAPTURE_CONSENT_BODY}
          </div>
        </div>
        {preCapture ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              ref={acknowledgeRef}
              type="button"
              data-metis-meeting-start=""
              onClick={() => {
                setOpen(false)
                onAcknowledge()
              }}
              className="no-drag focus-ring rounded-full bg-[var(--color-accent)] px-2.5 py-1 text-[11px] text-white"
            >
              Acknowledge
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onDecline()
              }}
              className="no-drag focus-ring rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-ink)] hover:bg-white/10"
            >
              Decline
            </button>
            <button
              type="button"
              aria-label="Cancel"
              title="Cancel"
              onClick={() => {
                setOpen(false)
                onCancel()
              }}
              className="no-drag focus-ring grid h-[30px] w-[30px] place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            >
              <X size={14} />
            </button>
          </div>
        ) : (
          !requireIndicator && (
            <button
              type="button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => {
                setOpen(false)
                onReminderSeen?.()
              }}
              className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            >
              <X size={14} />
            </button>
          )
        )}
      </div>
    </div>
  )
}
