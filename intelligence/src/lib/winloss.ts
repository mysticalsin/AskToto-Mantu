import type { Category, DashboardData } from '../types/data'

export interface WinLossTheme {
  category: Category
  /** Distinct deals (marked won/lost) that carry at least one signal in this category. */
  deals: number
  /** Distinct accounts behind those deals. */
  accounts: number
  /** At most MAX_QUOTES distinct, shortened quotes taken as-is from the input. */
  quotes: string[]
}

export interface WinLossThemes {
  /** "Why customers choose us": positive signals on deals marked won. */
  won: WinLossTheme[]
  /** "Why they walk away": objections on deals marked lost. */
  lost: WinLossTheme[]
  /** How many deals are marked won / lost at all (so the view can tell "no outcomes" from "no reasons"). */
  wonDeals: number
  lostDeals: number
}

const MAX_QUOTES = 3
const MAX_QUOTE_CHARS = 160

const shorten = (s: string): string => {
  const t = s.trim().replace(/\s+/g, ' ')
  return t.length > MAX_QUOTE_CHARS ? `${t.slice(0, MAX_QUOTE_CHARS)}…` : t
}

/**
 * Win/loss themes across ALL accounts. Tony's rule: only deals a person has marked won or lost count;
 * open or unmarked deals never do.
 *
 * Which reasons count (a design choice, deliberately the strict one): the dashboard carries signals per
 * deal (Deal.claims, each tagged positive-signal / objection / neutral). The extractor never says which
 * signal was the deciding one, so we do not guess. For a deal marked WON we count only its positive
 * signals (what the customer liked); for a deal marked LOST we count only its objections (what they
 * pushed back on). Objections raised on a won deal and positives on a lost deal are real but did not
 * end up deciding the result, so they are left out rather than presented as reasons. Neutral
 * observations never count. These are signals attached to the deal, not proof of causation.
 */
export function winLossThemes(data: Pick<DashboardData, 'deals'>): WinLossThemes {
  const collect = (outcome: 'won' | 'lost'): { themes: WinLossTheme[]; marked: number } => {
    const stance = outcome === 'won' ? 'positive-signal' : 'objection'
    const byCategory = new Map<Category, { deals: Set<string>; accounts: Set<string>; quotes: string[] }>()
    let marked = 0
    for (const deal of data.deals) {
      if (deal.outcome !== outcome) continue
      marked++
      for (const claim of deal.claims) {
        if (claim.stance !== stance) continue
        let row = byCategory.get(claim.category)
        if (!row) {
          row = { deals: new Set(), accounts: new Set(), quotes: [] }
          byCategory.set(claim.category, row)
        }
        row.deals.add(deal.bid_id)
        row.accounts.add(deal.account)
        const q = shorten(claim.source.quote_or_paraphrase || claim.statement || '')
        if (q && row.quotes.length < MAX_QUOTES && !row.quotes.includes(q)) row.quotes.push(q)
      }
    }
    const themes = [...byCategory.entries()]
      .map(([category, r]) => ({ category, deals: r.deals.size, accounts: r.accounts.size, quotes: r.quotes }))
      .sort((a, b) => b.deals - a.deals || b.accounts - a.accounts || a.category.localeCompare(b.category))
    return { themes, marked }
  }
  const won = collect('won')
  const lost = collect('lost')
  return { won: won.themes, lost: lost.themes, wonDeals: won.marked, lostDeals: lost.marked }
}
