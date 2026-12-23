/**
 * A summary is written before the voices have names, so a task can end up with no owner or with someone who was
 * only mentioned. Once a line has a name, the task it took on is given to that person. Decided from the words of
 * the meeting, with no model: a task is changed only when exactly one named speaker said "I will" about it.
 */
import type { TranscriptLine } from '@shared/transcript-line'
import { certainOwners } from '@shared/recap-certain-owners'
import { commitments, realName, words } from '@shared/task-speakers'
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

/** A generated summary in its saved meeting: owners follow the names on the lines, and an uncertain one is dropped. */
export async function settledSummary(docText: string): Promise<string> {
  const lines = await storedSpeechLines(docText)
  return certainOwners(correctTaskOwners(docText, lines), lines)
}
