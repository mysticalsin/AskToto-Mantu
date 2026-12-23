import { useEffect, useRef, useState } from 'react'
import { ShieldAlert, X } from 'lucide-react'
import { isOnDeviceWaitNotice } from '../lib/on-device-speech-wait'
import { isListenRightsNotice } from '../lib/listen-preflight'
import { ListenRightsFix } from './ListenRightsFix'

const AUTO_DISMISS_MS = 4200

/**
 * The rights toast waits for a grant, so the person must be able to withdraw it (that also forgets the start it
 * held).
 */
export function RightsToastClose({ onDismiss }: { onDismiss: () => void }): JSX.Element {
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={onDismiss}
      className={
        'no-drag focus-ring shrink-0 rounded-full p-1 text-[color:var(--color-ink-3)] ' +
        'hover:text-[color:var(--color-ink)]'
      }
    >
      <X size={13} aria-hidden="true" />
    </button>
  )
}

export interface OperatorGateToastProps {
  message: string | null
  onDismiss: () => void
  /** The person pressed to start the refused Listen: meeting audio is on, or (`true`) the microphone alone. */
  onListenRightsReady?: (micOnly?: boolean) => void
  /** The company fixed "them only": no microphone button. */
  micOnlyBarred?: boolean
}

/** PLAN.md P2.2b #2: an Operator-gated action (Listen today) refused because this seat's tier doesn't
 *  include it, Operator hasn't confirmed the seat yet, or the grace window has elapsed. Mirrors
 *  MeetingOpenErrorToast's shape (auto-dismiss, role="alert") — same toast family, different reason. */
export function OperatorGateToast({
  message,
  onDismiss,
  onListenRightsReady,
  micOnlyBarred
}: OperatorGateToastProps): JSX.Element | null {
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  // Meeting audio turned Ready. Starting still needs a press: main refuses a start no trusted click preceded.
  const [granted, setGranted] = useState(false)
  // A held Listen start says what it is waiting for and stays until the start goes ahead; it is not a refusal.
  const rights = isListenRightsNotice(message)
  const waiting = isOnDeviceWaitNotice(message) || rights
  useEffect(() => {
    if (!rights) setGranted(false) // the next refusal starts from "off" again
  }, [rights])
  useEffect(() => {
    if (!message || waiting) return
    const t = setTimeout(() => onDismissRef.current(), AUTO_DISMISS_MS)
    return () => clearTimeout(t)
  }, [message, waiting])

  if (!message) return null

  return (
    <div role="alert" aria-live="assertive" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-danger-soft)]">
          <ShieldAlert size={14} className="text-[var(--color-danger)]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
            {rights ? 'Meeting audio' : waiting ? 'On-device speech' : 'Not available'}
          </div>
          <div className={`${rights ? '' : 'truncate '}text-[11px] leading-snug text-[color:var(--color-ink-2)]`}>
            {rights && granted ? 'Meeting audio is on.' : message}
          </div>
          {rights && <ListenRightsFix onReady={() => setGranted(true)} />}
          {rights && (granted || !micOnlyBarred) && (
            <button
              type="button"
              data-metis-meeting-start=""
              onClick={() => {
                onDismiss()
                if (granted) onListenRightsReady?.()
                else onListenRightsReady?.(true)
              }}
              className={
                'no-drag focus-ring mt-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold ' +
                'text-[color:var(--color-ink)] hover:bg-white/16'
              }
            >
              {granted ? 'Start listening' : 'Use microphone only'}
            </button>
          )}
        </div>
        {rights && <RightsToastClose onDismiss={onDismiss} />}
      </div>
    </div>
  )
}
