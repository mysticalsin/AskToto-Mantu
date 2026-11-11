import { z } from 'zod'
import { OBJECTION_CATEGORIES } from './brain-opportunity'

import { DECISION_CATEGORY_LABELS, localDay } from './brain-decision-labels'

export { DECISION_CATEGORY_LABELS, localDay }

// Compile-time check that the labels cover exactly the objection categories.
DECISION_CATEGORY_LABELS satisfies Record<(typeof OBJECTION_CATEGORIES)[number], string>

/** Shown by the form and returned by the IPC handler for a decision dated after latestDecisionDay. */
export const FUTURE_DATE_ERROR = 'The decided date cannot be in the future.'

/** The latest day a decision may be dated: tomorrow (local), which absorbs a time-zone difference. Both the form
 *  and the IPC handler apply it, with the clock passed in so it stays testable. */
export const latestDecisionDay = (now: Date): string =>
  localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))

/**
 * Deal decision record: the human's answer to "how did this deal end, when, and why". Lives in the
 * `.brain/deal-decisions.json` sidecar (main/brain/deal-decisions.ts), never in the LLM extraction.
 *
 * Older builds: one that predates this file ignores it when reading, but its rebuild (purgeBrain) keeps only
 * corrections.json and human-marks.json, so a rebuild on such a build deletes deal-decisions.json. The outcome
 * survives through the legacy human mark; the reason, the dates and the cited meetings do not.
 *
 * `deal.outcome` keeps its three values (open | won | lost); killed and no_bid map to 'lost' there
 * (legacyOutcomeFor) so older builds and existing stats keep working.
 */
export const DealDecisionResultSchema = z.enum(['won', 'lost', 'killed', 'no_bid'])
export type DealDecisionResult = z.infer<typeof DealDecisionResultSchema>

/** A real calendar day as YYYY-MM-DD (rejects 2026-02-30, which a bare regex would let through). */
const DaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.')
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`)
    return Number.isFinite(t) && new Date(t).toISOString().startsWith(v)
  }, 'Not a real calendar date.')

const NOT_AFTER = { message: 'The opened date cannot be after the decided date.', path: ['opened_on'] }
const openedNotAfterDecided = (d: { opened_on?: string; decided_on: string }): boolean =>
  !d.opened_on || d.opened_on <= d.decided_on // YYYY-MM-DD compares correctly as a string

const DealDecisionFieldsSchema = z.object({
  result: DealDecisionResultSchema,
  decided_on: DaySchema,
  opened_on: DaySchema.optional(),
  /** Reuses the objection taxonomy (brain-opportunity.ts): one primary category per decision. */
  reason_category: z.enum(OBJECTION_CATEGORIES),
  reason: z.string().trim().min(1).max(500),
  /** Meeting file refs the reason cites. */
  evidence: z.array(z.string().min(1).max(300)).max(20).default([]),
  /** ISO timestamp the decision was recorded; stamped by main, never trusted from the renderer. */
  at: z.string()
})

/** Loose: a field a newer build adds survives a read-modify-write by this one. */
export const DealDecisionSchema = DealDecisionFieldsSchema.loose().refine(openedNotAfterDecided, NOT_AFTER)
export type DealDecision = z.infer<typeof DealDecisionSchema>

/** What the renderer sends: the same record without `at`. */
export const DealDecisionInputSchema = DealDecisionFieldsSchema.omit({ at: true }).refine(
  openedNotAfterDecided,
  NOT_AFTER
)
export type DealDecisionInput = z.infer<typeof DealDecisionInputSchema>

/** The legacy deal.outcome a decision result maps to: killed and no_bid both read as lost. */
export const legacyOutcomeFor = (result: DealDecisionResult): 'won' | 'lost' => (result === 'won' ? 'won' : 'lost')

/** Payload for brain:setDealDecision: the human records how a deal ended (result, decided date, reason),
 *  or clears it with `decision: null`. dealSlug follows the same display-NAME convention as
 *  SetDealOutcomePayloadSchema in ipc.ts. The record carries no `at`: main stamps it. */
export const SetDealDecisionPayloadSchema = z.object({
  dealSlug: z.string().min(1),
  decision: DealDecisionInputSchema.nullable()
})
