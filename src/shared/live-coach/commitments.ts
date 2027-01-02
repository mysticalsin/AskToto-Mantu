import { isAnonymousSpeakerName } from '../speaker-screen-names'
import type { TranscriptLine } from '../transcript-line'
import { saysWhen } from './grounded'

const MAX_TEXT_CHARS = 120
const MIN_COMMITMENT_WORDS = 4

const COMMITMENT_PATTERNS: readonly RegExp[] = [
  /\bi('| wi)ll (send|share|get back|set up|schedule|book|draft|prepare|forward|email|ping|ask|check|introduce|follow up)(?!\p{L})/iu,
  /\blet me (send|share|set up|schedule|check|ask|follow up)(?!\p{L})/iu,
  /\bje (t'|vous |te |lui |leur )?(envoie|partage|transmets|fais suivre|reviens vers|rappelle)(?!\p{L})/iu,
  /\bje vais (t'|vous |te |lui |leur )?(envoyer|partager|demander|faire|préparer|revenir|vérifier|planifier)(?!\p{L})/iu,
  /\bon se (voit|revoit|reparle|rappelle|cale)(?!\p{L})/iu
]

/** Leading conversational fillers stripped so commitments read cleanly without losing meaning. */
const LEADING_FILLER_RE =
  /^(?:(?:euh+|bah|ben|bon|du coup|en fait|alors|donc|ok(?:ay)?|ouais|oui|yeah|yes|well|so|um+|uh+|like|actually|basically)[,\s]+)+/iu

/** Trailing dangling fragments that indicate an incomplete spoken thought, not a clean commitment. */
const TRAILING_DANGLING_RE =
  /(?:\b(?:de|du|des|le|la|les|un|une|que|qui|et|ou|pour|avec|à|a|to|for|with|and|or|the|of|that|a|etc)|c['’]est)\s*\.?$/iu

/** Relative-clause descriptions ("Ce que je vous partage.") are not future commitments. */
const RELATIVE_CLAUSE_NON_COMMITMENT_RE = /^(?:ce que|what)\s+/iu

/** Bare non-actionable social remarks or empty filler promises without an object. */
const NON_ACTIONABLE_RE =
  /^(?:on se (?:voit|revoit|reparle|rappelle)|je vais (?:voir|faire|regarder)|let me (?:check|see)|i(?:'ll| will) (?:check|see))\s*[.!]?$/iu

/** Said about something done there and then (a screen, a question, a demo): nobody has to follow it up. */
const DONE_ON_THE_SPOT_RE =
  /\b(?:share|sharing) (?:my|the|this) screen\b(?![ -]?(?:recording|capture))|\b(?:let me|i(?:'ll| will)) ask you\b|\blet me ask (?:a|one|another) (?:\S+ )?question\b|\blet me (?:check|see) (?:if|that) i\b|\b(?:partager? mon écran|je (?:vous |te )?partage mon écran)|\bje vais (?:vous |te )?faire (?:une )?(?:petite |courte )?démo/iu

/** A date makes it a promise again ("I'll do a demo on Friday"). */
export const isDoneOnTheSpot = (text: string): boolean =>
  DONE_ON_THE_SPOT_RE.test(text.replace(/[‘’]/g, "'")) && !saysWhen(text)

export interface DetectedCommitment {
  by: 'you' | 'them'
  text: string
  t: number
  ownerName?: string
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

function clipOnWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const slice = text.slice(0, maxChars - 1)
  const lastSpace = slice.lastIndexOf(' ')
  const clean = (lastSpace >= Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice).replace(/[,;:\s]+$/, '')
  return `${clean}…`
}

function cleanCommitmentText(sentence: string): string | null {
  const stripped = sentence.replace(LEADING_FILLER_RE, '').replace(/\s+/g, ' ').trim()
  if (!stripped) return null
  const normalized = stripped.charAt(0).toUpperCase() + stripped.slice(1)
  const plain = normalized.replace(/[‘’]/g, "'")
  if (NON_ACTIONABLE_RE.test(plain) || RELATIVE_CLAUSE_NON_COMMITMENT_RE.test(plain)) return null
  if (isDoneOnTheSpot(plain)) return null
  const words = plain.split(/\s+/).filter(Boolean)
  if (words.length < MIN_COMMITMENT_WORDS) return null
  if (TRAILING_DANGLING_RE.test(plain)) return null
  return clipOnWordBoundary(normalized, MAX_TEXT_CHARS)
}

/** The first clean sentence on the line where the speaker promises a concrete action. Questions never count. */
export function detectCommitment(line: TranscriptLine): DetectedCommitment | null {
  if (line.provisional || (line.speaker !== 'you' && line.speaker !== 'them')) return null
  const ownerName =
    line.speaker === 'them' && line.name && !isAnonymousSpeakerName(line.name) ? line.name.trim() : undefined
  for (const sentence of splitSentences(line.text)) {
    if (sentence.endsWith('?')) continue
    const plain = sentence.replace(/[‘’]/g, "'")
    if (!COMMITMENT_PATTERNS.some((re) => re.test(plain))) continue
    const cleaned = cleanCommitmentText(sentence)
    if (!cleaned) continue
    return {
      by: line.speaker,
      text: cleaned,
      t: line.t,
      ...(ownerName ? { ownerName } : {})
    }
  }
  return null
}
