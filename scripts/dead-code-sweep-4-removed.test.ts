import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')

/**
 * Dead-code sweep 4. Whole modules that no entry point reaches: scripts/check-architecture.mjs FF-03
 * listed every one in scripts/architecture-baseline.json, and a search of the repository for each module
 * path and basename found only their own tests, the two baselines and prose. Comment mentions do not count.
 */
const removedFiles = [
  'src/shared/contracts/knowledge/identity.ts',
  'src/shared/contracts/knowledge/index.ts',
  'src/shared/contracts/knowledge/issue.ts',
  'src/shared/contracts/knowledge/mutation.ts',
  'src/shared/contracts/knowledge/provenance.ts',
  'src/shared/contracts/knowledge/record.ts',
  'src/shared/contracts/knowledge/knowledge.contract.test.ts',
  'src/renderer/src/lib/scramble.ts',
  'src/renderer/src/lib/scramble.test.ts'
]

/** Neighbours that stay: still reached, or deliberately kept for a reason a later sweep must decide. */
const keptFiles = [
  'src/shared/contracts/memory-partition.ts',
  'src/shared/contracts/audit-event.ts',
  'src/renderer/src/lib/synthetic-cursor.ts',
  'src/renderer/src/lib/onboarding-demo.ts'
]

describe('dead-code sweep 4 removed surface', () => {
  it('drops the modules no entry point reaches', () => {
    expect(removedFiles.filter((rel) => existsSync(join(root, rel)))).toEqual([])
  })

  it('keeps the live neighbours of each removed module', () => {
    expect(keptFiles.filter((rel) => !existsSync(join(root, rel)))).toEqual([])
  })

  it('leaves no FF-03 baseline entry for a removed file', () => {
    const baseline = JSON.parse(readFileSync(join(root, 'scripts', 'architecture-baseline.json'), 'utf8')) as Record<
      string,
      Record<string, number>
    >
    const stale = removedFiles.filter((rel) => Object.hasOwn(baseline['FF-03'] ?? {}, rel))
    expect(stale).toEqual([])
  })
})
