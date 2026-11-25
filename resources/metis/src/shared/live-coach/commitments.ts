import type { TranscriptLine } from '../transcript-line'

const MAX_TEXT_CHARS = 120

const COMMITMENT_PATTERNS: readonly RegExp[] = [
  /\bi('| wi)ll (send|share|get back|set up|schedule|book|draft|prepare|forward|email|ping|ask|check|introduce|follow up)(?!\p{L})/iu,
  /\blet me (send|share|set up|schedule|check|ask|follow up)(?!\p{L})/iu,
  /\bje (t'|vous |te |lui |leur )?(envoie|partage|transmets|fais suivre|reviens vers|rappelle)(?!\p{L})/iu,
  /\bje vais (t'|vous |te |lui |leur )?(envoyer|partager|demander|faire|préparer|revenir|vérifier|planifier)(?!\p{L})/iu,
  /\bon se (voit|revoit|reparle|rappelle|cale)(?!\p{L})/iu
]

export interface DetectedCommitment {
  by: 'you' | 'them'
  text: string
  t: number
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

/** The first sentence on the line where the speaker promises an action. Questions never count. */
export function detectCommitment(line: TranscriptLine): DetectedCommitment | null {
  if (line.provisional || (line.speaker !== 'you' && line.speaker !== 'them')) return null
  for (const sentence of splitSentences(line.text)) {
    if (sentence.endsWith('?')) continue
    const plain = sentence.replace(/[‘’]/g, "'")
    if (COMMITMENT_PATTERNS.some((re) => re.test(plain))) {
      return { by: line.speaker, text: sentence.slice(0, MAX_TEXT_CHARS), t: line.t }
    }
  }
  return null
}
