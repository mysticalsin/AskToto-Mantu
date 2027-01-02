/** Who took a task on, read from the words of a meeting. No model. */
import type { TranscriptLine } from './transcript-line'
import { isOverlapSpeakerLabel, isSessionSpeakerLabel, isUnknownSpeakerLabel } from './speaker-names'

const PROMISE =
  /\b(?:i will(?! not)|i'll(?! not)|i can(?!['a-z]| not)|i am going to|i'm going to|i need to|i still need to|i have to|let me|i'm on it|je vais|je m'en|je dois|je ferai|je peux|j'envoie|j'enverrai|je m'occupe)\b/i
/** Words just before a promise that take it back. */
const DOUBT =
  /\b(?:if|whether|si|wish|doubt|not sure|don.t think|doesn.t think|not think|pense pas|pas sûr)(?: that| que)?\s*$/i
/** Handing a task on, or finding something out, is not taking it. */
const NOT_A_TASK =
  /^\s*(?:just )?(?:ask|tell|remind|let|wait|see|know|understand|hear|have|never|demander|savoir|attendre|te laisser|vous laisser|laisser)\b/i
/** From here on the sentence is about what somebody else does. */
const SOMEONE_ELSE =
  /\b(?:for|want|need|sure|that|when|once|until|after|if|que) (?:you|he|she|they|him|her|them|tu|vous)\b/i

/** What each sentence of a line says its speaker will do. Questions and talk about a task give nothing. */
export function commitments(text: string): string[] {
  return text.split(/(?<=[.!?…])\s+/).flatMap((sentence) => {
    const promise = PROMISE.exec(sentence)
    if (!promise || sentence.endsWith('?') || DOUBT.test(sentence.slice(0, promise.index))) return []
    const rest = sentence.slice(promise.index + promise[0].length)
    return NOT_A_TASK.test(rest) ? [] : [rest.split(SOMEONE_ELSE)[0]]
  })
}

const SKIPPED = new Set(
  'will would with that this them they from have need going about before after your their pour avec dans vais dois les des une'.split(
    ' '
  )
)

/** Lower case without accents. */
export const folded = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

export const words = (text: string): Set<string> =>
  new Set(
    folded(text)
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3 && !SKIPPED.has(word))
      .map((word) => word.replace(/(?:ing|ed|er|es|s|e)$/, ''))
      .filter((word) => word.length >= 3 && word !== 'the' && word !== 'and' && word !== 'for')
  )

/** The person a line is named after; '' for no name or a numbered voice. */
export function realName(line: Pick<TranscriptLine, 'name'>): string {
  const name = line.name?.trim() ?? ''
  if (!name) return ''
  return isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name) || isOverlapSpeakerLabel(name) ? '' : name
}
