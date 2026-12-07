import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(join(__dirname, 'prove-local-ttft.mjs'), 'utf8')
const assetSource = readFileSync(join(__dirname, 'local-model-assets.mjs'), 'utf8')
const MODEL_REVISION = '34add00a48a2e5d24e5a4ee5405a99620a3a240c'
const MODEL_SHA256 = '3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634'

describe('local TTFT proof matches the production sidecar secret boundary', () => {
  it('passes the ephemeral llama-server key through the environment, never argv', () => {
    expect(source).not.toContain("'--api-key'")
    expect(source).toMatch(/env:\s*\{\s*\.\.\.process\.env,\s*LLAMA_API_KEY:\s*apiKey\s*\}/)
  })
})

describe('local model supply-chain and runtime proof contract', () => {
  it('pins every build-time URL and TTFT fallback URL to the reviewed immutable revision', () => {
    for (const script of [assetSource, source]) {
      expect(script).not.toContain('/resolve/main/')
    }
    const assetUrls =
      assetSource.match(/https:\/\/huggingface\.co\/superwhisper\/s1-mini-GGUF\/resolve\/[^'\s]+/g) ?? []
    expect(assetUrls).toHaveLength(1)
    expect(assetUrls.every((url) => url.includes(`/resolve/${MODEL_REVISION}/`))).toBe(true)
    const proofUrls =
      source.match(/https:\/\/huggingface\.co\/superwhisper\/s1-mini-GGUF\/resolve\/[^'\s]+/g) ?? []
    expect(proofUrls).toHaveLength(1)
    expect(proofUrls[0]).toContain(`/resolve/${MODEL_REVISION}/`)
    expect(source).toContain("'--no-mmproj'")
    expect(source).not.toContain("'--mmproj'")
  })

  it('keeps the production proof on 32768 tokens per slot with the 128 MiB cache ceiling', () => {
    expect(source).toMatch(/'-c',\s*'65536'/)
    expect(source).toMatch(/'--parallel',\s*'2'/)
    expect(source).toMatch(/'--cache-ram',\s*'128'/)
  })

  it('preserves the reviewed model hashes while changing only URL mutability', () => {
    expect(assetSource).toContain(MODEL_SHA256)
    expect(source).toContain(MODEL_SHA256)
  })
})
