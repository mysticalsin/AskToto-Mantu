/**
 * The erasure suppression list (enterprise plan S4): what keeps a forgotten person forgotten.
 *
 * Deleting the person from the brain is not enough: the transcripts still name them, so the next re-extraction or
 * rebuild would bring them straight back. After an erasure the brain therefore keeps SALTED HASHES of the person's
 * name forms (never the names) in `.brain/forgotten.json`, encrypted like the rest of the store. Every extraction goes
 * through `suppressForgotten` before it can reach the store or the entity merge; it applies the same rule as Forget
 * person and drops whatever mentions a listed form.
 * Adding an entry is idempotent; the file only ever grows through an explicit erasure, survives a rebuild (store.ts
 * keeps it with the other human-authored root files) and goes with the whole brain on a full erasure (it lives inside
 * `.brain/`).
 */
import { randomBytes } from 'node:crypto'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { MeetingExtraction } from '@shared/brain'
import {
  clearFirstNames,
  formHash,
  formHashes,
  makeHashMatcher,
  namesAlone,
  scrubExtractionOf,
  type Matcher
} from './forget-scrub'
import { readMeetingFields } from '../features/meetings/meeting-document'
import { brainDir, FORGOTTEN_FILE } from './brain-root'
import { readJson, writeJson } from './store'

const REL = FORGOTTEN_FILE
const MAX_HASHES = 5000

interface SuppressFile {
  v: 1
  salt: string
  hashes: string[]
  /** Hashed ids of the people whose erasure has not come to its end: their records still exist. */
  unfinished: string[]
  /** Under the hashed date of a meeting, the hashed first names that meant an erased person there. */
  alone?: Record<string, string[]>
}

function read(s: Settings): SuppressFile | null {
  return readJson<SuppressFile>(s, REL, (v) => {
    const f = v as Partial<SuppressFile>
    if (f?.v !== 1 || typeof f.salt !== 'string' || !Array.isArray(f.hashes))
      throw new Error('invalid suppression list')
    const strings = (list: unknown): string[] =>
      Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string') : []
    const alone = Object.fromEntries(Object.entries(f.alone ?? {}).map(([date, list]) => [date, strings(list)]))
    return { v: 1, salt: f.salt, hashes: strings(f.hashes), unfinished: strings(f.unfinished), alone }
  })
}

/** The suppression list exists but cannot be read, so it must not be replaced. */
export class SuppressionListUnreadableError extends Error {
  constructor() {
    super('The erasure suppression list cannot be read.')
    this.name = 'SuppressionListUnreadableError'
  }
}

/** Add the forms of an erased person, whose erasure begins under these record ids. Returns how many new entries the list
 *  gained. A list that exists but cannot be read is never replaced (that would forget every earlier erasure): this
 *  throws and writes nothing. */
export async function addSuppressedForms(
  s: Settings,
  forms: readonly string[],
  ids: readonly string[] = []
): Promise<number> {
  if (await suppressionListUnreadable(s)) throw new SuppressionListUnreadableError()
  const file = read(s) ?? { v: 1 as const, salt: randomBytes(16).toString('hex'), hashes: [], unfinished: [] }
  const have = new Set(file.hashes)
  let added = 0
  for (const h of forms.flatMap((form) => formHashes(file.salt, form))) {
    if (!have.has(h)) {
      have.add(h)
      added += 1
    }
  }
  const unfinished = [...new Set([...file.unfinished, ...ids.map((id) => formHash(file.salt, id))])]
  if (added > 0 || unfinished.length > file.unfinished.length || !read(s))
    await writeJson(s, REL, { ...file, hashes: [...have].slice(-MAX_HASHES), unfinished })
  return added
}

/** Remember, after `addSuppressedForms`, in which meetings (by their `date:`) a first name alone meant the person. */
export async function addSuppressedFirstNames(
  s: Settings,
  meetings: ReadonlyArray<{ date: string; names: readonly string[] }>
): Promise<void> {
  const file = read(s)
  if (!file || meetings.length === 0) return
  const alone = { ...file.alone }
  for (const { date, names } of meetings) {
    const key = formHash(file.salt, date)
    alone[key] = [...new Set([...(alone[key] ?? []), ...names.map((name) => formHash(file.salt, name))])]
  }
  await writeJson(s, REL, { ...file, alone })
}

/** The erasure that began under these record ids has come to its end. */
export async function erasureFinished(s: Settings, ids: readonly string[]): Promise<void> {
  const file = read(s)
  if (!file) return
  const done = new Set(ids.map((id) => formHash(file.salt, id)))
  const unfinished = file.unfinished.filter((h) => !done.has(h))
  if (unfinished.length < file.unfinished.length) await writeJson(s, REL, { ...file, unfinished })
}

/** The list's salt, or null while none exists yet. The dismissed-field fingerprints reuse it (FRI-02). */
export function suppressionSalt(s: Settings): string | null {
  return read(s)?.salt ?? null
}

/** The list exists on disk but cannot be read (undecryptable, a cloud placeholder, a torn write). */
export async function suppressionListUnreadable(s: Settings): Promise<boolean> {
  if (read(s) !== null) return false
  try {
    await access(join(brainDir(s), REL))
    return true
  } catch {
    return false
  }
}

/** The list's salt, creating the (still empty) list first only when no erasure and no dismissal made one yet. A list
 *  that exists but cannot be read is never replaced: that would drop every erased person's hashes. */
export async function ensureSuppressionSalt(s: Settings): Promise<string> {
  const file = read(s)
  if (file) return file.salt
  if (await suppressionListUnreadable(s)) throw new SuppressionListUnreadableError()
  const salt = randomBytes(16).toString('hex')
  await writeJson(s, REL, { v: 1 as const, salt, hashes: [], unfinished: [] })
  return salt
}

/** True when `name` is an erased person's, or holds it ("Dr. Jean Dupont"). */
export function isSuppressed(s: Settings, name: string): boolean {
  const file = read(s)
  return !!file && makeHashMatcher(file.salt, new Set(file.hashes))(name)
}

interface Erasures {
  list: SuppressFile
  isErased(id: string): boolean
  mentions: Matcher
}

/** Looks through each text once, so that a caller can do it in steps ahead of using the answers. */
function onceForEach(m: Matcher): Matcher {
  const known = new Map<string, boolean>()
  return (text) => {
    const answer = known.get(text) ?? m(text)
    known.set(text, answer)
    return answer
  }
}

/** What pages leave out until every erasure has come to its end: the records of those people, by id, and what other
 *  records still say of them. Null when none is unfinished. The list alone says it: their own records may give no
 *  answer, or be gone, while others still name them. `seen`, an earlier answer, is given back while it still holds. */
export function unfinishedErasures(s: Settings, seen?: Erasures): Erasures | null {
  const list = read(s)
  if (!list || list.unfinished.length === 0) return null
  if (seen?.list === list) return seen
  return {
    list,
    isErased: (id) => list.unfinished.includes(formHash(list.salt, id)),
    mentions: onceForEach(makeHashMatcher(list.salt, new Set(list.hashes)))
  }
}

export function suppressionCount(s: Settings): number {
  return read(s)?.hashes.length ?? 0
}

/**
 * The extraction without anything that mentions an erased person: the rule Forget person applies (scrubExtractionOf),
 * so a call that had them as its only counterpart keeps no metrics and a forgotten candidate no recruiting evidence.
 * `transcript`, when the caller has it, says who the counterparts were once `people` no longer can. A no-op (same
 * object) when the list is empty or nothing matches.
 */
export function suppressForgotten(
  s: Settings,
  x: MeetingExtraction,
  transcript?: string
): { extraction: MeetingExtraction; changed: number } {
  const file = read(s)
  if (!file || file.hashes.length === 0) return { extraction: x, changed: 0 }
  const full = makeHashMatcher(file.salt, new Set(file.hashes))
  const r = scrubExtractionOf(x, withFirstNames(s, file, full, x, transcript), transcript)
  return { extraction: r.x, changed: r.items }
}

/** `full`, and the first names remembered for this meeting's date, while nobody else in it goes by them. */
function withFirstNames(
  s: Settings,
  file: SuppressFile,
  full: Matcher,
  x: MeetingExtraction,
  transcript?: string
): Matcher {
  const date = transcript === undefined ? '' : readMeetingFields(transcript).date
  const listed = date ? file.alone?.[formHash(file.salt, date)] : undefined
  if (!listed) return full
  const has = (word: string): boolean => listed.includes(formHash(file.salt, word))
  const userName = s.profile?.name ?? ''
  const clear = clearFirstNames(has, { x, transcript, isHers: full, userName })
  // A date without a time can be shared by several meetings: then the full name has to stand in this one too.
  if (!date.includes('T') && !full(`${JSON.stringify(x.people)}\n${transcript}`)) return full
  const alone = namesAlone(clear)
  return (text) => full(text) || alone(text)
}
