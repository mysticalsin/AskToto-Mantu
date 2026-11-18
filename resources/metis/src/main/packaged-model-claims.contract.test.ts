/**
 * packaged-model-claims.contract.test.ts — MQA-146.
 *
 * Local AI is removed from the product (2026-11-15), so the packaged app carries no local model, no
 * Qwen licence and no llama runtime. This pins that in the builder config, so a packaged claim cannot
 * quietly return. The speech models (Whisper, Parakeet) and their runtime libraries still ship.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const REPO = join(__dirname, '..', '..')
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')

const builder = read('electron-builder.yml')

describe('MQA-146/319 — the packaged app carries no local model or llama runtime', () => {
  it('does not package local-model weights or the Qwen licence', () => {
    expect(builder).not.toMatch(/resources\/local-llm/)
    expect(builder).not.toMatch(/LICENSE\.QWEN/)
    expect(builder).not.toMatch(/\.gguf/)
  })

  it('does not package the llama sidecar for either platform', () => {
    expect(builder).not.toMatch(/resources\/llama/)
    expect(builder).not.toMatch(/^\s*to:\s*llama\//m)
  })

  it('still packages the speech models and runtime libraries', () => {
    expect(builder).toMatch(/^\s*-\s*from:\s*resources\/models\s*$/m)
    expect(builder).toMatch(/^\s*-\s*from:\s*resources\/asr\s*$/m)
    expect(builder).toMatch(/^\s*-\s*from:\s*resources\/ort\s*$/m)
  })
})
