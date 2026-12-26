import { z } from 'zod'
import { INTERVENTION_STATUSES } from './intervention-contract'

/**
 * In-memory record of one auto-answer or instant-suggestion decision.
 * Closed enums, integers and a reason code only: no transcript, card or question text fits this shape.
 */
export const INTERVENTION_PATHS = ['question', 'shadow'] as const
export const INTERVENTION_OUTCOMES = ['generate', 'adopt', 'hold', 'stale-drop', 'suppressed-quiet'] as const

export type InterventionPath = (typeof INTERVENTION_PATHS)[number]
export type InterventionOutcome = (typeof INTERVENTION_OUTCOMES)[number]

/** Reason codes are short identifiers (`cooldown`, `question-detected`), never prose. */
const REASON_CODE = /^[A-Za-z0-9_.:-]{1,64}$/

export const interventionShadowRecordSchema = z.strictObject({
  path: z.enum(INTERVENTION_PATHS),
  status: z.enum(INTERVENTION_STATUSES),
  shouldGenerate: z.boolean(),
  reason: z.string().regex(REASON_CODE),
  outcome: z.enum(INTERVENTION_OUTCOMES),
  generation: z.number().int().nonnegative().safe(),
  contextRevision: z.number().int().nonnegative().safe()
})
export type InterventionShadowRecord = z.infer<typeof interventionShadowRecordSchema>
