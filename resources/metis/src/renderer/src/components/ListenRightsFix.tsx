/**
 * ListenRightsFix.tsx: Listen's one compact fix for meeting audio. It is the onboarding row's flow
 * (useCaptureRights: Allow raises the real macOS request, one Reopen step when macOS needs it, System Settings only
 * when still denied, then the 3 s self-tests), shown as ONE button, "Turn on Meeting audio", instead of raw
 * Settings buttons. It re-checks on focus, and when the right turns Ready it calls `onReady` once so Listen
 * starts (or re-attaches system audio) by itself. Windows needs no grant, so it shows nothing there.
 */
import { useEffect, useRef } from 'react'
import { combineCaptureRows, type CaptureRightRow } from '@shared/capture-rights'
import { isWindows } from '../lib/keys'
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

export function ListenRightsFix({ onReady }: { onReady?: () => void }): JSX.Element | null {
  const { rows, busyKind, fix, helpFor } = useCaptureRights({ autoTest: true })
  const row = combineCaptureRows(rows)
  const ready = row?.status === 'ready'
  const wasNotReady = useRef(false)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  useEffect(() => {
    if (!row) return
    if (readyEdge(wasNotReady.current, ready)) {
      wasNotReady.current = false
      onReadyRef.current?.()
    } else if (!ready) wasNotReady.current = true
  }, [ready, row])
  if (isWindows || !row) return null
  if (ready) {
    return (
      <span role="status" className="text-[11px] text-[color:var(--color-ink-2)]">
        Meeting audio is on.
      </span>
    )
  }
  const label = listenFixLabel(row)
  return (
    <div data-listen-rights-fix>
      <CaptureRightRowView
        row={{ ...row, buttonLabel: label }}
        busy={busyKind === row.kind}
        onFix={(r) => void fix(r)}
        variant="onboarding"
        help={helpFor(row)}
        hideLabel
      />
    </div>
  )
}
