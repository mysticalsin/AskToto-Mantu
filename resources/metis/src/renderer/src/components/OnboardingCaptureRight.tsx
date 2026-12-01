/**
 * OnboardingCaptureRight.tsx: onboarding's "Meeting audio & screen" row body. It runs the SAME capture-rights
 * flow as Settings (useCaptureRights): Allow raises the real system request, the rights are polled every second
 * for a minute, a fresh grant that needs a reopen gets one clear step (relaunch, then setup resumes here), System
 * Settings opens only when macOS still says no, and the 3 s self-tests (meeting audio tone, one screen frame)
 * run by themselves. Ready is shown only when both pass. On Windows there is no OS permission: only the tests.
 */
import { useEffect } from 'react'
import { combineCaptureRows, type CaptureRightRow } from '@shared/capture-rights'
import { CaptureRightRowView, useCaptureRights } from './CaptureRightRow'

export type SetupRowReport = { state: 'ready' | 'action' | 'blocked' | 'restart' | 'checking'; detail: string }

/** How the one combined row reads in onboarding's setup list. */
export function setupReportForRow(row: CaptureRightRow | null): SetupRowReport {
  if (!row) return { state: 'checking', detail: '' }
  if (row.status === 'ready') return { state: 'ready', detail: 'meeting audio and screen work' }
  if (row.status === 'blocked') return { state: 'blocked', detail: '' }
  if (row.fix === 'reopen') return { state: 'restart', detail: '' }
  if (row.fix === 'none') return { state: 'checking', detail: '' }
  return { state: 'action', detail: '' }
}

export function OnboardingCaptureRight({
  onStatus
}: {
  onStatus: (report: SetupRowReport) => void
}): JSX.Element | null {
  const { rows, busyKind, fix, helpFor } = useCaptureRights({ resumeOnboarding: true, autoTest: true })
  const row = combineCaptureRows(rows)
  const report = setupReportForRow(row)
  useEffect(() => {
    if (row) onStatus(report)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report.state, report.detail, !!row])
  if (!row || row.status === 'ready') return null
  return (
    <div className="mt-1.5" data-onboarding-capture-right>
      <CaptureRightRowView
        row={row}
        busy={busyKind === row.kind}
        onFix={(r) => void fix(r)}
        variant="onboarding"
        help={helpFor(row)}
        hideLabel
        stacked
      />
    </div>
  )
}
