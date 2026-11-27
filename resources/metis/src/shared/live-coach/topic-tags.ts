import type { CaptureItem } from './types'

/**
 * Short topic tags for a coach connection. A tag is a few words from a pain or a tool, never a sentence and never a
 * transcript line. Newest capture first. At most three tags.
 */
const TAGS_MAX = 3
const WORDS_MAX = 3
const WORD_MAX = 24
const TAG_MAX = 32

const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'with', 'at', 'by', 'from', 'as',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'this', 'that', 'these', 'those', 'we',
  'our', 'you', 'your', 'they', 'their', 'them', 'i', 'my', 'me', 'us', 'he', 'she', 'his', 'her', 'not',
  'no', 'nor', 'so', 'if', 'than', 'too', 'very', 'just', 'also', 'do', 'does', 'did', 'have', 'has', 'had',
  'can', 'will', 'would', 'should', 'could', 'may', 'into', 'about', 'over', 'all', 'any', 'each', 'every',
  'there', 'here', 'then', 'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'et', 'ou', 'à', 'au', 'aux',
  'en', 'dans', 'pour', 'avec', 'sur', 'par', 'est', 'sont', 'ce', 'cette', 'ces', 'nous', 'vous', 'ils',
  'elles', 'je', 'tu', 'on', 'mon', 'ma', 'mes', 'notre', 'nos', 'votre', 'vos', 'leur', 'ne', 'pas', 'que',
  'qui', 'dont', 'où', 'se', 'sa', 'son', 'ses', 'd', 'l', 'y', 'chez', 'mais', 'donc', 'car', 'ni', 'si',
  'trop', 'plus', 'moins', 'très'
])

const BAD_TOKEN = /[\d@/:]/u
const WORD = /^[\p{L}\p{N}][\p{L}\p{N}&+#' .-]*$/u

function wordsOf(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/['\u2018\u2019\u02BC\u2032`_]/g, ' ')
  const words: string[] = []
  for (const raw of normalized.split(/\s+/)) {
    // A colon, digit, address or path drops the whole token, even when the mark sits on the edge.
    if (!raw || BAD_TOKEN.test(raw)) continue
    const token = raw.replace(/^[^\p{L}\p{N}&+#' .-]+|[^\p{L}\p{N}&+#' .-]+$/gu, '')
    if (!token || STOP.has(token) || token.length > WORD_MAX || !WORD.test(token)) continue
    words.push(token)
    if (words.length === WORDS_MAX) break
  }
  return words
}

function fit(words: string[]): string | null {
  const kept = words.slice(0, WORDS_MAX)
  while (kept.length > 0 && kept.join(' ').length > TAG_MAX) kept.pop()
  return kept.length > 0 ? kept.join(' ') : null
}

export function topicTags(captures: readonly CaptureItem[]): string[] {
  const ranked = captures
    .map((capture, index) => ({ capture, index }))
    .filter(({ capture }) => capture.kind === 'pain' || capture.kind === 'tool')
    .sort((a, b) => b.capture.t - a.capture.t || b.index - a.index)
  const tags: string[] = []
  const seen = new Set<string>()
  for (const { capture } of ranked) {
    const tag = fit(wordsOf(capture.text))
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
    if (tags.length === TAGS_MAX) break
  }
  return tags
}
