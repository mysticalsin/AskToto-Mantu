/**
 * A summary is written before the voices have names, so a task can end up with no owner or with someone who was
 * only mentioned. Once a line has a name, the task it took on is given to that person. Decided from the words of
 * the meeting, with no model: a task is changed only when exactly one named speaker said "I will" about it.
 */
import { createHash } from 'node:crypto'
import type { TranscriptLine } from '@shared/transcript-line'
import { certainOwners, otherSide, TASK_HEADING, type TaskRow } from '@shared/recap-certain-owners'
import { citedAt, citedLineShows } from '@shared/recap-owner-evidence'
import { commitments, folded, realName, words } from '@shared/task-speakers'
import { readLegacyTranscript } from './legacy-transcript'
import { decodeStoredMeetingSpeechAsync } from './meeting-speech'
import { parse, readMeetingFields, serialize, setMeetingField } from './meeting-document'
import { transcriptClock } from './transcript-format'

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
 * person wrote by hand is not put back by a later rewrite. `only` limits the rows that may change.
 */
export function correctTaskOwners(
  docText: string,
  lines: readonly TranscriptLine[],
  before?: readonly TranscriptLine[],
  only?: ReadonlySet<number>
): string {
  const promises = lines.flatMap((line) => commitments(line.text).map((what) => ({ line, said: words(what) })))
  if (!promises.length) return docText
  const known = new Set(before?.map((line) => `${line.text}\u0000${line.name ?? ''}`))
  const out = docText.split('\n')
  let inTasks = false
  for (let i = 0; i < out.length; i++) {
    if (/^## (?:Full transcript|Marked moments|Retention)\b/.test(out[i])) break
    if (out[i].startsWith('## ')) inTasks = TASK_HEADING.test(out[i])
    const bullet =
      inTasks && (!only || only.has(i)) ? /^(\s*[-*] )([^|\r]+?)((?:\s*\|[^\r]*)?)(\r?)$/.exec(out[i]) : null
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

/*
 * The frontmatter keeps one mark for each task as it was generated: a hash of the row, and the clock of the
 * transcript line it cited. No words of the meeting. A row the person has changed no longer matches its mark.
 */
const MARKS = 'task_lines'
const MARKS_MAX = 100

const rowKey = (row: string): string => createHash('sha256').update(row.trim()).digest('hex').slice(0, 12)

function marksValue(marks: ReadonlyMap<string, string>): string | null {
  const list = [...marks].slice(0, MARKS_MAX).map(([key, clock]) => (clock ? `${key}@${clock}` : key))
  return list.length ? `"${list.join(',')}"` : null
}

const readMarks = (value: string | undefined): Map<string, string> =>
  new Map(
    (value ?? '')
      .split(',')
      .filter(Boolean)
      .map((mark) => [mark.split('@')[0], mark.split('@')[1] ?? ''])
  )

/** The notes without citations, and the marks that let their owners come back once the voices are named. */
function marked(text: string, lines: readonly TranscriptLine[]): { text: string; marks: Map<string, string> } {
  const marks = new Map<string, string>()
  const note = ({ row, said, inTasks }: TaskRow): void => {
    const clocks = new Set(said ? citedAt(said, lines).at.map((i) => transcriptClock(lines[i].t)) : [])
    if (inTasks || clocks.size) marks.set(rowKey(row), clocks.size === 1 ? [...clocks][0] : '')
  }
  return { text: certainOwners(text, lines, note), marks }
}

/**
 * The lines with the user's name from their profile on those from their microphone that carry none, so an owner
 * written with that name is recognised although nobody says it.
 */
export function micNamed(lines: TranscriptLine[], name: string | undefined): TranscriptLine[] {
  const mine = name?.trim()
  return mine ? lines.map((line) => (line.speaker === 'you' && !line.name ? { ...line, name: mine } : line)) : lines
}

/** A generated summary that is about to be saved with a new meeting. */
export function generatedNotes(
  recap: string,
  lines: readonly TranscriptLine[]
): { recap: string; taskLines: string | null } {
  const { text, marks } = marked(recap, lines)
  return { recap: text, taskLines: marksValue(marks) }
}

/**
 * The owner of a marked row, from the line it cites: the voice that said it, now that it has a name. Only an empty
 * owner is filled, or one that is still the name that line had before.
 */
function fromCitedLine(
  row: string,
  clock: string,
  lines: readonly TranscriptLine[],
  before: readonly TranscriptLine[]
): string {
  const bullet = /^(\s*(?:[-*]|\d+[.)]) (?:\[[ x]\] )?)([^|\r]+?)((?:\s*\|[^\r]*)?)(\r?)$/.exec(row)
  if (!bullet || !clock) return row
  const [, dash, task, rest, end] = bullet
  const fields = rest
    .split('|')
    .map((field) => field.trim())
    .filter(Boolean)
  const at = fields.findIndex((field) => /^\**(?:owner|responsable)\**\s*:/i.test(field))
  const owner = at < 0 ? '' : fields[at].replace(/^[^:]*:\**\s*/, '')
  if (owner && !before.some((line) => transcriptClock(line.t) === clock && realName(line) === owner)) return row
  const others = otherSide(lines)
  const names = new Set(
    lines.flatMap((line) => {
      const name = realName(line)
      const first = folded(name).match(/[a-z]+/)?.[0]
      if (!first || transcriptClock(line.t) !== clock) return []
      return citedLineShows(line.text, first, task, lines, others) ? [name] : []
    })
  )
  const [name] = names
  if (names.size !== 1 || name === owner) return row
  if (at < 0) fields.unshift(`Owner: ${name}`)
  else fields[at] = `Owner: ${name}`
  return `${dash}${task} | ${fields.join(' | ')}${end}`
}

/** Fills and follows the marked rows, and marks them again as they now read. */
function applyMarks(
  docText: string,
  rows: ReadonlyMap<number, string>,
  lines: readonly TranscriptLine[],
  before: readonly TranscriptLine[]
): string {
  const out = docText.split('\n')
  const marks = new Map<string, string>()
  for (const [i, clock] of rows) {
    out[i] = fromCitedLine(out[i], clock, lines, before)
    marks.set(rowKey(out[i]), clock)
  }
  const doc = parse(out.join('\n'))
  return doc ? serialize(setMeetingField(doc, MARKS, marksValue(marks))) : docText
}

/** The notes rows that still read as they were generated, by line number, with their cited clock. */
function untouchedRows(docText: string): Map<number, string> {
  const marks = readMarks(readMeetingFields(docText)[MARKS])
  const rows = new Map<number, string>()
  let inNotes = false
  docText.split('\n').some((row, i) => {
    if (row.startsWith('## Notes & follow-ups')) inNotes = true
    const clock = inNotes ? marks.get(rowKey(row)) : undefined
    if (clock !== undefined) rows.set(i, clock)
    return /^## (?:Full transcript|Marked moments|Retention)\b/.test(row)
  })
  return rows
}

/**
 * The saved meeting after its voices were named, by the app or by the person. `renameLabels` swaps old voice
 * labels for names and keeps every line in place. Notes a person edited change only in the rows they did not touch.
 */
export function ownersAfterNaming(
  docText: string,
  lines: readonly TranscriptLine[],
  before: readonly TranscriptLine[],
  renameLabels: (doc: string) => string
): string {
  const rows = untouchedRows(docText)
  const edited = readMeetingFields(docText).recap_edited === 'true'
  const only = edited ? new Set(rows.keys()) : undefined
  const next = correctTaskOwners(renameLabels(docText), lines, before, only)
  return rows.size ? applyMarks(next, rows, lines, before) : next
}

/** A generated summary in its saved meeting: owners follow the names on the lines, and an uncertain one is dropped. */
export async function settledSummary(docText: string, me?: string): Promise<string> {
  const lines = await storedSpeechLines(docText)
  const { text, marks } = marked(correctTaskOwners(docText, lines), micNamed(lines, me))
  const doc = parse(text)
  if (!doc) return text
  const settled = serialize(setMeetingField(doc, MARKS, marksValue(marks)))
  // The voices may have their names already: the summary can be slower than the naming.
  return marks.size ? applyMarks(settled, untouchedRows(settled), lines, []) : settled
}
