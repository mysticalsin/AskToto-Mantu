/**
 * The text side of History search: one folding for queries, titles and bodies, the compact word counts a
 * meeting is scored from, and the way back from a folded position to the saved text. No disk access.
 */

import { plainSnippet } from './history-snippet'

// Only the Latin combining marks: stripping every \p{M} would also remove the vowel signs of other scripts.
const LATIN_MARKS = /[\u0300-\u036f]/g
// Ligatures are typed as two letters. The punctuation keeps folded text in one byte per character in V8.
const TYPED_AS: Record<string, string> = {
  '\u0153': 'oe',
  '\u00e6': 'ae',
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u2026': '.'
}
const TYPED_AS_RE = new RegExp(`[${Object.keys(TYPED_AS).join('')}]`, 'g')

/** Lowercase without accents, so "Réunion", its decomposed spelling and "reunion" are the same text. */
export function foldSearchText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(LATIN_MARKS, '')
    .replace(TYPED_AS_RE, (c) => TYPED_AS[c] as string)
}

/** Where in `text` the character at `foldedIndex` of foldSearchText(text) comes from. */
export function originalOffset(text: string, foldedIndex: number): number {
  let folded = 0
  let offset = 0
  for (const char of text) {
    folded += char.charCodeAt(0) < 128 ? 1 : foldSearchText(char).length
    if (folded > foldedIndex) break
    offset += char.length
  }
  return offset
}

/** Allocation-free substring occurrence count (avoids creating temporary arrays via `split(term)`). */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let pos = 0
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1
    pos += needle.length
  }
  return count
}

/** A body reduced to its distinct words, grouped by how often each appears. A search term holds no space, so
 *  it can only occur inside one word: counting over these gives the same number as counting over the body,
 *  from a fraction of the memory. */
export type WordCounts = ReadonlyArray<readonly [count: number, words: string]>

export function countWords(foldedBody: string): WordCounts {
  const seen = new Map<string, number>()
  for (const word of foldedBody.split(/\s+/)) if (word) seen.set(word, (seen.get(word) ?? 0) + 1)
  const groups = new Map<number, string[]>()
  for (const [word, count] of seen) {
    const group = groups.get(count)
    if (group) group.push(word)
    else groups.set(count, [word])
  }
  // Joining two or more strings copies them; a group of one would hand back the word itself, a slice that keeps the
  // whole decrypted body it was cut from in memory. The empty last entry makes every group a copy.
  return Array.from(groups, ([count, words]) => [count, [...words, ''].join('\n')] as const)
}

export function countTerm(words: WordCounts, term: string): number {
  let total = 0
  for (const [count, joined] of words) total += count * countOccurrences(joined, term)
  return total
}

/** About 200 characters of `body` around the first term it holds. */
export function snippetOf(body: string, terms: readonly string[]): string {
  const folded = foldSearchText(body)
  // Anchor on a term that actually occurs in the body: the first word may only have matched the title.
  const anchor = terms.find((t) => folded.includes(t))
  const at = anchor === undefined ? 0 : originalOffset(body, folded.indexOf(anchor))
  const start = Math.max(0, at - 60)
  // Never half of an emoji at either edge.
  return plainSnippet(body.slice(start, start + 200).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, ''))
}

/** Longest stretch of History work between two turns of the main thread's event loop. */
const SLICE_MS = 10
let sliceStart = 0

/** Await before each file's worth of work: a whole library must never hold the main thread. */
export async function breathe(): Promise<void> {
  while (performance.now() - sliceStart > SLICE_MS) {
    await new Promise((resolve) => setImmediate(resolve))
    // Whoever resumes first opens the next slice; the others share it, or wait again once it is spent.
    if (performance.now() - sliceStart > SLICE_MS) sliceStart = performance.now()
  }
}
