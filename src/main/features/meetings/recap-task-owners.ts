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
/** Handing a task on is not taking it. */
const HANDS_ON = /\b(?:i will|i'll|i can|let me|je vais|je peux)\s+(?:ask|tell|remind|demander)\b/i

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
  if (!name || line.overlap) return ''
  return isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name) || isOverlapSpeakerLabel(name) ? '' : name
}

/** The one person who took the task on, by the line that says it best. Null when unclear. */
function taker(task: string, promises: readonly TranscriptLine[]): TranscriptLine | null {
  const wanted = words(task)
  let best: TranscriptLine[] = []
  let top = 0
  for (const line of promises) {
    const said = words(line.text)
    const shared = [...wanted].filter((word) => said.has(word)).length
    if (shared < 2 || shared / wanted.size < 0.6 || shared < top) continue
    if (shared > top) best = []
    top = shared
    best.push(line)
  }
  return new Set(best.map(realName)).size === 1 && realName(best[0]) ? best[0] : null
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
  const promises = lines.filter((line) => PROMISE.test(line.text) && !HANDS_ON.test(line.text))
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
