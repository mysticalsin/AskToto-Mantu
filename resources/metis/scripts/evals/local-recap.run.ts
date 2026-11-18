import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { assertSnapshot } from './local-recap-safety.mjs'
import { loadSuite, scoreSavedReport } from './local-recap-evaluator'

const options = await vi.hoisted(async () => {
  const { readFileSync } = await import('node:fs')
  const configPath = process.env.METIS_LOCAL_RECAP_CONFIG
  if (!configPath) throw new Error('Use node scripts/evals/local-recap.mjs; isolated configuration is required')
  const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
    mode: string
    profile: string
    repoRoot: string
    score?: string
    sourceSnapshot: { inputs: string[]; files: Array<{ path: string; bytes: number; sha256: string }>; sha256: string }
  }
  if (!parsed.profile || !parsed.repoRoot) {
    throw new Error('Use node scripts/evals/local-recap.mjs; this runner requires an isolated profile')
  }
  return parsed
})

// The on-device runtime was removed from the app, so the run mode has no model to start: only check and score remain.
test('frozen production-chain local recap diagnostic', () => {
  assertSnapshot(options.repoRoot, options.sourceSnapshot)
  const suite = loadSuite(options.repoRoot)
  if (options.mode === 'check') {
    expect(suite.cases).toHaveLength(16)
    console.log(
      `Preflight PASS: ${suite.version}, 16 hash-verified synthetic fixtures. No inference or model download. Production prerequisites: >=50 representative examples and approved latency budget still missing.`
    )
    return
  }
  if (options.mode === 'score') {
    const saved = JSON.parse(readFileSync(options.score!, 'utf8'))
    const { summary } = scoreSavedReport(suite, saved)
    console.log(JSON.stringify(summary))
    expect(summary.ok, 'Synthetic recap acceptance failed; this is not an enterprise verdict').toBe(true)
    return
  }
  throw new Error('The on-device runtime was removed; only the check and score modes remain.')
})
