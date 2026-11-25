/**
 * The wording repair a standalone dictation applies to the recognizer's text before the deterministic cleanup: the same
 * vocabulary corrector and spoken-number writing the transcript view uses, so a name or a time reads the same wherever
 * Métis wrote it. Conservative by construction (see asr-term-corrector.ts): it never rewrites an ordinary lowercase word.
 */
import { applyTermCorrector, compileTermCorrector } from '@shared/asr-term-corrector'
import { formatSpokenNumbers } from '@shared/inverse-text-normalisation'

/**
 * `terms` is read on every call, so a name the person adds to their dictionary applies to the very next dictation. A
 * failure of any step leaves the text as it was.
 */
export function createDictationRefiner(terms: () => readonly string[]): (text: string) => string {
  let cacheKey = ''
  let corrector = compileTermCorrector()
  return (text) => {
    try {
      const list = terms()
      const key = list.join('\u0000')
      if (key !== cacheKey) {
        corrector = compileTermCorrector(list)
        cacheKey = key
      }
      return formatSpokenNumbers(applyTermCorrector(corrector, text))
    } catch {
      return text
    }
  }
}
