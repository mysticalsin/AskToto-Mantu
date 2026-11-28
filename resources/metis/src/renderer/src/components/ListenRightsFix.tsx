/**
 * ListenRightsFix.tsx: Listen's one compact fix for meeting audio. It is the onboarding row's flow
 * (useCaptureRights: Allow raises the real macOS request, one Reopen step when macOS needs it, System Settings only
 * when still denied), shown as ONE button, "Turn on Meeting audio", instead of raw
 * Settings buttons. It re-checks on focus, and when the right turns Ready it calls `onReady` once so Listen
 * starts (or re-attaches system audio) by itself. Ready here is the OS grant (the preflight's rule): the audible
 * self-test never runs during a meeting, onboarding runs it. Windows needs no grant: nothing mounts there.
 */
import { useEffect, useRef, useState } from 'react'
import { combineCaptureRows, type CaptureRightRow } from '@shared/capture-rights'
import { isLinux, isWindows } from '../lib/keys'
import { CaptureRightRowView, useCaptureRights } from './CaptureRightRow'

export const TURN_ON_MEETING_AUDIO = 'Turn on Meeting audio'

/** The one button's label: the plain ask for the first two steps, the row's own wording for Reopen, Repair and Test. */
export function listenFixLabel(row: Pick<CaptureRightRow, 'fix' | 'buttonLabel'>): string | null {
  return row.fix === 'ask' || row.fix === 'open-settings' ? TURN_ON_MEETING_AUDIO : row.buttonLabel
}

/** Listen restarts by itself only on the edge: it was not Ready while the banner was up, and now is. */
export function readyEdge(wasNotReady: boolean, ready: boolean): boolean {
  return wasNotReady && ready
}

/** The OS has said yes (the same rule listenPreflight uses): Ready, or only the self-test is left. */
export function osGrantedRow(row: Pick<CaptureRightRow, 'status' | 'fix'> | null): boolean {
  return !!row && (row.status === 'ready' || row.fix === 'test')
}

/** Windows loopback and Linux need no Mac grant, so the hook (and its rights polling) is never mounted there. */
export function ListenRightsFix({ onReady }: { onReady?: () => void }): JSX.Element | null {
  return isWindows || isLinux ? null : <ListenRightsFixMac onReady={onReady} />
}

function ListenRightsFixMac({ onReady }: { onReady?: () => void }): JSX.Element | null {
  // autoTest stays off: the self-test plays a tone, which must never sound during a live meeting. Onboarding runs it.
  const { rows, busyKind, fix, helpFor, meetingLive } = useCaptureRights({ autoTest: false })
  const row = combineCaptureRows(rows)
  const ready = osGrantedRow(row)
  const wasNotReady = useRef(false)
  // Already granted on first sight stays quiet, so an error banner is not contradicted. A live grant still announces.
  const [becameReady, setBecameReady] = useState(false)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  useEffect(() => {
    if (!row) return
    if (readyEdge(wasNotReady.current, ready)) {
      wasNotReady.current = false
      setBecameReady(true)
      onReadyRef.current?.()
    } else if (!ready) wasNotReady.current = true
  }, [ready, row])
  if (!row) return null
  if (ready && !wasNotReady.current && !becameReady) return null
  if (ready) {
    return (
      <span role="status" className="text-[11px] text-[color:var(--color-ink-2)]">
        Meeting audio is on.
      </span>
    )
  }
  return (
    <div data-listen-rights-fix>
      <CaptureRightRowView
        row={{ ...row, buttonLabel: listenFixLabel(row) }}
        busy={busyKind === row.kind}
        onFix={(r) => void fix(r)}
        variant="onboarding"
        help={helpFor(row)}
        hideLabel
        meetingLive={meetingLive}
      />
    </div>
  )
}
