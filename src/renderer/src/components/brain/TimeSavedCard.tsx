import { ChevronRight, Timer } from 'lucide-react'
import type { Settings } from '@shared/ipc'
import { formatSavedTime, timeSavedFromTotals, type TimeSavedAssumptions } from '@shared/time-saved'

/**
 * The honest "time saved" card. Deliberately NOT styled like the measured KPI tiles beside it — it shows
 * an "≈", the word "estimate", and the assumption it rests on, because unlike meeting/people/deal counts
 * this is a projection, and this codebase never dresses a projection as a measured fact. Empty until the
 * first meeting is summarized (a "0 hours saved" would read as broken, not honest).
 */
export function TimeSavedCard({
  usageStats,
  assumptions,
  nextSteps,
  onAdjust
}: {
  usageStats: Settings['usageStats']
  assumptions: TimeSavedAssumptions
  nextSteps: number
  onAdjust: () => void
}): JSX.Element | null {
  const saved = timeSavedFromTotals(usageStats, assumptions)
  if (saved.meetings === 0) {
    return (
      <div className="rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-3.5 py-3">
        <div className="flex items-center gap-2 text-[color:var(--color-ink-3)]">
          <Timer size={14} />
          <span className="text-[12px]">Summarize your first meeting to see the time you save.</span>
        </div>
      </div>
    )
  }
  return (
    <div className="rounded-xl border border-[var(--color-hair-soft)] bg-gradient-to-b from-white/[0.04] to-white/[0.01] px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-ink-3)]">
            <Timer size={12} /> Time saved with Métis
          </div>
          <div className="mt-1 font-ui text-[18px] font-semibold leading-none tracking-tight text-[color:var(--color-ink)]">
            ≈ {formatSavedTime(saved.savedMinutes)}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[color:var(--color-ink-2)]">
            <span>{saved.meetings} meetings summarized</span>
            {saved.conversationMinutes > 0 && (
              <span>{formatSavedTime(saved.conversationMinutes)} of conversation captured</span>
            )}
            {nextSteps > 0 && <span>{nextSteps} next-steps extracted</span>}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--color-hair-soft)] pt-2">
        <span className="text-[11px] text-[color:var(--color-ink-3)]">
          Estimate: ~{saved.perMeetingAvgMin} min of write-up avoided per meeting.
        </span>
        <button
          type="button"
          onClick={onAdjust}
          className="focus-ring shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[color:var(--color-ink-3)] transition-colors hover:text-[color:var(--color-ink)]"
        >
          Adjust estimate <ChevronRight size={11} className="ml-0.5 inline align-middle" />
        </button>
      </div>
    </div>
  )
}
