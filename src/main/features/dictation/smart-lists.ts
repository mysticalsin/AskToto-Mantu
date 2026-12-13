/**
 * C6: Spoken Smart Auto-Lists & Local Contacts Name Index. Pure.
 *
 * - `applySmartAutoLists`: formats strong spoken ordinal lists ("first ..., second ..., third ...")
 *   and "number 1 ... number 2 ..." lists into numbered lines, skipping text that already contains
 *   newlines, rejecting long preambles (> 3 words), and rejecting empty items ("first second left").
 * - `ContactsNameIndex` / `createContactsNameIndex`: lightweight zero-egress helper storing and
 *   deduplicating up to 500 local contact display names with case-folded lookup and candidate
 *   selection that feeds cleanly into `entity-spelling.ts`'s `visibleNames` list.
 */
import { soundKey } from './entity-spelling'

export const MAX_CONTACTS_NAME_ENTRIES = 500
const MAX_PREAMBLE_WORDS = 3
const MAX_CONTACT_NAME_LEN = 80

interface ListMarkerHit {
  readonly ordinal: number
  readonly start: number
  readonly end: number
}

const ORDINAL_MAP: Readonly<Record<string, number>> = {
  first: 1,
  '1st': 1,
  second: 2,
  '2nd': 2,
  third: 3,
  '3rd': 3,
  fourth: 4,
  '4th': 4,
  fifth: 5,
  '5th': 5,
  sixth: 6,
  '6th': 6,
  seventh: 7,
  '7th': 7,
  eighth: 8,
  '8th': 8,
  ninth: 9,
  '9th': 9,
  tenth: 10,
  '10th': 10
}

const NUMBER_WORD_MAP: Readonly<Record<string, number>> = {
  '1': 1,
  one: 1,
  '2': 2,
  two: 2,
  '3': 3,
  three: 3,
  '4': 4,
  four: 4,
  '5': 5,
  five: 5,
  '6': 6,
  six: 6,
  '7': 7,
  seven: 7,
  '8': 8,
  eight: 8,
  '9': 9,
  nine: 9,
  '10': 10,
  ten: 10
}

const NUMBERED_MARKER_RE = /\bnumber[ \t]+(10|[1-9]|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi
const ORDINAL_MARKER_RE =
  /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|[4-9]th|10th)\b/gi

function findSequentialChain(text: string, pattern: RegExp, lookup: Readonly<Record<string, number>>): ListMarkerHit[] {
  const hits: ListMarkerHit[] = []
  pattern.lastIndex = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0
    const key = (match[1] as string).toLowerCase()
    const ordinal = lookup[key]
    if (ordinal === undefined) continue
    hits.push({ ordinal, start, end: start + match[0].length })
  }

  const firstHit = hits.find((h) => h.ordinal === 1)
  if (!firstHit) return []

  const chain: ListMarkerHit[] = [firstHit]
  let expected = 2
  for (const hit of hits) {
    const last = chain[chain.length - 1] as ListMarkerHit
    if (hit.start < last.end) continue
    if (hit.ordinal === expected) {
      chain.push(hit)
      expected += 1
    }
  }
  return chain.length >= 2 ? chain : []
}

function cleanListItem(raw: string, isLast: boolean): string {
  let item = raw.replace(/^[ \t,:;.\-]+/, '').trim()
  if (!isLast) {
    // Strip trailing conjunctions ("and", "then", "finally") that bridge into the next marker.
    item = item.replace(/(?:[,;.]?[ \t]+(?:and|then|finally))+[ \t]*$/i, '').trim()
    item = item.replace(/[,;.\-]+$/, '').trim()
  } else {
    item = item.replace(/[,;]+$/, '').trim()
  }
  if (!item) return ''
  return item.replace(/^(\p{Ll})/u, (ch) => ch.toUpperCase())
}

function formatFromChain(text: string, chain: readonly ListMarkerHit[]): string | null {
  if (chain.length < 2) return null
  const first = chain[0] as ListMarkerHit
  const rawPreamble = text.slice(0, first.start).trim()
  const preambleCore = rawPreamble.replace(/[:;,\-]+$/, '').trim()
  const preambleWords = preambleCore ? preambleCore.split(/\s+/).filter(Boolean) : []
  if (preambleWords.length > MAX_PREAMBLE_WORDS) return null

  const items: string[] = []
  for (let i = 0; i < chain.length; i += 1) {
    const curr = chain[i] as ListMarkerHit
    const next = chain[i + 1]
    const slice = text.slice(curr.end, next ? next.start : text.length)
    const cleaned = cleanListItem(slice, i === chain.length - 1)
    if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) {
      return null
    }
    items.push(cleaned)
  }

  const numbered = items.map((item, idx) => `${idx + 1}. ${item}`).join('\n')
  if (!preambleCore) return numbered
  const formattedPreamble = rawPreamble.endsWith(':') ? `${preambleCore}:` : preambleCore
  return `${formattedPreamble}\n${numbered}`
}

/**
 * Formats strong spoken ordinal ("first ..., second ..., third ...") and "number 1 ... number 2 ..."
 * lists into numbered lines. Skips multiline text, long preambles (> 3 words), and empty items.
 */
export function applySmartAutoLists(text: string): string {
  if (!text || text.includes('\n')) return text

  const numberedChain = findSequentialChain(text, NUMBERED_MARKER_RE, NUMBER_WORD_MAP)
  if (numberedChain.length >= 2) {
    const formatted = formatFromChain(text, numberedChain)
    if (formatted) return formatted
  }

  const ordinalChain = findSequentialChain(text, ORDINAL_MARKER_RE, ORDINAL_MAP)
  if (ordinalChain.length >= 2) {
    const formatted = formatFromChain(text, ordinalChain)
    if (formatted) return formatted
  }

  return text
}

export interface ContactsNameIndexOptions {
  readonly maxEntries?: number
}

function normalizeDisplayName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ')
}

function foldContactKey(name: string): string {
  return normalizeDisplayName(name).toLowerCase()
}

const WORD_RE = /[\p{L}][\p{L}\p{M}'\u2019\-]*/gu

function coarsePhoneticKey(word: string): string {
  const k = soundKey(word)
  if (k.length < 3) return k
  return k.charAt(0) + k.slice(1).replace(/[aeiouw]/g, '')
}

/**
 * Lightweight zero-egress in-memory index of local contact display names.
 * Deduplicates case-insensitively up to `maxEntries` (default 500) and supplies
 * candidate `visibleNames` for `entity-spelling.ts`.
 */
export class ContactsNameIndex {
  readonly #maxEntries: number
  readonly #entries = new Map<string, string>()

  constructor(options: ContactsNameIndexOptions = {}) {
    this.#maxEntries = Math.max(1, options.maxEntries ?? MAX_CONTACTS_NAME_ENTRIES)
  }

  add(name: string): boolean {
    const normalized = normalizeDisplayName(name)
    if (normalized.length < 2 || normalized.length > MAX_CONTACT_NAME_LEN) return false
    if (!/\p{L}/u.test(normalized)) return false
    const key = foldContactKey(normalized)
    if (this.#entries.has(key)) return false
    if (this.#entries.size >= this.#maxEntries) return false
    this.#entries.set(key, normalized)
    return true
  }

  addMany(names: readonly string[]): number {
    let added = 0
    for (const name of names) {
      if (this.add(name)) added += 1
    }
    return added
  }

  has(name: string): boolean {
    return this.#entries.has(foldContactKey(name))
  }

  lookup(name: string): string | undefined {
    return this.#entries.get(foldContactKey(name))
  }

  list(limit?: number): readonly string[] {
    const all = [...this.#entries.values()]
    if (limit === undefined) return all
    return all.slice(0, Math.max(0, limit))
  }

  /**
   * Selects up to `maxCandidates` (default 6) contact display names phonetically relevant to `text`
   * so large contact lists stay under `repairScreenNameSpelling`'s crowded-screen cap.
   */
  matchVisibleNames(text: string, maxCandidates = 6): readonly string[] {
    if (this.#entries.size === 0 || maxCandidates <= 0) return []
    if (!text) return this.list(maxCandidates)
    const textKeys = new Set<string>()
    const coarseKeys = new Set<string>()
    for (const match of text.matchAll(WORD_RE)) {
      const k = soundKey(match[0])
      if (k.length >= 2) textKeys.add(k)
      const ck = coarsePhoneticKey(match[0])
      if (ck.length >= 2) coarseKeys.add(ck)
    }
    if (textKeys.size === 0) return []

    const matched: string[] = []
    for (const displayName of this.#entries.values()) {
      const parts = displayName.split(' ')
      const hits = parts.some((part) => {
        const k = soundKey(part)
        if (k.length >= 2 && textKeys.has(k)) return true
        const ck = coarsePhoneticKey(part)
        return ck.length >= 2 && coarseKeys.has(ck)
      })
      if (hits) {
        matched.push(displayName)
        if (matched.length >= maxCandidates) break
      }
    }
    return matched
  }

  size(): number {
    return this.#entries.size
  }

  clear(): void {
    this.#entries.clear()
  }
}

export function createContactsNameIndex(options?: ContactsNameIndexOptions): ContactsNameIndex {
  return new ContactsNameIndex(options)
}
