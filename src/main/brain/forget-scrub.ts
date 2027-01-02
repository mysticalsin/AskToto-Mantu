/**
 * Pure helpers for erasing one person from the brain (enterprise plan S4, "forget a person"). No IO.
 *
 * A person is identified by their surface FORMS (name, id, aliases). A text mentions them when a form stands in it as it
 * is spelled, or its words in a row with only what joins a name between them ("Jean Pierre" for "Jean-Pierre", but not
 * "Jean, Pierre"), ignoring accents, case and emoji. That rule is written once (`mentioned`): `makeMatcher` asks it with
 * the forms, and `makeHashMatcher` where only hashes of them are left. `scrubDeep` removes every array element that
 * mentions the person and blanks any other string that does, anywhere in a JSON value, so a new field added to an entity
 * or an extraction cannot hide a mention. Erasure beats fidelity: a scalar that mentions the person is emptied, and the
 * callers re-validate the result with the real schema and fall back to a smaller value if it no longer parses.
 * `scrubExtractionOf` is the one rule for a stored meeting extraction, shared by Forget person, ingest and the second
 * pass.
 *
 * The first name used alone counts only where it can mean nobody else (`clearFirstNames`): in a meeting the person took
 * part in, when it is no part of the name of anyone else there, the user included, and only written as a name, with a
 * capital. A first name that is also an ordinary word counts only inside a sentence with no capital word beside it.
 * Elsewhere it stays, because a removal cannot be undone.
 */
import { hash } from 'node:crypto'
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

/** A shorter name counts only where a text is nothing else: inside a longer one "An" would match too much. */
const MIN_INSIDE = 3

export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const spaced = (text: string): string => fold(text).replace(/[\p{Zs}\t]+/gu, ' ')
const whole = (folded: string): string => folded.replace(/\s+/g, ' ').trim()

const wordsOf = (folded: string): string[] => folded.match(/[\p{L}\p{N}]+/gu) ?? []

/** What a form is found under: its words, how it is spelled from its first to its last word, and all of it, which is
 *  what lists of older versions hold. */
function formsOf(form: string): string[] {
  const all = whole(fold(form))
  const spelled = all.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
  return [...new Set([wordsOf(all).join(' '), spelled, all])].filter(Boolean)
}

/** A word, or an emoji: it can stand between the words of a name, or be what makes a short one long enough. */
const TOKEN = /(?<word>[\p{L}\p{N}]+)|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}]/gu

/** What stands between two words of one name, on one line: a dot only in "J. P." or "jean.dupont", after a longer word it
 *  ends a sentence, the signs of an address only between two words, and a comma only in "Sample, Jr.". Any other comma, a
 *  colon or a bracket stands between two people. */
const JOINER = [
  "(?:[\\p{Zs}\\t\\p{Pd}\\p{Cf}'\u2019\u2018\u00b4`\u00b7_]",
  '\\.(?:(?=[\\p{L}\\p{N}])|(?<=(?<![\\p{L}\\p{N}])[\\p{L}\\p{N}]{1,2}\\.))',
  '(?<=[\\p{L}\\p{N}])[@+](?=[\\p{L}\\p{N}])',
  ',(?=[\\p{Zs}\\t]*(?:jr|sr|ii|iii|iv|phd|md|mba|esq)(?![\\p{L}\\p{N}])))+'
].join('|')
/** Or nothing: a word ends only where another kind of sign begins. */
const JOINER_HERE = new RegExp(`${JOINER}|`, 'uy')

/** The one rule: whether the text, words of it that only joiners and emoji stand between, or a stretch of up to `longest`
 *  words and emoji as it is spelled, is `listed`. */
function mentioned(text: string, longest: number, listed: (form: string) => boolean): boolean {
  const found = (form: string, shortest = 1): boolean => form.length >= shortest && listed(form)
  const tokens = [...text.matchAll(TOKEN)].map((t) => ({
    word: t.groups?.word ?? '',
    from: t.index,
    to: t.index + t[0].length
  }))
  const words = tokens.filter((t) => t.word)
  const all = whole(text)
  const alone = text.slice(words[0]?.from, words.at(-1)?.to)
  if (found(all) || (alone !== all && found(alone))) return true
  const goesOn = tokens.map(({ from }, i) => {
    if (i === 0) return false
    JOINER_HERE.lastIndex = tokens[i - 1].to
    return JOINER_HERE.test(text) && JOINER_HERE.lastIndex === from
  })
  return tokens.some((first, i) => {
    let run: string | null = first.word
    for (let last = i; last < Math.min(i + longest, tokens.length); last += 1) {
      const { word, to } = tokens[last]
      if (last > i) run = run !== null && goesOn[last] ? `${run} ${word}`.trim() : null
      const spelled = text.slice(first.from, to)
      if ((run !== null && found(run, MIN_INSIDE)) || (spelled !== run && found(spelled, MIN_INSIDE))) return true
    }
    return false
  })
}

/** "jean-pierre.de.la.fontaine@mail.acme-group.com" */
const MAX_WORDS = 10

/** Whether a text mentions one of the forms. */
export function makeMatcher(forms: readonly string[]): Matcher {
  const listed = new Set(forms.flatMap(formsOf))
  const beginnings = [...new Set([...listed].map((f) => wordsOf(f)[0] ?? f))]
  const longest = Math.max(MAX_WORDS, ...[...listed].map((f) => wordsOf(f).length))
  return (raw) => {
    const text = spaced(raw)
    return beginnings.some((word) => text.includes(word)) && mentioned(text, longest, (form) => listed.has(form))
  }
}

const hashOf = (salt: string, folded: string): string => hash('sha256', `${salt}\0${folded}`).slice(0, 32)

/** Salted hash of a normalised form: what the suppression list stores instead of the name. */
export const formHash = (salt: string, form: string): string => hashOf(salt, whole(fold(form)))

export const formHashes = (salt: string, form: string): string[] => formsOf(form).map((f) => hashOf(salt, f))

/** The same where only salted hashes of the forms are left, for forms of up to ten words. */
export function makeHashMatcher(salt: string, hashes: ReadonlySet<string>): Matcher {
  if (hashes.size === 0) return () => false
  return (text) => mentioned(spaced(text), MAX_WORDS, (form) => hashes.has(hashOf(salt, form)))
}

/** A word written as a name. */
const CAPITAL_WORD = /\p{Lu}[\p{L}\p{M}]*(?:-[\p{L}\p{M}]+)*/gu
/** Capitalised words side by side: a full name, when one of them is a first name. */
const CAPITAL_RUN = /\p{Lu}[\p{L}\p{M}'\u2019-]*(?:[ \t]+\p{Lu}[\p{L}\p{M}'\u2019-]+){0,4}/gu
const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'mme', 'mlle', 'm', 'prof', 'sir'])

/** First names that are ordinary English or French words or places too: a capital alone does not make them a name. */
const ORDINARY_WORDS = new Set(
  (
    'aimee amber angel april art august autumn bill blanche case chase claire colin crystal dawn dean drew earl faith ' +
    'france frank gene grace grant guy hope iris jack joy june king major mark max may miles olive pat pearl penny ' +
    'pierre ray rich rob rose ruby rue sky skip sue summer victor victoria violet wade will'
  ).split(' ')
)
/** What a text, a line or a sentence begins after. */
const SENTENCE_START = /(?:^|[.!?:;\n\u2026])[\s"'\u2018\u201c\u00ab([\]*_#>\u2022\u00b7\u2013\u2014-]*$/

/** The capitalised words of a text that stand together, each with whether it opens a sentence. */
const capitalRuns = (text: string): Array<{ words: string[]; opens: boolean }> =>
  [...text.normalize('NFC').matchAll(CAPITAL_RUN)].map((run) => ({
    words: run[0].split(/[ \t]+/),
    opens: SENTENCE_START.test(run.input.slice(Math.max(0, run.index - 12), run.index))
  }))

export const nameWords = (name: string): string[] =>
  (name.normalize('NFC').match(/[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/gu) ?? []).filter((w) => !TITLES.has(fold(w)))

/** The first name a full name can be called by; null for a single word, a short one, or "Surname, First". */
export function firstNameOf(name: string): string | null {
  const [first, second] = nameWords(name)
  return second && !name.includes(',') && first.length >= 3 && /^\p{Lu}/u.test(first) ? fold(first) : null
}

const stringsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []
  return Object.values(value).flatMap(stringsOf)
}

/** A text that writes one of the first names. `has` is asked with the folded word. */
export const namesAlone =
  (has: (folded: string) => boolean): Matcher =>
  (text) =>
    capitalRuns(text).some(({ words, opens }) =>
      words.some((word, i) =>
        (word.match(CAPITAL_WORD) ?? []).some((part) => {
          const folded = fold(part)
          return has(folded) && !(ORDINARY_WORDS.has(folded) && (words.length > 1 || (opens && i === 0)))
        })
      )
    )

export interface MeetingNames {
  x: MeetingExtraction
  transcript?: string
  /** Other people known to be in it, or named in full in what was said. */
  others?: readonly string[]
  /** Mentions the person by one of their full forms. */
  isHers: Matcher
  userName: string
}

/** Of these first names, the ones that can only mean the person in this meeting: nobody else there goes by them. */
export function clearFirstNames(has: (folded: string) => boolean, meeting: MeetingNames): (folded: string) => boolean {
  const { x, transcript, others = [], isHers, userName } = meeting
  const taken = new Set<string>()
  // Any word of another name: a first name here is somebody's surname there.
  const take = (name: string): void => {
    for (const word of nameWords(name)) taken.add(fold(word))
  }
  take(userName)
  const listed = [
    ...others,
    ...x.people.map((p) => p.name),
    ...(transcript === undefined ? [] : counterpartNames(transcript)),
    x.recruiting?.candidate ?? ''
  ]
  // A company or an opportunity called by the word counts like a person.
  for (const name of [...listed, x.account?.name ?? '', x.deal?.name ?? '']) {
    if (!isHers(name)) take(name)
  }
  // Somebody else's full name written in what was said or read from it.
  for (const text of [...stringsOf(x), transcript ?? '']) {
    for (const { words, opens } of capitalRuns(text)) {
      const hers = (from: number, to: number): boolean => isHers(words.slice(from, to).join(' '))
      words.forEach((word, i) => {
        const name = fold(word.replace(/['\u2019]s?$/, ''))
        if (!has(name)) return
        // A surname: it follows a capital word that does not merely open the sentence ("Ask Nadia").
        const surname = i > 0 && !(i === 1 && opens) && !words.slice(0, i).some((_, from) => hers(from, i + 1))
        // A first name: somebody else's surname follows it.
        const first =
          i < words.length - 1 && !/['\u2019]/.test(word) && !words.slice(i + 1).some((_, n) => hers(i, i + n + 2))
        if (surname || first) taken.add(name)
      })
    }
  }
  return (folded) => has(folded) && !taken.has(folded)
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

/**
 * The first-name rule on a record that gathers many meetings: only what came from the meetings in `clear` is looked at.
 */
export function scrubAlone<T>(value: T, clear: ReadonlyMap<string, { alone: Matcher }>, tally: ScrubTally): T {
  const aloneFor = (v: unknown): Matcher | undefined => {
    if (!v || typeof v !== 'object') return undefined
    const of = v as Record<string, string>
    return (clear.get(of.meeting) ?? clear.get(of.source_file) ?? clear.get(of.file))?.alone
  }
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.flatMap((el) => {
        const alone = aloneFor(el)
        if (!alone) return [walk(el)]
        if (isMeetingRef(el)) return scrubDeep([el], alone, tally)
        if (!leafMentions(el, alone)) return [el]
        tally.removed += 1
        return []
      })
    }
    if (!v || typeof v !== 'object') return v
    const alone = aloneFor(v)
    if (alone) return scrubDeep(v, alone, tally)
    return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, walk(val)]))
  }
  return walk(value) as T
}

export type AnyEntity = PersonEntity | AccountEntity | DealEntity

const IDENTITY_KEYS = new Set(['id', 'name', 'account', 'schema_version'])

/**
 * A record without what it says of the person. `kept`: it would no longer be one, so it is as it was. `first` takes
 * something out before the full forms are looked for, under the same check of what is left.
 */
export function scrubEntity(
  kind: EntityKind,
  e: AnyEntity,
  m: Matcher,
  first: (record: AnyEntity, tally: ScrubTally) => AnyEntity = (record) => record
): { e: AnyEntity; items: number; kept?: true } {
  const tally: ScrubTally = { removed: 0, blanked: 0 }
  const scrubbed = scrubDeep(first(e, tally), m, tally, IDENTITY_KEYS)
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
