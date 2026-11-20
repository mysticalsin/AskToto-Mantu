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
 * METIS-BIOME-MAIN-BASELINE. CSS is outside the changed-file ratchet selectors, and the
 * startup User-Agent test keeps a noSelfAssign until this branch rewrites it. The second
 * test fails on main, where Biome still reports those diagnostics.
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
})
