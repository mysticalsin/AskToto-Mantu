import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { findRemovedLocalAiPayload } from './removed-local-ai-payload.mjs'

let root: string

function touch(rel: string): void {
  const full = join(root, ...rel.split('/'))
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, 'x')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'metis-removed-payload-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('findRemovedLocalAiPayload', () => {
  it('reports a llama sidecar tree', () => {
    touch('llama/mac/arm64/llama-server')
    expect(findRemovedLocalAiPayload(root)).toContain('llama')
  })

  it('reports a local-llm weights tree and the gguf inside it', () => {
    touch('local-llm/models/x/model.gguf')
    const found = findRemovedLocalAiPayload(root)
    expect(found).toContain('local-llm')
    expect(found).toContain('local-llm/models/x/model.gguf')
  })

  it('reports a local-ai root', () => {
    touch('local-ai/licenses/LICENSE.txt')
    expect(findRemovedLocalAiPayload(root)).toContain('local-ai')
  })

  it('reports a stray gguf or llama-server binary outside the removed roots', () => {
    touch('models/stray.gguf')
    touch('bin/llama-server.exe')
    touch('bin/llama-server')
    expect(findRemovedLocalAiPayload(root).sort()).toEqual([
      'bin/llama-server',
      'bin/llama-server.exe',
      'models/stray.gguf'
    ])
  })

  it('returns nothing for the speech and runtime asset trees that still ship', () => {
    touch('models/onnx-community/whisper-base/model.onnx')
    touch('asr/parakeet/model.bin')
    touch('ort/libonnxruntime.dylib')
    expect(findRemovedLocalAiPayload(root)).toEqual([])
  })

  it('returns nothing for a missing resources root', () => {
    expect(findRemovedLocalAiPayload(join(root, 'absent'))).toEqual([])
  })
})
