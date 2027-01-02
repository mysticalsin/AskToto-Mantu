import type { ObjectionChoice } from '../lib/use-consent-objection'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Check, Copy, Mic, ShieldOff, X } from 'lucide-react'
import { bannerClaimsListening, consentBannerTitle, deriveListenPhase } from '@shared/listen-phase'
import { formatRecordingConsentNotice, formatRecordingStoppedNotice } from '@shared/recording-consent-notice'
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
  /** Turns the reminder off for the next recordings too. Absent when the company keeps it on. */
  onTurnOff?: () => void
  /** The start was refused. The banner must not say that Métis is listening. */
  startFailed?: boolean
  /** Reports whether the banner is currently on-screen, so the parent can size the window to fit it
   *  only while it is actually visible (it auto-dismisses after AUTO_DISMISS_MS). */
  onOpenChange?: (open: boolean) => void
  /** User's Métis language selection (English is always shown first, plus local FR/ES/PT if selected). */
  language?: string | null
  /** True ONLY after recording has successfully stopped due to a participant objection. */
  objectionStopped?: boolean
  onDismissObjectionStopped?: () => void
  /** Immediate stop trigger when a participant objects to recording. */
  onObjectionStop?: () => void
  /** Set while a recording stopped by a spoken objection waits to be deleted or kept. */
  objectionChoice?: ObjectionChoice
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
  onTurnOff,
  onOpenChange,
  startFailed = false,
  language,
  objectionStopped = false,
  onDismissObjectionStopped,
  onObjectionStop,
  objectionChoice
}: RecordingConsentReminderProps): JSX.Element | null {
  const [copiedNotice, setCopiedNotice] = useState(false)
  const systemLocale = typeof navigator !== 'undefined' ? navigator.language : null
  const consentNotice = useMemo(() => formatRecordingConsentNotice(language, systemLocale), [language, systemLocale])
  const stoppedNotice = useMemo(() => formatRecordingStoppedNotice(language, systemLocale), [language, systemLocale])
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
  const bannerRef = useRef<HTMLDivElement>(null)
  const declineRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const sessionRef = useRef(freshConsentReminderSession())
  const sawListeningRef = useRef(false)
  const pointerOnRef = useRef(false)
  const hideLaterRef = useRef<(() => void) | null>(null)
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
    const next = document.querySelector<HTMLElement>('button[title="Start listening"], button[title="Stop meeting"]')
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
      pointerOnRef.current = false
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
      // Both modes auto-hide after AUTO_DISMISS_MS. No settings-write loop: the dismiss marks the session
      // dismissed first, so the re-run caused by the lastReminderAt patch finds consentReminderOpen false
      // and arms no timer. A new listen start clears the dismissal (beginCaptureSession).
      // While the pointer or the keyboard is on the full reminder it waits, so that its buttons can be reached.
      const hideLater = (): void => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          const banner = bannerRef.current
          if (banner && (pointerOnRef.current || banner.querySelector(':focus-visible'))) hideLater()
          else dismissListeningReminder()
        }, AUTO_DISMISS_MS)
      }
      hideLaterRef.current = hideLater
      hideLater()
    }
    void run()
    return () => {
      cancel = true
      hideLaterRef.current = null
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
  // Not held back by a capture that is still closing down: the next Start clears the flag.
  if (objectionStopped) {
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="fade-up glass-strong rounded-[14px] border border-[var(--color-hair-soft)] px-3.5 py-2.5"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-danger-soft)]">
            <ShieldOff size={14} className="text-[var(--color-danger)]" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            {stoppedNotice.lines.map((line) => (
              <div key={line.locale} className="text-[12px] font-medium leading-snug text-[color:var(--color-ink)]">
                {stoppedNotice.lines.length > 1 ? (
                  <span className="mr-1.5 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
                    {line.heading}
                  </span>
                ) : null}
                {line.text}
              </div>
            ))}
            {objectionChoice ? (
              <div className="flex flex-wrap gap-2 pt-1.5">
                <button
                  type="button"
                  autoFocus
                  onClick={objectionChoice.onDelete}
                  className="no-drag focus-ring min-h-[30px] rounded-full bg-[var(--color-danger-soft)] px-3 text-[12px] font-medium text-[color:var(--color-ink)]"
                >
                  Delete recording
                </button>
                <button
                  type="button"
                  onClick={objectionChoice.onKeep}
                  className="no-drag focus-ring min-h-[30px] rounded-full border border-[var(--color-hair-soft)] px-3 text-[12px] text-[color:var(--color-ink-2)] hover:bg-white/10"
                >
                  Keep, it was not about the recording
                </button>
              </div>
            ) : null}
          </div>
          {onDismissObjectionStopped && !objectionChoice ? (
            <button
              type="button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={onDismissObjectionStopped}
              className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            >
              <X size={14} />
            </button>
          ) : null}
        </div>
      </div>
    )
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
      ref={bannerRef}
      onKeyDown={onBannerKey}
      onPointerEnter={() => {
        pointerOnRef.current = true
      }}
      onPointerLeave={() => {
        pointerOnRef.current = false
        hideLaterRef.current?.()
      }}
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
          <div
            id="consent-acknowledge-title"
            className="truncate text-[13px] font-medium text-[color:var(--color-ink)]"
          >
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
          <div className="flex shrink-0 items-center gap-1.5">
            {onObjectionStop ? (
              <button
                type="button"
                onClick={onObjectionStop}
                title="Stop recording immediately because a participant objected"
                className="no-drag focus-ring rounded-full border border-[var(--color-danger)]/40 bg-[var(--color-danger-soft)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--color-danger)] hover:brightness-110"
              >
                Objection? Stop
              </button>
            ) : null}
            {onTurnOff ? (
              <button
                type="button"
                onClick={() => {
                  dismissListeningReminder()
                  onTurnOff()
                }}
                title="Métis keeps listening. Settings, Privacy brings this reminder back."
                className="no-drag focus-ring rounded-full border border-[var(--color-hair-soft)] px-2.5 py-1 text-[11px] text-[color:var(--color-ink)] hover:bg-white/10"
              >
                Don’t show again
              </button>
            ) : null}
            <button
              type="button"
              aria-label="Collapse"
              title="Collapse"
              onClick={collapseRequiredIndicator}
              className="no-drag focus-ring rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-ink)] hover:bg-white/10"
            >
              Collapse
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            {activelyRecording && onObjectionStop ? (
              <button
                type="button"
                onClick={onObjectionStop}
                title="Stop recording immediately because a participant objected"
                className="no-drag focus-ring rounded-full border border-[var(--color-danger)]/40 bg-[var(--color-danger-soft)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--color-danger)] hover:brightness-110"
              >
                Objection? Stop
              </button>
            ) : null}
            <button
              type="button"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={dismissListeningReminder}
              className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      {!failed ? (
        <div className="mt-2 rounded-[10px] border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-ink-2)]">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
              MÉTIS BY MANTU · Recording &amp; Consent Notice
            </span>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(consentNotice.text).then(() => {
                  setCopiedNotice(true)
                  setTimeout(() => setCopiedNotice(false), 2000)
                })
              }}
              className="no-drag focus-ring inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-ink)] hover:bg-white/10"
            >
              {copiedNotice ? <Check size={11} /> : <Copy size={11} />}
              {copiedNotice ? 'Copied' : 'Copy notice'}
            </button>
          </div>
          <div className="scroll-thin max-h-36 space-y-2 overflow-y-auto pr-1">
            {consentNotice.sections.map((sec, idx) => (
              <div key={sec.locale} className={idx > 0 ? 'border-t border-white/10 pt-2' : ''}>
                {consentNotice.sections.length > 1 ? (
                  <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-accent-2)]">
                    {sec.heading}
                  </div>
                ) : null}
                <p className="m-0 font-semibold text-[color:var(--color-ink)]">{sec.lead}</p>
                <p className="m-0 mt-0.5">{sec.body}</p>
                <p className="m-0 mt-0.5">{sec.consentPrompt}</p>
                <p className="m-0 mt-0.5 font-medium text-[color:var(--color-ink)]">{sec.stopPromise}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
