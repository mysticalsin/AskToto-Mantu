import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// OVERLAY-AC-21. The right-edge dock (Ask, Capture, transcript) slides in on transform only.
// Source: Metis b0c8b6f5, resources/metis/src/renderer/src/styles/right-edge-sidecar.css.
const css = readFileSync(join(__dirname, '../styles/right-edge-sidecar.css'), 'utf8')

function rule(selector: string): string {
  const at = css.indexOf(`\n${selector}`)
  expect(at).toBeGreaterThanOrEqual(0)
  return css.slice(at + 1, css.indexOf('}', at))
}

describe('right-edge drawer slides on the compositor', () => {
  it('rests 18px to the right and opens with a transform transition, not a layout animation', () => {
    const parked = rule('.right-edge-sidecar__drawer {')
    expect(parked).toMatch(/transform:\s*translate3d\(18px,\s*0,\s*0\)/)
    const open = rule('.right-edge-sidecar--open .right-edge-sidecar__drawer {')
    expect(open).toMatch(/transform:\s*translate3d\(0,\s*0,\s*0\)/)
    expect(open).toMatch(/transition:\s*transform 320ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/)
    expect(open).not.toMatch(/\b(width|height|left|top|margin|box-shadow)\b/)
  })

  it('skips the slide when the user prefers reduced motion', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    const list = reduced.slice(0, reduced.indexOf('{', reduced.indexOf('.right-edge-sidecar__rail')))
    expect(list).toMatch(/\.right-edge-sidecar__drawer/)
  })
})
