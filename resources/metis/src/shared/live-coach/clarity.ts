import type { TranscriptLine } from '../transcript-line'
import { speechLines, trailingYouRun, wordCount } from './pace'

const RUN_SPAN_MS = 20_000
const LONG_QUESTION_WORDS = 40

const CLARITY_CHECKS: readonly RegExp[] = [
  /\bis (it|that|this) clear\b/i,
  /\bdoes (that|this) make sense\b/i,
  /\bam i (making sense|being clear)\b/i,
  /\bje (ne )?sais pas si (ma question est|c'est|je suis) clair/i,
  /\best-ce que c'est clair\b/i,
  /\bc'est clair pour (toi|vous)\b/i,
  /\bvous me suivez\b/i,
  /\btu me suis\b/i
]

export interface ClarityTrigger {
  kind: 'long-question' | 'clarity-check'
  t: number
}

/** Looks only at the user's newest turn: a long question, or a check that the point landed. */
export function clarityTrigger(lines: readonly TranscriptLine[]): ClarityTrigger | null {
  const { run } = trailingYouRun(speechLines(lines))
  if (run.length === 0) return null
  const last = run[run.length - 1]
  const turn = run.filter((l) => last.t - l.t <= RUN_SPAN_MS)
  const joined = turn.map((l) => l.text.trim()).join(' ')
  if (joined.endsWith('?') && wordCount(joined) > LONG_QUESTION_WORDS) return { kind: 'long-question', t: last.t }
  const newest = last.text.replace(/[‘’]/g, "'")
  if (CLARITY_CHECKS.some((re) => re.test(newest))) return { kind: 'clarity-check', t: last.t }
  return null
}
