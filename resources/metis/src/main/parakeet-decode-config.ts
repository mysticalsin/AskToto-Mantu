import { PARAKEET_V3_DEFAULTS } from '../shared/parakeet-v3-candidates'

export interface ParakeetModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

/**
 * Silence after every window. Removing it changes the French fixture (comma and capital versus a new sentence).
 * Head padding measured worse and stays off.
 */
export const PARAKEET_TAIL_PAD_SECONDS = 0.5

/** Recognizer options for the shipped int8 model. Hotwords stay off: beam search is required and was slower. */
export function parakeetRecognizerConfig(files: ParakeetModelFiles, numThreads: number): {
  featConfig: { sampleRate: number; featureDim: number }
  modelConfig: {
    transducer: { encoder: string; decoder: string; joiner: string }
    tokens: string
    numThreads: number
    provider: 'cpu'
    modelType: 'nemo_transducer'
    debug: 0
  }
  decodingMethod: 'greedy_search'
} {
  return {
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads,
      provider: PARAKEET_V3_DEFAULTS.provider,
      modelType: 'nemo_transducer',
      debug: 0
    },
    decodingMethod: PARAKEET_V3_DEFAULTS.decodingMethod
  }
}
