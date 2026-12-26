import type { TranscriptLine } from '../transcript-line'
import { detectCommitment, splitSentences } from './commitments'
import { speechLines } from './pace'
import type { ChecklistItem } from './types'

const MAX_QUOTE_CHARS = 160

/** The items this module can tick without a model. Every other item stays `unknown` until a model result. */
export const LOCAL_ITEMS: readonly ChecklistItem[] = ['impact', 'timeline', 'nextStep']

const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday'
const JOURS = 'lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche'

const IMPACT =
  /\d+(?:[.,]\d+)?\s?(?:%|€|\$|(?:hours?|heures?|days?|jours?|weeks?|semaines?|people|personnes|h|k)(?!\p{L}))/iu

const TIMELINE: readonly RegExp[] = [
  new RegExp(`\\bby (?:${DAYS})\\b`, 'i'),
  /\bnext (?:week|month)\b/i,
  /\bend of (?:the )?(?:week|month|quarter)\b/i,
  /\bd'ici\b/i,
  /\bla semaine prochaine\b/i,
  /\ble mois prochain\b/i,
  new RegExp(`\\bavant (?:${JOURS}|fin)\\b`, 'i')
]

export type LocalChecklist = Partial<Record<ChecklistItem, { t: number; quote: string }>>

/** The first date phrase in the text, as written ("by Friday"), or null. */
export function findDatePhrase(text: string): string | null {
  const plain = text.replace(/[‘’]/g, "'")
  let first: RegExpExecArray | null = null
  for (const re of TIMELINE) {
    const match = re.exec(plain)
    if (match && (first === null || match.index < first.index)) first = match
  }
  return first ? text.slice(first.index, first.index + first[0].length) : null
}

function firstSentence(text: string, matches: (s: string) => boolean): string | null {
  for (const sentence of splitSentences(text)) {
    if (matches(sentence.replace(/[‘’]/g, "'"))) return sentence.slice(0, MAX_QUOTE_CHARS)
  }
  return null
}

/** The earliest spoken evidence per local item. A later line never replaces an earlier tick. */
export function localChecklist(lines: readonly TranscriptLine[]): LocalChecklist {
  const found: LocalChecklist = {}
  for (const line of speechLines(lines)) {
    if (!found.impact) {
      const quote = firstSentence(line.text, (s) => IMPACT.test(s))
      if (quote) found.impact = { t: line.t, quote }
    }
    if (!found.timeline) {
      const quote = firstSentence(line.text, (s) => TIMELINE.some((re) => re.test(s)))
      if (quote) found.timeline = { t: line.t, quote }
    }
    if (!found.nextStep) {
      const commitment = detectCommitment(line)
      if (commitment) found.nextStep = { t: line.t, quote: commitment.text }
    }
  }
  return found
}
