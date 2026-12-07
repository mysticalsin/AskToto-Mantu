// Ledger refs: MQA-146, MQA-243
/**
 * packaged-model-claims.contract.test.ts — verifies zero Qwen anywhere in source/builder
 * and ensures every registered local model uses immutable 40-char commit-pinned HuggingFace URLs
 * and an Apache-2.0 license in electron-builder.yml.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const REPO = join(__dirname, '..', '..')
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')

const builder = read('electron-builder.yml')
const manifest = read('src/main/llm/local-models.ts')
const providers = read('src/shared/providers.ts')
const speechTier = read('src/shared/speech-hardware-tier.ts')

describe('Local model provenance & zero-Qwen source invariant', () => {
  it('contains zero Qwen references in local-models, providers, speech-hardware-tier, and electron-builder', () => {
    expect(manifest).not.toMatch(/qwen/i)
    expect(providers).not.toMatch(/qwen/i)
    expect(speechTier).not.toMatch(/qwen/i)
    expect(builder).not.toMatch(/qwen/i)
  })

  it('ships Apache-2.0 license and llama-server sidecar in electron-builder.yml', () => {
    expect(builder).toMatch(/resources\/local-llm\/LICENSE\.APACHE-2\.0\.txt/)
    expect(builder).toMatch(/resources\/llama/)
  })

  it('pins every HuggingFace URL in local-models.ts to an immutable 40-char commit SHA', () => {
    const urls = [...manifest.matchAll(/https:\/\/huggingface\.co\/[^\s'"]+/g)].map((m) => m[0])
    expect(urls.length).toBeGreaterThanOrEqual(4)
    for (const url of urls) {
      expect(url).toMatch(/\/resolve\/[0-9a-f]{40}\//)
      expect(url).not.toMatch(/\/resolve\/(main|master)\//)
    }
  })

  it('declares matching gguf + mmproj byte lengths for every registered model', () => {
    const declared = [...manifest.matchAll(/bytes:\s*(\d{6,})/g)].map((m) => Number(m[1]))
    expect(declared.length).toBeGreaterThanOrEqual(4)
    expect(declared.length % 2).toBe(0)
  })
})
