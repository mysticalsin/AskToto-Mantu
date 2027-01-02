import type { GovernanceStatusView, SecondPassStatusView } from '../../../../src/shared/brain-governance-ipc'
import { useSecondPass } from '../../lib/governance'
import { card } from './style'

const STOPPED: Record<NonNullable<SecondPassStatusView['stoppedBecause']>, string> = {
  'policy-off': 'Stopped: your organisation switched the opportunity analysis off.',
  'no-provider': 'Stopped: no AI provider was available. Connect one and run it again; it continues where it stopped.',
  cancelled: 'Stopped. Run it again to continue where it stopped.'
}

/** The words and numbers of the panel, separate from the bridge so they can be tested. */
export function AnalysePastView({
  status,
  governance,
  message,
  starting = false,
  onStart
}: {
  status: SecondPassStatusView | null
  governance: GovernanceStatusView | null
  message: string | null
  starting?: boolean
  onStart: () => void
}) {
  if (governance && !governance.opportunityPass) {
    return (
      <p className={`${card} text-xs text-white/60`} role="status">
        Your organisation has switched the opportunity analysis off, so past calls are not analysed.
      </p>
    )
  }
  if (!status) return null
  const coachingOff = governance && !governance.coaching
  if (status.running) {
    const pct = status.total > 0 ? Math.round((status.done / status.total) * 100) : 0
    return (
      <div className={`${card} text-xs text-white/70`} role="status" aria-live="polite">
        <div>
          Analysing past calls: {status.done} of {status.total} done
          {status.failed > 0 && ` · ${status.failed} could not be analysed`}.
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-[var(--color-mantu-accent,#7aa2ff)]" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 text-xs text-white/60">One call at a time, so your computer stays responsive. You can leave this page.</p>
      </div>
    )
  }
  if (status.pending === 0 && !status.stoppedBecause) return null
  return (
    <div className={`${card} flex flex-wrap items-center gap-3 text-xs text-white/70`}>
      <div className="min-w-0 flex-1">
        <div>
          {status.pending} indexed call{status.pending === 1 ? '' : 's'} not analysed yet.
        </div>
        <p className="mt-1 text-xs text-white/60">
          Runs only the opportunity analysis on calls you already have. Nothing else is read again.
          {coachingOff && ' Your organisation has coaching switched off, so no coaching moments are kept.'}
        </p>
        {status.stoppedBecause && <p className="mt-1 text-xs text-white/60">{STOPPED[status.stoppedBecause]}</p>}
        {message && (
          <p className="mt-1 text-xs text-white/60" role="alert">
            {message}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={onStart}
        disabled={starting || !status.allowed || status.pending === 0}
        className="rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-white/90 hover:bg-white/15 disabled:opacity-40"
      >
        Analyse past calls
      </button>
    </div>
  )
}

/** Offered at the top of Coaching; absent outside Métis (a static data file cannot run it). */
export function AnalysePast() {
  const { status, governance, unavailable, message, starting, start } = useSecondPass()
  if (unavailable) return null
  return (
    <AnalysePastView
      status={status}
      governance={governance}
      message={message}
      starting={starting}
      onStart={() => void start()}
    />
  )
}
