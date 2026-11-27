import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Mic, X } from 'lucide-react'
import { bannerClaimsListening, consentBannerTitle, deriveListenPhase } from '@shared/listen-phase'
import {
  AUTO_DISMISS_MS,
  PRE_CAPTURE_CONSENT_BODY,
  PRE_CAPTURE_CONSENT_TITLE,
  beginCaptureSession,
  beginPreCaptureWait,
  consentEnterAction,
  consentReminderOpen,
  dismissConsentReminder,
  freshConsentReminderSession,
  type ConsentFocusTarget
} from '../lib/consent'

export interface RecordingConsentReminderProps {
  listening: boolean
  /** Start was requested and is waiting for this banner before capture opens. */
  requested?: boolean
  /** Renderer phase is still admitting. */
  admitting?: boolean
  /** Main has accepted this session. */
  admitted?: boolean
  /** A microphone or system track is open. */
  capturing?: boolean
  lastReminderAt: number
  requireIndicator: boolean
  /** Explicit yes. This is the only control that may start capture. */
  onAcknowledge: () => void
  /** Explicit no. Aborts the pending start. */
  onDecline: () => void
  /** Leave the pending start without recording. */
  onCancel: () => void
  /** Failed-start next step. Does not start capture. */
  onOpenSettings?: () => void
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
  admitting = false,
  admitted,
  capturing,
  lastReminderAt,
  requireIndicator,
  onAcknowledge,
  onDecline,
  onCancel,
  onOpenSettings,
  onReminderSeen,
  onOpenChange,
  startFailed = false
}: RecordingConsentReminderProps): JSX.Element | null {
  const admittedFlag = admitted ?? listening
  const capturingFlag = capturing ?? admittedFlag
  const failed = startFailed && !listening && !requested
  const phase = deriveListenPhase({
    consentPending: requested && !admittedFlag,
    admitting,
    admitted: admittedFlag,
    capturing: capturingFlag,
    failed
  })
  const activelyRecording = bannerClaimsListening(phase)
  const preCapture = requested && !activelyRecording
  const [open, setOpen] = useState(preCapture || failed || (requireIndicator && activelyRecording))
  const [collapsed, setCollapsed] = useState(false)
  const acknowledgeRef = useRef<HTMLButtonElement>(null)
  const compactRef = useRef<HTMLDivElement>(null)
  const declineRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const sessionRef = useRef(freshConsentReminderSession())
  const sawListeningRef = useRef(false)
  const seenRef = useRef(onReminderSeen)
  seenRef.current = onReminderSeen
  const openChangeRef = useRef(onOpenChange)
  openChangeRef.current = onOpenChange
  // Mirror the banner's visibility up to the parent whenever it flips (drives the minimized-pill widen).
  // useLayoutEffect (not useEffect) so the parent's width state updates before paint, avoiding a
  // squeeze-then-snap flicker when the banner appears while minimized to the control pill.
  useLayoutEffect(() => {
    openChangeRef.current?.(open)
    if (open && preCapture) cancelRef.current?.focus()
    if (collapsed && requireIndicator && activelyRecording && !preCapture && !failed) compactRef.current?.focus()
  }, [open, preCapture, collapsed, requireIndicator, activelyRecording, failed])

  const dismissListeningReminder = (): void => {
    const next = document.querySelector<HTMLElement>(
      'button[title="Start listening"], button[title="End meeting & get summary"]'
    )
    next?.focus()
    sessionRef.current = dismissConsentReminder(sessionRef.current)
    setOpen(false)
    seenRef.current?.()
  }
  const collapseRequiredIndicator = (): void => {
    if (!requireIndicator || !activelyRecording || preCapture || failed) return
    setCollapsed(true)
  }
  useEffect(() => {
    let cancel = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const listeningStart = activelyRecording && !sawListeningRef.current
    sawListeningRef.current = activelyRecording
    if (listeningStart) {
      sessionRef.current = beginCaptureSession(sessionRef.current)
      setCollapsed(false)
    }
    const run = async (): Promise<void> => {
      if (preCapture) {
        const next = await beginPreCaptureWait(sessionRef.current)
        if (cancel) return
        sessionRef.current = next
      }
      const show = consentReminderOpen(sessionRef.current, {
        listening: activelyRecording,
        requested,
        failed,
        preCapture,
        nowMs: Date.now(),
        lastReminderAt,
        requireIndicator
      })
      if (cancel) return
      if (!show) {
        setOpen(false)
        return
      }
      setOpen(true)
      // Before capture the banner stays until Acknowledge, Decline, or Cancel. The timer must not
      // start recording, and it must not run at all while the start is still waiting.
      if (preCapture || failed) return
      // In "require indicator" mode the banner is meant to stay up for the whole session. Do NOT arm the
      // auto-dismiss timer: hiding it would patch lastReminderAt, which re-runs this effect and re-arms
      // the timer, an unbounded settings-write loop (~every 6s) that also re-registers global shortcuts.
      if (requireIndicator && activelyRecording) return
      timer = setTimeout(dismissListeningReminder, AUTO_DISMISS_MS)
    }
    void run()
    return () => {
      cancel = true
      if (timer) clearTimeout(timer)
    }
  }, [activelyRecording, requested, preCapture, failed, lastReminderAt, requireIndicator])

  const onBannerKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !preCapture && activelyRecording && !failed) {
      event.preventDefault()
      if (requireIndicator) collapseRequiredIndicator()
      else dismissListeningReminder()
      return
    }
    if (!preCapture) return
    if (event.key === 'Tab') {
      const items = [acknowledgeRef.current, declineRef.current, cancelRef.current].filter(
        (node): node is HTMLButtonElement => node !== null
      )
      if (items.length === 0) return
      const active = event.target
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && (active === first || !items.includes(active as HTMLButtonElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !items.includes(active as HTMLButtonElement))) {
        event.preventDefault()
        first.focus()
      }
      return
    }
    const focus: ConsentFocusTarget =
      event.target === acknowledgeRef.current
        ? 'acknowledge'
        : event.target === declineRef.current
          ? 'decline'
          : event.target === cancelRef.current
            ? 'cancel'
            : 'dialog'
    const action = consentEnterAction(event.key, focus)
    if (action === 'none' || action === 'acknowledge') return
    event.preventDefault()
    setOpen(false)
    if (action === 'decline') onDecline()
    else onCancel()
  }
  if (!open) return null
  if (collapsed && requireIndicator && activelyRecording && !preCapture && !failed) {
    return (
      <div
        ref={compactRef}
        role="status"
        aria-live="polite"
        aria-label="Recording"
        tabIndex={-1}
        className="fade-up glass-strong inline-flex items-center gap-2 rounded-full px-2.5 py-1"
      >
        <Mic size={12} className="text-[var(--color-danger)]" />
        <span className="text-[11px] font-medium text-[color:var(--color-ink)]">Recording</span>
      </div>
    )
  }
  return (
    <div
      onKeyDown={onBannerKey}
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
            {phase === 'failed'
              ? 'Listening did not start. Open Settings to check the microphone, then retry.'
              : bannerClaimsListening(phase)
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
              ref={declineRef}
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
              ref={cancelRef}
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
        ) : failed ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenSettings?.()}
              className="no-drag focus-ring rounded-full bg-[var(--color-accent)] px-2.5 py-1 text-[11px] text-white"
            >
              Open settings
            </button>
            <button
              type="button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={dismissListeningReminder}
              className="no-drag focus-ring rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-ink)] hover:bg-white/10"
            >
              Dismiss
            </button>
          </div>
        ) : requireIndicator ? (
          <button
            type="button"
            aria-label="Collapse"
            title="Collapse"
            onClick={collapseRequiredIndicator}
            className="no-drag focus-ring rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-ink)] hover:bg-white/10"
          >
            Collapse
          </button>
        ) : (
          <button
            type="button"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={dismissListeningReminder}
            className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
