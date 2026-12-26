import { describe, expect, it } from 'vitest'
import { parakeetDecodeConfig } from './parakeet-hotwords'

const TOKENS = '▁M 1\nét 2\nis 3\n▁Man 4\ntu 5\n'

describe('Parakeet decode config', () => {
  it('keeps greedy search when the caller list is empty and the token table can encode Metis', async () => {
    const config = await parakeetDecodeConfig('/tokens.txt', [], 'en', { readTokens: () => TOKENS })
    expect(config).toEqual({ decodingMethod: 'greedy_search', french: false })
    expect(config).not.toHaveProperty('hotwordsFile')
    expect(config).not.toHaveProperty('hotwordsScore')
    expect(config).not.toHaveProperty('maxActivePaths')
    expect(config).not.toHaveProperty('modelingUnit')
    expect(config).not.toHaveProperty('bpeVocab')
  })

  it('keeps greedy search when the token table or the hotword file is unusable', async () => {
    await expect(
      parakeetDecodeConfig('/missing/tokens.txt', ['Mantu'], 'fr', { readTokens: () => '' })
    ).resolves.toEqual({
      decodingMethod: 'greedy_search',
      french: true
    })
    await expect(
      parakeetDecodeConfig('/missing/tokens.txt', ['Mantu'], 'fr-CA', {
        readTokens: () => TOKENS,
        writeHotwords: () => ''
      })
    ).resolves.toEqual({ decodingMethod: 'greedy_search', french: true })
    const unreadable = await parakeetDecodeConfig('/missing/tokens.txt', ['Mantu'], 'en', {
      readTokens: () => {
        throw new Error('unreadable')
      }
    })
    expect(unreadable).toEqual({ decodingMethod: 'greedy_search', french: false })
    expect(unreadable).not.toHaveProperty('hotwordsFile')
  })

  it('does not write a hotword file when the caller list changes', async () => {
    let writes = 0
    const readTokens = () => TOKENS
    const writeHotwords = (): string => {
      writes += 1
      return '/tmp/parakeet-hotwords.txt'
    }
    const first = await parakeetDecodeConfig('/missing/tokens.txt', ['Mantu'], 'English', {
      readTokens,
      writeHotwords
    })
    const second = await parakeetDecodeConfig('/missing/tokens.txt', ['Northwind'], 'fr', {
      readTokens,
      writeHotwords
    })
    expect(writes).toBe(0)
    expect(first).toEqual({ decodingMethod: 'greedy_search', french: false })
    expect(second).toEqual({ decodingMethod: 'greedy_search', french: true })
    expect(first).not.toHaveProperty('hotwordsFile')
    expect(second).not.toHaveProperty('bpeVocab')
  })
})
