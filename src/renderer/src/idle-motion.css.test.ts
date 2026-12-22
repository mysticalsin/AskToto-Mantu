/**
 * Lane L2. A running animation makes the transparent overlay recomposite on every vsync, and an animated conic
 * angle also repaints. The low tier runs none of the endless ones; other tiers animate opacity or transform in
 * held steps.
 */
import { describe, expect, it } from 'vitest'
import { readAppCss } from '../../../scripts/lib/read-app-css.mjs'

const css = readAppCss()
  .replace(/\r\n/g, '\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')

/** Declarations of every rule whose selector list names `selector` exactly. */
function rules(selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, list]) => list.split(',').some((s) => s.trim() === selector))
    .map(([, , body]) => body)
}

describe('idle motion', () => {
  it('the low tier disables the endless ring, rim and recording-dot animations', () => {
    for (const selector of ['.rainbow-ring::before', '.aw-hidden-rainbow::before', '.rec-dot']) {
      const low = rules(`:root[data-quality-tier="low"] ${selector}`).join('\n')
      expect(low).toMatch(/animation:\s*none/)
    }
  })

  it('no rainbow ring animates its gradient angle', () => {
    expect(css).not.toContain('cl-rainbow-spin')
    expect(rules('.rainbow-ring::before').join('\n')).toMatch(/animation:\s*cl-ring-breathe [^;]*steps\(/)
    expect(css).toMatch(/@keyframes cl-ring-breathe\s*\{\s*to\s*\{\s*opacity:[^;}]+;?\s*\}\s*\}/)
  })

  it('a chip ring is a layer of the chip itself, so it stays still', () => {
    expect(rules('.glass-chip.rainbow-ring').join('\n')).not.toMatch(/animation/)
  })

  it('the recording dot pulses in held steps', () => {
    expect(rules('.rec-dot').join('\n')).toMatch(/animation:\s*pulse-dot 1\.1s steps\(\d+\) infinite/)
  })

  it('reduced motion stops the ring and the dot', () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.rainbow-ring::before,\s*\.rec-dot\s*\{\s*animation:\s*none/
    )
  })
})
