/**
 * coding-level.ts: how much the person already knows about code, as one short line in the Ask system prompt.
 * The setting (Settings > AI > Your coding level) is the default; a question that makes the level obvious wins for
 * that turn. Pure module.
 */
export const CODING_LEVELS = ['beginner', 'intermediate', 'expert'] as const
export type CodingLevel = (typeof CODING_LEVELS)[number]
export const DEFAULT_CODING_LEVEL: CodingLevel = 'intermediate'

export const CODING_LEVEL_LABEL: Record<CodingLevel, string> = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  expert: 'Expert'
}

export function isCodingLevel(value: unknown): value is CodingLevel {
  return typeof value === 'string' && (CODING_LEVELS as readonly string[]).includes(value)
}

const BEGINNER_CUES =
  /\b(i'?m (?:a )?(?:new|beginner)|new to (?:coding|programming|python|javascript)|just started (?:coding|learning)|eli5|explain (?:it )?(?:like|simply)|for (?:a )?beginners?|what does .{1,40} mean)\b/i
const EXPERT_CUES =
  /\b(i'?m (?:a )?(?:senior|staff|principal)|senior (?:engineer|dev)|no (?:need to )?explain|skip the basics|just the code|code only|idiomatic|big-?o|lock-?free|zero-?copy|monomorphi[sz]ation|vtable|simd)\b/i

/** The level a question makes obvious, or null to follow the setting. */
export function inferCodingLevel(question: string): CodingLevel | null {
  if (BEGINNER_CUES.test(question)) return 'beginner'
  if (EXPERT_CUES.test(question)) return 'expert'
  return null
}

const LINE: Record<CodingLevel, string> = {
  beginner:
    'The user is a beginner at code: after the code, a short step-by-step explanation in plain words, comments inside the code, no jargon left unexplained.',
  intermediate: 'The user codes regularly: the code first, then a brief note on the one or two things that matter.',
  expert: 'The user is an expert: the code first, minimal prose, no basics, no explaining standard idioms.'
}

/** The one line for the system prompt. */
export function codingLevelLine(setting: unknown, question: string): string {
  const level = inferCodingLevel(question) ?? (isCodingLevel(setting) ? setting : DEFAULT_CODING_LEVEL)
  return LINE[level]
}
