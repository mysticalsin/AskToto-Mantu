import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PACKAGE_ROOT,
  USER_AGENT_TEST,
  baselineScope,
  biomeLint,
  cssOutsideRatchet,
  diagnosticLines
} from './biome-main-baseline.mjs'
import { lintablePaths } from './lint-ratchet.mjs'

/**
 * METIS-BIOME-MAIN-BASELINE. CSS is outside the changed-file ratchet selectors.
 * The diagnostic test fails on a tree that still has those CSS parse errors or the
 * startup User-Agent self-assign.
 */

describe('Biome main baseline (METIS-BIOME-MAIN-BASELINE)', () => {
  it('selects CSS the lint ratchet selectors drop', () => {
    const css = cssOutsideRatchet()
    expect(css.length).toBeGreaterThan(0)
    expect(lintablePaths(css)).toEqual([])
    expect(css).toContain('src/renderer/src/styles.css')
    expect(css).toContain('src/renderer/src/tokens.css')
    expect(css).toContain('operator/shoey-ref/reference-styles/globals.css')
  })

  it('reports zero Biome diagnostics for that CSS and the user-agent test', () => {
    const files = baselineScope()
    expect(files).toContain(USER_AGENT_TEST)
    expect(diagnosticLines(biomeLint(PACKAGE_ROOT, files))).toEqual([])
  })

  it('parses Tailwind without disabling a rule or adding an ignore', () => {
    const config = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'biome.json'), 'utf8')) as {
      linter: { rules: { recommended: boolean; correctness: { noSelfAssign: string } } }
      files: { includes: string[] }
      css: { parser: { tailwindDirectives: boolean }; linter?: { enabled?: boolean } }
    }
    expect(config.linter.rules.recommended).toBe(false)
    expect(config.linter.rules.correctness.noSelfAssign).toBe('error')
    expect(config.files.includes.filter((glob) => glob.startsWith('!'))).toEqual([
      '!**/*.generated.*',
      '!**/node_modules',
      '!**/out',
      '!**/dist'
    ])
    expect(config.css.parser.tailwindDirectives).toBe(true)
    expect(config.css.linter?.enabled).not.toBe(false)
  })
})
