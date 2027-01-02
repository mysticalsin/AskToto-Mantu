/**
 * Lane L2. A running animation makes the transparent overlay recomposite on every vsync, and an animated conic
 * angle also repaints. The low tier runs none of the endless decorative ones; other tiers animate opacity or
 * transform in held steps. The recording dot is a consent signal: it always moves, in steps.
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
  it('the low tier disables the endless ring and rim animations', () => {
    for (const selector of ['.rainbow-ring::before', '.aw-hidden-rainbow::before']) {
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

  it('reduced motion stops the ring', () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.rainbow-ring::before\s*\{\s*animation:\s*none/
    )
  })

  it('the recording dot never stands still: every rule that animates it moves in steps', () => {
    const all = [...rules('.rec-dot'), ...rules(':root[data-quality-tier="low"] .rec-dot')]
    const animations = all.flatMap((body) => [...body.matchAll(/(?<![-\w])animation:\s*([^;]+)/g)].map((m) => m[1]))
    expect(animations.length).toBeGreaterThanOrEqual(3) // base, reduced motion, low tier
    for (const value of animations) expect(value).toMatch(/infinite/)
    for (const value of animations) expect(value).toMatch(/steps\(\d+\)/)
  })

  it('on the low tier the dot changes about once a second, also under reduced motion', () => {
    // Two held states per 2 s cycle. !important outranks the reduced-motion rule for every tier.
    expect(rules(':root[data-quality-tier="low"] .rec-dot').join('\n')).toMatch(
      /animation:\s*asktoto-loading-pulse 2s steps\(1\) infinite !important/
    )
  })

  it('the pulse inside the clipped screen-reader span does not run', () => {
    expect(rules('.overlay-peek__sr .overlay-peek__glyph--pulse').join('\n')).toMatch(/animation:\s*none/)
  })
})
