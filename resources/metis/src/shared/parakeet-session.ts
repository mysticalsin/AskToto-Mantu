/**
 * The one Parakeet TDT 0.6B v3 session shape. The utility-process host and the on-device
 * fit probe both construct the recognizer from this, so a tuning change cannot land in only one of them.
 */

export const PARAKEET_SAMPLE_RATE = 16_000

export interface ParakeetModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

/** Four threads changed words on the Spanish fixture. The session never asks for more than two. */
const MAX_PARAKEET_THREADS = 2

export function parakeetOfflineConfig(files: ParakeetModelFiles, numThreads: number): {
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
  const threads = Number.isFinite(numThreads)
    ? Math.min(MAX_PARAKEET_THREADS, Math.max(1, Math.floor(numThreads)))
    : 1
  return {
    featConfig: { sampleRate: PARAKEET_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads: threads,
      provider: 'cpu',
      modelType: 'nemo_transducer',
      debug: 0
    },
    decodingMethod: 'greedy_search'
  }
}
