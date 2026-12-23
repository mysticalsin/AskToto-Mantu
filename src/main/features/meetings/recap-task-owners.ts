/**
 * A summary is written before the voices have names, so a task can end up with no owner or with someone who was
 * only mentioned. Once a line has a name, the task it took on is given to that person. Decided from the words of
 * the meeting, with no model: a task is changed only when exactly one named speaker said "I will" about it.
 */
import type { TranscriptLine } from '@shared/transcript-line'
import { isOverlapSpeakerLabel, isSessionSpeakerLabel, isUnknownSpeakerLabel } from '@shared/speaker-names'
import { readLegacyTranscript } from './legacy-transcript'
import { decodeStoredMeetingSpeechAsync } from './meeting-speech'

/** The lines of a stored meeting; none when they cannot be read. */
export async function storedSpeechLines(text: string): Promise<TranscriptLine[]> {
  try {
    const speech = await decodeStoredMeetingSpeechAsync(text)
    if (!speech.ok) return []
    return speech.status === 'valid' ? speech.lines : readLegacyTranscript(speech.publicMarkdown)
  } catch {
    return []
  }
}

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
function commitments(text: string): string[] {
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

const words = (text: string): Set<string> =>
  new Set(
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3 && !SKIPPED.has(word))
      .map((word) => word.replace(/(?:ing|ed|er|es|s|e)$/, ''))
      .filter((word) => word.length >= 3 && word !== 'the' && word !== 'and' && word !== 'for')
  )

function realName(line: TranscriptLine): string {
  const name = line.name?.trim() ?? ''
  if (!name) return ''
  return isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name) || isOverlapSpeakerLabel(name) ? '' : name
}

type Promised = { line: TranscriptLine; said: Set<string> }

/** The one person who took the task on. Null when nobody or more than one voice did. */
function taker(task: string, promises: readonly Promised[]): TranscriptLine | null {
  const wanted = words(task)
  const took = promises.filter(({ said }) => {
    const shared = [...wanted].filter((word) => said.has(word)).length
    return shared >= 2 && shared / wanted.size >= 0.6
  })
  const names = new Set(took.map(({ line }) => realName(line)))
  return names.size === 1 && !names.has('') ? took[0].line : null
}

/**
 * `before` is the transcript as it stood: a task then follows only a line whose name is new, so an owner the
 * person wrote by hand is not put back by a later rewrite.
 */
export function correctTaskOwners(
  docText: string,
  lines: readonly TranscriptLine[],
  before?: readonly TranscriptLine[]
): string {
  const promises = lines.flatMap((line) => commitments(line.text).map((what) => ({ line, said: words(what) })))
  if (!promises.length) return docText
  const known = new Set(before?.map((line) => `${line.text}\u0000${line.name ?? ''}`))
  const out = docText.split('\n')
  let inTasks = false
  for (let i = 0; i < out.length; i++) {
    if (/^## (?:Full transcript|Marked moments|Retention)\b/.test(out[i])) break
    if (out[i].startsWith('## ')) inTasks = /^## (?:Action items|Next steps)\b/i.test(out[i])
    const bullet = inTasks ? /^(\s*[-*] )([^|\r]+?)((?:\s*\|[^\r]*)?)(\r?)$/.exec(out[i]) : null
    if (!bullet) continue
    const [, dash, task, rest, end] = bullet
    const line = taker(task, promises)
    if (!line || known.has(`${line.text}\u0000${line.name ?? ''}`)) continue
    const name = realName(line)
    const fields = rest
      .split('|')
      .map((field) => field.trim())
      .filter(Boolean)
    const at = fields.findIndex((field) => /^\**owner\**\s*:/i.test(field))
    const owner = at < 0 ? '' : fields[at].replace(/^[^:]*:\**\s*/, '')
    const first = owner.split(/\s+/)[0]?.toLowerCase()
    // A line that names the current owner may be handing them the task.
    if (owner === name || (first && words(line.text).has([...words(first)][0] ?? ''))) continue
    if (at < 0) fields.unshift(`Owner: ${name}`)
    else fields[at] = `Owner: ${name}`
    out[i] = `${dash}${task} | ${fields.join(' | ')}${end}`
  }
  return out.join('\n')
}
