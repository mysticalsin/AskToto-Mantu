import type { Deal } from '../../types/data'
import { evidenceOf } from './adapt'
import { isAnalysed, type CallInsight, type Evidence } from './types'

/** Below this many closed (won or lost) deals every pattern is labelled low-data instead of presented as a finding. */
export const MIN_CLOSED_DEALS = 3

export interface OutcomeCounts {
  won: number
  lost: number
  open: number
}

export interface ObjectionPattern {
  category: string
  /** Distinct deals whose calls raised this kind of objection. */
  deals: number
  dealsWon: number
  dealsLost: number
  dealsOpen: number
  /** Share of CLOSED deals that raised it and were lost (null when no closed deal raised it). */
  lossRate: number | null
  /** Examples of how it was handled in a won deal. */
  handledInWins: Array<{ response: string; evidence: Evidence; resolved: string }>
  /** The objection as raised in a lost deal. */
  raisedInLosses: Evidence[]
}

export interface CompetitorPattern {
  name: string
  calls: number
  deals: number
  dealsWon: number
  dealsLost: number
  dealsOpen: number
  positions: Record<string, number>
  evidence: Evidence[]
}

export interface ReasonPattern {
  account: string
  statement: string
  evidence: Evidence
}

export interface PortfolioPatterns {
  outcomes: OutcomeCounts
  closed: number
  /** True when there is too little closed history for the patterns to be more than anecdotes. */
  lowData: boolean
  analysedCalls: number
  totalCalls: number
  winReasons: ReasonPattern[]
  lossReasons: ReasonPattern[]
  objections: ObjectionPattern[]
  competitors: CompetitorPattern[]
}

interface AccountReasons {
  name: string
  win_reasons: Array<{ statement: string; quote: string; meeting: string }>
  loss_reasons: Array<{ statement: string; quote: string; meeting: string }>
}

const normName = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Win and loss patterns, objections that precede losses, and competitor frequency, from sales calls only. */
export function portfolioPatterns(
  deals: readonly Pick<Deal, 'bid_id' | 'outcome' | 'account'>[],
  calls: readonly CallInsight[],
  accounts: readonly AccountReasons[]
): PortfolioPatterns {
  const sales = calls.filter((c) => c.category === 'sales')
  const outcomeOf = new Map(deals.map((d) => [d.bid_id, d.outcome]))
  const outcomes: OutcomeCounts = { won: 0, lost: 0, open: 0 }
  for (const d of deals) outcomes[d.outcome]++
  const closed = outcomes.won + outcomes.lost

  // objection categories → deals
  const objByCat = new Map<string, { deals: Set<string>; calls: Array<{ call: CallInsight; o: CallInsight['objections'][number] }> }>()
  const compByName = new Map<string, { name: string; calls: Set<string>; deals: Set<string>; positions: Record<string, number>; evidence: Evidence[] }>()
  for (const c of sales) {
    for (const o of c.objections) {
      const e = objByCat.get(o.category) ?? { deals: new Set<string>(), calls: [] }
      if (c.dealBid) e.deals.add(c.dealBid)
      e.calls.push({ call: c, o })
      objByCat.set(o.category, e)
    }
    for (const k of c.competitors) {
      const key = normName(k.name)
      if (!key) continue
      const e = compByName.get(key) ?? { name: k.name, calls: new Set<string>(), deals: new Set<string>(), positions: {}, evidence: [] }
      e.calls.add(c.file)
      if (c.dealBid) e.deals.add(c.dealBid)
      e.positions[k.position] = (e.positions[k.position] ?? 0) + 1
      if (e.evidence.length < 4) e.evidence.push(evidenceOf(c, k.quote))
      compByName.set(key, e)
    }
  }

  const tally = (ids: Set<string>): { won: number; lost: number; open: number } => {
    const t = { won: 0, lost: 0, open: 0 }
    for (const id of ids) {
      const o = outcomeOf.get(id)
      if (o) t[o]++
    }
    return t
  }

  const objections: ObjectionPattern[] = [...objByCat.entries()].map(([category, e]) => {
    const t = tally(e.deals)
    const wonDeals = new Set([...e.deals].filter((id) => outcomeOf.get(id) === 'won'))
    const lostDeals = new Set([...e.deals].filter((id) => outcomeOf.get(id) === 'lost'))
    return {
      category,
      deals: e.deals.size,
      dealsWon: t.won,
      dealsLost: t.lost,
      dealsOpen: t.open,
      lossRate: t.won + t.lost > 0 ? t.lost / (t.won + t.lost) : null,
      handledInWins: e.calls
        .filter((x) => x.call.dealBid && wonDeals.has(x.call.dealBid) && (x.o.resolved === 'resolved' || x.o.resolved === 'partly') && x.o.response)
        .slice(0, 3)
        .map((x) => ({ response: x.o.response, resolved: x.o.resolved, evidence: evidenceOf(x.call, x.o.response_quote || x.o.quote) })),
      raisedInLosses: e.calls
        .filter((x) => x.call.dealBid && lostDeals.has(x.call.dealBid))
        .slice(0, 3)
        .map((x) => evidenceOf(x.call, x.o.quote))
    }
  })
  // Most loss-linked first; ties by how many deals raised it.
  objections.sort((a, b) => b.dealsLost - a.dealsLost || (b.lossRate ?? -1) - (a.lossRate ?? -1) || b.deals - a.deals || a.category.localeCompare(b.category))

  const competitors: CompetitorPattern[] = [...compByName.values()].map((e) => {
    const t = tally(e.deals)
    return { name: e.name, calls: e.calls.size, deals: e.deals.size, dealsWon: t.won, dealsLost: t.lost, dealsOpen: t.open, positions: e.positions, evidence: e.evidence }
  })
  competitors.sort((a, b) => b.calls - a.calls || b.dealsLost - a.dealsLost || a.name.localeCompare(b.name))

  const reasons = (pick: 'win_reasons' | 'loss_reasons'): ReasonPattern[] =>
    accounts.flatMap((a) =>
      (a[pick] ?? []).map((r) => ({
        account: a.name,
        statement: r.statement,
        evidence: { meeting: r.meeting, date: '', title: '', quote: r.quote }
      }))
    )

  return {
    outcomes,
    closed,
    lowData: closed < MIN_CLOSED_DEALS,
    analysedCalls: sales.filter(isAnalysed).length,
    totalCalls: sales.length,
    winReasons: reasons('win_reasons'),
    lossReasons: reasons('loss_reasons'),
    objections,
    competitors
  }
}
