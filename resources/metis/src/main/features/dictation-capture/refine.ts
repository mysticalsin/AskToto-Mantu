/**
 * The wording repair a standalone dictation applies to the recognizer's text before the deterministic cleanup: the
 * same vocabulary corrector the transcript view uses, so a name reads the same wherever Métis wrote it. An exact
 * learned hearing is replaced even in lowercase (the fuzzy corrector will not touch an ordinary lowercase word).
 * Spoken numbers are not written here: the pipeline does that after the language of the turn is known.
 *
 * A term source that returns an array is applied before this function returns. A source that returns a promise is
 * awaited, and this function returns that promise. A failure of any step leaves the text as it was.
 */
import { applyTermCorrector, compileTermCorrector, type TermCorrector } from '@shared/asr-term-corrector'
import { DICTIONARY_READ_MS } from './term-source'

export type DictationTerm = string | { readonly heard?: string; readonly preferred: string }

export type DictationTermSource = () => readonly DictationTerm[] | Promise<readonly DictationTerm[]>

interface HeardPair {
  readonly heard: string
  readonly preferred: string
  readonly folded: string
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const foldPhrase = (value: string): string => value.toLowerCase().replace(/\s+/g, ' ').trim()

export function createDictationRefiner(terms: () => readonly DictationTerm[]): (text: string) => string
export function createDictationRefiner(
  terms: () => Promise<readonly DictationTerm[]>
): (text: string) => Promise<string>
export function createDictationRefiner(terms: DictationTermSource): (text: string) => string | Promise<string> {
  let cacheKey = ''
  let corrector: TermCorrector = compileTermCorrector()
  let pairs: readonly HeardPair[] = []
  let matcher: RegExp | null = null

  const rebuild = (list: readonly DictationTerm[]): void => {
    const preferred: string[] = []
    const heard: HeardPair[] = []
    for (const term of list) {
      const spelling = (typeof term === 'string' ? term : term.preferred).trim()
      if (spelling) preferred.push(spelling)
      if (typeof term !== 'string' && term.heard?.trim() && spelling) {
        const phrase = term.heard.trim()
        heard.push({ heard: phrase, preferred: spelling, folded: foldPhrase(phrase) })
      }
    }
    heard.sort((a, b) => b.heard.length - a.heard.length)
    corrector = compileTermCorrector(preferred)
    pairs = heard
    matcher =
      heard.length === 0
        ? null
        : new RegExp(
            `(?<![\\p{L}\\p{N}])(?:${heard
              .map((pair) => pair.heard.split(/\s+/).map(escapeRegExp).join('\\s+'))
              .join('|')})(?![\\p{L}\\p{N}])`,
            'giu'
          )
  }

  const apply = (text: string, list: readonly DictationTerm[]): string => {
    const key = list
      .map((term) => (typeof term === 'string' ? term : `${term.heard ?? ''}\u0001${term.preferred}`))
      .join('\u0000')
    if (key !== cacheKey) {
      rebuild(list)
      cacheKey = key
    }
    return applyTermCorrector(corrector, replaceHeard(text))
  }

  const replaceHeard = (text: string): string => {
    if (!matcher) return text
    matcher.lastIndex = 0
    return text.replace(matcher, (found) => {
      const hit = pairs.find((pair) => pair.folded === foldPhrase(found))
      return hit?.preferred ?? found
    })
  }

  return (text) => {
    try {
      const pending = terms()
      if (!(pending instanceof Promise)) return apply(text, pending)
      return new Promise<string>((resolve) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (value: string): void => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          resolve(value)
        }
        timer = setTimeout(() => finish(text), DICTIONARY_READ_MS)
        pending.then(
          (list) => {
            try {
              finish(apply(text, list))
            } catch {
              finish(text)
            }
          },
          () => finish(text)
        )
      })
    } catch {
      return text
    }
  }
}
