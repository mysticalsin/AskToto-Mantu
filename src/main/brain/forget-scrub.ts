/**
 * Pure helpers for erasing one person from the brain (enterprise plan S4, "forget a person"). No IO.
 *
 * A person is identified by their surface FORMS (name, id, aliases). A text mentions them when the words of a form stand
 * in it in a row, whatever is between them ("Jean-Pierre", "O'Brien"), ignoring accents and case. `makeMatcher` tests
 * that; `scrubDeep` removes every array element that mentions the person and blanks any other string that does,
 * anywhere in a JSON value, so a new field added to an entity or an extraction cannot hide a mention. Erasure beats
 * fidelity: a scalar that mentions the person is emptied, and the callers re-validate the result with the real schema
 * and fall back to a smaller value if it no longer parses. `scrubExtractionOf` is the one rule for a stored meeting
 * extraction, shared by Forget person, ingest and the second pass.
 */
import { createHash } from 'node:crypto'
import {
  AccountEntitySchema,
  DealEntitySchema,
  MeetingExtractionSchema,
  PersonEntitySchema,
  type AccountEntity,
  type DealEntity,
  type EntityKind,
  type MeetingExtraction,
  type PersonEntity
} from '@shared/brain'

export type Matcher = (text: string) => boolean

const MIN_FORM = 3

export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const WORD = /[\p{L}\p{N}]+/gu
const wordsOf = (text: string): string => (fold(text).match(WORD) ?? []).join(' ')

/** Whole-word test over the given forms. Forms shorter than three characters are ignored (they match too much). */
export function makeMatcher(forms: readonly string[]): Matcher {
  const usable = [...new Set(forms.map(wordsOf).filter((f) => f.length >= MIN_FORM))]
  if (usable.length === 0) return () => false
  const runs = usable.map((f) => f.replaceAll(' ', '[^\\p{L}\\p{N}]+')).join('|')
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${runs})(?![\\p{L}\\p{N}])`, 'u')
  return (text) => re.test(fold(text))
}

/** Salted hash of a normalised form: what the suppression list stores instead of the name. */
export const formHash = (salt: string, form: string): string =>
  createHash('sha256')
    .update(`${salt}\0${fold(form).replace(/\s+/g, ' ').trim()}`)
    .digest('hex')
    .slice(0, 32)

/** What a form is found under: its words, and how it is spelled, which is all that lists of older versions hold. */
export const formHashes = (salt: string, form: string): string[] =>
  [wordsOf(form), form].filter((f) => f.trim().length >= MIN_FORM).map((f) => formHash(salt, f))

/** "Juan Carlos de la Cruz Rodriguez" */
const MAX_WORDS = 6

/** A matcher over salted hashes: any run of up to six words of the text whose hash is in the set counts as a mention. */
export function makeHashMatcher(salt: string, hashes: ReadonlySet<string>): Matcher {
  if (hashes.size === 0) return () => false
  const listed = (form: string): boolean => hashes.has(formHash(salt, form))
  return (text) => {
    const folded = fold(text)
    const words = [...folded.matchAll(WORD)]
    return words.some(({ index }, i) => {
      let run = ''
      return words.slice(i, i + MAX_WORDS).some((last) => {
        run = run ? `${run} ${last[0]}` : last[0]
        const spelled = folded.slice(index, last.index + last[0].length)
        return listed(run) || (spelled !== run && listed(spelled))
      })
    })
  }
}

export interface ScrubTally {
  /** Array elements removed. */
  removed: number
  /** Scalar strings emptied. */
  blanked: number
}

/**
 * Keys that hold a meeting's file key (the join key every provenance record uses). They name the user's own saved
 * transcript, which an erasure does not rename, so they are never blanked and never make an element count as a mention:
 * blanking one would orphan the item from its meeting and break later retractions.
 */
const FILE_KEYS = new Set(['meeting', 'source_file', 'file', 'sourceRootId', 'sourceDigest'])

/** A reference to a saved meeting ({ file, date, title }): erasing a name from its title keeps the reference. */
const isMeetingRef = (v: unknown): v is { file: string; title?: string } =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  typeof (v as { file?: unknown }).file === 'string' &&
  'title' in v

const leafMentions = (value: unknown, m: Matcher): boolean => {
  if (typeof value === 'string') return m(value)
  if (Array.isArray(value)) return value.some((v) => leafMentions(v, m))
  if (value && typeof value === 'object')
    return Object.entries(value).some(([k, v]) => !FILE_KEYS.has(k) && leafMentions(v, m))
  return false
}

/** `protectTop`: keys of the OUTERMOST object whose string values are other entities' identity, never blanked. */
export function scrubDeep<T>(value: T, m: Matcher, tally: ScrubTally, protectTop: ReadonlySet<string> = new Set()): T {
  const walk = (v: unknown, top: boolean): unknown => {
    if (Array.isArray(v)) {
      const out: unknown[] = []
      for (const el of v) {
        if (isMeetingRef(el)) {
          // keep the reference; only its human-readable title can name the person
          const blank = typeof el.title === 'string' && m(el.title)
          if (blank) tally.blanked += 1
          out.push(blank ? { ...el, title: '' } : el)
        } else if (leafMentions(el, m)) tally.removed += 1
        else out.push(walk(el, false))
      }
      return out
    }
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(v)) {
        if (typeof val === 'string') {
          if (!(top && protectTop.has(k)) && !FILE_KEYS.has(k) && m(val)) {
            tally.blanked += 1
            o[k] = ''
          } else o[k] = val
        } else o[k] = walk(val, false)
      }
      return o
    }
    return v
  }
  return walk(value, true) as T
}

export const tallyTotal = (t: ScrubTally): number => t.removed + t.blanked

export type AnyEntity = PersonEntity | AccountEntity | DealEntity

const IDENTITY_KEYS = new Set(['id', 'name', 'account', 'schema_version'])

/** A record without what it says of the person. `kept`: it would no longer be one, so it is as it was. */
export function scrubEntity(kind: EntityKind, e: AnyEntity, m: Matcher): { e: AnyEntity; items: number; kept?: true } {
  const tally: ScrubTally = { removed: 0, blanked: 0 }
  const scrubbed = scrubDeep(e, m, tally, IDENTITY_KEYS)
  if (tallyTotal(tally) === 0) return { e, items: 0 }
  const schema = kind === 'person' ? PersonEntitySchema : kind === 'account' ? AccountEntitySchema : DealEntitySchema
  const parsed = schema.safeParse(scrubbed)
  return parsed.success ? { e: parsed.data as AnyEntity, items: tallyTotal(tally) } : { e, items: 0, kept: true }
}

/** The `Them (Name)` label of a saved transcript line (the line format brain-call-metrics.ts measures). */
const THEM_LABEL = /^\*\*\[[^\]]*\]\s+Them\s*\(([^)]*)\):\*\*/

/** The distinct names a transcript labels as the other side; a bare `Them` or a `Speaker` line names nobody. */
export function counterpartNames(transcript: string): string[] {
  const names = new Set<string>()
  for (const line of transcript.split('\n')) {
    const name = THEM_LABEL.exec(line.trim())?.[1]?.trim()
    if (name) names.add(name)
  }
  return [...names]
}

/**
 * The extraction without the person (pure). They were the call's ONLY counterpart when every person the extraction
 * names matches, or, when the caller has the transcript, when every counterpart it labels matches (after a Forget the
 * stored `people` list is already empty, so only the transcript can still say who the call was with). The call
 * metrics of such a call are about their speech and go; a forgotten recruiting candidate takes the evidence with them.
 */
export function scrubExtractionOf(
  x: MeetingExtraction,
  m: Matcher,
  transcript?: string
): { x: MeetingExtraction; items: number } {
  const tally: ScrubTally = { removed: 0, blanked: 0 }
  const labelled = transcript === undefined ? [] : counterpartNames(transcript)
  const soleCounterpart =
    (x.people.length > 0 && x.people.every((p) => m(p.name))) || (labelled.length > 0 && labelled.every((n) => m(n)))
  const candidate = x.recruiting?.candidate ?? ''
  const wasCandidate = (candidate !== '' && m(candidate)) || (soleCounterpart && x.call_type?.category === 'recruiting')
  const base: MeetingExtraction = { ...x }
  if (wasCandidate) {
    delete base.recruiting
    delete base.retain_until
    tally.removed += 1
  }
  if (wasCandidate || soleCounterpart) {
    if (base.call_metrics) tally.removed += 1
    delete base.call_metrics
  }
  const scrubbed = scrubDeep(base, m, tally)
  if (tallyTotal(tally) === 0) return { x, items: 0 }
  for (const candidateValue of [scrubbed, { ...scrubbed, account: null, deal: null }]) {
    const parsed = MeetingExtractionSchema.safeParse(candidateValue)
    if (parsed.success)
      return {
        x: { ...parsed.data, sourceDigest: x.sourceDigest, sourceRootId: x.sourceRootId },
        items: tallyTotal(tally)
      }
  }
  const minimal = MeetingExtractionSchema.parse({
    source_file: x.source_file,
    date: x.date,
    ...(x.call_type ? { call_type: x.call_type } : {})
  })
  return { x: { ...minimal, sourceDigest: x.sourceDigest, sourceRootId: x.sourceRootId }, items: tallyTotal(tally) }
}
