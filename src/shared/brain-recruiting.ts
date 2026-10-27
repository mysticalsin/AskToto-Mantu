/**
 * The recruiting slice of a meeting extraction (enterprise plan D4, D9). Present only on calls routed to the recruiting
 * context. It holds job-relevant evidence and the interviewer's own conduct, nothing else: the retention filter drops
 * protected characteristics and anything without a verbatim quote before this is ever stored.
 */
import { z } from 'zod'

export const RECRUITING_EVIDENCE_KINDS = [
  'skill',
  'experience',
  'motivation',
  'availability',
  'compensation',
  'next_step'
] as const
export type RecruitingEvidenceKind = (typeof RECRUITING_EVIDENCE_KINDS)[number]

const Quality = z.enum(['strong', 'adequate', 'weak'])

/** A job-relevant statement by the candidate (or an agreed next step) with the verbatim line that shows it. */
export const RecruitingEvidenceSchema = z.object({
  kind: z.enum(RECRUITING_EVIDENCE_KINDS),
  statement: z.string(),
  /** The competency or skill the statement bears on ("sql", "stakeholder management"); '' when none. */
  competency: z.string().default(''),
  quote: z.string().default('')
})
export type RecruitingEvidence = z.infer<typeof RecruitingEvidenceSchema>

/** One question the interviewer asked, how good the question was, and how well the candidate answered. */
export const RecruitingQuestionSchema = z.object({
  question: z.string(),
  /** What the question probes ("system design", "ownership"), used to compare interviews of one role. */
  topic: z.string().default(''),
  quality: Quality.default('adequate'),
  answer_quality: z.enum(['strong', 'adequate', 'weak', 'unclear']).default('unclear'),
  quote: z.string().default('')
})
export type RecruitingQuestion = z.infer<typeof RecruitingQuestionSchema>

export const RecruitingExtractionSchema = z.object({
  /** The candidate as named in the call; '' when unnamed. A business identity, kept only inside this context. */
  candidate: z.string().default(''),
  role: z.string().default(''),
  evidence: z.array(RecruitingEvidenceSchema).default([]),
  questions: z.array(RecruitingQuestionSchema).default([]),
  /** Share of the spoken words that were the interviewer's, 0..1. Computed from the transcript, never by the model. */
  interviewer_talk_share: z.number().min(0).max(1).optional()
})
export type RecruitingExtraction = z.infer<typeof RecruitingExtractionSchema>

/** A malformed model slice is dropped, not fatal, exactly like `call_type`. */
export const lenientRecruiting = z.preprocess(
  (v) => (RecruitingExtractionSchema.safeParse(v).success ? v : undefined),
  RecruitingExtractionSchema.optional()
)

/** Share of words spoken by the user ("You" lines) in a saved transcript; undefined when there are no labelled lines. */
export function interviewerTalkShare(transcript: string): number | undefined {
  let mine = 0
  let all = 0
  for (const m of transcript.matchAll(/^\*\*\[[^\]]*\]\s*([^:*]+?):\*\*\s*(.*)$/gm)) {
    const words = m[2].trim().split(/\s+/).filter(Boolean).length
    all += words
    if (/^You\b/.test(m[1])) mine += words
  }
  return all === 0 ? undefined : Math.round((mine / all) * 100) / 100
}
