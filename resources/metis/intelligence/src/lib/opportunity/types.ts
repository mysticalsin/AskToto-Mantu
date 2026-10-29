// View-model + brain-mirror types for the opportunity and coaching intelligence (BRAIN-S3B).
//
// Workspace boundary: intelligence/ cannot import src/shared, so the brain shapes are hand-mirrored here from
// src/shared/brain-opportunity.ts. Everything in the view-model is derived from per-meeting evidence: each item
// keeps its verbatim quote and its source meeting, and no type here can carry a score or ranking of a person.

export type Conf = 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS'

export type RunStatus = 'complete' | 'lean' | 'partial' | 'skipped_no_provider' | 'skipped_not_fit' | 'failed'

export interface BrainObjection {
  objection: string
  category: string
  quote: string
  response: string
  response_quote: string
  resolved: 'resolved' | 'partly' | 'open' | 'unclear'
  confidence?: Conf
}
export interface BrainCompetitor {
  name: string
  context: string
  position: 'incumbent' | 'evaluating' | 'preferred' | 'dismissed' | 'unknown'
  quote: string
}
export interface BrainSignal {
  kind: 'buying' | 'risk'
  statement: string
  strength: 'high' | 'medium' | 'low'
  quote: string
}
export interface BrainEvidenced {
  statement: string
  quote: string
}
export interface BrainDecisionProcess {
  decision_makers: Array<{ role: string; stance: string; quote: string }>
  criteria: BrainEvidenced[]
  timeline: BrainEvidenced | null
  budget: BrainEvidenced | null
  pain: BrainEvidenced | null
  metrics: BrainEvidenced | null
}
export interface BrainNextStep {
  step: string
  owner: 'you' | 'them' | 'both' | 'unclear'
  date: string
  agreed: boolean
  quote: string
}
export interface BrainMoment {
  theme: string
  moment: string
  what_happened: string
  better_alternative: string
  why: string
  quote: string
  context_quote: string
}
export interface BrainDeliveryHealth {
  kind: 'escalation' | 'satisfaction' | 'scope_change' | 'risk' | 'praise'
  direction: 'positive' | 'negative' | 'neutral'
  statement: string
  quote: string
}
export interface BrainOpportunity {
  run: { status: RunStatus; tier: 'full' | 'lean'; windows_run: number; windows_total: number; omitted: string[] }
  objections: BrainObjection[]
  competitors: BrainCompetitor[]
  signals: BrainSignal[]
  decision_process: BrainDecisionProcess | null
  next_steps: BrainNextStep[]
  do_differently: BrainMoment[]
  delivery_health: BrainDeliveryHealth[]
}
export interface BrainCallMetrics {
  talk_ratio_you: number | null
  words_you: number
  words_others: number
  unattributed_share: number
  questions_you: number
  open_questions_you: number
  longest_monologue_you_words: number
  longest_monologue_you_seconds: number | null
  interruptions_by_you: number | null
  interruptions_of_you: number | null
  next_step_agreed: boolean
  next_step_dated: boolean
  next_step_source: 'pass' | 'commitments' | 'none'
}

/** A sales or delivery call as the opportunity views see it. */
export interface CallInsight {
  file: string
  date: string
  title: string
  account: string | null
  dealBid: string | null
  category: 'sales' | 'delivery'
  subtype?: string
  /** 'not_run' = the call predates the focused pass (or it was never run for it). */
  status: RunStatus | 'not_run'
  tier: 'full' | 'lean' | null
  omitted: string[]
  objections: BrainObjection[]
  competitors: BrainCompetitor[]
  signals: BrainSignal[]
  decision: BrainDecisionProcess | null
  nextSteps: BrainNextStep[]
  moments: BrainMoment[]
  delivery: BrainDeliveryHealth[]
  metrics: BrainCallMetrics | null
}

/** A claim's source: the meeting and the verbatim quote. Every number or sentence a view shows links to one. */
export interface Evidence {
  meeting: string
  date: string
  title: string
  quote: string
}

export const ANALYSED: ReadonlySet<CallInsight['status']> = new Set(['complete', 'lean', 'partial'])
export const isAnalysed = (c: CallInsight): boolean => ANALYSED.has(c.status)

/** Calls oldest first (date, then file), so no analytic depends on the order its caller happened to pass. */
export const chronological = (calls: readonly CallInsight[]): CallInsight[] =>
  [...calls].sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file))
