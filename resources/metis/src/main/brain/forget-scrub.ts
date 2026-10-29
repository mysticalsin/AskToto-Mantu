/**
 * Pure helpers for erasing one person from the brain (enterprise plan S4, "forget a person"). No IO.
 *
 * A person is identified by their surface FORMS (name, id, aliases). `makeMatcher` turns forms into a whole-word,
 * accent- and case-insensitive test; `scrubDeep` removes every array element that mentions the person and blanks any
 * other string that does, anywhere in a JSON value, so a new field added to an entity or an extraction cannot hide a
 * mention. Erasure beats fidelity: a scalar that mentions the person is emptied, and the callers re-validate the result
 * with the real schema and fall back to a smaller value if it no longer parses.
 */
import { createHash } from 'node:crypto'

export type Matcher = (text: string) => boolean

const MIN_FORM = 3

export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whole-word test over the given forms. Forms shorter than three characters are ignored (they match too much). */
export function makeMatcher(forms: readonly string[]): Matcher {
  const usable = [...new Set(forms.map((f) => fold(f).trim()).filter((f) => f.length >= MIN_FORM))]
  if (usable.length === 0) return () => false
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${usable.map(escapeRe).join('|')})(?![\\p{L}\\p{N}])`, 'u')
  return (text) => re.test(fold(text))
}

/** Salted hash of a normalised form: what the suppression list stores instead of the name. */
export const formHash = (salt: string, form: string): string =>
  createHash('sha256')
    .update(`${salt}\0${fold(form).replace(/\s+/g, ' ').trim()}`)
    .digest('hex')
    .slice(0, 32)

/** A matcher over salted hashes: any 1 to 4 word run of the text whose hash is in the set counts as a mention. */
export function makeHashMatcher(salt: string, hashes: ReadonlySet<string>): Matcher {
  if (hashes.size === 0) return () => false
  return (text) => {
    const words = fold(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
    for (let i = 0; i < words.length; i += 1)
      for (let n = 1; n <= 4 && i + n <= words.length; n += 1)
        if (hashes.has(formHash(salt, words.slice(i, i + n).join(' ')))) return true
    return false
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
