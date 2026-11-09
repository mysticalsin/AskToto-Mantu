/**
 * Retention filtering of the opportunity block (S3b). The generic work (sensitive-content scan, sentence cutting,
 * evidence requirement, report counts) is done by brain-retention-filter.ts's filterItems, handed in as `io.items`
 * so this module has no import cycle with it. What is specific here:
 *   - secondary quotes (`response_quote`, `context_quote`) are cleared when not found in the transcript, and a
 *     "resolved" objection without a grounded answer is downgraded to "unclear"
 *   - coaching (`do_differently`, D5) must quote the USER's own line; with no attributable user speech it is dropped
 */
import type { DecisionProcess, Evidenced, OpportunityBlock } from './brain-opportunity'

export interface OpportunityItemSpec<T> {
  clauseFields: Array<keyof T & string>
  strictFields: Array<keyof T & string>
  quoteField: keyof T & string
}

export interface OpportunityFilterIO {
  items: <T extends Record<string, unknown>>(items: T[], spec: OpportunityItemSpec<T>) => T[]
  /** The quote occurs in the transcript. */
  grounded: (quote: string) => boolean
  /** The quote occurs in a line the user spoke. */
  groundedInUser: (quote: string) => boolean
  /** The transcript has any line attributed to the user. */
  hasUserLines: boolean
  /** Items dropped for being outside the allowed scope (reported, never their content). */
  outOfScope: (count: number) => void
}

const evidenced = (io: OpportunityFilterIO, e: Evidenced | null): Evidenced | null =>
  e ? (io.items([{ ...e }], { clauseFields: ['statement'], strictFields: [], quoteField: 'quote' })[0] ?? null) : null

function filterDecisionProcess(io: OpportunityFilterIO, d: DecisionProcess | null): DecisionProcess | null {
  if (!d) return null
  const out: DecisionProcess = {
    decision_makers: io.items(d.decision_makers, { clauseFields: [], strictFields: ['role'], quoteField: 'quote' }),
    criteria: io.items(d.criteria, { clauseFields: ['statement'], strictFields: [], quoteField: 'quote' }),
    timeline: evidenced(io, d.timeline),
    budget: evidenced(io, d.budget),
    pain: evidenced(io, d.pain),
    metrics: evidenced(io, d.metrics)
  }
  const empty =
    !out.decision_makers.length && !out.criteria.length && !out.timeline && !out.budget && !out.pain && !out.metrics
  return empty ? null : out
}

export function filterOpportunityBlock(block: OpportunityBlock, io: OpportunityFilterIO): OpportunityBlock {
  const objections = io
    .items(block.objections, { clauseFields: ['objection', 'response'], strictFields: [], quoteField: 'quote' })
    .map((o) => {
      const answered = !!o.response_quote && io.grounded(o.response_quote)
      return {
        ...o,
        response_quote: answered ? o.response_quote : '',
        resolved: o.resolved === 'resolved' && !answered ? ('unclear' as const) : o.resolved
      }
    })

  const kept = io.items(block.do_differently, {
    clauseFields: ['what_happened', 'better_alternative', 'why'],
    strictFields: ['moment'],
    quoteField: 'quote'
  })
  const own = io.hasUserLines ? kept.filter((d) => io.groundedInUser(d.quote)) : []
  io.outOfScope(kept.length - own.length)

  return {
    ...block,
    objections,
    competitors: io.items(block.competitors, {
      clauseFields: ['context'],
      strictFields: ['name'],
      quoteField: 'quote'
    }),
    signals: io.items(block.signals, { clauseFields: ['statement'], strictFields: [], quoteField: 'quote' }),
    decision_process: filterDecisionProcess(io, block.decision_process),
    next_steps: io.items(block.next_steps, { clauseFields: ['step'], strictFields: ['date'], quoteField: 'quote' }),
    do_differently: own.map((d) => ({
      ...d,
      context_quote: d.context_quote && io.grounded(d.context_quote) ? d.context_quote : ''
    })),
    delivery_health: io.items(block.delivery_health, {
      clauseFields: ['statement'],
      strictFields: [],
      quoteField: 'quote'
    })
  }
}
