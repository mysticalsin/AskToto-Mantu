import type { Deal, DealDecisionView, DecisionResult } from '../../types/data'
import { MIN_CLOSED_DEALS } from './patterns'

/** What the summary reads from a deal. */
export type DecisionDeal = Pick<Deal, 'display_name' | 'outcome' | 'decision' | 'meetingDays'>

export interface ReasonEntry {
  dealName: string
  reason: string
  evidence: string[]
  decidedOn: string
}

export interface ReasonGroup {
  category: string
  reasons: ReasonEntry[]
}

export interface DecisionRow {
  dealName: string
  result: DecisionResult | 'open'
  openedOn: string | null
  decidedOn: string | null
  daysToDecision: number | null
  meetingDays: string[]
}

export interface AccountDecisionSummary {
  counts: Record<DecisionResult | 'open', number>
  /** won + lost + killed + no_bid */
  decided: number
  /** Decided deals whose time to decision is known (the median's sample). */
  datedDecisions: number
  /** Whole days, null unless MIN_CLOSED_DEALS decided deals have a known time to decision. */
  medianDaysToDecision: number | null
  whyWin: ReasonGroup[]
  /** Lost and killed deals together. */
  whyLose: ReasonGroup[]
  noBid: ReasonGroup[]
  /** Decided deals newest decision first, then open deals by latest meeting first. */
  perDeal: DecisionRow[]
}

/** The result of a deal: the recorded decision, else the legacy outcome a human set before decisions existed. */
const resultOf = (d: DecisionDeal): DecisionResult | 'open' => d.decision?.result ?? (d.outcome === 'open' ? 'open' : d.outcome)

/** Median of whole-day values; an even count gives the mean of the middle two, rounded half up to a whole day. */
function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b)
  const mid = v.length >> 1
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2)
}

function groupReasons(entries: Array<{ decision: DealDecisionView; dealName: string }>): ReasonGroup[] {
  const byCategory = new Map<string, ReasonEntry[]>()
  for (const { decision, dealName } of entries) {
    const list = byCategory.get(decision.reasonCategory) ?? []
    list.push({ dealName, reason: decision.reason, evidence: decision.evidence, decidedOn: decision.decidedOn })
    byCategory.set(decision.reasonCategory, list)
  }
  return [...byCategory]
    .map(([category, reasons]) => ({
      category,
      reasons: reasons.sort((a, b) => b.decidedOn.localeCompare(a.decidedOn) || a.dealName.localeCompare(b.dealName))
    }))
    .sort((a, b) => b.reasons.length - a.reasons.length || a.category.localeCompare(b.category))
}

/** Decision summary for the deals of ONE account. A closed deal with no recorded decision (marked won or lost
 *  before decisions existed) is counted by its outcome but contributes no date, days or reason. */
export function summarizeAccountDecisions(deals: DecisionDeal[]): AccountDecisionSummary {
  const counts: AccountDecisionSummary['counts'] = { won: 0, lost: 0, killed: 0, no_bid: 0, open: 0 }
  for (const d of deals) counts[resultOf(d)]++

  const withDecision = deals.flatMap((d) => (d.decision ? [{ decision: d.decision, dealName: d.display_name }] : []))
  const days = withDecision.flatMap(({ decision }) => (decision.daysToDecision === null ? [] : [decision.daysToDecision]))
  const inGroup = (...results: DecisionResult[]) => withDecision.filter(({ decision }) => results.includes(decision.result))

  const rows = deals
    .map((d) => ({
      last: d.meetingDays[d.meetingDays.length - 1] ?? '',
      row: {
        dealName: d.display_name,
        result: resultOf(d),
        openedOn: d.decision?.openedOn ?? null,
        decidedOn: d.decision?.decidedOn ?? null,
        daysToDecision: d.decision?.daysToDecision ?? null,
        meetingDays: d.meetingDays
      } satisfies DecisionRow
    }))
    .sort((a, b) => {
      const aOpen = a.row.result === 'open'
      if (aOpen !== (b.row.result === 'open')) return aOpen ? 1 : -1
      // decided: newest decision first (an undated legacy close sorts last); open: latest meeting first
      const byDate = aOpen ? b.last.localeCompare(a.last) : (b.row.decidedOn ?? '').localeCompare(a.row.decidedOn ?? '')
      return byDate || a.row.dealName.localeCompare(b.row.dealName)
    })
    .map((x) => x.row)

  return {
    counts,
    decided: counts.won + counts.lost + counts.killed + counts.no_bid,
    datedDecisions: days.length,
    medianDaysToDecision: days.length >= MIN_CLOSED_DEALS ? median(days) : null,
    whyWin: groupReasons(inGroup('won')),
    whyLose: groupReasons(inGroup('lost', 'killed')),
    noBid: groupReasons(inGroup('no_bid')),
    perDeal: rows
  }
}
