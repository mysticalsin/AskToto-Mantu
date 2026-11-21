// MQA-146, MQA-243: compliance and deployment docs must not claim a bundled local model the installer no longer ships.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')

// Local AI is removed: the packaged app carries no language model, so no live document or release
// workflow comment may claim one is bundled or tell an operator to run a removed fetch or check script.
const FILES = [
  'docs/compliance/data-flow-onepager.md',
  'docs/compliance/legitimate-interest-assessment.md',
  'docs/asktoto-architecture.md',
  'docs/ENTERPRISE-DEPLOY-WINDOWS.md',
  'docs/MAC-BUILD-RUNBOOK.md',
  'docs/WINDOWS.md',
  '.github/workflows/release.yml'
]

const CLAIMS = [
  /763,759,712/,
  /bundled with its GGUF/i,
  /Qwen3\.5 0\.8B default is bundled/i,
  /compact Qwen default/i,
  /fetch-llama-server/,
  /check-llama-sidecar/,
  /fetch-local-model/,
  /check-local-model/,
  /fetch:llama/,
  /fetch:local-model/
]

describe('live docs make no claim that a local model is bundled', () => {
  it.each(FILES)('%s', (file) => {
    const text = readFileSync(join(root, file), 'utf8')
    expect(CLAIMS.filter((claim) => claim.test(text)).map(String)).toEqual([])
  })
})
