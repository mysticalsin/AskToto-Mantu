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
import { formHash, makeHashMatcher, scrubExtractionOf } from './forget-scrub'
import { brainDir, FORGOTTEN_FILE } from './brain-root'
import { readJson, writeJson } from './store'

const REL = FORGOTTEN_FILE
const MAX_HASHES = 5000

interface SuppressFile {
  v: 1
  salt: string
  hashes: string[]
}

function read(s: Settings): SuppressFile | null {
  return readJson<SuppressFile>(s, REL, (v) => {
    const f = v as Partial<SuppressFile>
    if (f?.v !== 1 || typeof f.salt !== 'string' || !Array.isArray(f.hashes))
      throw new Error('invalid suppression list')
    return { v: 1, salt: f.salt, hashes: f.hashes.filter((h): h is string => typeof h === 'string') }
  })
}

/** The suppression list exists but cannot be read, so it must not be replaced. */
export class SuppressionListUnreadableError extends Error {
  constructor() {
    super('The erasure suppression list cannot be read.')
    this.name = 'SuppressionListUnreadableError'
  }
}

/** Add the forms of an erased person. Returns how many new entries the list gained. A list that exists but cannot be
 *  read is never replaced (that would forget every earlier erasure): this throws and writes nothing. */
export async function addSuppressedForms(s: Settings, forms: readonly string[]): Promise<number> {
  if (await suppressionListUnreadable(s)) throw new SuppressionListUnreadableError()
  const file = read(s) ?? { v: 1 as const, salt: randomBytes(16).toString('hex'), hashes: [] }
  const have = new Set(file.hashes)
  let added = 0
  for (const form of forms) {
    if (form.trim().length < 3) continue
    const h = formHash(file.salt, form)
    if (!have.has(h)) {
      have.add(h)
      added += 1
    }
  }
  if (added > 0 || !read(s)) await writeJson(s, REL, { ...file, hashes: [...have].slice(-MAX_HASHES) })
  return added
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
  await writeJson(s, REL, { v: 1 as const, salt, hashes: [] })
  return salt
}

/** True when `form` belongs to an erased person. */
export function isSuppressed(s: Settings, form: string): boolean {
  const file = read(s)
  return !!file && file.hashes.includes(formHash(file.salt, form))
}

/** Tells an erased person by their record, which stays until the erasure is complete. The list is read once. */
export function erasedPeople(s: Settings): (person: { id: string; name: string }) => boolean {
  const file = read(s)
  if (!file || file.hashes.length === 0) return () => false
  const hashes = new Set(file.hashes)
  return ({ id, name }) => hashes.has(formHash(file.salt, name)) || hashes.has(formHash(file.salt, id))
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
  const r = scrubExtractionOf(x, makeHashMatcher(file.salt, new Set(file.hashes)), transcript)
  return { extraction: r.x, changed: r.items }
}
