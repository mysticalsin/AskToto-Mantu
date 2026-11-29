import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { parakeetOfflineConfig } from './parakeet-session'

describe('parakeetOfflineConfig', () => {
  it('is the TDT v3 CPU session the host constructs', () => {
    const config = parakeetOfflineConfig(
      {
        encoder: 'encoder.int8.onnx',
        decoder: 'decoder.int8.onnx',
        joiner: 'joiner.int8.onnx',
        tokens: 'tokens.txt'
      },
      2
    )
    expect(config.decodingMethod).toBe('greedy_search')
    expect(config.modelConfig.modelType).toBe('nemo_transducer')
    expect(config.modelConfig.provider).toBe('cpu')
    expect(config.modelConfig.numThreads).toBe(2)
    expect(
      parakeetOfflineConfig(
        {
          encoder: 'encoder.int8.onnx',
          decoder: 'decoder.int8.onnx',
          joiner: 'joiner.int8.onnx',
          tokens: 'tokens.txt'
        },
        4
      ).modelConfig.numThreads
    ).toBe(2)
    expect(config.featConfig).toEqual({ sampleRate: 16_000, featureDim: 80 })
  })

  it('is what the Parakeet host asks for', () => {
    const host = readModuleSource(__dirname, '../main/parakeet-asr-host').text
    expect(host).toMatch(/parakeetOfflineConfig\(/)
  })
})
