import { describe, expect, it } from 'vitest'
import { PARAKEET_V3_DEFAULTS } from '../shared/parakeet-v3-candidates'
import { PARAKEET_TAIL_PAD_SECONDS, parakeetRecognizerConfig } from './parakeet-decode-config'

const files = {
  encoder: '/models/encoder.int8.onnx',
  decoder: '/models/decoder.int8.onnx',
  joiner: '/models/joiner.int8.onnx',
  tokens: '/models/tokens.txt'
}

describe('parakeetRecognizerConfig', () => {
  it('matches the measured default and does not enable hotwords or another provider', () => {
    const config = parakeetRecognizerConfig(files, 2)
    expect(config.modelConfig.provider).toBe(PARAKEET_V3_DEFAULTS.provider)
    expect(config.decodingMethod).toBe('greedy_search')
    expect(config).not.toHaveProperty('hotwordsFile')
    expect(config).not.toHaveProperty('hotwordsScore')
    expect(config.modelConfig.numThreads).toBe(2)
    expect(config.modelConfig.modelType).toBe('nemo_transducer')
    expect(PARAKEET_TAIL_PAD_SECONDS).toBe(0.5)
  })

  it('passes the caller thread count and the int8 file paths through unchanged', () => {
    expect(parakeetRecognizerConfig(files, 1).modelConfig.numThreads).toBe(1)
    expect(parakeetRecognizerConfig(files, 4).modelConfig.transducer).toEqual({
      encoder: files.encoder,
      decoder: files.decoder,
      joiner: files.joiner
    })
  })
})
