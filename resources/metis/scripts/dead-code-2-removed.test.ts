import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Whole files no entry, test, package script, CI workflow, or path load reaches.
 * Recomputed on df8715ae. Same five files as on c64f4d8b. Markdown mentions do not count.
 */
const removedFiles = [
  'scripts/qa/mark-fixed.mjs',
  'scripts/capture-identity-card.mjs',
  'scripts/identity-card-harness.html',
  'scripts/qa/sandbox-acceptance/idle-profile.mjs',
  'operator/shoey-ref/reference-styles/utils.ts'
]

/** Neighbours that stay: bug-ledger gate, sandbox driver, shoey stylesheet, preview helper, key script. */
const keptFiles = [
  'scripts/check-bug-ledger.mjs',
  'scripts/qa/sandbox-acceptance/lib.mjs',
  'operator/shoey-ref/reference-styles/globals.css',
  'operator/scripts/qa-dirs.mjs',
  'cloudflare-proxy/provision-embedded-key.mjs'
]

describe('dead-code-2 removed surface', () => {
  it('drops files no real entry point reaches', () => {
    const stillThere = removedFiles.filter((rel) => existsSync(join(root, rel)))
    expect(stillThere).toEqual([])
  })

  it('keeps the live neighbours of each removed file', () => {
    const missing = keptFiles.filter((rel) => !existsSync(join(root, rel)))
    expect(missing).toEqual([])
  })
})
