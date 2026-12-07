import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('parakeet v3 measure script', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'parakeet-v3-measure.mjs'), 'utf8')

  it('does not fetch weights or read credentials', () => {
    expect(source).not.toMatch(/https?:\/\//)
    expect(source).not.toMatch(/\bfetch\s*\(/)
    expect(source).not.toMatch(/DEEPGRAM|api[_-]?key|Authorization/i)
  })

  it('scores the pinned fixtures and the published English reference only', () => {
    expect(source).toContain("test_wavs")
    expect(source).toContain('ask not what your country can do for you ask what you can do for your country')
    expect(source).not.toMatch(/Documents\/brain|CloudStorage/)
  })
})
