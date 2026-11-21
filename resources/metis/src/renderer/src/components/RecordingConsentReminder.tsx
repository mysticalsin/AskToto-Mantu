import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Mic, X } from 'lucide-react'
import {
  bannerClaimsListening,
  consentBannerDetail,
  consentBannerTitle,
  deriveListenPhase
} from '@shared/listen-phase'
import { AUTO_DISMISS_MS, shouldShowConsentReminder } from '../lib/consent'

export interface RecordingConsentReminderProps {
  listening: boolean
  /** Start was requested and is waiting for this banner before capture opens. */
  requested?: boolean
  lastReminderAt: number
  requireIndicator: boolean
  onAck: () => void
  /** Reports whether the banner is currently on-screen, so the parent can size the window to fit it
   *  only while it is actually visible (it auto-dismisses, or stays for the whole session). */
  onOpenChange?: (open: boolean) => void
}

export function RecordingConsentReminder({
  listening,
  requested = false,
  lastReminderAt,
  requireIndicator,
  onAck,
  onOpenChange
}: RecordingConsentReminderProps): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const ackRef = useRef(onAck)
  ackRef.current = onAck
  const openChangeRef = useRef(onOpenChange)
  openChangeRef.current = onOpenChange
  // Mirror the banner's visibility up to the parent whenever it flips (drives the minimized-pill widen).
  // useLayoutEffect (not useEffect) so the parent's width state updates before paint, avoiding a
  // squeeze-then-snap flicker when the banner appears while minimized to the control pill.
  useLayoutEffect(() => {
    openChangeRef.current?.(open)
  }, [open])

  useEffect(() => {
    if (!listening && !requested) {
      setOpen(false)
      return
    }
    if (shouldShowConsentReminder(Date.now(), lastReminderAt, requireIndicator)) {
      setOpen(true)
      // In "require indicator" mode the banner is meant to stay up for the whole session. Do NOT arm the
      // auto-dismiss/onAck timer: onAck patches lastReminderAt, which re-runs this effect and re-arms the
      // timer — an unbounded settings-write loop (~every 6s) that also re-registers global shortcuts.
      // Before capture, require-indicator still waits for an explicit acknowledgement.
      if (requireIndicator && listening) return
      const t = setTimeout(() => {
        setOpen(false)
        ackRef.current()
      }, AUTO_DISMISS_MS)
      return () => clearTimeout(t)
    }
  }, [listening, requested, lastReminderAt, requireIndicator])

  if (!open) return null
  const phase = deriveListenPhase({
    consentPending: requested && !listening,
    admitting: false,
    admitted: listening,
    failed: false
  })
  const claimsListening = bannerClaimsListening(phase)

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5"
    >
      <div className="flex items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-danger-soft)]">
          <Mic size={14} className="text-[var(--color-danger)]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">{consentBannerTitle(phase)}</div>
          <div className="text-[11px] leading-snug text-[color:var(--color-ink-2)]">{consentBannerDetail(phase)}</div>
        </div>
        {/* No manual dismiss in require-indicator mode — it must stay visible for the whole session
            (and a dismiss would patch settings, re-triggering the effect). */}
        {(!requireIndicator || !claimsListening) && (
          <button
            type="button"
            data-metis-meeting-start=""
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => {
              setOpen(false)
              onAck()
            }}
            className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
