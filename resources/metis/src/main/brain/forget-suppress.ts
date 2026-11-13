/**
 * The erasure suppression list (enterprise plan S4): what keeps a forgotten person forgotten.
 *
 * Deleting the person from the brain is not enough: the transcripts still name them, so the next re-extraction or
 * rebuild would bring them straight back. After an erasure the brain therefore keeps SALTED HASHES of the person's
 * name forms (never the names) in `.brain/forgotten.json`, encrypted like the rest of the store. Every extraction goes
 * through `suppressForgotten` before it can reach the entity merge, and drops whatever mentions a listed form.
 * Adding an entry is idempotent; the file only ever grows through an explicit erasure, survives a rebuild (store.ts
 * keeps it with the other human-authored root files) and goes with the whole brain on a full erasure (it lives inside
 * `.brain/`).
 */
import { randomBytes } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { formHash, makeHashMatcher, scrubDeep, tallyTotal, type ScrubTally } from './forget-scrub'
import { FORGOTTEN_FILE } from './brain-root'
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

/** Add the forms of an erased person. Returns how many new entries the list gained. */
export async function addSuppressedForms(s: Settings, forms: readonly string[]): Promise<number> {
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

/** True when `form` belongs to an erased person. */
export function isSuppressed(s: Settings, form: string): boolean {
  const file = read(s)
  return !!file && file.hashes.includes(formHash(file.salt, form))
}

export function suppressionCount(s: Settings): number {
  return read(s)?.hashes.length ?? 0
}

/**
 * The extraction without anything that mentions an erased person. A no-op (same object) when the list is empty or
 * nothing matches. If scrubbing leaves a value the schema rejects, the account/deal blocks go next, and as a last
 * resort the extraction keeps only its identity stamps: an erased person must not come back through a failed parse.
 */
export function suppressForgotten(
  s: Settings,
  x: MeetingExtraction
): { extraction: MeetingExtraction; changed: number } {
  const file = read(s)
  if (!file || file.hashes.length === 0) return { extraction: x, changed: 0 }
  const m = makeHashMatcher(file.salt, new Set(file.hashes))
  const tally: ScrubTally = { removed: 0, blanked: 0 }
  const scrubbed = scrubDeep(x, m, tally)
  if (tallyTotal(tally) === 0) return { extraction: x, changed: 0 }
  const tries: unknown[] = [scrubbed, { ...scrubbed, account: null, deal: null }]
  for (const candidate of tries) {
    const parsed = MeetingExtractionSchema.safeParse(candidate)
    if (parsed.success)
      return {
        extraction: { ...parsed.data, sourceDigest: x.sourceDigest, sourceRootId: x.sourceRootId },
        changed: tallyTotal(tally)
      }
  }
  const minimal = MeetingExtractionSchema.parse({
    source_file: x.source_file,
    date: x.date,
    ...(x.call_type ? { call_type: x.call_type } : {})
  })
  return {
    extraction: { ...minimal, sourceDigest: x.sourceDigest, sourceRootId: x.sourceRootId },
    changed: tallyTotal(tally)
  }
}
