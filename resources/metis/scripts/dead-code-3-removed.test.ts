import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as layout from './lib/source-layout'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Whole files no entry, test, package script, CI workflow, or path load reaches.
 * Recomputed on a457be31. Comment mentions do not count. Markdown mentions do not count.
 */
const removedFiles = [
  'operator/scripts/gates.mjs',
  'operator/scripts/preview.mjs',
  'operator/scripts/preview-tokens.mjs',
  'operator/scripts/preview-motion.mjs',
  'operator/scripts/screenshot.mjs',
  'operator/scripts/seed-local.mjs',
  'scripts/qa/exhaustion-sim.mjs',
  'operator/src/overview-cards.ts',
  'operator/src/overview-cards.honesty.test.ts'
]

/**
 * Neighbours that stay. qa-dirs is locked by the previous slice. mock-llm-server and sandbox-guard
 * are live. fixture, charts, and the modules next to the removed exports still exist.
 */
const keptFiles = [
  'operator/scripts/qa-dirs.mjs',
  'operator/scripts/qa-dirs.contract.test.ts',
  'scripts/qa/mock-llm-server.mjs',
  'scripts/qa/lib/sandbox-guard.mjs',
  'operator/src/render/fixture.ts',
  'operator/src/geo.ts',
  'operator/src/dashboard.ts',
  'scripts/lib/source-layout.ts',
  'src/renderer/src/components/ui.tsx',
  'src/renderer/src/components/ModePicker.tsx',
  'src/renderer/src/components/ScreenPermissionRow.tsx',
  'operator/src/charts.ts'
]

describe('dead-code-3 removed surface', () => {
  it('drops files no real entry point reaches', () => {
    const stillThere = removedFiles.filter((rel) => existsSync(join(root, rel)))
    expect(stillThere).toEqual([])
  })

  it('keeps the live neighbours of each removed file', () => {
    const missing = keptFiles.filter((rel) => !existsSync(join(root, rel)))
    expect(missing).toEqual([])
  })

  it('drops sourceContains and keeps flattenSource', () => {
    expect(layout).not.toHaveProperty('sourceContains')
    expect(layout).toHaveProperty('flattenSource')
    expect(layout).toHaveProperty('sourceSnippet')
  })
})
