/**
 * Parakeet decode choice. Greedy search stays.
 * Beam search with a hotword file did not lower jargon word errors on the ASR bench,
 * so this module does not write a hotword file or a bpe vocab.
 * A French hint is only the tag `fr`. Terms are never logged.
 */
import { resolveFrenchLanguageHint } from '../shared/asr-decode-bias'

export interface ParakeetDecodeConfig {
  decodingMethod: 'greedy_search'
  french: boolean
}

export function parakeetFrenchHint(value: unknown): 'fr' | null {
  return resolveFrenchLanguageHint({
    session: typeof value === 'string' ? value : null,
    detected: typeof value === 'string' ? value : null
  })
}

/** Token table and caller terms do not change the decoder. An empty list stays greedy. */
export async function parakeetDecodeConfig(
  _tokensPath: string,
  _vocabulary: readonly string[],
  language: unknown,
  _deps: {
    readTokens?: (path: string) => string
    writeHotwords?: (body: string) => string
    writeBpeVocab?: (body: string) => string
  } = {}
): Promise<ParakeetDecodeConfig> {
  return { decodingMethod: 'greedy_search', french: parakeetFrenchHint(language) === 'fr' }
}
