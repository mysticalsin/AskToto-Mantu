import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  clearRecoveredIntelligenceUpdateError,
  createIntelligenceUpdateAttempt,
  intelligenceUpdateViewState,
  type IntelligenceUpdateViewState
} from '../lib/intelligence-update'
import { shortDate } from '../lib/dates'
import type { BrainStatusSnapshot } from '../lib/status-refresh'

// MQA-290: return ReactElement. Totos-Mac tsc -b has no global JSX namespace.

/**
 * Dashboard Update Intelligence + OKF Second-Brain Force Run.
 * Shows Updating immediately, then a filled dashboard (via the existing status poll) or a loud error.
 * Never a silent no-op.
 */
export function IntelligenceUpdateButton({
  status,
  refreshStatus
}: {
  status: BrainStatusSnapshot | null
  refreshStatus: () => Promise<BrainStatusSnapshot | null>
}): ReactElement | null {
  const [local, setLocal] = useState<IntelligenceUpdateViewState>({
    busy: false,
    error: null,
    errorKind: null
  })
  const [okfBusy, setOkfBusy] = useState(false)
  const [okfNotice, setOkfNotice] = useState<string | null>(null)
  const [okfError, setOkfError] = useState<string | null>(null)
  const attemptRef = useRef<ReturnType<typeof createIntelligenceUpdateAttempt> | null>(null)
  if (!attemptRef.current) attemptRef.current = createIntelligenceUpdateAttempt(setLocal)

  useEffect(() => {
    if (status && !status.error) setLocal(clearRecoveredIntelligenceUpdateError)
  }, [status])

  useEffect(() => {
    if (!window.intelligence?.getOkfStatus) return
    let active = true
    void window.intelligence
      .getOkfStatus()
      .then((st) => {
        if (!active || !st?.lastRunDate) return
        const s = st.lastSummary
        setOkfNotice(
          s
            ? `Tidied ${shortDate(st.lastRunDate)} · ${s.meetings} meetings · ${s.connections} links`
            : `Tidied ${shortDate(st.lastRunDate)}`
        )
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  if (!window.intelligence?.backfill) return null

  const view = intelligenceUpdateViewState(
    local,
    status?.error ? { running: false, lastError: status.error } : status?.intelligenceIndex
  )
  const onClick = (): void => {
    void attemptRef.current!.run(
      () => window.intelligence!.backfill(),
      async () => {
        const refreshed = await refreshStatus()
        return refreshed?.error
          ? { running: false, lastError: refreshed.error }
          : refreshed?.intelligenceIndex ?? null
      }
    )
  }

  const onForceOrganize = (): void => {
    if (!window.intelligence?.forceOrganize || okfBusy) return
    setOkfBusy(true)
    setOkfError(null)
    void window.intelligence
      .forceOrganize()
      .then(async (res) => {
        if (!res.ok) {
          setOkfError(res.error || 'Clean & Organize failed.')
          return
        }
        const r = res.receipt
        if (r) {
          setOkfNotice(
            `Tidied ${shortDate(r.date)} · ${r.meetings} meetings · ${r.connections} links · ${r.filesPruned} files removed`
          )
        } else {
          setOkfNotice('Nothing to tidy')
        }
        await refreshStatus().catch(() => null)
      })
      .catch(() => setOkfError('Clean & Organize failed.'))
      .finally(() => setOkfBusy(false))
  }

  return (
    <div className="win-no-drag flex max-w-[380px] flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {window.intelligence?.forceOrganize && (
          <button
            type="button"
            data-intelligence-force-organize=""
            onClick={onForceOrganize}
            disabled={okfBusy || view.busy}
            aria-busy={okfBusy || undefined}
            title="Tidy the meeting notes now"
            className="rounded-md border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white/90 hover:bg-white/15 disabled:opacity-50"
          >
            {okfBusy ? 'Organizing…' : 'Clean & Organize Now'}
          </button>
        )}
        <button
          type="button"
          data-intelligence-update=""
          onClick={onClick}
          disabled={view.busy}
          aria-busy={view.busy || undefined}
          title="Recap missing summaries and extract people, accounts, deals, coaching, and Today"
          className="rounded-md bg-mantu px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-mantu/90 disabled:opacity-50"
        >
          {view.busy ? 'Updating…' : 'Update Intelligence'}
        </button>
      </div>
      {(view.error || okfError) && (
        <div className="text-right text-[11px] text-rose-300" role="alert">
          <div>{view.error || okfError}</div>
          {/encrypted with a key this device doesn't have/i.test(view.error || '') && (
            <div className="mt-0.5 text-[10px] text-white/70">
              Open Mantu Intelligence in the Métis bar and select Preserve &amp; Rebuild Index to rebuild safely from your saved meetings.
            </div>
          )}
        </div>
      )}
      {!view.error && !okfError && okfNotice && (
        <div className="text-right text-[10px] text-white/55" data-intelligence-okf-status="">
          {okfNotice}
        </div>
      )}
    </div>
  )
}
