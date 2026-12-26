import {
  DealDecisionInputSchema,
  FUTURE_DATE_ERROR,
  latestDecisionDay,
  legacyOutcomeFor,
  localDay
} from '@shared/brain-decision'
import type { DealDecision, DealDecisionInput, DealDecisionResult } from '@shared/brain-decision'
import type { OBJECTION_CATEGORIES } from '@shared/brain-opportunity'

/** Pure logic behind the "Record decision" form in BrainView (kept apart so it is testable without a DOM). */

export type DecisionCategory = (typeof OBJECTION_CATEGORIES)[number]

export const REASON_MAX = 500

export const RESULT_OPTIONS: { value: DealDecisionResult; label: string }[] = [
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
  { value: 'killed', label: 'Killed' },
  { value: 'no_bid', label: 'No-bid' }
]

export const resultLabel = (r: DealDecisionResult): string => RESULT_OPTIONS.find((o) => o.value === r)?.label ?? r

/** Form state: empty strings mean "not chosen yet" so nothing is submitted by default. */
export interface DecisionFormState {
  result: DealDecisionResult | ''
  decidedOn: string
  openedOn: string
  category: DecisionCategory | ''
  reason: string
  evidence: string[]
}

export { localDay }

export const emptyDecisionForm = (today: string = localDay()): DecisionFormState => ({
  result: '',
  decidedOn: today,
  openedOn: '',
  category: '',
  reason: '',
  evidence: []
})

/** A decision only counts while the legacy deal.outcome agrees (same rule as intelligence brainAdapter toDeal). */
export const decisionAgreesWithOutcome = (result: DealDecisionResult, outcome: 'open' | 'won' | 'lost'): boolean =>
  legacyOutcomeFor(result) === outcome

export function currentDecisionFor(
  deal: { id: string; outcome: 'open' | 'won' | 'lost' },
  decisions: Record<string, DealDecision> | undefined
): DealDecision | undefined {
  const candidate = deal.id ? decisions?.[deal.id] : undefined
  return candidate && decisionAgreesWithOutcome(candidate.result, deal.outcome) ? candidate : undefined
}

export function formFromDecision(d: DealDecision | undefined, today: string = localDay()): DecisionFormState {
  if (!d) return emptyDecisionForm(today)
  return {
    result: d.result,
    decidedOn: d.decided_on,
    openedOn: d.opened_on ?? '',
    category: d.reason_category,
    reason: d.reason,
    evidence: [...d.evidence]
  }
}

/** The IPC payload. Not validated here; use validateDecisionForm to get a checked one. */
export const buildDecisionInput = (f: DecisionFormState): unknown => ({
  result: f.result,
  decided_on: f.decidedOn,
  ...(f.openedOn ? { opened_on: f.openedOn } : {}),
  reason_category: f.category,
  reason: f.reason.trim(),
  evidence: f.evidence
})

export type DecisionValidation = { ok: true; input: DealDecisionInput } | { ok: false; error: string }

export function validateDecisionForm(f: DecisionFormState, now: Date = new Date()): DecisionValidation {
  if (!f.result) return { ok: false, error: 'Choose a result.' }
  if (!f.category) return { ok: false, error: 'Choose a reason category.' }
  const parsed = DealDecisionInputSchema.safeParse(buildDecisionInput(f))
  if (parsed.success) {
    // Mirrors the IPC handler's check; opened_on <= decided_on is already enforced, so decided_on is the one to test.
    if (parsed.data.decided_on > latestDecisionDay(now)) return { ok: false, error: FUTURE_DATE_ERROR }
    return { ok: true, input: parsed.data }
  }
  return { ok: false, error: parsed.error.issues[0]?.message || 'Check the form.' }
}

export const reasonCharsLeft = (reason: string): number => REASON_MAX - reason.length
