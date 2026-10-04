import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(join(__dirname, '../../.github/workflows/packaged-smoke.yml'), 'utf8')

function jobBlock(name: string): string {
  const lines = workflow.split('\n')
  const start = lines.findIndex((line) => line === `  ${name}:`)
  expect(start, `job not found: ${name}`).toBeGreaterThan(-1)
  const end = lines.findIndex((line, index) => index > start && /^  [\w-]+:/.test(line))
  return lines.slice(start, end === -1 ? undefined : end).join('\n')
}

describe('ledger rollout preserves existing packaged release jobs [M2-0205]', () => {
  it.each(['mac', 'windows'])('keeps the evidence recorder out of the %s release job', (name) => {
    expect(jobBlock(name)).not.toContain('scripts/qa/m2-0205-ledger-rollout-report.mjs')
  })
})
