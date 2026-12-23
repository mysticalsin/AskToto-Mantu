/**
 * A summary is written by a model that hears names but not voices, so it can give a task to someone who was only
 * greeted or introduced. A person stays on a task only when the words of the meeting show it: they took it on in a
 * line that carries their name, or a line names them with it. The user's own promises keep what the summary wrote.
 * Anything else loses the owner, and in running text the name becomes the voice's own name or "someone".
 * A line the summary cites for a task can also show it, in another language (recap-owner-evidence.ts).
 */
import type { TranscriptLine } from './transcript-line'
import { commitments, folded, realName, words } from './task-speakers'
import { CITATION_ROW, citedLineShows, isUser, splitCitation, stripCitations } from './recap-owner-evidence'

export const TASK_HEADING = /^## (?:Action items|Next steps)\b/i

type Promised = { you: boolean; name: string; said: Set<string>; act: string }

/** What a name is said to be doing, after "will", "needs to", "doit"... */
const DOES =
  /^\s*(?:(?:still|also) )?(?:(?:needs? to|has to|must|will|is to|is going to|agreed to|commits to|to|doit|va|devra) )?(?:(?:also|then|still) )?([\p{L}-]+)/u

/**
 * The promises that are about the same action. Sharing the subject is not enough: "Priya will review the
 * proposal" says nothing against the voice that promised to send it.
 */
function sameAction(after: string, possessive: boolean, promises: readonly Promised[]): Promised[] {
  if (possessive) {
    const said = words(after)
    return promises.filter((p) => said.has(p.act))
  }
  // "enverra" is its own verb, in a form no promise uses.
  const verb = DOES.exec(after)?.[1] ?? ''
  if (verb === 'enverra') return [...promises]
  const [act] = words(verb)
  return promises.filter((p) => p.said.has(act))
}

const firstName = (name: string): string => folded(name).match(/[a-z]+(?:-[a-z]+)*/)?.[0] ?? ''

/** The promises that share the most words with a task, and how many words that is. */
function closest(task: Set<string>, promises: readonly Promised[]): { took: Promised[]; shared: number } {
  const scored = promises.map((p) => ({ p, n: [...task].filter((word) => p.said.has(word)).length }))
  const shared = Math.max(0, ...scored.map(({ n }) => n))
  return { took: shared ? scored.filter(({ n }) => n === shared).map(({ p }) => p) : [], shared }
}

const INTRODUCED =
  /(?:\b[Tt]his is|\bI am|\bI'm|\b[Mm]y name is|\b[Cc]'est|\b[Jj]e suis|\b[Jj]e m'appelle) (\p{Lu}[\p{L}-]+)/gu
const GREETED = /\b(?:[Tt]hanks|[Tt]hank you|[Hh]i|[Hh]ello|[Mm]erci|[Bb]onjour)[, ]+(\p{Lu}[\p{L}-]+)/gu

/** First names of the people on the other side, as spoken or as their lines are named. */
export function otherSide(lines: readonly TranscriptLine[]): Set<string> {
  const names = lines.flatMap((line) => {
    if (line.speaker === 'you') return [...line.text.matchAll(GREETED)].map((m) => m[1])
    return [realName(line), ...[...line.text.matchAll(INTRODUCED)].map((m) => m[1])]
  })
  return new Set(names.map((name) => name.split(/\s+/)[0]).filter((name) => name.length > 1))
}

/** A list marker, numbered too, with its box. */
const LISTED = /^\s*(?:[-*]|\d+[.)]) (?:\[[ x]\] )?/
const SELF = new Set(['you', 'me', 'moi', 'vous'])
const OWNER = /\s*\|\s*\**(?:owner|responsable)\**\s*:\**\s*([^|\r\n]*)/i

function ownerIsShown(
  owner: string,
  task: string,
  lines: readonly TranscriptLine[],
  promises: readonly Promised[],
  others: ReadonlySet<string>
): boolean {
  const who = firstName(owner)
  const { took } = closest(words(task), promises)
  if (SELF.has(who)) return !took.length || took.some((p) => p.you)
  const theirs = [...others].some((name) => firstName(name) === who)
  // Their own promise: the name their microphone line carries, or one the meeting shows to be theirs.
  if (took.some((p) => firstName(p.name) === who || (p.you && isUser(who, lines, others)))) return true
  // Asked, or said of them: a line that names them with what the task does, and is not its speaker's own promise.
  const wanted = words(task)
  const verb = [...words(task.split(/\s+/)[0] ?? '')][0]
  return lines.some((line) => {
    if (
      commitments(line.text).length ||
      !folded(line.text)
        .split(/[^a-z-]+/)
        .includes(who)
    )
      return false
    const said = words(line.text)
    return (!verb || said.has(verb)) && [...wanted].filter((word) => said.has(word)).length >= 2
  })
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "Name still needs to …" or "Name's …" in running text, when another voice took that on. */
function renamed(text: string, name: string, promises: readonly Promised[]): string {
  const doing = new RegExp(
    `(?<![\\p{L}-])(?<!\\b(?:to|with|for|from|at|à|avec|pour|de) )${escaped(name)}(?: \\p{Lu}[\\p{L}-]+)?(?:(['’]s) |(?= (?:(?:still|also) )?(?:needs? to|has to|must|will|is to|is going to|agreed to|commits to|to [a-z]+|doit|va|devra|enverra)\\b))`,
    'gu'
  )
  return text.replace(doing, (found: string, possessive: string | undefined, at: number) => {
    const sentence = text.slice(at + found.length).split(/(?<=[.!?])\s/)[0]
    const { took, shared } = closest(words(sentence), sameAction(sentence, !!possessive, promises))
    const who = firstName(name)
    const theirs = took.some((p) => !p.you && firstName(p.name) === who)
    if (shared < 2 || theirs) return found
    const starts = /(?:^|[.!?]\s+|^\s*[-*]\s+)$/.test(text.slice(0, at))
    const cased = (word: string): string => (starts ? word[0].toUpperCase() + word.slice(1) : word)
    if (possessive) return cased('the ')
    const names = new Set(took.map((p) => (p.you ? '' : p.name)))
    const only = names.size === 1 ? [...names][0] : ''
    if (only) return only
    return cased(/^ (?:doit|va|devra|enverra)\b/.test(sentence) ? 'quelqu’un' : 'someone')
  })
}

/** A task row as it is left, the line it cites, and whether it sits under a task heading. */
export type TaskRow = { row: string; said: string; inTasks: boolean }

/** `text` is a summary, or a whole saved meeting: nothing from the transcript section on is read or changed. */
export function certainOwners(text: string, lines: readonly TranscriptLine[], note?: (task: TaskRow) => void): string {
  const promises = lines.flatMap((line) =>
    commitments(line.text).map((what) => ({
      you: line.speaker === 'you',
      name: realName(line),
      said: words(what),
      act: [...words(what)][0] ?? ''
    }))
  )
  const others = otherSide(lines)
  const out = text.split('\n')
  // In a saved meeting only the notes are the model's: the title and the heading may be the person's own.
  const notes = out.findIndex((row) => row.startsWith('## Notes & follow-ups'))
  if (notes < 0 && text.startsWith('---')) return stripCitations(text)
  let underTask = false
  let inTasks = false
  const rows: (TaskRow & { at: number })[] = []
  for (let i = Math.max(0, notes); i < out.length; i++) {
    if (/^## (?:Full transcript|Marked moments|Retention)\b/.test(out[i])) break
    if (out[i].startsWith('## ')) inTasks = TASK_HEADING.test(out[i])
    if (underTask && CITATION_ROW.test(out[i])) {
      const last = rows[rows.length - 1]
      if (last) last.said ||= out[i].slice(out[i].indexOf(':') + 1).trim()
      out.splice(i--, 1)
      continue
    }
    const cited = splitCitation(out[i])
    let next = cited.row
    const bullet = LISTED.exec(next)
    underTask = !!bullet && (inTasks || !!cited.said || OWNER.test(next))
    // With no lines there is nothing to check an owner against.
    const owner = bullet && lines.length ? OWNER.exec(next) : null
    if (bullet && owner) {
      const task = next.slice(bullet[0].length, owner.index)
      const shown =
        ownerIsShown(owner[1], task, lines, promises, others) ||
        citedLineShows(cited.said, firstName(owner[1]), task, lines, others)
      if (!shown) next = next.slice(0, owner.index) + next.slice(owner.index + owner[0].trimEnd().length)
    }
    for (const name of others) next = renamed(next, name, promises)
    out[i] = next
    if (bullet) rows.push({ at: i, row: next, said: cited.said, inTasks })
  }
  if (note) for (const { row, said, inTasks: task } of rows) note({ row, said, inTasks: task })
  return out.join('\n')
}
