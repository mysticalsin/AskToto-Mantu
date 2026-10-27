/**
 * Opportunity + coaching pass (enterprise plan S3b): the schema of the SECOND, focused extraction that runs after
 * the main brain extraction, for sales and delivery calls only. It has its own small prompt (see
 * brain-opportunity-prompt.ts) so BRAIN_EXTRACTION_PROMPT, which is sized to the 4096-token local slot, never grows.
 *
 * Every item carries a verbatim `quote`; the retention filter drops anything whose quote is not in the transcript
 * (D7). Others are described by ROLE only: no schema field can hold a score or ranking of a named person (D5).
 * Coaching items (`do_differently`) are about the signed-in user's own conduct and must quote the user's own line.
 */
import { z } from 'zod'

const Conf = z.enum(['EXTRACTED', 'INFERRED', 'AMBIGUOUS'])
const text = (max = 400) => z.string().trim().max(max)
const quote = () => z.string().trim().max(600).default('')

/** Defensive caps so a runaway model cannot bloat a meeting file. */
const MAX_ITEMS = 8
const capped = <T extends z.ZodTypeAny>(item: T, max = MAX_ITEMS) =>
  z
    .array(item)
    .default([])
    .transform((a) => a.slice(0, max))

/** An unknown or malformed enum value falls back instead of failing the whole pass. */
const soft = <const V extends readonly [string, ...string[]]>(values: V, fallback: V[number]) =>
  z.preprocess(
    (v) => (typeof v === 'string' && (values as readonly string[]).includes(v) ? v : fallback),
    z.enum(values)
  )

export const OBJECTION_CATEGORIES = [
  'price',
  'timing',
  'technical',
  'competitor',
  'authority',
  'trust',
  'process',
  'other'
] as const
export const OBJECTION_RESOLUTIONS = ['resolved', 'partly', 'open', 'unclear'] as const
export const DO_DIFFERENTLY_THEMES = [
  'discovery',
  'objection_handling',
  'next_step',
  'listening',
  'pricing',
  'closing',
  'stakeholders',
  'other'
] as const
export const STAKEHOLDER_STANCES = ['economic_buyer', 'champion', 'influencer', 'blocker', 'user', 'unknown'] as const
export const DELIVERY_KINDS = ['escalation', 'satisfaction', 'scope_change', 'risk', 'praise'] as const

export const OpportunityObjectionSchema = z.object({
  objection: text(),
  category: soft(OBJECTION_CATEGORIES, 'other'),
  quote: quote(),
  /** How the user handled it, in one sentence ('' when it was not addressed on the call). */
  response: text().default(''),
  response_quote: quote(),
  resolved: soft(OBJECTION_RESOLUTIONS, 'unclear'),
  confidence: Conf.default('INFERRED')
})
export type OpportunityObjection = z.infer<typeof OpportunityObjectionSchema>

export const OpportunityCompetitorSchema = z.object({
  name: text(120),
  context: text(),
  position: soft(['incumbent', 'evaluating', 'preferred', 'dismissed', 'unknown'], 'unknown'),
  quote: quote(),
  confidence: Conf.default('INFERRED')
})
export type OpportunityCompetitor = z.infer<typeof OpportunityCompetitorSchema>

export const OpportunitySignalSchema = z.object({
  kind: soft(['buying', 'risk'], 'risk'),
  statement: text(),
  strength: soft(['high', 'medium', 'low'], 'medium'),
  quote: quote(),
  confidence: Conf.default('INFERRED')
})
export type OpportunitySignal = z.infer<typeof OpportunitySignalSchema>

const EvidencedSchema = z.object({ statement: text(), quote: quote() })
export type Evidenced = z.infer<typeof EvidencedSchema>
const nullableEvidenced = z.preprocess(
  (v) => (v && typeof v === 'object' && typeof (v as { statement?: unknown }).statement === 'string' ? v : null),
  EvidencedSchema.nullable().default(null)
)

/** MEDDICC-style picture, filled only from what was said. Stakeholders are ROLES, never names. */
export const DecisionProcessSchema = z.object({
  decision_makers: capped(
    z.object({ role: text(120), stance: soft(STAKEHOLDER_STANCES, 'unknown'), quote: quote() }),
    6
  ),
  criteria: capped(EvidencedSchema, 6),
  timeline: nullableEvidenced,
  budget: nullableEvidenced,
  pain: nullableEvidenced,
  metrics: nullableEvidenced
})
export type DecisionProcess = z.infer<typeof DecisionProcessSchema>

export const OpportunityNextStepSchema = z.object({
  step: text(),
  owner: soft(['you', 'them', 'both', 'unclear'], 'unclear'),
  /** The date or timing exactly as spoken ('' when none was fixed). */
  date: text(80).default(''),
  /** True only when both sides acknowledged this step on the call. */
  agreed: z.boolean().default(false),
  quote: quote()
})
export type OpportunityNextStep = z.infer<typeof OpportunityNextStepSchema>

/** A moment in the USER's own conduct that could have gone differently (D5: never a colleague or a customer). */
export const DoDifferentlySchema = z.object({
  theme: soft(DO_DIFFERENTLY_THEMES, 'other'),
  moment: text(200),
  what_happened: text(),
  better_alternative: text(),
  why: text(),
  /** The user's own words at that moment, verbatim; must come from a line the user spoke. */
  quote: quote(),
  /** Optional verbatim line from the other side that set up the moment. */
  context_quote: quote(),
  confidence: Conf.default('INFERRED')
})
export type DoDifferently = z.infer<typeof DoDifferentlySchema>

export const DeliveryHealthSchema = z.object({
  kind: soft(DELIVERY_KINDS, 'risk'),
  direction: soft(['positive', 'negative', 'neutral'], 'neutral'),
  statement: text(),
  quote: quote(),
  confidence: Conf.default('INFERRED')
})
export type DeliveryHealth = z.infer<typeof DeliveryHealthSchema>

export const OPPORTUNITY_STATUSES = [
  'complete',
  'lean',
  'partial',
  'skipped_no_provider',
  'skipped_not_fit',
  'failed'
] as const
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number]

/** What ran: `lean` is the reduced schema used when only the on-device model is available. */
export const OpportunityRunSchema = z.object({
  status: z.enum(OPPORTUNITY_STATUSES),
  tier: z.enum(['full', 'lean']).default('full'),
  windows_run: z.number().int().nonnegative().default(0),
  windows_total: z.number().int().nonnegative().default(0),
  /** Field groups this run did not attempt (content-free codes). */
  omitted: z.array(z.string()).default([])
})
export type OpportunityRun = z.infer<typeof OpportunityRunSchema>

export const OpportunityBlockSchema = z.object({
  run: OpportunityRunSchema,
  objections: capped(OpportunityObjectionSchema),
  competitors: capped(OpportunityCompetitorSchema),
  signals: capped(OpportunitySignalSchema),
  decision_process: DecisionProcessSchema.nullable().default(null),
  next_steps: capped(OpportunityNextStepSchema, 6),
  do_differently: capped(DoDifferentlySchema, 5),
  delivery_health: capped(DeliveryHealthSchema)
})
export type OpportunityBlock = z.infer<typeof OpportunityBlockSchema>

/** The shape the model returns: the block without the run record, which the pass fills in. */
export const OpportunityPayloadSchema = OpportunityBlockSchema.omit({ run: true })
export type OpportunityPayload = z.infer<typeof OpportunityPayloadSchema>

/** Deterministic call metrics (brain-call-metrics.ts); stored on the meeting's brain record, never model-written. */
export const CallMetricsSchema = z.object({
  /** Share of attributed words spoken by the user (0..1); null when the transcript has no attributed speech. */
  talk_ratio_you: z.number().min(0).max(1).nullable(),
  words_you: z.number().int().nonnegative(),
  words_others: z.number().int().nonnegative(),
  /** Share of lines that carry no speaker side (imports without diarization): the ratio is a lower-bound estimate. */
  unattributed_share: z.number().min(0).max(1),
  questions_you: z.number().int().nonnegative(),
  open_questions_you: z.number().int().nonnegative(),
  longest_monologue_you_words: z.number().int().nonnegative(),
  longest_monologue_you_seconds: z.number().nonnegative().nullable(),
  /** Turn changes that cut a sentence short, within 2 s; null when the transcript carries no timestamps. */
  interruptions_by_you: z.number().int().nonnegative().nullable(),
  interruptions_of_you: z.number().int().nonnegative().nullable(),
  next_step_agreed: z.boolean(),
  next_step_dated: z.boolean(),
  next_step_source: z.enum(['pass', 'commitments', 'none'])
})
export type CallMetrics = z.infer<typeof CallMetricsSchema>

export const emptyOpportunityPayload = (): OpportunityPayload => OpportunityPayloadSchema.parse({})
